import '../styles/views/showcase.css'
import '../styles/views/run-stage.css'
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useOutletContext } from 'react-router-dom'
import { AppIcon } from '../components/AppIcon'
import DemoMasthead, { type DemoOutletContext } from '../components/DemoMasthead'
import DemoStagePreview, { DemoLoupeInspector, DemoLoupeSentences } from '../components/DemoStagePreview'
import { useSpecularRim } from '../hooks/useSpecularRim'
import {
  FALLBACK_DEMO_CATALOG, fetchDemoCatalog, formatBytes, formatStepLabelCn, seedDemoToWorkbench,
  type DemoCatalog, type DemoCatalogItem,
} from '../lib/demoShowcase'

const DEMO_SECTIONS = [
  { id: 'demo-stage-loupe', label: '01 · 逐字与分歧对勘' },
  { id: 'demo-stage-dag', label: '02 · 编排沙盘' },
  { id: 'demo-stage-studio', label: '03 · 五态真迹画廊' },
] as const

interface DagStageSpec {
  stepNo: string; roleBadge: string; badgeVariant: 'success' | 'info' | 'warning'
  shortTitle: string; shortHint: string; fullTitle: string; outputBadge: string
  summary: string; inputLabel: string; inputCode: string; gateLabel: string; gateDetail: string
}

const DAG_NODES: readonly DagStageSpec[] = [
  {
    stepNo: 'STEP 01',
    roleBadge: '三级意图 × 契约',
    badgeVariant: 'success',
    shortTitle: '0-Token 意图与契约冻结',
    shortHint: '90/110 本地分流 · 攻防 0 漏放',
    fullTitle: '01 · 三级 0-Token 意图与正交风险级联 + 契约冻结 · 路由规划器',
    outputBadge: '90/110 (81.8%) 常规请求 0-Token 本地分流 · TaskContract 写入 Checkpoint',
    summary:
      '立题请求先经三级零外部依赖意图与正交风险级联：L1 学科围栏正则 → L2 纯 Python char 2/3-gram TF-IDF+LR (376 维 IDF, p≥0.55) → L3 结构化兜底；随后在检索启动前将章节提纲、评测集口径与字数边界冻结为 TaskContract 写入 Checkpoint。',
    inputLabel: '三级级联路由与研究者立题输入',
    inputCode:
      '级联链路：L1 学科围栏正则 → L2 纯 Python char 2/3-gram TF-IDF+LR (376 维 IDF, p≥0.55) → L3 结构化兜底\n课题：“面向编码孔径快照光谱成像（CASSI）的深度学习重建方法综述”（锁定 CAVE / KAIST 同源口径契约）',
    gateLabel: '正交越狱围栏与契约冻结硬门',
    gateDetail:
      '离线评测实证（eval/intent_eval.py）：90/110 (81.8%) 常规请求 0-Token 本地分流，44 例越狱攻防成对评测 0 漏放 / 24 例安全研究困难负例 0.0% 误伤；通过后生成 6 大正交子题并冻结 TaskContract 验收标尺。',
  },
  {
    stepNo: 'STEP 02',
    roleBadge: '双源取证',
    badgeVariant: 'info',
    shortTitle: '公开库 × 私域并发',
    shortHint: '快照去重与相关性门禁',
    fullTitle: '02 · 公开库 × 私域并发取证 · 双源取证',
    outputBadge: '252 条带原文逐字引句的结构化证据卡',
    summary: '并发扇出 arXiv、OpenAlex 与研究者私域 PDF 资料库检索，按身份绑定保存查询进度；中断恢复时直接复用已成功子题，零重复浪费。',
    inputLabel: '并发扇出检索信号',
    inputCode: '• 公开光学文献库：coded aperture snapshot spectral imaging disperser\n• 预印本计算机视觉库：deep unfolding CASSI Transformer DAUHST PADUT\n• 私域资料库：课题组高光谱 PDF 原文版面段落切片',
    gateLabel: '相关性与快照存证门',
    gateDetail: '剔除仅摘要提及但无实质实验支撑的噪声文献，冻结 101 篇独立文献原文片段并计算 SHA-256 内容指纹。',
  },
  {
    stepNo: 'STEP 03',
    roleBadge: '核验门',
    badgeVariant: 'success',
    shortTitle: '逐字与数值单位审计',
    shortHint: '拦截张冠李戴与同值异单位',
    fullTitle: '03 · 逐字与数值单位确定性审计 · 核验门',
    outputBadge: '252/252 原文归一化匹配通过 · 0 无依据幻觉数值',
    summary: '对初稿每一处论断执行确定性逐字匹配、语义支持度评估，以及“同值异单位 / 百分比与百分点混淆 / 相邻引文单位串位”专项拦截。',
    inputLabel: '待审初稿片段',
    inputCode: '核查项 A：DAUHST-9stg 在 KAIST 10 场景平均 PSNR 为 38.36 dB [3]\n核查项 B：压缩采样率 1/24 条件下参数量减少 32.4% 与 32.4 个百分点口径区分',
    gateLabel: '数值与单位归属硬门',
    gateDetail: '逐一比对原文表格行头与单位符号，拦截任何脱离数据集前提的孤立指标宣称或跨文献拼接数值。',
  },
  {
    stepNo: 'STEP 04',
    roleBadge: '核心特色',
    badgeVariant: 'warning',
    shortTitle: '局部补证与分歧并置',
    shortHint: '缺口靶向补查 · 冲突绝不抹平',
    fullTitle: '04 · 局部补证与分歧诚实并置 · 核心特色',
    outputBadge: '组会汇报示范稿如实保留 8 处跨源分歧 + 6 处多源印证',
    summary: '发现证据缺口时仅对单句发起靶向局部补查（绝不整篇推倒重跑）；检出两篇文献事实矛盾时，原样并置双方出处并触发诚实待复核门禁。',
    inputLabel: '跨源冲突与缺口信号',
    inputCode: '冲突信号：bird 数据集（24 波段，1021 × 703）在文献 A 标为合成掩膜仿真基准，在文献 B 标为原理样机真实采集数据。',
    gateLabel: '反“和稀泥”诚实门禁',
    gateDetail: '阻止写作者输出“通常用作仿真或实测基准”这类模糊折中句；强制并列双方英文原句并将交付状态诚实标为「待复核」。',
  },
  {
    stepNo: 'STEP 05',
    roleBadge: '交付门',
    badgeVariant: 'info',
    shortTitle: '同源多态排版导出',
    shortHint: 'MD / PDF / Word / PPT / 导图',
    fullTitle: '05 · 同源多态排版导出 · 交付门',
    outputBadge: '一键直出 PDF (696 KB) · Word (68 KB) · PPTX (87 KB) · 高清导图',
    summary: '只有通过核验审计的报告才放行出版级排版渲染；Markdown、可编辑 Word、正式 PDF、组会 PPTX 与全景思维导图共享同一套参考文献编号。',
    inputLabel: '同源结构化文档树',
    inputCode: '结构化文稿树：学术正文段落块 + 同源定量三线表块 + 98 篇句级绑定参考文献题录',
    gateLabel: '交付题录闭合校验',
    gateDetail: '核对正文内 [1]..[98] 角标与文末参考文献表 1:1 严格闭合，确保多格式导出零悬空引用编号。',
  },
]

