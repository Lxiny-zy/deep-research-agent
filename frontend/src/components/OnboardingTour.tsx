import { useState } from 'react'
import { createPortal } from 'react-dom'
import { AppIcon, type AppIconName } from './AppIcon'
import { OpticalMark } from './OpticalMark'
import { useDialogFocus } from '../hooks/useDialogFocus'

const steps: { icon: AppIconName; code: string; title: string; text: string }[] = [
  {
    icon: 'flask',
    code: '§ 01 · 立题与选型',
    title: '选定科研任务与命题',
    text: '覆盖课题调研、文献综述、论文精读与同行评审，可按需搭配项目资料库与检索策略；完成后可基于定稿继续生成汇报演示稿与思维导图。',
  },
  {
    icon: 'shield',
    code: '§ 02 · 原文对勘',
    title: '原文逐字核验与补证',
    text: '每条论断均与来源原文逐字比对并检验语义支持度；证据缺口自动触发补充检索，交付前再经引用、数值与学术文体门禁复核。',
  },
  {
    icon: 'download',
    code: '§ 03 · 同源成稿',
    title: '同源生成多格式交付',
    text: '定稿同源导出 Markdown、Word、PDF（含结构化对比表导出，并可基于报告继续生成演示稿与思维导图），完整留存于任务记录中供随时回查与追问。',
  },
]

export default function OnboardingTour({
  onClose,
  onComplete,
}: {
  onClose: () => void
  onComplete: () => void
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
