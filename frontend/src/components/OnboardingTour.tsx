import { useState } from 'react'
import { createPortal } from 'react-dom'
import { AppIcon, type AppIconName } from './AppIcon'
import { OpticalMark } from './OpticalMark'
import { useDialogFocus } from '../hooks/useDialogFocus'

const steps: { icon: AppIconName; code: string; title: string; text: string }[] = [
  {
    icon: 'flask',
    code: '§ 01 · 立题',
    title: '选定科研任务与命题',
    text: '覆盖课题调研、文献综述、论文精读与同行评审，可按需搭配项目资料库与检索策略；完成后可基于定稿继续生成汇报演示稿与思维导图。',
  },
  {
    icon: 'shield',
    code: '§ 03 · 求证',
    title: '原文逐字核验与补证',
    text: '每条论断均与来源原文逐字比对并检验语义支持度；证据缺口自动触发补充检索，交付前再经引用、数值与学术文体门禁复核。',
  },
  {
    icon: 'download',
    code: '§ 05 · 归档',
    title: '同源生成多格式交付',
    text: '定稿同源导出 Markdown、Word、PDF（含结构化对比表导出，并可基于报告继续生成演示稿与思维导图），完整留存于任务记录中供随时回查与追问。',
  },
]

export default function OnboardingTour({
  onClose,
  onComplete,
  onExploreDemo,
}: {
  onClose: () => void
  onComplete: () => void
  onExploreDemo?: () => void
}) {
  const [step, setStep] = useState(0)
  const ref = useDialogFocus(onClose)
  const last = step === steps.length - 1
  return createPortal(
    <div className="welcome-tour-backdrop">
      <section
        ref={ref}
        className="welcome-tour"
        role="dialog"
        aria-modal="true"
        aria-labelledby="welcome-tour-title"
        tabIndex={-1}
      >
        <div className="welcome-tour-topline">
          <span className="welcome-tour-step">
            第 {step + 1} 步，共 {steps.length} 步
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-sm icon-button"
            onClick={onClose}
            aria-label="跳过引导"
            title="跳过引导"
          >
            <AppIcon name="x" size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="welcome-tour-visual-row" aria-hidden="true">
          <div className="welcome-tour-visual">
            <AppIcon name={steps[step].icon} size={24} strokeWidth={1.7} />
          </div>
          <span className="welcome-tour-mark">
            <OpticalMark size={22} variant="glyph" />
            <span>{steps[step].code}</span>
          </span>
        </div>
        <div className="welcome-tour-copy" aria-live="polite" aria-atomic="true">
          <h2 id="welcome-tour-title">{steps[step].title}</h2>
          <p>{steps[step].text}</p>
        </div>
        <div className="welcome-tour-preview row gap-sm" aria-hidden="true">
          {step === 0 && (
            <>
              <span className="chip">文献综述</span>
              <span className="chip">课题调研</span>
              <span className="chip">论文精读</span>
              <span className="chip">同行评审</span>
              <span className="badge info">公开库 + 私域资料库</span>
            </>
          )}
          {step === 1 && (
            <>
              <span className="badge success">[1,2] 已交叉印证</span>
              <span className="badge">[3] 单源原文匹配</span>
              <span className="badge error">[4] 跨源分歧保留</span>
            </>
          )}
          {step === 2 && (
            <>
              <span className="format-chip">Markdown</span>
              <span className="format-chip">Word</span>
              <span className="format-chip">PDF</span>
              <span className="format-chip">PPTX</span>
              <span className="format-chip">知识导图</span>
            </>
          )}
        </div>
        <div
          className="welcome-tour-progress"
          role="progressbar"
          aria-label="引导进度"
          aria-valuemin={1}
          aria-valuemax={steps.length}
          aria-valuenow={step + 1}
          aria-valuetext={`第 ${step + 1} 步，共 ${steps.length} 步`}
        >
          {steps.map((_, index) => (
            <i key={index} className={index <= step ? 'active' : ''} />
          ))}
        </div>
        <div className="welcome-tour-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            跳过
          </button>
          <div className="row gap-sm">
            {step > 0 && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setStep(step - 1)}
              >
                <AppIcon name="arrow-left" size={15} aria-hidden="true" />
                上一步
              </button>
            )}
            {last && onExploreDemo && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={onExploreDemo}
              >
                <AppIcon name="sparkles" size={15} aria-hidden="true" />
                浏览公开示范
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => (last ? onComplete() : setStep(step + 1))}
            >
              {last ? '开始使用' : '下一步'}
              <AppIcon name="arrow-right" size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>
    </div>,
    document.body,
  )
}
