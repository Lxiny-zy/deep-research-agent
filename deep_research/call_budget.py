"""A ceiling for model HTTP attempts shared across all roles in one scope."""

from dataclasses import dataclass

from .token_budget import TokenBudgetExceeded


class ModelCallLimitExceeded(TokenBudgetExceeded):
    """No more model requests may start in this task or QA turn."""


@dataclass
class ModelCallBudget:
    limit: int = 0
    used: int = 0
    rejected: bool = False

    def __post_init__(self) -> None:
        if self.limit < 0:
            raise ValueError("Model call limit cannot be negative")

    def reserve(self) -> None:
        # No await between checking and reserving: parallel async roles share
        # one counter and failed HTTP attempts still consume a slot.
        if self.limit and self.used >= self.limit:
            self.rejected = True
            raise ModelCallLimitExceeded(
                f"本轮已达到模型调用上限（{self.limit} 次），已停止新增模型请求。"
            )
        self.used += 1

    async def reserve_async(self) -> None:
        self.reserve()
