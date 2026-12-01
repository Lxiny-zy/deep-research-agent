import { answer, expect, test } from './fixtures'

test('paper requirements and pasted material have distinct preview and submit payloads', async ({
  page,
  api,
}) => {
  api.role = 'researcher'
  await page.goto('/?template=peerReview')
  const source = 'Evidence from the original study. '.repeat(90) + 'END'
  const focus = '检查比较条件'
  await page.locator('#query').fill(focus)
  await page.getByText('粘贴论文正文（也可直接上传文件）').click()
  await page.getByLabel('论文正文或摘要').fill(source)
  await expect
    .poll(
      () => api.posts.filter((p) => p.path === '/api/templates/contract').at(-1)?.body.paper_text,
    )
    .toBe(source)
  await page.getByRole('button', { name: '开始同行评审' }).click()
  await expect
    .poll(() =>
      api.posts.filter((p) => p.path === '/api/runs').map((p) => [p.body.query, p.body.paper_text]),
    )
    .toEqual([[focus, source]])
})

test('library outage offers retry, and first-time onboarding requires a successful empty response', async ({
  page,
  api,
}) => {
  api.role = 'researcher'
  let available = false
  await page.route('**/api/projects', (r) =>
    r.fulfill(available ? { json: [] } : { status: 503, json: { detail: 'offline' } }),
  )
  await page.goto('/library')
  await expect(page.getByRole('alert')).toContainText('研究项目加载失败')
  await expect(page.getByText('创建首个课题文献库')).toHaveCount(0)
  available = true
  await page.getByRole('button', { name: '重试加载研究项目' }).click()
  await expect(page.getByRole('heading', { name: '创建首个课题文献库' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('a rejected first question retries in place; explicit new sessions never inherit its target', async ({
  page,
  api,
}) => {
  api.role = 'researcher'
  let creations = 0
  const sent: string[] = []
  const row = () => ({
    id: `session-${creations}`,
    title: 'Study',
    messages: [],
    message_count: 0,
    run_id: null,
  })
  await page.route(/\/api\/qa\/conversations(?:\?.*)?$/, (r) => {
    if (r.request().method() === 'POST') {
      creations++
      return r.fulfill({ status: 201, json: row() })
    }
    return r.fulfill({ json: creations ? [row()] : [] })
  })
  await page.route('**/messages/stream', (r) => {
    sent.push(new URL(r.request().url()).pathname)
    return r.fulfill({ status: 422, json: { detail: '请求未受理' } })
  })
  await page.goto('/qa')
  const draft = page.locator('form.qa-composer textarea')
  const send = page.getByRole('button', { name: '提问', exact: true })
  await draft.fill('Question A')
  await send.click()
  await expect(draft).toHaveValue('Question A')
  await send.click()
  await expect(draft).toHaveValue('Question A')
  await page.getByRole('button', { name: '新会话', exact: true }).click()
  await expect(draft).toHaveValue('')
  await draft.fill('Question B')
  await send.click()
  await expect(draft).toHaveValue('Question B')
  expect(creations).toBe(2)
  expect(sent.map((p) => p.split('/')[4])).toEqual(['session-1', 'session-1', 'session-2'])
})

test('list and open conversation use the same mode summary, and do not guess legacy modes', async ({
  page,
  api,
}) => {
  api.role = 'researcher'
  const row = {
    id: 'case-mode',
    title: 'Primary thread',
    message_count: 1,
    messages: [],
    run_id: null,
    answer_mode_summary: 'verified',
  }
  await page.route('**/api/qa/conversations?**', (r) =>
    r.fulfill({
      json: [row, { ...row, id: 'old', title: 'Old thread', answer_mode_summary: undefined }],
    }),
  )
  await page.route('**/api/qa/conversations/case-mode', (r) =>
    r.fulfill({
      json: { ...row, messages: [{ ...answer, request_payload: { answer_mode: 'verified' } }] },
    }),
  )
  await page.goto('/qa')
  const primary = page.getByRole('button', { name: /^Primary thread/ })
  await expect(primary).toContainText('循证核验')
  await expect(page.getByRole('button', { name: /^Old thread/ })).toContainText('模式未记录')
  await primary.click()
  await expect(page).toHaveURL(/\/qa\/case-mode$/)
  await expect(primary).toContainText('循证核验')
})
