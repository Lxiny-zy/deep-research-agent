import '../styles/views/showcase.css'
import '../styles/views/run-stage.css'
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useOutletContext } from 'react-router-dom'
import { AppIcon } from '../components/AppIcon'
import DemoMasthead, { type DemoOutletContext } from '../components/DemoMasthead'
import { useSpecularRim } from '../hooks/useSpecularRim'
import {
  fetchDemoCatalog,
  formatBytes,
  type DemoCatalog,
  type DemoCatalogItem,
  type DemoCategory,
} from '../lib/demoShowcase'

type FilterCategory = 'all' | DemoCategory

const EMPTY_ITEMS: DemoCatalogItem[] = []

const CATEGORY_TABS: readonly { key: FilterCategory; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'lit_review', label: '文献综述' },
  { key: 'peer_review', label: '同行评审' },
  { key: 'paper_read', label: '论文精读' },
  { key: 'mindmap', label: '知识导图' },
  { key: 'slides', label: '组会汇报' },
]

const numFmt = new Intl.NumberFormat('zh-CN')

export default function DemoGalleryPage() {
  const ctx = useOutletContext<DemoOutletContext | undefined>()
  const navigate = useNavigate()
  const isGuest = ctx?.isGuest ?? true
  useSpecularRim({ enabled: isGuest })

  const [catalog, setCatalog] = useState<DemoCatalog | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [activeCategory, setActiveCategory] = useState<FilterCategory>('all')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    fetchDemoCatalog()
      .then((data) => {
        if (cancelled) return
        setCatalog(data)
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : '公开示范目录加载失败')
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [attempt])

  const handleOpenLogin = () => {
    if (ctx?.openLogin) {
      ctx.openLogin()
    } else {
      navigate('/welcome')
    }
  }

  const items = catalog?.items ?? EMPTY_ITEMS

  const aggregate = useMemo(() => {
    let verified = 0
    let conflicted = 0
    let citations = 0
    for (const item of items) {
      verified += item.stats.verified
      conflicted += item.stats.conflicted
      citations += item.citationCount
    }
    return {
      verified,
      conflicted,
      citations,
      forms: items.length,
    }
  }, [items])

  const filteredItems = useMemo(() => {
    if (activeCategory === 'all') return items
    return items.filter((item) => item.category === activeCategory)
  }, [activeCategory, items])

  return (
    <div className="demo-page">
      <DemoMasthead backTo="/welcome" backLabel="访客扉页" />

      <section className="demo-hero specular-card" aria-labelledby="demo-gallery-heading">
        <div className="demo-hero-main">
          <span className="eyebrow">§ 00 · 公开实证展厅</span>
          <h1 id="demo-gallery-heading">真凭实据经得起开卷细读。</h1>
          <p className="demo-hero-subtitle">
            以下每份课题均为 Science Research 在公开学术命题上的<strong>真实、未经人工修饰的系统原稿</strong>。
            无需登录或消耗任何额度，你可直接打开完整的 B+1 三栏循证核验工作台：悬停或单击正文内联{' '}
            <code>[n]</code> 角标逐字核对英文原文摘录与 SHA-256 指纹，一键跳转跨文献学术分歧，回放多智能体
            DAG 编排日志，并直接下载真实排版的 PDF、Word、PPTX 与全景思维导图样张。
          </p>
        </div>

        {items.length > 0 && (
          <div className="demo-stats-strip" aria-label="公开示范实证汇总">
            <div>
              <strong>{numFmt.format(aggregate.verified)} 条原文匹配</strong>
              <small>逐字归一化核验与 SHA-256 指纹存证</small>
            </div>
            <div>
              <strong>{aggregate.forms} 种科研交付形态</strong>
              <small>综述 · 同行评审 · 论文精读 · 导图 · 组会汇报</small>
            </div>
            <div>
              <strong>{numFmt.format(aggregate.conflicted)} 处跨文献分歧诚实保留</strong>
              <small>检出文献间矛盾不抹平，触发待复核门禁</small>
            </div>
            <div>
              <strong>{numFmt.format(aggregate.citations)} 处引文锚点</strong>
              <small>支持 140ms Quick Look 速览与证据栏对勘</small>
            </div>
          </div>
        )}

        <div className="row between">
          <span className="muted small">零费用只读沙盒 · 无需配置模型密钥即可开卷体验</span>
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleOpenLogin}
          >
            <AppIcon name="key" size={15} aria-hidden="true" />
            <span>输入访问密钥开启你的课题</span>
          </button>
        </div>
      </section>

      {loading && (
        <section className="empty-state specular-card" role="status" aria-live="polite">
          <div className="empty-state-icon">
            <AppIcon name="loader" size={20} className="spin" aria-hidden="true" />
          </div>
          <strong className="empty-state-title">正在载入公开实证展厅…</strong>
          <p>正在读取 5 份真实科研运行快照与核验索引。</p>
        </section>
      )}

      {!loading && error && (
        <section className="empty-state specular-card" role="alert">
          <div className="empty-state-icon">
            <AppIcon name="alert" size={20} aria-hidden="true" />
          </div>
          <strong className="empty-state-title">公开示范目录暂时无法读取</strong>
          <p>{error}</p>
          <div className="empty-state-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setAttempt((n) => n + 1)}
            >
              <AppIcon name="refresh" size={14} aria-hidden="true" />
              <span>重试加载</span>
            </button>
          </div>
        </section>
      )}

      {!loading && !error && catalog && (
        <>
          <div className="demo-filter-bar">
            <div className="segmented" role="group" aria-label="按科研交付形态筛选">
              {CATEGORY_TABS.map((tab) => {
                const active = activeCategory === tab.key
                const label =
                  tab.key === 'all' ? `${tab.label} (${items.length})` : tab.label
                return (
                  <button
                    key={tab.key}
                    type="button"
                    className={active ? 'is-active' : undefined}
                    aria-pressed={active}
                    onClick={() => setActiveCategory(tab.key)}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="demo-gallery-grid">
            {filteredItems.map((item) => {
              const isNeedsReview = item.status === 'needs_review'
              const fourthLabel =
                item.stats.conflicted > 0 ? '跨源分歧' : '跨源印证'
              const fourthValue =
                item.stats.conflicted > 0
                  ? `${item.stats.conflicted} 处分歧`
                  : `${item.stats.corroborated || item.stats.uniqueSources} 独立源`

              return (
                <article
                  key={item.slug}
                  className="demo-card specular-card"
                  data-category={item.category}
                  data-status={item.status}
                >
                  <div className="demo-card-head">
                    <span className="badge">{item.categoryLabel}</span>
                    {isNeedsReview ? (
                      <span className="badge warning">
                        诚实待复核 · {item.stats.conflicted} 处分歧
                      </span>
                    ) : (
                      <span className="badge success">已通过门禁</span>
                    )}
                  </div>

                  <h2 className="demo-card-title">
                    <Link to={`/demo/${item.slug}`}>{item.title}</Link>
                  </h2>
                  <p className="demo-card-tagline">{item.tagline}</p>

                  <div className="demo-card-stats tabular" aria-label="证据核验指标">
                    <div className="demo-stat-cell">
                      <strong>{item.stats.verified}</strong>
                      <small>原文匹配</small>
                    </div>
                    <div className="demo-stat-cell">
                      <strong>{item.stats.semanticSupported}</strong>
                      <small>语义支持</small>
                    </div>
                    <div className="demo-stat-cell">
                      <strong>{item.citationCount}</strong>
                      <small>引文出处</small>
                    </div>
                    <div className="demo-stat-cell">
                      <strong>{fourthValue}</strong>
                      <small>{fourthLabel}</small>
                    </div>
                  </div>

                  <div className="demo-card-tags muted small" aria-label="多智能体工作流管线">
                    <AppIcon name="workflow" size={13} aria-hidden="true" />
                    <span className="mono">{item.stepLabels.join(' → ')}</span>
                  </div>

                  <div className="demo-card-foot">
                    <div className="demo-card-downloads" aria-label="样张直接下载">
                      {item.deliverables.map((d) => (
                        <a
                          key={d.url}
                          className="btn btn-secondary btn-sm demo-download-pill"
                          href={d.url}
                          download={d.filename}
                          title={`${d.label} (${formatBytes(d.bytes)})`}
                        >
                          <AppIcon name="download" size={12} aria-hidden="true" />
                          <span>{d.format}</span>
                        </a>
                      ))}
                      {item.mindmapCount > 0 && (
                        <Link
                          className="btn btn-secondary btn-sm demo-download-pill"
                          to={`/demo/${item.slug}?tab=mindmap`}
                          title={`查看 ${item.mindmapCount} 幅全景与分支导图`}
                        >
                          <AppIcon name="mindmap" size={12} aria-hidden="true" />
                          <span>导图 PNG</span>
                        </Link>
                      )}
                      <Link
                        className="btn btn-ghost btn-sm demo-download-pill"
                        to={`/demo/${item.slug}?tab=deliverables`}
                        title="查看与导出 Markdown 原稿"
                      >
                        <span>MD</span>
                      </Link>
                    </div>

                    <Link
                      to={`/demo/${item.slug}`}
                      className="btn btn-primary btn-sm demo-enter-btn"
                    >
                      <span>进入精读工作台 →</span>
                    </Link>
                  </div>
                </article>
              )
            })}
          </div>

          <footer className="demo-provenance-notice muted small">
            <AppIcon name="shield" size={13} aria-hidden="true" />
            <span>{catalog.notice}</span>
          </footer>
        </>
      )}
    </div>
  )
}
