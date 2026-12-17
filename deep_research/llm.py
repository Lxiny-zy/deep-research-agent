"""LLM 封装：普通补全 + 结构化补全 + 流式补全。

结构化补全不依赖任何 provider 私有特性（如 OpenAI 的 response_format），
而是「把 JSON Schema 注入 prompt + 稳健抽取 JSON + 校验失败自动重试」，
因此可无缝接入 OpenAI / DeepSeek / Qwen / GLM / Moonshot 等任意兼容端点。
"""

from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import re
import time
from collections.abc import AsyncGenerator, AsyncIterator, Callable
from contextlib import aclosing, asynccontextmanager, suppress
from typing import Any, TypedDict, TypeVar
from uuid import uuid4

from openai import APIConnectionError, APIStatusError, AsyncOpenAI
from pydantic import BaseModel, ValidationError

from .config import Settings
from .context_budget import ContextBudget, TokenEstimator, observe_context_usage
from .model_calls import (
    ModelCall,
    ModelOperation,
    capture_model_calls,
    current_operation,
    input_metrics,
    model_operation,
)
from .observability import Tracer
from .prompting import prompt_messages, structured_system_prompt
from .provider_limits import current_interactive, provider_request, record_provider_retry_attempt
from .security import provider_http_client
from .token_budget import TokenBudget, TokenReservation

T = TypeVar("T", bound=BaseModel)  # 3.11 兼容写法（不用 3.12 的 def f[T]() 语法）


class VerificationGenerationOptions(TypedDict, total=False):
    reasoning_effort: str


def verification_generation_options(llm: Any) -> VerificationGenerationOptions:
    """Use low reasoning for routine checks only when the profile supports it."""
    from .generation_policy import generation_options

    return generation_options(llm, "verification")


class ModelOutputTruncated(RuntimeError):
    def __init__(self, output_limit: int) -> None:
        self.output_limit = output_limit
        super().__init__(
            "模型输出被渠道截断，尚未生成完整结果；这不表示论文缺少依据。"
            "请在模型档案中设置该渠道支持的最大输出容量（包含思考与正文）"
        )


# 第七轮线上：输出上限内思考占 79%–100%，导图修订调用 20000 个输出全是思考、正文为 0。
# 截断时降一档思考强度重试，给正文留出预算；已是最低档则如实抛出截断
_LOWER_EFFORT = {"high": "medium", "medium": "low"}


def lower_reasoning_effort(effort: str | None) -> str | None:
    """The next lower effort after a truncated reasoning call, or None at the floor."""
    return _LOWER_EFFORT.get(effort or "")


class ModelStreamInterrupted(RuntimeError):
    retry_safe = False

    def __init__(self) -> None:
        super().__init__("模型已返回部分思考或正文，但连接中断；未自动重发同一请求。")


# JSON 字符串只认 \" \\ \/ \b \f \n \r \t \uXXXX。模型照抄论文公式时常只写一个反斜杠：
# \alpha、\mathbf、\sigma 是非法转义，整次输出解析失败、重新生成；\tau、\frac、\beta、
# \nabla、\rho 恰好是合法转义，会被静默读成制表符、换页符、退格、换行、回车加剩下的字母
# （"\tau" 变成 TAB + "au"），逐字摘录从此与原文对不上，公式也被破坏。
# 这里在解析前把这类反斜杠补成两个；写对的 \\tau 与真正的换行 \n 不受影响。
_BACKSLASH = re.compile(r"\\(.)", re.S)
# 以 t / r / n 开头、去掉首字母后不会是正常词的命令：前面出现真正的制表符、回车、换行的
# 可能可以忽略。
_LATEX_AFTER_ESCAPE = frozenset(
    {
        "tau", "theta", "times", "text", "textbf", "textit", "texttt", "textrm", "textsf",
        "textnormal", "tilde", "top", "tanh", "tfrac", "triangle", "triangleq", "therefore",
        "thickapprox", "thicksim", "tag",
        "rho", "right", "rightarrow", "rangle", "rceil", "rfloor", "rvert", "rVert", "rbrace",
        "rbrack", "ref",
        "nabla", "notin", "nolimits", "nonumber", "newline", "nleq", "ngeq", "nsubseteq",
        "nparallel",
    }
)  # fmt: skip
# 去掉首字母后可能是行首的正常内容（变量 u、e、i，缩写 eq、eg，单词 an、o）：
# 只有后面紧跟公式记号时才当作命令。
_LATEX_IF_MATH_FOLLOWS = frozenset({"nu", "ne", "neq", "neg", "ni", "not", "to", "tt", "tan", "rm"})
_MATH_FOLLOWS = frozenset("_^{}$\\()|")


