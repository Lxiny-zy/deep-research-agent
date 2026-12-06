import type { CSSProperties } from 'react'
import { lineGlow, stripFromSummary, tallyLines } from '../lib/thoughtLines'

export interface RunFingerprintProps {
  spectrum?: readonly number[]
  finished: boolean
  elapsed?: number
  totalTokens?: number
}

/**
 * 子问题取证覆盖条码（Evidence Coverage Strip）：
 * 将每次科研任务的拆解子问题映射为垂直覆盖刻线，底边微尺编码核验覆盖率；
 * 无真实子问题数据时仅显示中性空态，不生成伪条码。
 */
export default function RunFingerprint({
  spectrum,
  finished,
}: RunFingerprintProps) {
  const lines = stripFromSummary(spectrum, finished)

  if (lines.length === 0) {
    return (
      <span className="run-print is-passive" aria-hidden="true" title="暂无子问题取证数据">
        <span className="run-print-slit">
          <span
            className="run-print-empty-rule"
            style={{
              borderTop: '1px dashed var(--border-strong)',
              display: 'block',
              width: '100%',
            }}
          />
        </span>
        <span className="run-print-count is-muted">—</span>
      </span>
    )
  }

  const { lit, dark, pending } = tallyLines(lines)
  const totalVerified = lines.reduce((sum, item) => sum + item.verified, 0)
  const ratioPct = Math.round((lit / lines.length) * 100)
  const label =
    `${lines.length} 个子问题，${lit} 项已核验` +
    (totalVerified > 0 ? `（${totalVerified} 条证据）` : '') +
    (dark ? `，${dark} 项缺证据` : '') +
    (pending ? `，${pending} 项检索中` : '')

  return (
    <span
      className={`run-print${lines.length > 12 ? ' is-dense' : ''}`}
      role="img"
      aria-label={`取证覆盖：${label}`}
      title={label}
    >
      <span className="run-print-slit" aria-hidden="true">
        <span className="run-print-lines">
          {lines.map((line, index) => {
            const barHeight =
              line.state === 'lit'
                ? 0.66 + 0.34 * Math.min(1, (line.verified - 1) / 3)
                : line.state === 'dark'
                  ? 0.78
                  : 0.44
            return (
              <i
                key={index}
                className={`run-print-line is-${line.state}${line.verified >= 2 ? ' is-multi' : ''}`}
                style={
                  {
                    '--i': index,
                    '--glow': lineGlow(line.verified),
                    '--bar-h': Number(barHeight.toFixed(2)),
                  } as CSSProperties
                }
              />
            )
          })}
        </span>
        <span className="run-print-meter">
          <i style={{ transform: `scaleX(${ratioPct / 100})` }} />
        </span>
      </span>
      <span className="run-print-count" aria-hidden="true">
        <b>{lit}</b>
        <span>/{lines.length}</span>
      </span>
    </span>
  )
}
