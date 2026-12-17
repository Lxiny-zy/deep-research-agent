import {
  ApiError,
  clearApiKey,
  createRun,
  downloadRunDocument,
  getRunDocument,
  getApiKey,
  isApiKeyRemembered,
  resumeRun,
  setApiKey,
  setViewerRole,
  streamRun,
  testModelConfig,
  uploadAttachment,
  reviseRunContent,
  askQuestion,
  getDeliverables,
  fetchReaderPdf,
  translateReaderPage,
} from './client'

describe('answer revision request identity', () => {
  afterEach(() => vi.restoreAllMocks())

  it('uses the revision stream endpoint with only the durable request id', async () => {
    const answer = {
      id: 'm2',
      request_id: 'revision-one',
      status: 'done',
      answer: '已修订',
      citations: [],
      evidence: [],
      thoughts: [],
    }
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(`event: complete\ndata: ${JSON.stringify(answer)}\n\n`, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    )
    expect(
      await askQuestion('cid', '原问题', undefined, {
        sources: [],
        requestId: 'revision-one',
        revisionMessageId: 'm1',
      }),
    ).toEqual(answer)
    expect(fetcher.mock.calls[0][0]).toBe('/api/qa/conversations/cid/messages/m1/revise/stream')
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({
      request_id: 'revision-one',
    })
  })
})

describe('delivery generation retry identity', () => {
  afterEach(() => vi.restoreAllMocks())

  it('keeps a pinned historical registry read-only', async () => {
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'))
    const version = 'b'.repeat(64)
    await getDeliverables('r1', undefined, undefined, version, true)
    const query = new URL(String(request.mock.calls[0][0]), 'https://test.invalid').searchParams
    expect(query.get('version')).toBe(version)
    expect(query.get('published_only')).toBe('true')
    expect(new Headers(request.mock.calls[0][1]?.headers).has('X-Render-Retry')).toBe(false)
  })

  it.each(['pdf_unavailable', undefined])('preserves the PDF 404 code %s', async (code) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ detail: code ? { code } : 'run not found' }), { status: 404 }),
    )
    const error = await fetchReaderPdf('frozen-run', 'att-unavailable').catch((cause) => cause)
    expect(error).toMatchObject({ status: 404, message: '原版 PDF 暂不可用' })
    expect(error.code).toBe(code)
  })

  it('keeps ordinary reads passive and sends a token for an explicit retry', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}'))
    await getDeliverables('run-1')
    await getDeliverables('run-1', undefined, 'manual-retry-one')
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).has('X-Render-Retry')).toBe(false)
    expect(new Headers(fetcher.mock.calls[1][1]?.headers).get('X-Render-Retry')).toBe(
      'manual-retry-one',
    )
  })
})

describe('binary document upload', () => {
  afterEach(() => vi.restoreAllMocks())

  it('sends the original File bytes without a Base64 JSON wrapper', async () => {
    const response = { attachment: { id: 'paper' }, summary: {} }
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify(response), { status: 201 }))
    const file = new File(['%PDF-original'], '论文 & notes.pdf', { type: 'application/pdf' })
    expect(await uploadAttachment(file)).toEqual(response)
    const [url, init] = fetcher.mock.calls[0]
    expect(String(url)).toBe(`/api/attachments/file?filename=${encodeURIComponent(file.name)}`)
    expect(init?.body).toBe(file)
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/pdf')
  })
})

describe('content revision request identity', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    clearApiKey()
  })

  it('reuses the saved identity after a tab reload and clears it on logout', async () => {
    const version = 'a'.repeat(64)
    sessionStorage.setItem(
      'dr_pending_run_revision:parent',
      JSON.stringify({ version, id: 'saved-revision-intent' }),
    )
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(
        async () => new Response(JSON.stringify({ run_id: 'child' }), { status: 202 }),
      )
    await reviseRunContent('parent', version)
    await reviseRunContent('parent', version)
    const bodies = fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
    expect(bodies[0]).toEqual({ source_version: version, request_id: 'saved-revision-intent' })
    expect(bodies[1]).toEqual(bodies[0])
    clearApiKey()
    expect(sessionStorage.getItem('dr_pending_run_revision:parent')).toBeNull()
  })
})