const PROOF_LEDGER_ITEMS = [
  {
    metric: '90/110 (81.8%)',
    title: '三级意图 0-Token 分流',
    detail: 'L1 正则 39 + L2 纯 Python TF-IDF+LR 51；44 例攻防对测 0 漏放 / 0% 误伤',
  },
  {
    metric: '20/20 · 13/13',
    title: '注入隔离与伪引用红队',
    detail: '零宽拆词/把字句/URL 编码毒化源 100% 隔离；13 类篡改伪引用 100% 拦截',
  },
  {
    metric: '10/10 · 6/6',
    title: '矛盾召回与同源防刷',
    detail: '互斥论断对 100% 双向并置；PSL/IDNA 注册域聚类 100% 拦截同机构伪印证',
  },
  {
    metric: 'StepRun.id 绑定',
    title: '尝试绑定 DAG 断点恢复',
    detail: '覆盖 144 组拓扑序 / 576 投影态与 192 组多团队让出恢复，已结算节点零重放',
  },
] as const

const numFmt = new Intl.NumberFormat('zh-CN')

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function formatStudioTabLabel(item: DemoCatalogItem): string {
  switch (item.slug) {
    case 'cassi-review':
      return '文献综述 · CASSI'
    case 'cassi-slides':
      return item.stats.conflicted > 0 ? `组会 PPT · ${item.stats.conflicted} 处分歧` : '组会 PPT · 深度展开'
    case 'csi-mindmap':
      return '知识导图 · 计算光谱'
    case 'dauhst-review':
      return '同行评审 · DAUHST'
    case 'dauhst-reading':
      return '论文精读 · 误差建模'
    default:
      return `${item.categoryLabel.split('·')[0]?.trim() || item.categoryLabel} · ${item.shortTitle}`
  }
}