def _repair_backslashes(text: str) -> str:
    def fix(match: re.Match[str]) -> str:
        char = match[1]
        if char in '"\\/':
            return match[0]
        rest = match.string[match.end() : match.end() + 24]
        if char == "u":
            return match[0] if re.match(r"[0-9a-fA-F]{4}", rest) else "\\" + match[0]
        if char not in "bfnrt":
            return "\\" + match[0]
        letters = re.match(r"[A-Za-z]*", rest)
        word = char + (letters[0] if letters else "")
        if len(word) == 1:
            return match[0]
        # 退格与换页不会是模型想写的字符：后面跟着字母就是 \beta、\begin、\frac 这类命令。
        if char in "bf" or word in _LATEX_AFTER_ESCAPE:
            return "\\" + match[0]
        follow = rest[len(word) - 1 : len(word)]
        if word in _LATEX_IF_MATH_FOLLOWS and follow in _MATH_FOLLOWS and follow:
            return "\\" + match[0]
        return match[0]

    return _BACKSLASH.sub(fix, text)


_THINK_TAGS = (("<think>", "</think>"), ("<thinking>", "</thinking>"))
_LEADING_THINK = re.compile(r"^\s*<(think|thinking)>.*?</\1>\s*", re.S | re.I)
_FENCED_JSON = re.compile(r"```(?:json|JSON)?\s*\n?(.*?)```", re.S)
_TRAILING_COMMA = re.compile(r",\s*([}\]])")


class _InlineReasoning:
    """把部分网关写进正文的开头思考块（<think>…</think>）分流为思考内容。

    DeepSeek-R1、Qwen3、MiniMax 等模型经某些 OpenAI 兼容网关时，思考不走
    reasoning_content，而是以 <think> 开头写进 content：结构化输出因此解析失败、
    重新生成，流式正文则把整段思考拼进交付物。只认输出开头的思考块，正文中间
    提到这个标签的文字原样保留。
    """

    def __init__(self) -> None:
        self._state = "probe"  # probe → think → after → content
        self._buffer = ""
        self._close = ""

    def feed(self, delta: str) -> tuple[str, str]:
        """Return (content, reasoning) for one content delta."""
        if self._state == "content":
            return delta, ""
        self._buffer += delta
        reasoning = ""
        if self._state == "probe":
            head = self._buffer.lstrip()
            if not head:
                return "", ""
            for opening, closing in _THINK_TAGS:
                if head[: len(opening)].lower() == opening:
                    self._state, self._close = "think", closing
                    self._buffer = head[len(opening) :]
                    break
            else:
                if any(opening.startswith(head.lower()) for opening, _ in _THINK_TAGS):
                    return "", ""  # 可能还在 <think 之中，等下一段再判断
                self._state = "content"
                content, self._buffer = self._buffer, ""
                return content, ""
        if self._state == "think":
            index = self._buffer.lower().find(self._close)
            if index == -1:
                keep = next(
                    (
                        size
                        for size in range(min(len(self._close) - 1, len(self._buffer)), 0, -1)
                        if self._close.startswith(self._buffer[-size:].lower())
                    ),
                    0,
                )
                cut = len(self._buffer) - keep
                reasoning, self._buffer = self._buffer[:cut], self._buffer[cut:]
                return "", reasoning
            reasoning = self._buffer[:index]
            self._buffer = self._buffer[index + len(self._close) :]
            self._state = "after"
        # after: 去掉思考块与正文之间的空白
        rest = self._buffer.lstrip()
        if not rest:
            self._buffer = ""
            return "", reasoning
        self._state, self._buffer = "content", ""
        return rest, reasoning

    def finish(self) -> tuple[str, str]:
        """Flush what is still buffered when the stream ends."""
        buffered, self._buffer = self._buffer, ""
        if self._state == "think":
            return "", buffered  # 思考没有闭合：没有正文
        if self._state == "probe":
            return buffered, ""
        return "", ""


def _strip_reasoning(text: str) -> str:
    text = _LEADING_THINK.sub("", text, count=1)
    lowered = text.lower()
    for opening, closing in _THINK_TAGS:
        # 网关吞掉了开头标签、只剩结尾标签：结尾标签之前都是思考
        if closing in lowered and opening not in lowered:
            text = text[lowered.rfind(closing) + len(closing) :]
            break
    return text.strip()


def _json_candidates(text: str) -> list[str]:
    candidates: list[str] = []
    if text.startswith("```"):
        inner = re.sub(r"^```(?:json|JSON)?\s*", "", text)
        candidates.append(re.sub(r"\s*```$", "", inner).strip())
    candidates.extend(match.strip() for match in _FENCED_JSON.findall(text))
    candidates.append(text)
    return list(dict.fromkeys(candidate for candidate in candidates if candidate))


def _first_object(text: str) -> dict | None:
    """Decode the first complete JSON object in text, ignoring prose around it."""
    decoder = json.JSONDecoder()
    position = text.find("{")
    tries = 0
    while position != -1 and tries < 32:
        try:
            value, _end = decoder.raw_decode(text, position)
        except json.JSONDecodeError:
            value = None
        if isinstance(value, dict):
            return value
        position = text.find("{", position + 1)
        tries += 1
    return None