describe('API key persistence', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    clearApiKey()
  })

  it('remembers a verified key after the tab session is discarded', () => {
    setApiKey('  remembered-key  ', true)
    sessionStorage.clear()
    expect(getApiKey()).toBe('remembered-key')
    expect(isApiKeyRemembered()).toBe(true)
  })

  it('removes a remembered key when switching to a session-only login', () => {
    setApiKey('old-key', true)
    setApiKey('temporary-key', false)
    expect(isApiKeyRemembered()).toBe(false)
    expect(getApiKey()).toBe('temporary-key')
    sessionStorage.clear()
    expect(getApiKey()).toBeNull()
  })

  it('continues to read existing tab-scoped credentials', () => {
    sessionStorage.setItem('dr_api_key', 'legacy-key')
    expect(getApiKey()).toBe('legacy-key')
    expect(isApiKeyRemembered()).toBe(false)
  })

  it('clears both storage locations on logout or rejection', () => {
    localStorage.setItem('dr_api_key', 'persistent-key')
    sessionStorage.setItem('dr_api_key', 'tab-key')
    clearApiKey()
    expect(getApiKey()).toBeNull()
    expect(localStorage.getItem('dr_api_key')).toBeNull()
    expect(sessionStorage.getItem('dr_api_key')).toBeNull()
  })

  it('uses the session when persistent storage is blocked', () => {
    const setItem = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      name,
      value,
    ) {
      if (this === localStorage) throw new DOMException('Blocked', 'SecurityError')
      setItem.call(this, name, value)
    })
    expect(setApiKey('fallback-key', true)).toBe('session')
    expect(getApiKey()).toBe('fallback-key')
  })

  it('supports a current-page login when all browser storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Blocked')
    })
    expect(setApiKey('memory-key')).toBe('memory')
    expect(getApiKey()).toBe('memory-key')
    clearApiKey()
    expect(getApiKey()).toBeNull()
  })

  it('reads remembered credentials even when session storage is unavailable', () => {
    setApiKey('saved-key', true)
    const getItem = Storage.prototype.getItem
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, name) {
      if (this === sessionStorage) throw new Error('Blocked')
      return getItem.call(this, name)
    })
    expect(getApiKey()).toBe('saved-key')
  })

  it('does not invalidate a new login when an old request returns 401 late', async () => {
    let finish!: (response: Response) => void
    vi.spyOn(globalThis, 'fetch').mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const dispatch = vi.spyOn(window, 'dispatchEvent')
    setApiKey('old-key')
    const pending = createRun({ query: 'research question' })
    setApiKey('new-key')
    dispatch.mockClear()
    finish(new Response(null, { status: 401 }))
    await expect(pending).rejects.toThrow()
    expect(dispatch).not.toHaveBeenCalled()
    expect(getApiKey()).toBe('new-key')
  })
})

