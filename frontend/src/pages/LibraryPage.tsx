import '../styles/views/archive.css'
import { useEffect, useMemo, useState } from 'react'
import { AppIcon, type AppIconName } from '../components/AppIcon'
import EmptyState from '../components/EmptyState'
import OpticalMark from '../components/OpticalMark'
import PageHeader from '../components/PageHeader'
import Skeleton from '../components/Skeleton'
import { useConfig } from '../hooks/useConfig'
import {
  useCorpora,
  useCreateCorpus,
  useCreateProject,
  useDeleteLibrarySource,
  useImportSource,
  useLibrarySources,
  useProjects,
  useSetSourceStatus,
  useSourceChunks,
} from '../hooks/useLibrary'
import type { ImportSourceInput, LibrarySource, LibrarySourceKind } from '../types'
import { DOCUMENT_LIMIT_LABEL, DOCUMENT_MAX_BYTES } from '../lib/uploadLimits'

const SOURCE_MODES: Array<{ value: LibrarySourceKind; label: string; icon: AppIconName }> = [
  { value: 'url', label: '网页', icon: 'external' },
  { value: 'doi', label: 'DOI', icon: 'book' },
  { value: 'text', label: '文本', icon: 'file' },
  { value: 'markdown', label: 'Markdown', icon: 'braces' },
  { value: 'pdf', label: 'PDF', icon: 'file-search' },
]

const KIND_ICON: Partial<Record<string, AppIconName>> = {
  pdf: 'file-search',
  doi: 'book',
  url: 'external',
  markdown: 'braces',
  text: 'file',
}

function formatSize(chars: number) {
  return chars >= 10_000 ? `${(chars / 10_000).toFixed(1)} 万字` : `${chars.toLocaleString()} 字符`
}

/**
 * 解析说明（如超长 PDF 只读了前若干页）在 metadata.parse_notice 里；后端为了让检索与引用
 * 也带上它，把同一句拼在了标题末尾。列表里单独显示说明，标题去掉这段重复后缀。
 */
function sourceDisplay(source: LibrarySource) {
  const raw = source.metadata?.parse_notice
  const notice = typeof raw === 'string' ? raw.trim() : ''
  const suffix = notice ? `（${notice}）` : ''
  const title =
    suffix && source.title.endsWith(suffix) && source.title.length > suffix.length
      ? source.title.slice(0, -suffix.length)
      : source.title
  return { title, notice }
}

function LoadError({ subject, retry, fetching }: { subject: string; retry: () => void; fetching: boolean }) {
  return <div className="alert error" role="alert">
    {subject}加载失败，无法确认最新内容。
    <button type="button" className="btn btn-secondary btn-sm" onClick={retry} disabled={fetching}>
      {fetching ? '正在重试…' : `重试加载${subject}`}
    </button>
  </div>
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let index = 0; index < bytes.length; index += step) {
    binary += String.fromCharCode(...bytes.subarray(index, index + step))
  }
  return btoa(binary)
}