def extract_json(text: str) -> dict:
    """从模型输出稳健抽取 JSON。

    兼容 ```json 代码块（含夹在说明文字中间的）、前后多余文本、开头混入的思考块、
    对象后面又跟一段带花括号的说明，以及末尾多余逗号。都解析不出来时抛
    ``json.JSONDecodeError``，调用方据此把错误回灌给模型重试。
    """
    text = _strip_reasoning(text or "")
    if not text:
        raise json.JSONDecodeError("模型返回了空回复，没有 JSON 内容", "", 0)
    first_error: json.JSONDecodeError | None = None
    for candidate in _json_candidates(text):
        if candidate.startswith("["):
            try:
                json.loads(_repair_backslashes(candidate))
            except json.JSONDecodeError:
                pass
            else:
                continue  # 整段是合法数组：不拿第一个元素冒充结果
        start, end = candidate.find("{"), candidate.rfind("}")
        sliced = candidate[start : end + 1] if start != -1 and end > start else candidate
        repaired = _repair_backslashes(sliced)
        try:
            value = json.loads(repaired)
        except json.JSONDecodeError as exc:
            first_error = first_error or exc
        else:
            if isinstance(value, dict):
                return value
            continue
        found = _first_object(repaired)
        if found is None:
            uncomma = _TRAILING_COMMA.sub(r"\1", repaired)
            if uncomma != repaired:
                try:
                    loaded = json.loads(uncomma)
                except json.JSONDecodeError:
                    loaded = None
                found = loaded if isinstance(loaded, dict) else _first_object(uncomma)
        if found is not None:
            return found
    if first_error is not None:
        raise first_error
    raise json.JSONDecodeError("模型输出中没有 JSON 对象", text[:200], 0)


class InputCapacityError(ValueError):
    """An explicitly configured model context cannot fit the request."""


