import { memo, useId, type CSSProperties } from 'react'
import { PAGE_VOICE } from '../lib/pageVoice'
import { tallyLines, type ThoughtLine } from '../lib/thoughtLines'

const STATE_TEXT = { lit: '已核验', dark: '缺证据', pending: '检索中' } as const

function evidenceText(line: ThoughtLine): string {
  if (line.state === 'lit') {
    const extra = line.candidates > line.verified ? `（候选 ${line.candidates} 条）` : ''
    return `${line.verified} 条发现通过逐字核验${extra}`
  }
  if (line.state === 'dark') {
    return line.candidates > 0 ? `候选 ${line.candidates} 条，均未通过核验` : '未找到可以核验的证据'
  }
  return '尚在检索'
}

function describe(line: ThoughtLine, index: number): string {
  const round = line.round > 0 ? `，第 ${line.round} 轮补证新增` : ''
  return `子问题 ${index + 1}${round}，${STATE_TEXT[line.state]}：${line.question}。${evidenceText(line)}`
}

/**
 * 取证账目：这次研究的每个子问题一行——序号、问题原文、刻度条、条数、状态。
 * 刻度条的实段是通过逐字核验的发现数，其后的淡段是提出过但未通过的候选；长度按本次
 * 各子问题中最多的候选数等比，所以行与行可以直接比较。缺证据的行不画实段，只留一道
 * 断口刻线；检索中的行是一条游走的虚线。亮暗只由证据决定，运行中随事件实时变化。
 */
function ResearchSpectrum({
  lines,
  live,
  conflictedCount = 0,
}: {
  lines: readonly ThoughtLine[]
  live: boolean
  conflictedCount?: number
}) {
  const headingId = useId()
  if (lines.length === 0) return null
  const tally = tallyLines(lines)
  const scale = Math.max(1, ...lines.map((line) => Math.max(line.verified, line.candidates)))
  const verifiedTotal = lines.reduce((sum, line) => sum + line.verified, 0)
  const unverifiedTotal = lines.reduce(
    (sum, line) => sum + Math.max(0, line.candidates - line.verified),
    0,
  )
  const verifiedWeight = Math.max(verifiedTotal, tally.lit)
  const pendingWeight = tally.pending
  const conflictWeight = conflictedCount + tally.dark
  const unverifiedWeight = unverifiedTotal
  const totalWeight = Math.max(
    1,
    verifiedWeight + pendingWeight + conflictWeight + unverifiedWeight,
  )

  return (
    <section
      className={`panel research-spectrum${live ? ' is-live' : ''}`}
      aria-labelledby={headingId}
    >
      <header className="research-spectrum-head">
        <div>
          <span className="panel-kicker">§ 子问题取证概览</span>
          <h2 id={headingId}>
            {lines.length} 个子问题
            <span className="is-lit">{tally.lit} 项已核验</span>
            {tally.dark > 0 && <span className="is-dark">{tally.dark} 项缺证据</span>}
            {tally.pending > 0 && <span className="is-pending">{tally.pending} 项检索中</span>}
          </h2>
        </div>
        <p className="research-spectrum-verse">{PAGE_VOICE.run.verse}</p>
      </header>

      <div className="fraunhofer-bar-wrap" aria-hidden="true">
        <div className="fraunhofer-scale">
          <span>0%</span>
          <span>25%</span>
          <span>50%</span>
          <span>75%</span>
          <span>100%</span>
        </div>
        <div className="fraunhofer-track">
          {verifiedWeight > 0 && (
            <span
              className="fraunhofer-seg is-verified"
              style={{ flexGrow: verifiedWeight / totalWeight }}
            />
          )}
          {pendingWeight > 0 && (
            <span
              className="fraunhofer-seg is-pending"
              style={{ flexGrow: pendingWeight / totalWeight }}
            />
          )}
          {conflictWeight > 0 && (
            <span
              className="fraunhofer-seg is-conflict"
              style={{ flexGrow: conflictWeight / totalWeight }}
            />
          )}
          {unverifiedWeight > 0 && (
            <span
              className="fraunhofer-seg is-unverified"
              style={{ flexGrow: unverifiedWeight / totalWeight }}
            />
          )}
        </div>
        <ul className="fraunhofer-legend">
          <li className="is-verified">
            <i />
            <span>已核验发现</span>
            <b>{verifiedTotal}</b>
          </li>
          <li className="is-pending">
            <i />
            <span>检索中</span>
            <b>{tally.pending}</b>
          </li>
          <li className="is-conflict">
            <i />
            <span>{conflictedCount > 0 ? '分歧 / 缺口' : '证据缺口'}</span>
            <b>{conflictWeight}</b>
          </li>
          <li className="is-unverified">
            <i />
            <span>未采用候选</span>
            <b>{unverifiedTotal}</b>
          </li>
        </ul>
      </div>

      <ol className="evidence-ledger">
        {lines.map((line, index) => {
          const verified = (line.verified / scale) * 100
          const candidates = (Math.max(line.candidates, line.verified) / scale) * 100
          const style = {
            '--verified': `${verified}%`,
            '--candidates': `${candidates}%`,
            '--order': index,
          } as CSSProperties
          return (
            <li
              key={index}
              className={`evidence-ledger-row is-${line.state}`}
              style={style}
              aria-label={describe(line, index)}
            >
              <span className="evidence-ledger-index" aria-hidden="true">
                {String(index + 1).padStart(2, '0')}
              </span>
              <div className="evidence-ledger-main" aria-hidden="true">
                <p className="evidence-ledger-question">
                  {line.question}
                  {line.round > 0 && (
                    <span className="evidence-ledger-round">第 {line.round} 轮补证</span>
                  )}
                </p>
                <span className="evidence-ledger-gauge">
                  <i className="evidence-ledger-candidates" />
                  <i className="evidence-ledger-verified" />
                </span>
              </div>
              <span className="evidence-ledger-count" aria-hidden="true">
                {line.state === 'lit' ? (
                  <>
                    <strong>{line.verified}</strong>
                    <small>
                      条已核验
                      {line.candidates > 0 && ` / 候选 ${Math.max(line.candidates, line.verified)}`}
                    </small>
                  </>
                ) : (
                  <small>{evidenceText(line)}</small>
                )}
              </span>
              <span className="evidence-ledger-state" aria-hidden="true">
                {STATE_TEXT[line.state]}
              </span>
            </li>
          )
        })}
      </ol>

      <p className="evidence-ledger-foot">
        <span>
          合计 <strong>{verifiedTotal}</strong> 条发现通过原文逐字核验
        </span>
        <span>实段为已核验，淡段为未通过的候选；长度按本次最多的一项等比</span>
      </p>
    </section>
  )
}

export default memo(ResearchSpectrum)