export default function LibraryPage() {
  const config = useConfig()
  const canEdit = config.data?.access?.role !== 'reader'
  const projects = useProjects()
  const createProject = useCreateProject()
  const [projectId, setProjectId] = useState('')
  const [corpusId, setCorpusId] = useState('')
  const [selectedSourceId, setSelectedSourceId] = useState('')
  const [projectName, setProjectName] = useState('')
  const [projectDescription, setProjectDescription] = useState('')
  const [showProjectForm, setShowProjectForm] = useState(false)
  const [corpusName, setCorpusName] = useState('')
  const [mode, setMode] = useState<LibrarySourceKind>('url')
  const [sourceTitle, setSourceTitle] = useState('')
  const [origin, setOrigin] = useState('')
  const [sourceText, setSourceText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [importing, setImporting] = useState(false)
  const [importProgress, setImportProgress] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (!projectId && projects.data?.length) setProjectId(projects.data[0].id)
    if (projectId && projects.data && !projects.data.some((item) => item.id === projectId)) {
      setProjectId(projects.data[0]?.id ?? '')
    }
  }, [projectId, projects.data])

  const corpora = useCorpora(projectId || undefined)
  useEffect(() => {
    if (!corpusId && corpora.data?.length) setCorpusId(corpora.data[0].id)
    if (corpusId && corpora.data && !corpora.data.some((item) => item.id === corpusId)) {
      setCorpusId(corpora.data[0]?.id ?? '')
    }
  }, [corpusId, corpora.data])

  // No selected corpus (including a failed corpus-list request) is not an instruction
  // to display every source in the project under the current-corpus heading.
  const sources = useLibrarySources(corpusId ? projectId || undefined : undefined, corpusId || undefined)
  const chunks = useSourceChunks(projectId || undefined, selectedSourceId || undefined)
  const createCorpus = useCreateCorpus(projectId || undefined)
  const importSource = useImportSource(projectId || undefined)
  const setStatus = useSetSourceStatus(projectId || undefined)
  const deleteSource = useDeleteLibrarySource(projectId || undefined)
  // 单条来源的纳入/排除、删除失败提示，显示在出错的那一行下面。
  const [sourceActionError, setSourceActionError] = useState<{ id: string; message: string } | null>(
    null,
  )
  const sourceBusy = (sourceId: string) =>
    (setStatus.isPending && setStatus.variables?.sourceId === sourceId) ||
    (deleteSource.isPending && deleteSource.variables === sourceId)

  function toggleSourceStatus(source: LibrarySource) {
    if (sourceBusy(source.id)) return
    const action = source.status === 'included' ? '排除' : '纳入'
    setSourceActionError(null)
    setStatus.mutate(
      { sourceId: source.id, status: source.status === 'included' ? 'excluded' : 'included' },
      {
        onError: (cause) =>
          setSourceActionError({
            id: source.id,
            message: `${action}失败：${cause instanceof Error ? cause.message : '请求未完成'}。状态未改变，可重试。`,
          }),
      },
    )
  }

  async function removeSource(source: LibrarySource) {
    if (sourceBusy(source.id) || !window.confirm(`删除来源“${source.title}”？`)) return
    setSourceActionError(null)
    try {
      await deleteSource.mutateAsync(source.id)
      if (selectedSourceId === source.id) setSelectedSourceId('')
    } catch (cause) {
      setSourceActionError({
        id: source.id,
        message: `删除失败：${cause instanceof Error ? cause.message : '请求未完成'}。来源仍保留，可重试。`,
      })
    }
  }
  const activeProject = projects.data?.find((item) => item.id === projectId)
  const selectedSource = sources.data?.find((item) => item.id === selectedSourceId)
  const busy = createProject.isPending || createCorpus.isPending || importSource.isPending
  const importNeedsFile = mode === 'pdf'
  const importNeedsUrl = mode === 'url' || mode === 'doi'
  const importNeedsText = mode === 'text' || mode === 'markdown'
  const projectStats = useMemo(
    () => ({
      sources: activeProject?.source_count ?? 0,
      included: activeProject?.included_source_count ?? 0,
      corpora: activeProject?.corpus_count ?? 0,
    }),
    [activeProject],
  )

  async function addProject() {
    if (!projectName.trim()) return
    setError('')
    try {
      const created = await createProject.mutateAsync({
        name: projectName.trim(),
        description: projectDescription.trim(),
      })
      setProjectId(created.id)
      setCorpusId('')
      setProjectName('')
      setProjectDescription('')
      setShowProjectForm(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '项目创建失败')
    }
  }

  async function addCorpus() {
    if (!corpusName.trim() || !projectId) return
    setError('')
    try {
      const created = await createCorpus.mutateAsync({ name: corpusName.trim() })
      setCorpusId(created.id)
      setCorpusName('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '资料库创建失败')
    }
  }

  async function importCurrentSource() {
    if (!projectId || !corpusId || importing) return
    setError('')
    setImporting(true)
    setImportProgress('')
    try {
      if (importNeedsFile) {
        const failed: File[] = []
        const errors: string[] = []
        let succeeded = 0
        for (const [index, file] of files.entries()) {
          setImportProgress(`正在导入 ${index + 1}/${files.length}：${file.name}`)
          try {
            if (file.size > DOCUMENT_MAX_BYTES)
              throw new Error(`文件超过 ${DOCUMENT_LIMIT_LABEL} 限制`)
            const created = await importSource.mutateAsync({
              corpus_id: corpusId,
              kind: 'pdf',
              title:
                files.length === 1 && sourceTitle.trim()
                  ? sourceTitle.trim()
                  : file.name.replace(/\.pdf$/i, ''),
              data_base64: bytesToBase64(new Uint8Array(await file.arrayBuffer())),
              mime_type: file.type || 'application/pdf',
            })
            setSelectedSourceId(created.id)
            succeeded += 1
          } catch (cause) {
            failed.push(file)
            errors.push(`${file.name}：${cause instanceof Error ? cause.message : '导入失败'}`)
          }
        }
        setFiles(failed)
        setError(errors.join('；'))
        setImportProgress(
          `成功导入 ${succeeded} 个文件，失败 ${failed.length} 个${failed.length ? '，可重试失败文件' : ''}。`,
        )
        if (!failed.length) setSourceTitle('')
        return
      }
      const body: ImportSourceInput = {
        corpus_id: corpusId,
        kind: mode,
        title: sourceTitle.trim(),
      }
      if (importNeedsUrl) body.origin_url = origin.trim()
      if (importNeedsText) body.text = sourceText
      const created = await importSource.mutateAsync(body)
      setSelectedSourceId(created.id)
      setSourceTitle('')
      setOrigin('')
      setSourceText('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '来源导入失败')
    } finally {
      setImporting(false)
    }
  }

  const projectForm = (
    <form
      className="library-project-form"
      onSubmit={(event) => {
        event.preventDefault()
        void addProject()
      }}
    >
      <label className="field-label" htmlFor="project-name">
        项目名称
        <input
          id="project-name"
          className="input"
          value={projectName}
          onChange={(event) => setProjectName(event.target.value)}
          placeholder="例如：光谱成像路线调研"
          autoFocus={showProjectForm}
        />
      </label>
      <label className="field-label" htmlFor="project-description">
        项目说明
        <textarea
          id="project-description"
          className="input textarea"
          rows={3}
          value={projectDescription}
          onChange={(event) => setProjectDescription(event.target.value)}
          placeholder="研究范围或交付目标"
        />
      </label>
      <div className="library-form-actions">
        {activeProject && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setShowProjectForm(false)}
          >
            取消
          </button>
        )}
        <button
          type="submit"
          className="btn btn-primary btn-sm"
          disabled={busy || !projectName.trim()}
        >
          <AppIcon
            name={busy ? 'loader' : 'plus'}
            size={14}
            className={busy ? 'spin' : ''}
            aria-hidden="true"
          />
          {busy ? '正在创建' : '创建项目'}
        </button>
      </div>
    </form>
  )

  return (
    <div className="stack page-stack library-page">
      <PageHeader page="library" title="资料库">
        按研究课题归集论文、网页、DOI 与实验笔记；标记为纳入的文献片段将与开放检索结果同权参与逐字核验。
      </PageHeader>

      {error && (
        <div className="alert error" role="alert">
          <AppIcon name="circle-x" size={15} aria-hidden="true" /> {error}
        </div>
      )}

      {projects.isError && <LoadError subject="研究项目" fetching={projects.isFetching} retry={() => void projects.refetch()} />}
      {projects.isLoading || (!activeProject && projects.data?.length) ? (
        <section className="panel" role="status" aria-label="正在读取研究项目">
          <Skeleton rows={5} />
        </section>
      ) : projects.isError && !activeProject ? null : !activeProject ? (
        <section className="panel library-onboarding has-crop-marks">
          <div className="library-onboarding-copy">
            <span className="library-onboarding-icon" aria-hidden="true">
              <OpticalMark size={32} variant="emblem" />
            </span>
            <span className="atelier-kicker" aria-hidden="true">
              § 私有语料典藏馆
            </span>
            <h2>创建首个课题文献库</h2>
            <p className="hint">
              按研究项目统一管理原始文献、分块摘录与纳入状态，为专题综述、课题调研与学术问答提供可信私有语料。
            </p>
            <ol className="library-steps">
              <li>
                <strong>立项归档</strong>
                <span>定义课题名称、研究边界与预期目标。</span>
              </li>
              <li>
                <strong>导入文献</strong>
                <span>支持 PDF、DOI、网页、Markdown 与纯文本，自动解析页码与章节分块。</span>
              </li>
              <li>
                <strong>筛选入证</strong>
                <span>逐条控制文献纳入或排除，在工作台与问答中直接参与证据核验。</span>
              </li>
            </ol>
          </div>
          {canEdit ? (
            <div className="library-onboarding-form">
              <h3>新建项目</h3>
              {projectForm}
            </div>
          ) : (
            <div className="library-onboarding-form library-readonly">
              <AppIcon name="lock" size={20} aria-hidden="true" />
              <h3>当前为只读权限</h3>
              <p className="hint">请联系管理员创建或分配研究项目。</p>
            </div>
          )}
        </section>
      ) : (
        <div className="library-layout">
          <aside className="atelier-loupe library-projects" aria-label="研究项目">
            <div className="library-projects-head">
              <div>
                <span className="atelier-kicker" aria-hidden="true">
                  § 课题目录
                </span>
                <h2 className="panel-title">
                  研究项目 <small>{projects.data?.length ?? 0}</small>
                </h2>
              </div>
              {canEdit && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm icon-button"
                  title="新建项目"
                  aria-label="新建项目"
                  aria-expanded={showProjectForm}
                  onClick={() => setShowProjectForm((value) => !value)}
                >
                  <AppIcon name={showProjectForm ? 'x' : 'plus'} size={15} aria-hidden="true" />
                </button>
              )}
            </div>
            {canEdit && showProjectForm && (
              <div className="library-projects-form">{projectForm}</div>
            )}
            <div className="library-project-list">
              {projects.data?.map((project, index) => (
                <button
                  type="button"
                  key={project.id}
                  className={`library-project${project.id === projectId ? ' is-active' : ''}`}
                  aria-current={project.id === projectId ? 'true' : undefined}
                  disabled={importing}
                  onClick={() => {
                    setProjectId(project.id)
                    setCorpusId('')
                    setSelectedSourceId('')
                  }}
                >
                  <span className="library-project-pin" aria-hidden="true">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <span className="library-project-text">
                    <strong>{project.name}</strong>
                    <small>{project.source_count} 个来源</small>
                  </span>
                </button>
              ))}
            </div>
          </aside>

          <div className="library-main">
            <section className="panel library-summary has-crop-marks">
              <div className="library-summary-head">
                <div>
                  <span className="atelier-kicker" aria-hidden="true">
                    § 课题语料总览
                  </span>
                  <h2>{activeProject.name}</h2>
                  <p className="hint">{activeProject.description || '尚未填写项目说明'}</p>
                </div>
                <code className="library-vault-stamp" aria-hidden="true">
                  {activeProject.id.slice(0, 8)}
                </code>
              </div>
              <dl className="library-stats">
                <div>
                  <dt>资料库</dt>
                  <dd>{projectStats.corpora}</dd>
                </div>
                <div>
                  <dt>来源</dt>
                  <dd>{projectStats.sources}</dd>
                </div>
                <div>
                  <dt>参与研究</dt>
                  <dd>{projectStats.included}</dd>
                </div>
              </dl>
              <div className="library-corpus-bar" aria-label="资料库选择">
                {corpora.isError && <LoadError subject="资料库目录" fetching={corpora.isFetching} retry={() => void corpora.refetch()} />}
                <label className="field-label library-corpus-select" htmlFor="corpus-select">
                  当前资料库
                  <span className="select-with-icon">
                    <AppIcon name="database" size={15} aria-hidden="true" />
                    <select
                      id="corpus-select"
                      disabled={importing}
                      className="input"
                      value={corpusId}
                      onChange={(event) => {
                        setCorpusId(event.target.value)
                        setSelectedSourceId('')
                      }}
                    >
                      {corpora.data?.map((corpus) => (
                        <option key={corpus.id} value={corpus.id}>
                          {corpus.name} ({corpus.source_count})
                        </option>
                      ))}
                    </select>
                  </span>
                </label>
                {canEdit && (
                  <div className="library-add-corpus">
                    <input
                      className="input"
                      value={corpusName}
                      onChange={(event) => setCorpusName(event.target.value)}
                      placeholder="新资料库名称"
                      aria-label="新资料库名称"
                    />
                    <button
                      type="button"
                      className="btn"
                      title="创建资料库"
                      aria-label="创建资料库"
                      disabled={!corpusName.trim() || createCorpus.isPending}
                      onClick={() => void addCorpus()}
                    >
                      <AppIcon name="plus" size={15} aria-hidden="true" />
                      新建
                    </button>
                  </div>
                )}
              </div>
            </section>

            {canEdit && corpusId && (
              <section className="panel library-importer" aria-labelledby="library-import-title">
                <div className="panel-header">
                  <div>
                    <span className="atelier-kicker" aria-hidden="true">
                      § 文献采集与入库
                    </span>
                    <h2 className="panel-title" id="library-import-title">
                      导入来源
                    </h2>
                    <span className="hint">导入后自动提取正文、分块并生成定位信息。</span>
                  </div>
                </div>
                <div className="segmented-control library-modes" aria-label="来源类型">
                  {SOURCE_MODES.map((item) => (
                    <button
                      type="button"
                      key={item.value}
                      className={mode === item.value ? 'active' : ''}
                      aria-pressed={mode === item.value}
                      disabled={importing}
                      onClick={() => {
                        setMode(item.value)
                        setFiles([])
                        setImportProgress('')
                      }}
                    >
                      <AppIcon name={item.icon} size={14} aria-hidden="true" />
                      {item.label}
                    </button>
                  ))}
                </div>
                <div className="library-import-grid">
                  <label className="field-label">
                    标题
                    <input
                      className="input"
                      value={sourceTitle}
                      disabled={importing || files.length > 1}
                      onChange={(event) => setSourceTitle(event.target.value)}
                      placeholder="可留空，系统会尝试识别"
                    />
                  </label>
                  {importNeedsUrl && (
                    <label className="field-label">
                      {mode === 'doi' ? 'DOI' : 'HTTPS 地址'}
                      <input
                        className="input"
                        value={origin}
                        onChange={(event) => setOrigin(event.target.value)}
                        placeholder={
                          mode === 'doi' ? '10.xxxx/xxxxx' : 'https://example.org/report'
                        }
                      />
                    </label>
                  )}
                  {importNeedsText && (
                    <label className="field-label library-import-wide">
                      正文
                      <textarea
                        className="input textarea"
                        rows={6}
                        value={sourceText}
                        onChange={(event) => setSourceText(event.target.value)}
                        placeholder="粘贴完整正文，导入后自动分块并生成定位信息"
                      />
                    </label>
                  )}
                  {importNeedsFile && (
                    <label className="field-label library-import-wide library-file-drop">
                      PDF 文件（支持多选，每个最大 {DOCUMENT_LIMIT_LABEL}；批量按文件名命名）
                      <span className={`library-file-box${files.length ? ' has-files' : ''}`}>
                        <span className="library-file-emblem" aria-hidden="true">
                          <AppIcon name="download" size={18} />
                        </span>
                        <span className="library-file-copy">
                          <strong>
                            {files.length
                              ? files.map((file) => file.name).join('、')
                              : '选择或拖入 PDF 标本文件'}
                          </strong>
                          <small>
                            {files.length
                              ? `已就绪 ${files.length} 份 PDF · 逐份提取章节与页码锚点`
                              : `上限 ${DOCUMENT_LIMIT_LABEL}/份 · 自动计算 SHA-256 指纹`}
                          </small>
                        </span>
                        <input
                          type="file"
                          multiple
                          disabled={importing}
                          accept="application/pdf,.pdf"
                          onChange={(event) => {
                            setFiles(Array.from(event.target.files ?? []))
                            setImportProgress('')
                            event.target.value = ''
                          }}
                        />
                      </span>
                    </label>
                  )}
                </div>
                <div className="library-form-actions">
                  {importProgress && (
                    <span className="library-import-status" role="status">
                      {importProgress}
                    </span>
                  )}
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={
                      importing ||
                      (importNeedsUrl && !origin.trim()) ||
                      (importNeedsText && !sourceText.trim()) ||
                      (importNeedsFile && !files.length)
                    }
                    onClick={() => void importCurrentSource()}
                  >
                    <AppIcon
                      name={importing ? 'loader' : 'plus'}
                      size={15}
                      className={importing ? 'spin' : ''}
                      aria-hidden="true"
                    />
                    {importing ? '正在提取与分块…' : '导入资料库'}
                  </button>
                </div>
              </section>
            )}

            <section className="panel library-sources" aria-labelledby="library-sources-title">
              <div className="panel-header">
                <div>
                  <span className="atelier-kicker" aria-hidden="true">
                    § 文献标本台账
                  </span>
                  <h2 className="panel-title" id="library-sources-title">
                    来源审核 <small>{sources.data?.length ?? 0}</small>
                  </h2>
                </div>
              </div>
              {sources.isLoading && <Skeleton rows={3} />}
              {sources.isError && <LoadError subject="文献列表" fetching={sources.isFetching} retry={() => void sources.refetch()} />}
              {!sources.isLoading && !sources.isError && !corpora.isError && sources.data?.length === 0 && (
                <EmptyState
                  icon="file-search"
                  title="当前资料库为空"
                  description="导入网页、DOI、文本、Markdown 或 PDF。"
                />
              )}
              {sources.data && sources.data.length > 0 && (
                <div className="library-source-list">
                  {sources.data.map((source) => {
                    const open = source.id === selectedSourceId
                    const hashShort = source.content_hash ? source.content_hash.slice(0, 12) : ''
                    const display = sourceDisplay(source)
                    const busy = sourceBusy(source.id)
                    const actionError =
                      sourceActionError?.id === source.id ? sourceActionError.message : ''
                    return (
                      <article
                        key={source.id}
                        className={`library-source${open ? ' is-open' : ''}`}
                      >
                        <div className="library-source-row">
                          <button
                            type="button"
                            className="library-source-open"
                            aria-expanded={open}
                            onClick={() => setSelectedSourceId(open ? '' : source.id)}
                          >
                            <span className="library-source-icon" aria-hidden="true">
                              <AppIcon name={KIND_ICON[source.kind] ?? 'book'} size={16} />
                            </span>
                            <span className="library-source-text">
                              <strong title={source.title}>{display.title}</strong>
                              {display.notice && (
                                <small className="library-source-notice">
                                  <AppIcon name="alert" size={12} aria-hidden="true" />
                                  <span>{display.notice}</span>
                                </small>
                              )}
                              <small className="library-source-meta">
                                <span className="library-kind-stamp">
                                  {source.kind.toUpperCase()}
                                </span>
                                <span>{formatSize(source.char_count)}</span>
                                <span>{source.chunk_count} 个片段</span>
                                {hashShort && (
                                  <code
                                    className="library-hash-stamp"
                                    title={`SHA-256: ${source.content_hash}`}
                                  >
                                    SHA-256 · {hashShort}
                                  </code>
                                )}
                              </small>
                            </span>
                            <AppIcon
                              name={open ? 'chevron-down' : 'chevron-right'}
                              size={15}
                              className="library-source-chevron"
                              aria-hidden="true"
                            />
                          </button>
                          <span
                            className={`badge ${source.status === 'included' ? 'success' : 'muted'}`}
                          >
                            {source.status === 'included' ? '参与研究' : '已排除'}
                          </span>
                          {canEdit && (
                            <div className="library-source-actions">
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                disabled={busy}
                                aria-busy={setStatus.isPending && setStatus.variables?.sourceId === source.id}
                                onClick={() => toggleSourceStatus(source)}
                              >
                                <AppIcon
                                  name={source.status === 'included' ? 'eye-off' : 'eye'}
                                  size={14}
                                  aria-hidden="true"
                                />
                                {source.status === 'included' ? '排除' : '纳入'}
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm icon-button danger"
                                title="删除来源"
                                aria-label={`删除来源 ${source.title}`}
                                disabled={busy}
                                aria-busy={deleteSource.isPending && deleteSource.variables === source.id}
                                onClick={() => void removeSource(source)}
                              >
                                <AppIcon name="trash" size={14} aria-hidden="true" />
                              </button>
                            </div>
                          )}
                        </div>
                        {actionError && (
                          <p className="alert error library-source-error" role="alert">
                            <AppIcon name="circle-x" size={14} aria-hidden="true" />
                            <span>{actionError}</span>
                          </p>
                        )}
                        {open && selectedSource && (
                          <div
                            className="library-chunks"
                            aria-label={`${selectedSource.title} 的原文片段`}
                          >
                            <div className="library-chunks-head" aria-hidden="true">
                              <span>§ 原文分块检视</span>
                              {selectedSource.origin_url && (
                                <span className="library-chunks-origin">
                                  {selectedSource.origin_url}
                                </span>
                              )}
                            </div>
                            {chunks.isLoading && <Skeleton rows={3} />}
                            {chunks.isError && <LoadError subject="原文片段" fetching={chunks.isFetching} retry={() => void chunks.refetch()} />}
                            {!chunks.isError && chunks.data?.length === 0 && (
                              <p className="hint">这个来源还没有可用的原文片段。</p>
                            )}
                            {chunks.data?.map((chunk) => (
                              <article key={chunk.id} className="source-chunk">
                                <header>
                                  <span className="source-chunk-locator">
                                    <b>#{String(chunk.ordinal + 1).padStart(2, '0')}</b>
                                    <span>{chunk.locator}</span>
                                    {chunk.section && <em>{chunk.section}</em>}
                                  </span>
                                  <code title={`SHA-256: ${chunk.content_hash}`}>
                                    SHA-256 · {chunk.content_hash.slice(0, 10)}
                                  </code>
                                </header>
                                <p>{chunk.content}</p>
                              </article>
                            ))}
                          </div>
                        )}
                      </article>
                    )
                  })}
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  )
}
