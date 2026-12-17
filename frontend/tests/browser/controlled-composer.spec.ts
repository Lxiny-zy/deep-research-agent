import {
  test,
  expect,
  templateKeys,
  templateNames,
  primaryTemplateKeys,
  hiddenTemplateKeys,
  withPrimaryEntry,
  assertFullyInViewport,
} from './fixtures'

for (const [index, key] of templateKeys.entries()) {
  const primary = primaryTemplateKeys.includes(key)
  test(`controlled ${key} input/upload/configuration reaches its submission contract${
    primary ? '' : ' once its entry is primary again'
  }`, async ({ page, api }) => {
    // 幻灯片、思维导图、数据分析不再是首页入口，但页面保留了它们的输入分支。
    // 入口层级由服务端数据决定：这里把层级标回 primary，继续覆盖这些分支。
    if (!primary) api.taskTemplates = withPrimaryEntry(key)
    await page.goto('/')
    await page.locator('.task-card').filter({ hasText: templateNames[index] }).click()
    await page.locator('#query').fill(`受控 ${templateNames[index]}：分析方法、数据与适用条件。`)
    if (key === 'dataAnalysis') {
      await page.locator('#dataset-file').setInputFiles({
        name: 'metrics.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from('method,psnr\nA,30\nB,32\n'),
      })
      await expect(page.locator('.home-dataset-file')).toContainText('metrics.csv')
      await expect(page.locator('.home-dataset-file')).toContainText('2 行')
    } else {
      await page.getByLabel('上传附件').setInputFiles({
        name: 'notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Controlled source: CASSI experiments use two conditions.'),
      })
      await expect(page.locator('.attach-item.is-ready')).toContainText('notes.txt')
    }
    await page.locator('#research-project').click()
    await page
      .getByRole('option', { name: /受控研究资料库（3 个来源）/ })
      .click()
    await page.locator('.home-actionbar .btn-lg').click()
    await expect(page.locator('.home-actionbar-error')).toBeVisible()
    await assertFullyInViewport(page, '.home-actionbar-error')
    const submissions = api.posts.filter((item) => item.path === '/api/runs')
    expect(submissions).toHaveLength(1)
    expect(submissions[0].body).toMatchObject({
      template: key,
      project_id: 'controlled-project',
      demo_data: false,
    })
    // 工作流由「模板 × 取证策略」决定，创建请求不再携带用户自选的编排。
    expect(submissions[0].body).not.toHaveProperty('workflow')
    if (key === 'dataAnalysis')
      expect(submissions[0].body.dataset).toBe('method,psnr\nA,30\nB,32\n')
    else
      expect(submissions[0].body.attachments).toEqual([
        expect.objectContaining({ filename: 'notes.txt' }),
      ])
    await expect(page.locator('#query')).toHaveValue(
      `受控 ${templateNames[index]}：分析方法、数据与适用条件。`,
    )
  })
}

test('only primary templates are home entries and other deep links fall back to the default', async ({
  page,
  api,
}) => {
  void api
  await page.goto('/')
  await expect(page.locator('.task-card')).toHaveCount(primaryTemplateKeys.length)
  for (const key of primaryTemplateKeys)
    await expect(page.locator(`.task-card[data-template="${key}"]`)).toHaveCount(1)
  for (const key of hiddenTemplateKeys)
    await expect(page.locator(`.task-card[data-template="${key}"]`)).toHaveCount(0)
  // 首页说明去向：幻灯片与思维导图从结果继续生成；已清退常驻高光谱硬编码提示。
  await expect(page.getByText(/幻灯片与思维导图不单独新建/)).toBeVisible()
  await expect(page.getByText(/会自动按该学科口径取证/)).toBeVisible()
  // 高级调校里不再有编排流程选择。
  await page.locator('.home-config-trigger').click()
  await expect(page.locator('.home-config')).toBeVisible()
  await expect(page.locator('#workflow')).toHaveCount(0)

  for (const key of hiddenTemplateKeys) {
    await page.goto(`/?template=${key}`)
    await expect(page.locator('.task-card.is-selected')).toHaveAttribute(
      'data-template',
      'autoResearch',
    )
    await expect(page.getByLabel('上传附件')).toBeAttached()
    await expect(page.locator('#dataset-file')).toHaveCount(0)
  }
  await page.goto('/?template=paperRead')
  await expect(page.locator('.task-card.is-selected')).toHaveAttribute('data-template', 'paperRead')
  await expect(page.getByText(/会自动按该学科口径取证/)).toHaveCount(0)
})

test('a late task preview keeps the submission error visible without stealing later input focus', async ({
  page,
  api,
}) => {
  let release!: () => void
  api.contractGate = new Promise<void>((resolve) => {
    release = resolve
  })
  api.contractSections = Array.from({ length: 12 }, (_, i) => `需要回答的详细分析条件 ${i + 1}`)
  try {
    await page.goto('/')
    await page.locator('.task-card[data-template="litReview"]').click()
    await page.locator('#query').fill('比较两组数据的差异')
    await page.locator('.home-actionbar .btn-lg').click()
    await expect(page.locator('.home-actionbar-error')).toBeFocused()
    await expect
      .poll(() => api.posts.filter((item) => item.path === '/api/templates/contract').length)
      .toBeGreaterThan(0)
    release()
    await expect(page.locator('.contract-sections li')).toHaveCount(12)
    await assertFullyInViewport(page, '.home-actionbar-error')
    await page.locator('#query').fill('重新编辑分析目标')
    const contractsBefore = api.posts.filter(
      (item) => item.path === '/api/templates/contract',
    ).length
    await expect
      .poll(() => api.posts.filter((item) => item.path === '/api/templates/contract').length)
      .toBeGreaterThan(contractsBefore)
    await expect(page.locator('#query')).toBeFocused()
  } finally {
    release()
  }
})