class LLM:
    def __init__(self, settings: Settings, tracer: Tracer) -> None:
        self.settings = settings
        self.tracer = tracer
        self.model = settings.llm_model
        self._transport_capabilities = {"prefix_messages": True, "stream_usage": True}
        self._context_usage_calibration: dict[str, float] = {}
        if self.tracer.budget is None:
            self.tracer.budget = TokenBudget()
        self.client = AsyncOpenAI(
            api_key=settings.llm_api_key,
            base_url=settings.llm_base_url,
            timeout=settings.request_timeout,
            max_retries=0,
            http_client=provider_http_client(
                allow_private=settings.allow_private_provider_urls,
                timeout=settings.request_timeout,
            ),
            # 覆盖 SDK 默认 UA：上游网关（Cloudflare 等）可能拦 "OpenAI/Python ..."
            default_headers={"User-Agent": settings.llm_user_agent},
        )

    @property
    def base_url(self) -> str:
        return str(self.settings.llm_base_url or "")

    @classmethod
    def from_params(
        cls,
        tracer: Tracer,
        *,
        api_key: str,
        base_url: str | None,
        model: str,
        timeout: float,
        user_agent: str,
        temperature: float = 0.3,
        parameter_mode: str = "temperature",
        reasoning_effort: str = "medium",
        context_window_tokens: int | None = None,
        max_output_tokens: int | None = None,
        allow_private_provider_urls: bool = False,
        base_settings: Settings | None = None,
    ) -> LLM:
        """按模型档案的显式参数构造（角色绑不同模型档案时用）。

        保留本次运行的输入容量等设置，只覆盖档案声明的模型参数。
        每个角色可有独立 base_url/key/model/temperature，不重新读取环境覆盖运行配置。
        """
        from dataclasses import replace

        s = replace(
            base_settings if base_settings is not None else Settings(),
            llm_api_key=api_key,
            llm_base_url=base_url or None,
            llm_model=model,
            llm_user_agent=user_agent,
            request_timeout=timeout,
            llm_max_output_tokens=max_output_tokens or 0,
            allow_private_provider_urls=allow_private_provider_urls,
        )
        inst = cls(s, tracer)
        inst.default_temperature = temperature
        inst.parameter_mode = parameter_mode
        inst.reasoning_effort = reasoning_effort
        inst.context_window_tokens = context_window_tokens
        return inst

    # ``None`` keeps each agent operation's built-in sampling hint. Catalog
    # profiles set an explicit value which must override those hints.
    default_temperature: float | None = None
    parameter_mode: str = "temperature"
    reasoning_effort: str = "medium"
    context_window_tokens: int | None = None
    _call_role: str | None = None

    def for_role(self, role: str) -> LLM:
        """Bind attribution without mutating a model shared by concurrent roles."""
        bound = copy.copy(self)
        bound._call_role = role
        return bound

    @property
    def _prefix_messages_supported(self) -> bool:
        return self._transport_capabilities["prefix_messages"]

    @_prefix_messages_supported.setter
    def _prefix_messages_supported(self, supported: bool) -> None:
        self._transport_capabilities["prefix_messages"] = supported

    @property
    def input_capacity_chars(self) -> int:
        return ContextBudget.for_limits(
            self.context_window_tokens,
            self.settings.llm_max_output_tokens,
            self.settings.llm_max_input_chars,
        ).input_capacity_chars

    @property
    def enforced_input_capacity_chars(self) -> int | None:
        # An unspecified model context follows the provider. The fallback
        # character target guides batching; it is not a known model limit.
        return self.input_capacity_chars if self.context_window_tokens is not None else None

    def _generation_options(
        self, temperature: float, *, reasoning_effort: str | None = None
    ) -> dict[str, Any]:
        if self.parameter_mode == "reasoning":
            return {"reasoning_effort": reasoning_effort or self.reasoning_effort}
        configured = self.default_temperature
        return {"temperature": temperature if configured is None else configured}

    async def aclose(self) -> None:
        """关闭底层 httpx 连接池（AsyncOpenAI 不关闭只能靠 GC 兜底，会泄漏 FD）。"""
        await self.client.close()

    async def complete(self, system: str, user: str, *, temperature: float = 0.3) -> str:
        return await self._complete_transport(system, user, temperature, attempts=3)

    async def complete_no_replay(self, system: str, user: str, *, temperature: float = 0.0) -> str:
        """Submit once, even if billing after a transport interruption is unknowable."""
        return await self._complete_transport(system, user, temperature, attempts=1)

    async def _complete_transport(
        self, system: str, user: str, temperature: float, *, attempts: int
    ) -> str:
        with model_operation(
            "complete",
            role=self._call_role,
            reasoning_effort=self.reasoning_effort if self.parameter_mode == "reasoning" else None,
            reasoning_source="profile",
        ) as operation:
            for attempt in range(attempts):
                try:
                    return await self._complete_once(system, user, temperature)
                except Exception as exc:
                    if not _retryable(exc) or attempt == attempts - 1:
                        raise
                    operation.retry_reason = "transport_retry"
                    await asyncio.sleep(min(2**attempt, 8))
        raise AssertionError("unreachable")

    def _check_capacity(self, system: str, user: str) -> ContextBudget:
        """Reject a request that cannot fit the configured context before queueing."""
        budget = ContextBudget.from_model(self, self.settings.llm_max_input_chars)
        if budget.enforced and not budget.fits(system, user):
            estimated = budget.estimated_prompt(system, user)
            raise InputCapacityError(
                f"模型输入超过已配置的上下文容量（保守估算 {estimated} tokens，"
                f"可用输入 {budget.input_tokens} tokens；非渠道精确分词）"
            )
        return budget

    def _reserve(self, system: str, user: str) -> TokenReservation:
        budget = self._check_capacity(system, user)
        estimated = budget.estimated_prompt(system, user)
        assert self.tracer.budget is not None
        self.tracer.budget.update(self.tracer.total_tokens)
        # UTF-8 bytes plus framing are a conservative admission estimate, not a billing claim.
        return self.tracer.budget.reserve(
            # A reservation estimate is NOT sent as an output cap when the
            # profile uses the provider default. Exact usage replaces estimates.
            estimated,
            budget.output_tokens,
        )

    def _output_options(self, reservation: TokenReservation) -> dict[str, Any]:
        if not self.settings.llm_max_output_tokens:
            return {}
        key = "max_completion_tokens" if self.parameter_mode == "reasoning" else "max_tokens"
        return {key: reservation.output_tokens}

    @asynccontextmanager
    async def _provider_slot(self, operation: ModelOperation) -> AsyncIterator[None]:
        queued_at = time.monotonic()
        queue = {
            "id": uuid4().hex,
            "operation_id": operation.id,
            "role": operation.role,
            "schema": operation.schema,
            "model": self.model,
            "workload": "interactive" if current_interactive.get() else "research",
        }
        acquired = False
        self.tracer.emit(
            "LLM",
            "info",
            "等待模型执行名额",
            data={
                "model_queue": {**queue, "status": "waiting"},
            },
        )
        try:
            async with provider_request(
                self.settings.llm_base_url or "https://api.openai.com",
                self.settings.llm_api_key,
            ):
                acquired = True
                operation.provider_wait_ms = max(0, round((time.monotonic() - queued_at) * 1000))
                self.tracer.emit(
                    "LLM",
                    "info",
                    "已取得模型执行名额",
                    data={
                        "model_queue": {
                            **queue,
                            "status": "acquired",
                            "wait_ms": operation.provider_wait_ms,
                        },
                    },
                )
                yield
        except BaseException as exc:
            if not acquired:
                status = "cancelled" if isinstance(exc, asyncio.CancelledError) else "failed"
                self.tracer.emit(
                    "LLM",
                    "info",
                    "模型排队已结束",
                    data={
                        "model_queue": {**queue, "status": status},
                    },
                )
            raise

    async def _complete_once(
        self, system: str, user: str, temperature: float, *, reasoning_effort: str | None = None
    ) -> str:
        # Structured consumers still receive one validated value, while the
        # provider transport streams and usage updates throughout generation.
        parts: list[str] = []
        options: VerificationGenerationOptions = (
            {"reasoning_effort": reasoning_effort} if reasoning_effort is not None else {}
        )
        operation = current_operation()
        # 容量不够的请求注定失败：在排队占用供应商名额之前就拒绝。
        self._check_capacity(system, user)
        async with (
            self._provider_slot(operation),
            aclosing(self._stream_once(system, user, temperature=temperature, **options)) as stream,
        ):
            async for delta in stream:
                parts.append(delta)
        return "".join(parts)

    async def parse(
        self,
        system: str,
        user: str,
        schema: type[T],
        *,
        temperature: float = 0.2,
        retries: int = 2,
        reasoning_effort: str | None = None,
    ) -> T:
        """要求模型只输出符合 schema 的 JSON，再用 Pydantic 校验；失败自动重试。

        retries 是「额外重试次数」（总尝试 = retries + 1）。瞬时网络/限流异常与
        解析失败共用同一重试预算：前者指数退避后重发，后者把错误回灌给模型再试。
        """
        sys = structured_system_prompt(system, schema)
        err: Exception | None = None
        attempts = max(1, retries + 1)
        from .generation_policy import generation_options, schema_task

        task = schema_task(schema.__name__)
        options: VerificationGenerationOptions = {}
        source = "profile"
        if reasoning_effort is not None:
            options = {"reasoning_effort": reasoning_effort}
            source = "explicit"
        elif task is not None:
            options = generation_options(self, task)
            if options:
                source = "operation_policy"
        with model_operation(
            "structured",
            role=self._call_role,
            schema=schema.__name__,
            generation_task=task,
            reasoning_effort=(
                options.get("reasoning_effort", self.reasoning_effort)
                if self.parameter_mode == "reasoning"
                else None
            ),
            reasoning_source=source,
        ) as operation:
            attempt = 0
            while attempt < attempts:
                try:
                    raw = await self._complete_once(sys, user, temperature, **options)
                except ModelOutputTruncated:
                    current = options.get("reasoning_effort", self.reasoning_effort)
                    lower = (
                        lower_reasoning_effort(current)
                        if self.parameter_mode == "reasoning"
                        else None
                    )
                    if lower is None:
                        raise
                    # 降档重试不占用网络与格式重试的次数
                    options = {**options, "reasoning_effort": lower}
                    operation.reasoning_effort = lower
                    operation.retry_reason = "truncation_lower_effort"
                    self.tracer.emit(
                        "LLM",
                        "info",
                        f"模型输出被截断，降低思考强度（{current} → {lower}）后重试",
                        data={"truncation_retry": {"from": current, "to": lower}},
                    )
                    continue
                except Exception as exc:
                    if _retryable(exc) and attempt < attempts - 1:
                        operation.retry_reason = "transport_retry"
                        await asyncio.sleep(min(2**attempt, 8))
                        attempt += 1
                        continue
                    raise  # 重试预算耗尽：原样抛出网络层异常，便于上层区分
                try:
                    return schema.model_validate(extract_json(raw))
                except (json.JSONDecodeError, ValidationError) as e:
                    # Only model-output failures are repairable. A RuntimeError,
                    # TypeError, or other exception from schema implementation
                    # is a code defect and must not trigger another paid call.
                    err = e
                    operation.retry_reason = "schema_retry"
                    user = user + f"\n\n（上次输出无法解析：{e}；请只输出合法 JSON）"
                    attempt += 1
        raise ValueError(f"结构化输出解析失败：{err}")

    async def parse_verification(
        self,
        system: str,
        user: str,
        schema: type[T],
        *,
        temperature: float = 0.0,
        reasoning_effort: str | None = None,
        cache_if: Callable[[T], bool] | None = None,
        cache_context: Any = None,
    ) -> T:
        """Reuse an identical check, including across role-bound client copies.

        Explicit opt-in: ordinary generation, extraction and repair calls never
        use this cache. Role clients share only their current run's Tracer.
        """
        from .generation_policy import generation_options, schema_task

        task = schema_task(schema.__name__)
        options = (
            {"reasoning_effort": reasoning_effort} if reasoning_effort is not None
            else generation_options(self, task) if task is not None else {}
        )
        key = hashlib.sha256(json.dumps(
            {
                "scope": [self.tracer.run_id, self.tracer.request_id, self.tracer.cache_scope],
                "evidence_context": cache_context,
                "endpoint": str(getattr(self.client, "base_url", self.settings.llm_base_url)),
                "model": self.model,
                "credential": hashlib.sha256(self.settings.llm_api_key.encode()).hexdigest(),
                "role": self._call_role, "schema": schema.model_json_schema(),
                "system": system, "user": str(user),
                "prefix": getattr(user, "prefix", None),
                "generation": self._generation_options(temperature, **options),
                "output_limit": self.settings.llm_max_output_tokens,
                "context_window": self.context_window_tokens,
            }, ensure_ascii=False, sort_keys=True,
        ).encode()).hexdigest()

        metadata: dict[str, Any] = {}

        async def compute() -> T:
            with capture_model_calls() as calls:
                result = await self.parse(
                    system, user, schema, temperature=temperature, **options
                )
            if calls and calls[-1]["status"] == "succeeded":
                origin = calls[-1]
                metadata.update({
                    "source_call_id": origin["call_id"],
                    "source_operation_id": origin["operation_id"],
                    "source_attempt": origin["attempt"],
                    "source_attempt_call_ids": [call["call_id"] for call in calls],
                    **{key: origin[key] for key in (
                        "input_fingerprint", "input_chars", "input_message_count",
                        "input_metric_scope", "request_fingerprint", "request_metric_scope",
                    ) if key in origin},
                })
            return result

        def on_hit(origin: dict[str, Any]) -> None:
            requested = input_metrics(prompt_messages(
                structured_system_prompt(system, schema), user,
                split=self._prefix_messages_supported,
            ))
            self.tracer.emit("LLM", "info", "复用本轮相同证据的核验结果", data={
                "verification_reuse": {
                    "role": self._call_role, "schema": schema.__name__,
                    **origin,
                    **{f"requested_{key}": value for key, value in requested.items()},
                },
            })

        return await self.tracer.verification_cache.get_or_compute(
            key, compute, on_hit, cache_if, metadata=metadata,
        )

    async def stream(
        self,
        system: str,
        user: str,
        *,
        temperature: float = 0.4,
        reasoning_effort: str | None = None,
    ) -> AsyncIterator[str]:
        # 建连阶段的瞬时故障（限流、网关超时）重试最多 3 次；一旦已经产出过增量就
        # 不再重试——重发会把半截正文重复拼进交付物，这时把异常交给调用方处理。
        # Do not hold a ContextVar token across yields to a caller. Multiple
        # streams may be consumed or closed in a different order in one task.
        operation = ModelOperation(
            kind="stream",
            role=self._call_role,
            reasoning_effort=(reasoning_effort or self.reasoning_effort)
            if self.parameter_mode == "reasoning"
            else None,
            reasoning_source="explicit" if reasoning_effort else "profile",
        )
        self._check_capacity(system, user)
        for attempt in range(3):
            emitted = False
            try:
                async with (
                    self._provider_slot(operation),
                    aclosing(
                        self._stream_once(
                            system,
                            user,
                            temperature=temperature,
                            **({"reasoning_effort": reasoning_effort} if reasoning_effort else {}),
                            operation=operation,
                        )
                    ) as stream,
                ):
                    async for delta in stream:
                        emitted = True
                        yield delta
                return
            except Exception as exc:
                if emitted or not _retryable(exc) or attempt == 2:
                    raise
                operation.retry_reason = "transport_retry"
                await asyncio.sleep(min(2**attempt, 8))

    async def _stream_once(
        self,
        system: str,
        user: str,
        *,
        temperature: float = 0.4,
        reasoning_effort: str | None = None,
        operation: ModelOperation | None = None,
    ) -> AsyncGenerator[str, None]:
        """流式补全：逐块产出文本增量。

        使用 OpenAI 兼容的标准 stream=True，不依赖任何 provider 私有扩展，
        DeepSeek / Qwen / GLM / Moonshot 等端点均可用。生成过程中按字符增量估算
        token 供 UI 实时展示；若端点最终返回 usage，则自动用精确值校准。
        """
        reservation = self._reserve(system, user)
        operation = operation or current_operation()
        assert self.tracer.budget is not None
        affinity = self._cache_affinity()
        request = {
            "model": self.model,
            "messages": prompt_messages(system, user, split=self._prefix_messages_supported),
            **self._generation_options(temperature, reasoning_effort=reasoning_effort),
            **self._output_options(reservation),
            "stream": True,
            # Fireworks routes matching prefixes most effectively to one
            # replica. The standard user field also survives many gateways.
            "user": affinity,
            "extra_headers": {"x-session-affinity": affinity},
        }
        resp = None
        usage_report: dict[str, int | None] | None = None
        call: ModelCall | None = None
        call_id = uuid4().hex
        reasoning_parts: list[str] = []
        last_reasoning_emit = 0.0
        finish_reason: str | None = None

        def flush_reasoning() -> None:
            nonlocal last_reasoning_emit
            if reasoning_parts:
                self.tracer.emit(
                    "LLM",
                    "info",
                    "模型返回的思考内容",
                    data={
                        "reasoning_delta": "".join(reasoning_parts),
                        "call_id": call_id,
                        "model": self.model,
                    },
                )
                reasoning_parts.clear()
                last_reasoning_emit = time.monotonic()

        estimated_added = 0
        output_started = False
        inline_reasoning = _InlineReasoning()
        try:
            include_usage = self._transport_capabilities["stream_usage"]
            protocol_retry: str | None = None
            while True:
                try:
                    stream_options: dict[str, Any] = (
                        {"stream_options": {"include_usage": True}} if include_usage else {}
                    )
                    call_budget = getattr(self.tracer, "call_budget", None)
                    if call_budget is not None:
                        await call_budget.reserve_async()
                    if protocol_retry is not None:
                        # The outer provider slot counted the first HTTP attempt
                        # while retaining its concurrency lease for the stream.
                        # Compatibility fallbacks are additional HTTP requests
                        # and need their own RPM admission without another slot.
                        await record_provider_retry_attempt(
                            self.settings.llm_base_url or "https://api.openai.com",
                            self.settings.llm_api_key,
                        )
                    call = ModelCall(
                        self.tracer,
                        self.model,
                        operation=operation,
                        retry_reason=protocol_retry,
                        request={**request, **stream_options},
                    )
                    call_id = call.id
                    resp = await self.client.chat.completions.create(
                        **{**request, **stream_options},
                    )
                    break
                except APIStatusError as exc:
                    if call is not None:
                        call.finish(error=exc)
                    message = str(exc).lower()
                    if exc.status_code not in {400, 422}:
                        raise
                    if include_usage and "stream_options" in message:
                        include_usage = False
                        self._transport_capabilities["stream_usage"] = False
                        protocol_retry = "stream_options_unsupported"
                    elif (
                        len(request["messages"]) > 2
                        and "user" in message
                        and any(
                            word in message for word in ("alternat", "consecutive", "multiple user")
                        )
                    ):
                        # Some chat templates require alternating roles. Fall
                        # back only on an explicit pre-generation schema error.
                        self._prefix_messages_supported = False
                        request["messages"] = prompt_messages(system, user, split=False)
                        protocol_retry = "message_roles_unsupported"
                    else:
                        raise
            usage_report = _header_usage(resp)
            input_estimate = reservation.input_tokens
            self.tracer.add_tokens(input_estimate, estimated=True)
            estimated_added = input_estimate
            accounted_output = exact_usage = 0
            output_estimator = TokenEstimator()
            async for chunk in resp:
                exact_usage = _tokens(chunk) or exact_usage
                reported = _usage_details(chunk)
                if reported is not None:
                    usage_report = {
                        **(usage_report or {}),
                        **{key: value for key, value in reported.items() if value is not None},
                    }
                if not chunk.choices:
                    continue
                finish_reason = getattr(chunk.choices[0], "finish_reason", None) or finish_reason
                fragment = chunk.choices[0].delta
                delta = getattr(fragment, "content", None)
                # Only explicit, displayable provider fields; never infer
                # reasoning from answer text or decode opaque reasoning data.
                reasoning = getattr(fragment, "reasoning_summary", None) or getattr(
                    fragment, "reasoning_content", None
                )
                reasoning = reasoning if isinstance(reasoning, str) else ""
                raw_delta = delta
                if delta:
                    delta, inline = inline_reasoning.feed(delta)
                    reasoning += inline
                if reasoning:
                    reasoning_parts.append(reasoning)
                    if time.monotonic() - last_reasoning_emit >= 0.15:
                        flush_reasoning()
                if raw_delta or reasoning:
                    output_started = True
                    output_estimator.feed(reasoning)
                    output_estimate = output_estimator.feed(delta or "")
                    increment = output_estimate - accounted_output
                    if increment > 0:
                        self.tracer.add_tokens(increment, estimated=True)
                        estimated_added += increment
                        accounted_output = output_estimate
                    if delta:
                        yield delta
            tail, tail_reasoning = inline_reasoning.finish()
            if tail_reasoning:
                reasoning_parts.append(tail_reasoning)
            if tail:
                yield tail
            if exact_usage > 0:
                self.tracer.reconcile_tokens(estimated_added, exact_usage)
            if usage_report is not None:
                observe_context_usage(self, system, user, usage_report.get("input_tokens"))
                inputs = usage_report.get("input_tokens")
                cached = usage_report.get("cached_input_tokens")
                if inputs is not None and cached is not None and cached > inputs:
                    usage_report["cached_input_tokens"] = None
                self.tracer.emit(
                    "LLM",
                    "info",
                    "模型用量已返回",
                    data={
                        "llm_usage": {
                            "model": self.model,
                            "call_id": call_id,
                            "finish_reason": finish_reason,
                            **(
                                {"reasoning_effort": request["reasoning_effort"]}
                                if "reasoning_effort" in request
                                else {}
                            ),
                            "cache_affinity": affinity,
                            **usage_report,
                        }
                    },
                )
            if finish_reason == "length" or (
                finish_reason is None
                and self.settings.llm_max_output_tokens > 0
                and usage_report is not None
                and (usage_report.get("output_tokens") or 0) >= reservation.output_tokens
            ):
                raise ModelOutputTruncated(self.settings.llm_max_output_tokens)
            if call is not None:
                call.finish(usage=usage_report, finish_reason=finish_reason)
        except BaseException as exc:
            if output_started and isinstance(exc, asyncio.CancelledError):
                # asyncio.timeout converts this cancellation into TimeoutError.
                # Keep the non-replayable marker on its cause without changing
                # explicit user cancellation into a task failure.
                exc.__dict__["retry_safe"] = False
            if call is not None:
                call.finish(error=exc, usage=usage_report, finish_reason=finish_reason)
            if isinstance(exc, (asyncio.CancelledError, GeneratorExit)) or _uncertain_usage(exc):
                self.tracer.add_tokens(max(0, reservation.total - estimated_added), estimated=True)
            if output_started and _retryable(exc):
                raise ModelStreamInterrupted() from exc
            raise
        finally:
            flush_reasoning()
            self.tracer.budget.release(reservation)
            if resp is not None and hasattr(resp, "close"):
                # A cleanup error after a completed response must not initiate
                # another billed generation or replace the successful answer.
                with suppress(Exception):
                    await resp.close()

    def _cache_affinity(self) -> str:
        identity = json.dumps(
            [
                self.settings.llm_base_url,
                self.settings.llm_api_key,
                self.model,
                self.tracer.cache_scope,
            ],
            ensure_ascii=False,
        )
        return "dr-" + hashlib.sha256(identity.encode()).hexdigest()[:48]