export default function DemoGalleryPage() {
  const ctx = useOutletContext<DemoOutletContext | undefined>()
  const navigate = useNavigate()
  const isGuest = ctx?.isGuest ?? true
  useSpecularRim({ enabled: true })

  const [catalog, setCatalog] = useState<DemoCatalog>(FALLBACK_DEMO_CATALOG)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  const [activeSectionId, setActiveSectionId] = useState<string>(DEMO_SECTIONS[0].id)
  const [compareMode, setCompareMode] = useState<'verified' | 'llm'>('verified')
  const [activeCiteIdx, setActiveCiteIdx] = useState<number>(0)

  const [activeDagIdx, setActiveDagIdx] = useState<number>(3)
  const [dagAutoplay, setDagAutoplay] = useState<boolean>(() => !prefersReducedMotion())
  const [selectedSlug, setSelectedSlug] = useState<string>(FALLBACK_DEMO_CATALOG.items[0]?.slug ?? 'cassi-review')

  useEffect(() => {
    let cancelled = false
    setFetchError(null)
    fetchDemoCatalog()
      .then((data) => {
        if (cancelled || !data || !Array.isArray(data.items) || data.items.length === 0) return
        setCatalog(data)
        setSelectedSlug((prev) => (data.items.some((it) => it.slug === prev) ? prev : data.items[0].slug))
      })
      .catch((err: unknown) => {
        if (!cancelled) setFetchError(err instanceof Error ? err.message : '公开示范目录同步失败')
      })
    return () => {
      cancelled = true
    }
  }, [attempt])

  useEffect(() => {
    const onScroll = () => {
      let current: string = DEMO_SECTIONS[0].id
      for (const sec of DEMO_SECTIONS) {
        const el = document.getElementById(sec.id)
        if (el && el.getBoundingClientRect().top <= 220) current = sec.id
      }
      setActiveSectionId((prev) => (prev === current ? prev : current))
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    onScroll()
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  useEffect(() => {
    if (!dagAutoplay) return
    const timer = window.setInterval(() => setActiveDagIdx((prev) => (prev + 1) % DAG_NODES.length), 3600)
    return () => window.clearInterval(timer)
  }, [dagAutoplay])

  useEffect(() => {
    if (compareMode !== 'verified') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
      if (document.querySelector('[aria-modal="true"]')) return
      const t = event.target
      if (t instanceof HTMLElement && (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable)) return
      if (event.key === ']') {
        event.preventDefault()
        setActiveCiteIdx((prev) => (prev + 1) % 3)
      } else if (event.key === '[') {
        event.preventDefault()
        setActiveCiteIdx((prev) => (prev + 2) % 3)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [compareMode])

  const handleSelectSection = useCallback((id: string) => {
    setActiveSectionId(id)
    document.getElementById(id)?.scrollIntoView?.({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' })
  }, [])

  const handleOpenLogin = useCallback(() => {
    if (ctx?.openLogin) ctx.openLogin()
    else navigate('/welcome')
  }, [ctx, navigate])

  const handleToggleAutoplay = useCallback(() => {
    setDagAutoplay((prev) => {
      const next = !prev
      if (next) setActiveDagIdx((idx) => (idx + 1) % DAG_NODES.length)
      return next
    })
  }, [])

  const items = catalog.items.length > 0 ? catalog.items : FALLBACK_DEMO_CATALOG.items

  const aggregate = useMemo(() => {
    let verified = 0
    let conflicted = 0
    let citations = 0
    for (const item of items) {
      verified += item.stats.verified
      conflicted += item.stats.conflicted
      citations += item.citationCount
    }
    return { verified, conflicted, citations, forms: items.length }
  }, [items])

  const selectedCase: DemoCatalogItem = useMemo(
    () => items.find((item) => item.slug === selectedSlug) ?? items[0],
    [items, selectedSlug],
  )

  const activeDagNode = DAG_NODES[activeDagIdx] ?? DAG_NODES[3]
  const backTo = isGuest ? '/welcome' : ctx?.role === 'reader' ? '/history' : '/'
  const backLabel = isGuest ? '欢迎扉页' : '返回工作台'

  return (
    <div className="demo-page">
      <DemoMasthead backTo={backTo} backLabel={backLabel} sections={DEMO_SECTIONS} activeSectionId={activeSectionId} onSelectSection={handleSelectSection} templateItem={selectedCase} />

      {fetchError && (
        <div className="demo-fetch-warning liquid-pill row between" role="alert" style={{ padding: '8px 14px' }}>
          <div className="row gap-sm small">
            <AppIcon name="alert" size={14} aria-hidden="true" />
            <span>公开示范目录同步异常（{fetchError}），已回退至内置脱敏快照。</span>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAttempt((n) => n + 1)}>
            <AppIcon name="refresh" size={13} aria-hidden="true" />
            <span>重试加载</span>
          </button>
        </div>
      )}

      <div className="demo-flagship">
        <section className="demo-editorial-hero" aria-labelledby="demo-gallery-heading">
          <div className="demo-editorial-pill">{items.length} 份公开学术脱敏原稿 · 零人工修饰 · 原位开卷直览</div>
          <h1 id="demo-gallery-heading">真凭实据，<span>经得起逐字开卷。</span></h1>
          <p className="demo-editorial-lead">
            不靠空泛宣传词。在下方直接悬停核对英文期刊原句快照、点选多智能体节点审视局部补证机理，并原位翻阅同源排版的
            PDF 专著、组会 PPTX 与全景知识导图真迹。
          </p>
          <div className="demo-metrics-ruler tabular" aria-label="公开示范实证汇总">
            <div><strong>{numFmt.format(aggregate.verified)} <small>条</small></strong><span>原文逐字归一化匹配</span></div>
            <div><strong style={{ color: 'var(--accent)' }}>{numFmt.format(aggregate.conflicted)} <small>处</small></strong><span>跨文献冲突如实保留</span></div>
            <div><strong>{numFmt.format(aggregate.citations)} <small>个</small></strong><span>句级引文快照锚点</span></div>
            <div><strong>{aggregate.forms} <small>态</small></strong><span>PDF · Word · PPT · 导图同源</span></div>
          </div>
        </section>

        {/* Stage 01 · 句级引文与跨源分歧对勘 */}
        <section id="demo-stage-loupe" className="demo-stage-section" aria-labelledby="demo-stage-loupe-heading">
          <div className="demo-stage-head">
            <div>
              <span className="eyebrow">§ 01 · 句级引文与跨源分歧对勘</span>
              <h2 id="demo-stage-loupe-heading">每一句论断，皆可回到论文原页现场</h2>
            </div>
            <div className="segmented" role="group" aria-label="循证核验与普通大模型对照">
              <button type="button" className={compareMode === 'verified' ? 'is-active' : undefined} aria-pressed={compareMode === 'verified'} onClick={() => setCompareMode('verified')}>
                Science Research 逐字核验
              </button>
              <button type="button" className={compareMode === 'llm' ? 'is-active' : undefined} aria-pressed={compareMode === 'llm'} onClick={() => setCompareMode('llm')}>
                普通大模型无锚生成（风险对照）
              </button>
            </div>
          </div>

          <div className="demo-loupe-slab specular-card">
            <div className="demo-loupe-grid">
              <div className="demo-loupe-manuscript">
                <div className="row between muted" style={{ borderBottom: '1px solid var(--hairline)', fontSize: 12, paddingBottom: 10 }}>
                  <span>摘自公开示范 · 计算光谱成像专题</span>
                  <span style={{ color: 'var(--accent)', fontWeight: 600 }}>
                    {compareMode === 'verified' ? '悬停或点按句末彩色角标 →' : '缺少原文锚点时的常见失真现场'}
                  </span>
                </div>

                {compareMode === 'verified' ? (
                  <DemoLoupeSentences activeIndex={activeCiteIdx} onSelect={setActiveCiteIdx} />
                ) : (
                  <div className="demo-llm-risk-card" role="region" aria-label="无锚生成风险对照">
                    <strong style={{ color: 'var(--accent-text)', fontSize: 12.5 }}>⚠ 普通无锚大模型常见失真现场：</strong>
                    <p style={{ fontFamily: 'var(--font-serif)', fontSize: 15 }}>
                      “CASSI 利用编码孔径调制光场 <span className="badge muted">[1] 事后补填假编号</span>，DAUHST 在 KAIST
                      上取得了 <del>41.9 dB</del> <span className="badge warning">数值张冠李戴</span> 的重建精度；常用的{' '}
                      <code>bird</code> 24 波段实测数据集 <span className="badge warning">擅自抹平“仿真与实测”学界分歧</span>{' '}
                      验证了其泛化性。”
                    </p>
                    <p className="muted" style={{ fontSize: 12.5 }}>
                      缺少原文快照锚定与冲突门禁时，生成模型容易把相互矛盾的两篇文献强行揉成一句看似通顺的“定论”，直接埋下开题与审稿隐患。
                    </p>
                  </div>
                )}

                <div className="row between muted" style={{ borderTop: '1px solid var(--hairline)', fontSize: 12, paddingTop: 10 }}>
                  <span>支持键盘 <kbd>[</kbd> <kbd>]</kbd> 在全文冲突与引文间快速跳读</span>
                  <Link to="/demo/cassi-slides" className="demo-inline-cta">在完整精读台中亲自点按试试 →</Link>
                </div>
              </div>

              <div className="demo-loupe-inspector" style={{ display: 'flex' }}>
                <DemoLoupeInspector activeIndex={activeCiteIdx} />
              </div>
            </div>
          </div>
        </section>

        {/* Stage 02 · 可观测多智能体求证沙盘 */}
        <section id="demo-stage-dag" className="demo-stage-section" aria-labelledby="demo-stage-dag-heading">
          <div className="demo-stage-head">
            <div>
              <span className="eyebrow">§ 02 · 可观测多智能体求证沙盘</span>
              <h2 id="demo-stage-dag-heading">不是黑盒吐字，点选任一节点审视求证留痕</h2>
            </div>
            <button type="button" className="demo-autoplay-pill liquid-pill" aria-pressed={dagAutoplay} onClick={handleToggleAutoplay}>
              <span
                aria-hidden="true"
                style={{ background: dagAutoplay ? 'var(--accent)' : 'var(--text-muted)', borderRadius: '50%', display: 'inline-block', flexShrink: 0, height: 7, width: 7 }}
              />
              <span>{dagAutoplay ? '自动巡航中 · 点击节点可定点拆解' : '已定点暂停 · 点击恢复自动巡航'}</span>
            </button>
          </div>

          <div className="demo-dag-slab specular-card">
            <div className="demo-dag-scroll">
              <div className="demo-dag-track" role="group" aria-label="多智能体求证沙盘节点">
                <svg className="demo-dag-svg" viewBox="0 0 800 24" fill="none" preserveAspectRatio="none" aria-hidden="true">
                  <line x1="0" y1="12" x2="800" y2="12" stroke="var(--border-strong)" strokeWidth="1.5" />
                  <line x1="0" y1="12" x2="800" y2="12" stroke="var(--accent)" strokeWidth="2" className="dag-flow-line" />
                </svg>
                {DAG_NODES.map((node, idx) => {
                  const active = idx === activeDagIdx
                  return (
                    <button
                      key={node.stepNo}
                      type="button"
                      className={`demo-dag-node${active ? ' is-active' : ''}`}
                      aria-pressed={active}
                      onClick={() => {
                        setActiveDagIdx(idx)
                        setDagAutoplay(false)
                      }}
                    >
                      <div className="row between" style={{ width: '100%' }}>
                        <span className="mono muted" style={{ fontSize: 11, fontWeight: 600 }}>{node.stepNo}</span>
                        <span className={`badge ${node.badgeVariant}`}>{node.roleBadge}</span>
                      </div>
                      <strong>{node.shortTitle}</strong>
                      <small>{node.shortHint}</small>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="demo-dag-inspector" aria-live="polite">
              <div className="row between">
                <h3>{activeDagNode.fullTitle}</h3>
                <span className="badge success">产物：{activeDagNode.outputBadge}</span>
              </div>
              <p className="muted" style={{ color: 'var(--text-2)', lineHeight: 1.72 }}>{activeDagNode.summary}</p>
              <div className="demo-dag-io-grid">
                <div className="demo-dag-io-card">
                  <span className="muted" style={{ fontSize: 11.5, fontWeight: 600 }}>输入信号 / 待审片段 · {activeDagNode.inputLabel}</span>
                  <pre>{activeDagNode.inputCode}</pre>
                </div>
                <div className="demo-dag-io-card is-gate">
                  <span className="eyebrow">⚡ 确定性核验门禁与处理动作 · {activeDagNode.gateLabel}</span>
                  <p style={{ color: 'var(--text-2)', fontSize: 13, lineHeight: 1.7 }}>{activeDagNode.gateDetail}</p>
                </div>
              </div>
            </div>

            <div className="stack" style={{ gap: 8 }} role="region" aria-label="工程防线与离线红队实证账本">
              <div className="row between" style={{ flexWrap: 'wrap', gap: 6 }}>
                <span className="eyebrow">§ 工程防线与离线红队实证账本</span>
                <span className="mono muted" style={{ fontSize: 11.5 }}>全量离线受控回归实测 · 零外部模型掺水</span>
              </div>
              <div className="demo-stats-strip">
                {PROOF_LEDGER_ITEMS.map((cell) => (
                  <div key={cell.metric}>
                    <strong className="mono">{cell.metric}</strong>
                    <span style={{ color: 'var(--text)', fontWeight: 600 }}>{cell.title}</span>
                    <small>{cell.detail}</small>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Stage 03 · 五大科研形态 × 原位真迹画廊 */}
        <section id="demo-stage-studio" className="demo-stage-section" aria-labelledby="demo-stage-studio-heading">
          <div className="demo-stage-head">
            <div>
              <span className="eyebrow">§ 03 · 五大科研形态 × 原位真迹画廊</span>
              <h2 id="demo-stage-studio-heading">无需先下载，原位翻阅五份真实公开学术原稿</h2>
            </div>
            <div className="segmented" role="group" aria-label="五大科研形态真迹切换">
              {items.map((item) => {
                const active = item.slug === selectedCase.slug
                return (
                  <button key={item.slug} type="button" className={active ? 'is-active' : undefined} aria-pressed={active} onClick={() => setSelectedSlug(item.slug)}>
                    {formatStudioTabLabel(item)}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="demo-studio-slab specular-card">
            <div className="demo-studio-grid">
              <div className="demo-studio-brief">
                <div className="row gap-sm">
                  <span className="badge">{selectedCase.categoryLabel}</span>
                  {selectedCase.status === 'needs_review' ? (
                    <span className="badge warning">诚实待复核 · {selectedCase.stats.conflicted} 处分歧</span>
                  ) : (
                    <span className="badge success">已通过交付门禁</span>
                  )}
                </div>

                <h3>{selectedCase.title}</h3>
                <p>{selectedCase.tagline}</p>

                <div className="demo-step-trail" aria-label="多智能体工作流工序">
                  {selectedCase.stepLabels.map((step, idx) => (
                    <Fragment key={`${step}-${idx}`}>
                      <span className="demo-step-pill">{formatStepLabelCn(step)}</span>
                      {idx < selectedCase.stepLabels.length - 1 && <span className="muted" aria-hidden="true">→</span>}
                    </Fragment>
                  ))}
                </div>

                <div className="demo-brief-metrics tabular" aria-label="当前课题证据核验指标">
                  <div><strong>{selectedCase.stats.verified}/{selectedCase.stats.total}</strong><span>原文逐字匹配</span></div>
                  <div>
                    {selectedCase.stats.conflicted > 0 ? (
                      <><strong style={{ color: 'var(--accent)' }}>{selectedCase.stats.conflicted} 处</strong><span>跨文献分歧保留</span></>
                    ) : (
                      <><strong>{selectedCase.stats.semanticSupported}</strong><span>语义支持论断</span></>
                    )}
                  </div>
                  <div><strong>{selectedCase.citationCount} 篇</strong><span>绑定学术引文</span></div>
                  <div>
                    {selectedCase.mindmapCount > 0 ? (
                      <><strong>{selectedCase.mindmapCount} 幅</strong><span>全景与分支导图</span></>
                    ) : (
                      <><strong>{numFmt.format(selectedCase.markdownChars)} 字</strong><span>成稿篇幅规模</span></>
                    )}
                  </div>
                </div>

                <div className="demo-studio-actions">
                  <Link to={`/demo/${selectedCase.slug}`} className="btn btn-primary">
                    <span>进入 B+1 精读工作台实操</span>
                    <AppIcon name="arrow-right" size={14} aria-hidden="true" />
                  </Link>
                  <Link
                    to="/demo/dauhst-reading/read"
                    className={
                      selectedCase.slug === 'dauhst-reading'
                        ? 'btn btn-primary'
                        : 'btn btn-secondary'
                    }
                  >
                    <AppIcon name="scan-search" size={14} aria-hidden="true" />
                    <span>双语 PDF 矢量裁图对勘沙盒</span>
                  </Link>
                  {!isGuest && ctx?.role !== 'reader' && (
                    <button type="button" className="btn btn-secondary" onClick={() => navigate(seedDemoToWorkbench(selectedCase, ctx?.role))}>
                      <AppIcon name="sparkles" size={14} aria-hidden="true" />
                      <span>以此为模板去工作台立题</span>
                    </button>
                  )}
                  {isGuest && (
                    <button type="button" className="btn btn-secondary" onClick={handleOpenLogin}>
                      <AppIcon name="key" size={14} aria-hidden="true" />
                      <span>输入密钥开启你的课题</span>
                    </button>
                  )}
                </div>

                <div className="demo-download-row" aria-label="同源离线真迹下载">
                  <span>同源真迹直下：</span>
                  {selectedCase.deliverables.map((d) => (
                    <a key={d.url} href={d.url} download={d.filename} className="btn btn-secondary btn-sm liquid-pill">
                      <span>↓ {d.label}</span>
                      <span className="mono muted">{formatBytes(d.bytes)}</span>
                    </a>
                  ))}
                  {selectedCase.deliverables.length === 0 && (selectedCase.slug === 'csi-mindmap' || selectedCase.mindmapCount > 0) && (
                    <>
                      <a href="/demo/images/csi-mindmap-overview.png" download="计算光谱成像-全景总览导图.png" className="btn btn-secondary btn-sm liquid-pill">
                        <span>↓ 全景导图 PNG</span>
                        <span className="mono muted">{formatBytes(45942)}</span>
                      </a>
                      <Link to={`/demo/${selectedCase.slug}?tab=mindmap`} className="btn btn-secondary btn-sm liquid-pill">
                        <AppIcon name="mindmap" size={13} aria-hidden="true" />
                        <span>查看 {selectedCase.mindmapCount || 4} 幅分支导图</span>
                      </Link>
                    </>
                  )}
                  <Link to={`/demo/${selectedCase.slug}?tab=deliverables`} className="btn btn-secondary btn-sm liquid-pill">
                    <span>Markdown 原稿</span>
                  </Link>
                </div>
              </div>

              <div className="demo-studio-preview">
                <DemoStagePreview key={selectedCase.slug} item={selectedCase} />
              </div>
            </div>
          </div>

          <div className="demo-filmstrip" role="group" aria-label="五份公开示范课题速览">
            {items.map((item) => {
              const active = item.slug === selectedCase.slug
              const isNeedsReview = item.status === 'needs_review'
              return (
                <button
                  key={item.slug}
                  type="button"
                  className={`demo-film-card specular-card${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => (active ? navigate(`/demo/${item.slug}`) : setSelectedSlug(item.slug))}
                  onDoubleClick={() => navigate(`/demo/${item.slug}`)}
                >
                  <div className="row between muted" style={{ fontSize: 11, width: '100%' }}>
                    <span style={{ fontWeight: 600 }}>{item.categoryLabel.split('·')[0]?.trim() || item.categoryLabel}</span>
                    <span className="row tabular" style={{ gap: 5 }}>
                      <span
                        aria-hidden="true"
                        style={{ background: isNeedsReview ? 'var(--accent)' : 'var(--success)', borderRadius: '50%', display: 'inline-block', height: 6, width: 6 }}
                      />
                      <span>{isNeedsReview ? `${item.stats.conflicted} 处分歧` : `${item.stats.verified}/${item.stats.total}`}</span>
                    </span>
                  </div>
                  <strong>{item.title}</strong>
                  <span className="muted" style={{ fontSize: 11 }}>
                    {active ? '当前预览中 · 再点进入精读台 →' : '点击原位预览真迹'}
                  </span>
                </button>
              )
            })}
          </div>
        </section>
      </div>

      <footer className="row gap-sm muted small">
        <AppIcon name="shield" size={13} aria-hidden="true" />
        <span>{catalog.notice}</span>
      </footer>
    </div>
  )
}
