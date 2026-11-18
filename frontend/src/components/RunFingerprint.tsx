import type { CSSProperties } from 'react'
import { lineGlow, stripFromSummary, tallyLines, thoughtHue } from '../lib/thoughtLines'

export interface RunFingerprintProps {
  spectrum?: readonly number[]
  finished: boolean
  elapsed?: number
  totalTokens?: number
}

function buildPassiveTicks(elapsed = 0, totalTokens = 0): number[] {
  const durNorm = Math.min(1, Math.log10(Math.max(1, elapsed + 1)) / 3.6)
  const tokNorm = Math.min(1, Math.log10(Math.max(1, totalTokens + 1)) / 5.4)
  const weights = [0.38, 0.62, 0.48, 0.84, 0.54, 0.72, 0.44, 0.66]
  return weights.map((base, idx) => {
    const mod = idx % 2 === 0 ? durNorm : tokNorm
    return Number((0.32 + base * (0.35 + 0.55 * mod)).toFixed(2))
  })
}

/**
 * 夫琅禾费光谱条码（Fraunhofer Spectral Barcode · Celestial Stage V2）：
 * 将每次科研任务的拆解子问题映射为光学狭缝内的垂直谱线——
 * 深海群青/蓝宝石亮线代表单源核验通过，翡翠峰线代表多源交叉印证，
 * 琥珀断口线代表证据缺口，绯红脉冲线代表检索进行中，底边微尺编码覆盖率。
 */
export default function RunFingerprint({
  spectrum,
  finished,
  elapsed,
  totalTokens,
}: RunFingerprintProps) {
  const lines = stripFromSummary(spectrum, finished)

  if (lines.length === 0) {
    const ticks = buildPassiveTicks(elapsed, totalTokens)
    return (
      <span className="run-print is-passive" aria-hidden="true" title="尚未生成子问题核验谱纹">
        <span className="run-print-slit">
          <span className="run-print-lines">
            {ticks.map((heightRatio, index) => (
              <i
                key={index}
                className="run-print-line is-ref"
                style={{ '--bar-h': heightRatio, '--i': index } as CSSProperties}
              />
            ))}
          </span>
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
                    '--h': thoughtHue(index, lines.length),
                    '--glow': lineGlow(line.verified),
                    '--bar-h': Number(barHeight.toFixed(2)),
                  } as CSSProperties
                }
              />
            )
          })}
        </span>
        <span className="run-print-meter">
          <i style={{ width: `${ratioPct}%` }} />
        </span>
      </span>
      <span className="run-print-count" aria-hidden="true">
        <b>{lit}</b>
        <span>/{lines.length}</span>
      </span>
    </span>
  )
}