describe('request error formatting', () => {
  afterEach(() => {
    setViewerRole(null)
    vi.restoreAllMocks()
  })

  it('renders an object-shaped business detail instead of the bare status text', async () => {
    // needs_clarification 兜底 422 的 detail 是对象。不解析它的话，
    // 用户在错误框里只看到「Unprocessable Entity」，完全不知道该怎么办。
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          detail: {
            code: 'needs_clarification',
            message: '请求信息不足，请把问题说得更具体一些',
            question: '想研究什么方向？',
            options: [],
          },
        }),
        { status: 422, statusText: 'Unprocessable Entity' },
      ),
    )

    await expect(createRun({ query: '帮我看看' })).rejects.toThrow(
      '请求信息不足，请把问题说得更具体一些：想研究什么方向？',
    )
  })

  it('keeps FastAPI validation array formatting', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ detail: [{ loc: ['body', 'query'], msg: '不能为空' }] }), {
        status: 422,
        statusText: 'Unprocessable Entity',
      }),
    )

    await expect(createRun({ query: '' })).rejects.toThrow('query: 不能为空')
  })

  it('prefers the top-level Chinese message of a validation error over field names', async () => {
    const message = '研究问题只有标点或符号，请写出要研究的对象或问题'
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          detail: [{ loc: ['body', 'query'], msg: message, type: 'value_error' }],
          message,
          code: 'validation_error',
          retryable: false,
          request_id: 'req-1',
        }),
        { status: 422, statusText: 'Unprocessable Entity' },
      ),
    )

    const error = await createRun({ query: '？？？' }).catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe(message)
    expect((error as Error).message).not.toContain('query')
  })

  it('formats validation errors the same way when a QA request is rejected', async () => {
    const message = '问题不能为空，请写出要问的内容'
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          detail: [{ loc: ['body', 'question'], msg: message }],
          message,
          code: 'validation_error',
        }),
        { status: 422, statusText: 'Unprocessable Entity' },
      ),
    )

    await expect(askQuestion('conv-1', ' ')).rejects.toThrow(message)
  })

  it('converts bare Failed to fetch, 401, 429 Retry-After, 502/503/504 and probe errors into actionable Chinese', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(createRun({ query: 'network down' })).rejects.toThrow('无法连接后端服务')

    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Load failed'))
    await expect(testModelConfig({ model: 'gpt-4o' })).rejects.toThrow('连通性探测')

    const expectApiError = (promise: Promise<unknown>): Promise<ApiError> =>
      promise.then(
        () => {
          throw new Error('expected ApiError rejection')
        },
        (cause: unknown) => {
          if (!(cause instanceof ApiError)) throw cause
          return cause
        },
      )

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(null, { status: 401, statusText: 'Unauthorized' }),
    )
    const err401 = await expectApiError(resumeRun('run-1'))
    expect(err401).toBeInstanceOf(ApiError)
    expect(err401.status).toBe(401)
    expect(err401.message).toContain('HTTP 401')
    expect(err401.message).toContain('重新输入访问密钥')

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ code: 'provider_busy', message: '模型请求过于频繁，请稍后再试。' }),
        { status: 429, headers: { 'Retry-After': '14' } },
      ),
    )
    const err429 = await expectApiError(resumeRun('run-1'))
    expect(err429).toBeInstanceOf(ApiError)
    expect(err429.status).toBe(429)
    expect(err429.code).toBe('provider_busy')
    expect(err429.retryAfterSeconds).toBe(14)
    expect(err429.message).toContain('14 秒')

    for (const status of [502, 503, 504]) {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(null, { status, statusText: 'Gateway Error' }),
      )
      const gwErr = await expectApiError(resumeRun('run-1'))
      expect(gwErr.status).toBe(status)
      expect(gwErr.message).toContain(`HTTP ${status}`)
    }

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, latency_ms: 12, detail: 'Connection refused' }), {
        status: 200,
      }),
    )
    const probe = await testModelConfig({ model: 'gpt-4o' })
    expect(probe.ok).toBe(false)
    expect(probe.detail).toContain('检查接口地址')
  })

  it('extracts retryAfterSeconds and code from QA SSE error events and streamRun detail payloads', async () => {
    const ssePayload = {
      status: 429,
      retry_after: 37,
      detail: {
        code: 'provider_busy',
        message: '供应商凭据正在限流或冷却，请在 37 秒后重试',
        retry_after: 37,
      },
    }
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(`event: error\ndata: ${JSON.stringify(ssePayload)}\n\n`, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    )
    const sseErr = await askQuestion('conv-1', '问题').catch((e: unknown) => e)
    expect(sseErr).toBeInstanceOf(ApiError)
    expect((sseErr as ApiError).status).toBe(429)
    expect((sseErr as ApiError).retryAfterSeconds).toBe(37)
    expect((sseErr as ApiError).code).toBe('provider_busy')
    expect((sseErr as ApiError).qaTerminal).toBe(true)

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: { code: 'x', retry_after: 5 } }), {
        status: 429,
      }),
    )
    const streamErr = await streamRun('run-1', () => {}).catch((e: unknown) => e)
    expect(streamErr).toBeInstanceOf(ApiError)
    expect((streamErr as ApiError).retryAfterSeconds).toBe(5)
    expect((streamErr as ApiError).code).toBe('x')
  })

  it('omits admin-only model settings guidance for non-admin roles', async () => {
    setViewerRole('researcher')
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(null, { status: 429, statusText: 'Too Many Requests' }),
    )
    const err429 = await resumeRun('run-1').catch((e: unknown) => e)
    expect(err429).toBeInstanceOf(ApiError)
    expect((err429 as ApiError).message).not.toContain('角色与模型')
    expect((err429 as ApiError).message).toContain('联系管理员')

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(null, { status: 502, statusText: 'Bad Gateway' }),
    )
    const err502 = await resumeRun('run-1').catch((e: unknown) => e)
    expect(err502).toBeInstanceOf(ApiError)
    expect((err502 as ApiError).message).not.toContain('角色与模型')
    expect((err502 as ApiError).message).toContain('联系管理员')
  })

  it('replaces non-JSON HTTP 500 plain-text statusText with a Chinese message', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Internal Server Error', {
        status: 500,
        statusText: 'Internal Server Error',
      }),
    )
    const err = await resumeRun('run-1').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).status).toBe(500)
    expect((err as ApiError).message).not.toContain('Internal Server Error')
    expect((err as ApiError).message).toContain('服务端内部错误')
  })

  it('dispatches dr:credentials-changed when setApiKey stores a key', () => {
    const onChanged = vi.fn()
    window.addEventListener('dr:credentials-changed', onChanged)
    try {
      setApiKey('fresh-key', false)
      expect(onChanged).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener('dr:credentials-changed', onChanged)
      clearApiKey()
    }
  })
})