def _retryable(error: BaseException) -> bool:
    # ProviderBusyError must escape to the executor's durable resource wait;
    # retrying locally would hold a run slot and ignore the shared cooldown.
    # When a ModelKeyPool still has another ready backup key, surface 429
    # immediately so the pool can switch credentials instead of retrying on key 1.
    from .provider_limits import current_fail_fast_on_limit

    if (
        current_fail_fast_on_limit.get()
        and isinstance(error, APIStatusError)
        and error.status_code == 429
    ):
        return False
    return isinstance(error, (APIConnectionError, TimeoutError)) or (
        isinstance(error, APIStatusError)
        and (error.status_code in {408, 409, 429} or error.status_code >= 500)
    )


def _uncertain_usage(error: BaseException) -> bool:
    return isinstance(error, (APIConnectionError, TimeoutError)) or (
        isinstance(error, APIStatusError) and error.status_code >= 500
    )


def _tokens(resp: object) -> int:
    usage = getattr(resp, "usage", None)
    return int(getattr(usage, "total_tokens", 0) or 0) if usage else 0


def _usage_details(resp: object) -> dict[str, int | None] | None:
    """Keep provider-reported cache usage distinct from missing statistics."""
    usage = getattr(resp, "usage", None)
    if usage is None:
        return None

    def value(obj: object, name: str) -> object:
        return obj.get(name) if isinstance(obj, dict) else getattr(obj, name, None)

    def count(raw: object) -> int | None:
        return raw if type(raw) is int and raw >= 0 else None

    inputs = count(value(usage, "prompt_tokens"))
    outputs = count(value(usage, "completion_tokens"))
    cached = count(value(value(usage, "prompt_tokens_details"), "cached_tokens"))
    if cached is None:
        cached = count(value(usage, "prompt_cache_hit_tokens"))
    if inputs is not None and cached is not None and cached > inputs:
        cached = None
    return {
        "total_tokens": count(value(usage, "total_tokens")),
        "input_tokens": inputs,
        "output_tokens": outputs,
        "cached_input_tokens": cached,
        "reasoning_tokens": count(
            value(value(usage, "completion_tokens_details"), "reasoning_tokens")
        ),
    }


def _header_usage(stream: object) -> dict[str, int | None] | None:
    """Fireworks dedicated deployments can report cache hits in HTTP headers."""
    headers = getattr(getattr(stream, "response", None), "headers", None)
    if headers is None:
        return None

    def count(name: str) -> int | None:
        raw = headers.get(name)
        return int(raw) if isinstance(raw, str) and raw.isascii() and raw.isdigit() else None

    inputs = count("fireworks-prompt-tokens")
    cached = count("fireworks-cached-prompt-tokens")
    if inputs is None and cached is None:
        return None
    if inputs is not None and cached is not None and cached > inputs:
        cached = None
    return {
        "input_tokens": inputs,
        "cached_input_tokens": cached,
        "output_tokens": None,
        "reasoning_tokens": None,
    }


