import '../styles/views/archive.css'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useInRouterContext, useSearchParams } from 'react-router-dom'
import { AppIcon, type AppIconName } from '../components/AppIcon'
import { Select } from '../components/Select'
import { useConfirm } from '../components/ConfirmDialog'
import EmptyState from '../components/EmptyState'
import OpticalMark from '../components/OpticalMark'
import PageHeader from '../components/PageHeader'
import Skeleton from '../components/Skeleton'
import { useToast } from '../components/ToastProvider'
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

function formatCorpusLabel(corpus: { name?: string | null; source_count?: number }) {
  const name = typeof corpus.name === 'string' && corpus.name.trim() ? corpus.name.trim() : '默认分组'
  return `${name} (${corpus.source_count ?? 0})`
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

function LibraryPageContent({
  requestedProject,
  onSelectProjectParam,
}: {
  requestedProject: string | null
  onSelectProjectParam?: (nextId: string) => void
}) {
  const confirm = useConfirm()
  const toast = useToast()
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
  const [pdfDragging, setPdfDragging] = useState(false)
  const [importing, setImporting] = useState(false)
  const [stoppingImport, setStoppingImport] = useState(false)
  const [importProgress, setImportProgress] = useState('')
  const [importError, setImportError] = useState('')
  const [chunkQuery, setChunkQuery] = useState('')
  const [error, setError] = useState('')
  const stopRequestedRef = useRef(false)

  useEffect(() => {
    if (!projects.data?.length) {
      if (projectId) setProjectId('')
      return
    }
    if (requestedProject && projects.data.some((item) => item.id === requestedProject)) {
      if (projectId !== requestedProject) {
        setProjectId(requestedProject)
        setCorpusId('')
        setSelectedSourceId('')
        setChunkQuery('')
      }
      return
    }
    if (!projectId || !projects.data.some((item) => item.id === projectId)) {
      setProjectId(projects.data[0].id)
    }
  }, [projectId, projects.data, requestedProject])

  const corpora = useCorpora(projectId || undefined)
  const activeCorpusId =
    corpusId && corpora.data?.some((item) => item.id === corpusId)
      ? corpusId
      : (corpora.data?.[0]?.id ?? '')

  useEffect(() => {
    if (activeCorpusId !== corpusId) {
      setCorpusId(activeCorpusId)
    }
  }, [activeCorpusId, corpusId])

  // No selected corpus (including a failed corpus-list request) is not an instruction
  // to display every source in the project under the current-corpus heading.
  const sources = useLibrarySources(
    activeCorpusId ? projectId || undefined : undefined,
    activeCorpusId || undefined,
  )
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
    if (sourceBusy(source.id)) return
    const ok = await confirm({
      title: '删除文献资料？',
      message: `删除文献资料「${source.title}」及其分块索引，此操作不可撤销。`,
      confirmLabel: '确认删除',
      tone: 'danger',
    })
    if (!ok) return
    setSourceActionError(null)
    try {
      await deleteSource.mutateAsync(source.id)
      if (selectedSourceId === source.id) {
        setSelectedSourceId('')
        setChunkQuery('')
      }
      toast.show({ tone: 'success', title: '已删除文献资料' })
    } catch (cause) {
      setSourceActionError({
        id: source.id,
        message: `删除失败：${cause instanceof Error ? cause.message : '请求未完成'}。资料仍保留，可重试。`,
      })
    }
  }
  const activeProject = projects.data?.find((item) => item.id === projectId)
  const selectedSource = sources.data?.find((item) => item.id === selectedSourceId)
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
      onSelectProjectParam?.(created.id)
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
      setError(cause instanceof Error ? cause.message : '文献分组创建失败')
    }
  }

  function stopImport() {
    if (!importing) return
    stopRequestedRef.current = true
    setStoppingImport(true)
  }

  async function importCurrentSource() {
    if (!projectId || !activeCorpusId || importing) return
    stopRequestedRef.current = false
    setStoppingImport(false)
    setImportError('')
    setImporting(true)
    setImportProgress('')
    try {
      if (importNeedsFile) {
        const failed: File[] = []
        const notStarted: File[] = []
        const errors: string[] = []
        let succeeded = 0
        for (const [index, file] of files.entries()) {
          if (stopRequestedRef.current) {
            notStarted.push(...files.slice(index))
            break
          }
          setImportProgress(`正在导入 ${index + 1}/${files.length}：${file.name}`)
          try {
            if (file.size > DOCUMENT_MAX_BYTES)
              throw new Error(`文件超过 ${DOCUMENT_LIMIT_LABEL} 限制`)
            const bytes = await file.arrayBuffer()
            const created = await importSource.mutateAsync({
              corpus_id: activeCorpusId,
              kind: 'pdf',
              title:
                files.length === 1 && sourceTitle.trim()
                  ? sourceTitle.trim()
                  : file.name.replace(/\.pdf$/i, ''),
              data_base64: bytesToBase64(new Uint8Array(bytes)),
              mime_type: file.type || 'application/pdf',
            })
            setSelectedSourceId(created.id)
            setChunkQuery('')
            succeeded += 1
          } catch (cause) {
            failed.push(file)
            errors.push(`${file.name}：${cause instanceof Error ? cause.message : '导入失败'}`)
          }
        }
        const remaining = [...failed, ...notStarted]
        setFiles(remaining)
        setImportError(errors.join('；'))
        if (notStarted.length > 0) {
          const failedPart = failed.length ? `，失败 ${failed.length} 个` : ''
          setImportProgress(
            `已停止：已完成 ${succeeded} 个${failedPart}，剩余 ${notStarted.length} 个未开始的文件已保留。`,
          )
        } else {
          setImportProgress(
            `成功导入 ${succeeded} 个文件，失败 ${failed.length} 个${failed.length ? '，可重试失败文件' : ''}。`,
          )
          if (!failed.length) setSourceTitle('')
        }
        return
      }
      const body: ImportSourceInput = {
        corpus_id: activeCorpusId,
        kind: mode,
        title: sourceTitle.trim(),
      }
      if (importNeedsUrl) body.origin_url = origin.trim()
      if (importNeedsText) body.text = sourceText
      const created = await importSource.mutateAsync(body)
      setSelectedSourceId(created.id)
      setChunkQuery('')
      setSourceTitle('')
      setOrigin('')
      setSourceText('')
    } catch (cause) {
      setImportError(cause instanceof Error ? cause.message : '文献资料导入失败')
    } finally {
      stopRequestedRef.current = false
      setStoppingImport(false)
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
          disabled={createProject.isPending || !projectName.trim()}
        >
          <AppIcon
            name={createProject.isPending ? 'loader' : 'plus'}
            size={14}
            className={createProject.isPending ? 'spin' : ''}
            aria-hidden="true"
          />
          {createProject.isPending ? '正在创建' : '创建项目'}
        </button>
      </div>
    </form>
  )

  return (
    <div className="stack page-stack library-page">
      <PageHeader page="library" title="资料库">
        上传论文、网页、DOI 或实验笔记，勾选纳入的片段可直接参与逐字核验。
      </PageHeader>

      {error && (
        <div className="alert error" role="alert">
          <AppIcon name="circle-x" size={15} aria-hidden="true" /> {error}
        </div>
      )}

      {projects.isError && <LoadError subject="研究项目" fetching={projects.isFetching} retry={() => void projects.refetch()} />}
      {projects.isLoading || (!activeProject && projects.data?.length) ? (
        <section className="panel specular-card" role="status" aria-label="正在读取研究项目">
          <Skeleton rows={5} />
        </section>
      ) : projects.isError && !activeProject ? null : !activeProject ? (
        <section className="panel library-onboarding specular-card anim-reveal">
          <div className="library-onboarding-copy">
            <span className="library-onboarding-icon" aria-hidden="true">
              <OpticalMark size={32} variant="emblem" />
            </span>
            <span className="atelier-kicker" aria-hidden="true">
              研究项目与文献管理
            </span>
            <h2>创建首个研究项目</h2>
            <p className="hint">
              按「研究项目 / 文献分组 / 文献资料」三级结构归集论文与网页；纳入的片段将与开放检索结果同权参与逐字核验。
            </p>
            <ol className="library-steps">
              <li>
                <strong>建立研究项目</strong>
                <span>定义课题名称、研究边界与文献分组。</span>
              </li>
              <li>
                <strong>导入文献资料</strong>
                <span>支持 PDF、DOI、网页、Markdown 与纯文本，自动解析页码与章节分块。</span>
              </li>
              <li>
                <strong>筛选纳入核验</strong>
                <span>逐条控制文献资料纳入或排除，在工作台与学术问答中直接参与证据核验。</span>
              </li>
            </ol>
          </div>
          {canEdit ? (
            <div className="library-onboarding-form">
              <h3>新建研究项目</h3>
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
          <aside className="library-projects" aria-label="研究项目">
            <div className="library-projects-head">
              <div>
                <span className="atelier-kicker" aria-hidden="true">
                  项目目录
                </span>
                <h2 className="panel-title">
                  研究项目 <small>{projects.data?.length ?? 0}</small>
                </h2>
              </div>
              {canEdit && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm icon-button"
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
                    onSelectProjectParam?.(project.id)
                    setCorpusId('')
                    setSelectedSourceId('')
                    setChunkQuery('')
                    setError('')
                    setImportError('')
                    setImportProgress('')
                    setSourceActionError(null)
                  }}
                >
                  <span className="library-project-pin" aria-hidden="true">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <span className="library-project-text">
                    <strong>{project.name}</strong>
                    <small>{project.source_count} 份文献资料</small>
                  </span>
                </button>
              ))}
            </div>
          </aside>

          <div className="library-main">
            <section className="library-summary specular-card anim-reveal">
              <div className="library-summary-head">
                <div>
                  <span className="atelier-kicker" aria-hidden="true">
                    研究项目概览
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
                  <dt>文献分组</dt>
                  <dd>{projectStats.corpora}</dd>
                </div>
                <div>
                  <dt>文献资料</dt>
                  <dd>{projectStats.sources}</dd>
                </div>
                <div>
                  <dt>参与研究</dt>
                  <dd>{projectStats.included}</dd>
                </div>
              </dl>
              <div className="library-corpus-bar" aria-label="文献分组选择">
                {corpora.isError && <LoadError subject="文献分组" fetching={corpora.isFetching} retry={() => void corpora.refetch()} />}
                <label className="field-label library-corpus-select" htmlFor="corpus-select">
                  当前文献分组
                  <Select
                    id="corpus-select"
                    leadingIcon={<AppIcon name="database" size={14} />}
                    disabled={importing || corpora.isLoading || !corpora.data?.length}
                    value={activeCorpusId}
                    onChange={(event) => {
                      setCorpusId(event.target.value)
                      setSelectedSourceId('')
                      setChunkQuery('')
                      setError('')
                      setImportError('')
                      setImportProgress('')
                      setSourceActionError(null)
                    }}
                  >
                    {corpora.isLoading && !corpora.data ? (
                      <option value="">正在加载分组…</option>
                    ) : corpora.isError ? (
                      <option value="">文献分组加载失败</option>
                    ) : !corpora.data?.length ? (
                      <option value="">暂无文献分组</option>
                    ) : (
                      corpora.data.map((corpus) => (
                        <option key={corpus.id} value={corpus.id}>
                          {formatCorpusLabel(corpus)}
                        </option>
                      ))
                    )}
                  </Select>
                </label>
                {canEdit && (
                  <form
                    className="library-add-corpus"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void addCorpus()
                    }}
                  >
                    <input
                      className="input"
                      value={corpusName}
                      onChange={(event) => setCorpusName(event.target.value)}
                      placeholder="新文献分组名称"
                      aria-label="新文献分组名称"
                    />
                    <button
                      type="submit"
                      className="btn btn-secondary"
                      title="创建文献分组"
                      aria-label="创建文献分组"
                      disabled={!corpusName.trim() || createCorpus.isPending}
                    >
                      <AppIcon name="plus" size={15} aria-hidden="true" />
                      新建分组
                    </button>
                  </form>
                )}
              </div>
            </section>

            {canEdit && activeCorpusId && (
              <section className="library-importer specular-card anim-reveal" aria-labelledby="library-import-title">
                <div className="panel-header">
                  <div>
                    <span className="atelier-kicker" aria-hidden="true">
                      文献资料导入
                    </span>
                    <h2 className="panel-title" id="library-import-title">
                      导入文献资料
                    </h2>
                    <span className="hint">导入后自动提取正文、分块并生成页码与章节定位。</span>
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
                        setImportError('')
                      }}
                    >
                      <AppIcon name={item.icon} size={14} aria-hidden="true" />
                      {item.label}
                    </button>
                  ))}
                </div>
                <form
                  onSubmit={(event) => {
                    event.preventDefault()
                    void importCurrentSource()
                  }}
                >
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
                          disabled={importing}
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
                          disabled={importing}
                          onChange={(event) => setSourceText(event.target.value)}
                          placeholder="粘贴完整正文，导入后自动分块并生成定位信息"
                        />
                      </label>
                    )}
                    {importNeedsFile && (
                      <div className="library-import-wide stack">
                        <label className="field-label library-file-drop">
                          PDF 文件（支持多选，每个最大 {DOCUMENT_LIMIT_LABEL}；批量按文件名命名）
                          <span
                            className={`library-file-box${files.length ? ' has-files' : ''}${pdfDragging ? ' is-dragging' : ''}`}
                            onDragOver={(event) => {
                              if (importing) return
                              if (event.dataTransfer.types.includes('Files')) {
                                event.preventDefault()
                                setPdfDragging(true)
                              }
                            }}
                            onDragLeave={(event) => {
                              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                                setPdfDragging(false)
                              }
                            }}
                            onDrop={(event) => {
                              if (importing || !event.dataTransfer.files.length) return
                              event.preventDefault()
                              setPdfDragging(false)
                              const dropped = Array.from(event.dataTransfer.files).filter(
                                (file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name),
                              )
                              if (!dropped.length) {
                                setImportError('仅支持拖入 PDF 格式文件。')
                                return
                              }
                              setImportError('')
                              setFiles(dropped)
                              setImportProgress('')
                            }}
                          >
                            <span className="library-file-emblem" aria-hidden="true">
                              <AppIcon name="download" size={18} />
                            </span>
                            <span className="library-file-copy">
                              <strong>
                                {files.length
                                  ? files.map((file) => file.name).join('、')
                                  : '选择或拖入 PDF 文献文件'}
                              </strong>
                              <small>
                                {files.length
                                  ? `已就绪 ${files.length} 份 PDF · 逐份提取章节与页码锚点`
                                  : `单文件上限 ${DOCUMENT_LIMIT_LABEL} · 自动提取正文与定位`}
                              </small>
                            </span>
                            <input
                              type="file"
                              multiple
                              disabled={importing}
                              accept="application/pdf,.pdf"
                              onChange={(event) => {
                                setImportError('')
                                setFiles(Array.from(event.target.files ?? []))
                                setImportProgress('')
                                event.target.value = ''
                              }}
                            />
                          </span>
                        </label>
                        {files.length > 0 && (
                          <div className="row between gap-sm" aria-label="已选 PDF 文件">
                            <div className="row gap-sm" style={{ flexWrap: 'wrap' }}>
                              {files.map((file, idx) => (
                                <span key={`${file.name}-${idx}`} className="chip">
                                  {file.name}
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm icon-button"
                                    aria-label={`移除文件 ${file.name}`}
                                    disabled={importing}
                                    onClick={() =>
                                      setFiles((current) => current.filter((_, i) => i !== idx))
                                    }
                                  >
                                    <AppIcon name="x" size={12} aria-hidden="true" />
                                  </button>
                                </span>
                              ))}
                            </div>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              disabled={importing}
                              onClick={() => {
                                setFiles([])
                                setImportProgress('')
                                setImportError('')
                              }}
                            >
                              清空已选
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  {importError && (
                    <div className="alert error" role="alert">
                      <AppIcon name="circle-x" size={15} aria-hidden="true" /> {importError}
                    </div>
                  )}
                  <div className="library-form-actions">
                    {importProgress && (
                      <span className="library-import-status" role="status">
                        {importProgress}
                      </span>
                    )}
                    {importing && importNeedsFile && files.length > 1 && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={stoppingImport}
                        onClick={stopImport}
                      >
                        <AppIcon
                          name={stoppingImport ? 'loader' : 'stop'}
                          size={14}
                          className={stoppingImport ? 'spin' : ''}
                          aria-hidden="true"
                        />
                        {stoppingImport ? '当前文件完成后停止…' : '停止后续导入'}
                      </button>
                    )}
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={
                        importing ||
                        (importNeedsUrl && !origin.trim()) ||
                        (importNeedsText && !sourceText.trim()) ||
                        (importNeedsFile && !files.length)
                      }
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
                </form>
              </section>
            )}

            <section className="library-sources specular-card anim-reveal" aria-labelledby="library-sources-title">
              <div className="panel-header">
                <div>
                  <span className="atelier-kicker" aria-hidden="true">
                    文献资料列表
                  </span>
                  <h2 className="panel-title" id="library-sources-title">
                    文献资料 <small>{sources.data?.length ?? 0}</small>
                  </h2>
                </div>
              </div>
              {sources.isLoading && <Skeleton rows={3} />}
              {sources.isError && <LoadError subject="文献资料" fetching={sources.isFetching} retry={() => void sources.refetch()} />}
              {!sources.isLoading && !sources.isError && !corpora.isError && sources.data?.length === 0 && (
                <EmptyState
                  icon="file-search"
                  title="当前文献分组为空"
                  description="在上方导入网页、DOI、文本、Markdown 或 PDF 文献资料。"
                />
              )}
              {sources.data && sources.data.length > 0 && (
                <div className="library-source-list booktabs">
                  {sources.data.map((source) => {
                    const open = source.id === selectedSourceId
                    const display = sourceDisplay(source)
                    const busy = sourceBusy(source.id)
                    const actionError =
                      sourceActionError?.id === source.id ? sourceActionError.message : ''
                    const normalizedChunkQuery = chunkQuery.trim().toLowerCase()
                    const allChunks = open ? (chunks.data ?? []) : []
                    const filteredChunks = normalizedChunkQuery
                      ? allChunks.filter(
                          (chunk) =>
                            chunk.content.toLowerCase().includes(normalizedChunkQuery) ||
                            (chunk.section ?? '').toLowerCase().includes(normalizedChunkQuery) ||
                            chunk.locator.toLowerCase().includes(normalizedChunkQuery),
                        )
                      : allChunks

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
                            onClick={() => {
                              setSelectedSourceId(open ? '' : source.id)
                              setChunkQuery('')
                            }}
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
                                className="btn btn-secondary btn-sm"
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
                                title="删除文献资料"
                                aria-label={`删除文献资料 ${source.title}`}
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
                            <div className="library-chunks-head">
                              <div className="library-chunks-title-group">
                                <span>原文片段预览</span>
                                {chunks.data && (
                                  <small className="muted tabular">
                                    {filteredChunks.length}/{chunks.data.length} 段
                                  </small>
                                )}
                              </div>
                              <div className="library-chunks-controls">
                                <input
                                  type="search"
                                  className="input input-sm library-chunks-filter"
                                  aria-label="筛选原文片段"
                                  placeholder="输入关键词过滤片段或章节…"
                                  value={chunkQuery}
                                  onChange={(event) => setChunkQuery(event.target.value)}
                                />
                                {(selectedSource.origin_url || selectedSource.content_hash) && (
                                  <details className="library-source-tech-meta">
                                    <summary>技术元数据</summary>
                                    <div className="library-source-tech-popover">
                                      {selectedSource.origin_url && (
                                        <div>原始地址：{selectedSource.origin_url}</div>
                                      )}
                                      {selectedSource.content_hash && (
                                        <div>内容校验指纹：{selectedSource.content_hash}</div>
                                      )}
                                    </div>
                                  </details>
                                )}
                              </div>
                            </div>
                            <div className="library-chunks-scroll">
                              {chunks.isLoading && <Skeleton rows={3} />}
                              {chunks.isError && <LoadError subject="原文片段" fetching={chunks.isFetching} retry={() => void chunks.refetch()} />}
                              {!chunks.isError && chunks.data?.length === 0 && (
                                <p className="hint">这份文献资料还没有可用的原文片段。</p>
                              )}
                              {!chunks.isError &&
                                (chunks.data?.length ?? 0) > 0 &&
                                filteredChunks.length === 0 && (
                                  <p className="hint">未找到包含「{chunkQuery}」的原文片段。</p>
                                )}
                              {filteredChunks.map((chunk) => (
                                <article key={chunk.id} className="source-chunk">
                                  <header>
                                    <span className="source-chunk-locator">
                                      <b>#{String(chunk.ordinal + 1).padStart(2, '0')}</b>
                                      <span>{chunk.locator}</span>
                                      {chunk.section && <em>{chunk.section}</em>}
                                    </span>
                                  </header>
                                  <p>{chunk.content}</p>
                                </article>
                              ))}
                            </div>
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

function LibraryPageWithRouter() {
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedProject = searchParams.get('project')
  const syncProjectParam = useCallback(
    (nextId: string) => {
      setSearchParams(
        (prev) => {
          const updated = new URLSearchParams(prev)
          updated.set('project', nextId)
          return updated
        },
        { replace: true },
      )
    },
    [setSearchParams],
  )
  return (
    <LibraryPageContent
      requestedProject={requestedProject}
      onSelectProjectParam={syncProjectParam}
    />
  )
}

export default function LibraryPage() {
  const inRouter = useInRouterContext()
  return inRouter ? <LibraryPageWithRouter /> : <LibraryPageContent requestedProject={null} />
}