describe('streamRun', () => {
  afterEach(() => {
    clearApiKey()
    vi.restoreAllMocks()
  })

  it('sends the API key in a header and parses chunked SSE without exposing it in the URL', async () => {
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'start' })}\n`))
        controller.enqueue(encoder.encode(`\ndata: ${JSON.stringify({ type: 'done' })}\n\n`))
        controller.close()
      },
    })
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(body, { status: 200 }))
    const messages: string[] = []
    setApiKey('secret/@:key')

    await streamRun('run/id', (data) => messages.push(data))

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/runs/run%2Fid/stream',
      expect.objectContaining({
        headers: {
          Accept: 'text/event-stream',
          Authorization: 'Bearer secret/@:key',
        },
      }),
    )
    expect(fetchMock.mock.calls[0][0]).not.toContain('secret')
    expect(messages.map((message) => JSON.parse(message))).toEqual([
      { type: 'start' },
      { type: 'done' },
    ])
  })
})

describe('getRunDocument', () => {
  afterEach(() => vi.restoreAllMocks())

  it('requests the structured document with the HSI table opt-in', async () => {
    const document = {
      schema_version: 1,
      query: 'q',
      blocks: [],
      references: [],
      evidence: [],
      overview: {
        records: 0,
        verbatim_matched: 0,
        semantically_supported: 0,
        corroborated: 0,
        conflicted: 0,
        blocked_sources: null,
      },
      disclaimer: '',
    }
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify(document), { status: 200 }))

    await expect(getRunDocument('run/id', { includeHsiTables: true })).resolves.toEqual(document)
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/runs/run%2Fid/document?include_hsi_tables=true',
      expect.objectContaining({ headers: expect.any(Headers) }),
    )
  })

  it('omits the query when HSI tables are not requested', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ blocks: [] }), { status: 200 }),
    )

    await getRunDocument('run-1')
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe('/api/runs/run-1/document')
  })

  it('normalizes a legacy report returned during a rolling upgrade', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          query: 'legacy query',
          markdown: 'legacy markdown',
          citations: ['https://example.test/paper'],
        }),
        { status: 200 },
      ),
    )

    await expect(getRunDocument('run-legacy')).resolves.toMatchObject({
      query: 'legacy query',
      blocks: [{ kind: 'prose', markdown: 'legacy markdown' }],
      references: [
        {
          index: 1,
          url: 'https://example.test/paper',
        },
      ],
    })
  })

  it('rejects an unrelated successful payload for the page compatibility fallback', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    )

    await expect(getRunDocument('run-invalid')).rejects.toThrow(
      'Invalid structured report response',
    )
  })
})

describe('run document downloads', () => {
  afterEach(() => {
    clearApiKey()
    vi.restoreAllMocks()
  })

  it('sends auth and export options, then honors a safe server filename', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('a,b\n1,2\n', {
        status: 200,
        headers: {
          'Content-Disposition': 'attachment; filename="research-run.csv"',
        },
      }),
    )
    setApiKey('secret')

    const result = await downloadRunDocument('run/id', 'csv', {
      version: 'known-version',
      requestId: 'same-request',
      includeHsiTables: true,
      tableId: 'table/one',
    })

    expect(result.filename).toBe('research-run.csv')
    expect(result.blob.size).toBeGreaterThan(0)
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/runs/run%2Fid/document.csv?version=known-version&include_hsi_tables=true&table_id=table%2Fone',
      expect.objectContaining({
        headers: {
          Accept: 'application/octet-stream',
          Authorization: 'Bearer secret',
          'X-Render-Retry': 'same-request',
        },
      }),
    )
  })

  it('formats export errors using the API detail payload', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ detail: 'install the pdf extra' }), {
        status: 501,
        statusText: 'Not Implemented',
      }),
    )

    await expect(downloadRunDocument('run-1', 'pdf')).rejects.toThrow('install the pdf extra')
  })

  it('keeps table selection out of the server PDF endpoint', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 }))

    await downloadRunDocument('run-1', 'pdf', { tableId: 'table-1' })

    expect(fetchMock.mock.calls[0][0]).toBe('/api/runs/run-1/document.pdf')
  })

  it('maps the paper PDF format to its dedicated endpoint', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 }))

    await downloadRunDocument('run-1', 'paper_pdf', { includeHsiTables: true })

    expect(fetchMock.mock.calls[0][0]).toBe(
      '/api/runs/run-1/document.paper.pdf?include_hsi_tables=true',
    )
  })
})

describe('resumeRun', () => {
  afterEach(() => vi.restoreAllMocks())

  it('posts to the recover endpoint with the normal API key contract', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ run_id: 'run-1' }), { status: 202 }))

    await expect(resumeRun('run/id')).resolves.toEqual({ run_id: 'run-1' })
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/runs/run%2Fid/resume',
      expect.objectContaining({ method: 'POST' }),
    )
  })
})

describe('translateReaderPage', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('waits past the backend 180s page budget and times out at 200s', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        }),
    )

    const pending = translateReaderPage('run-1', 'doc-1', {
      page: 1,
      source_sha256: 'a'.repeat(64),
      force: false,
    })
    const settled = vi.fn()
    pending.then(settled, settled)

    // Must NOT time out at the legacy 105s or 180s mark
    await vi.advanceTimersByTimeAsync(180_000)
    expect(settled).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/runs/run-1/reader/doc-1/translation',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ page: 1, source_sha256: 'a'.repeat(64), force: false }),
      }),
    )

    // Times out at 200s
    const rejection = expect(pending).rejects.toThrow('请求响应超时')
    await vi.advanceTimersByTimeAsync(20_000)
    await rejection
  })
})
