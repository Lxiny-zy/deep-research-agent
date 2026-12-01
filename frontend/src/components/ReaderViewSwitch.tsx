export type ReaderSide = 'original' | 'translation'

export default function ReaderViewSwitch({ value, onChange }: {
  value: ReaderSide
  onChange: (side: ReaderSide) => void
}) {
  return <div className="reader-translation-mobile" role="group" aria-label="对照阅读视图">
    {(['original', 'translation'] as const).map(side => (
      <button type="button" key={side} className={`reader-tab${value === side ? ' is-active' : ''}`}
        aria-pressed={value === side} onClick={() => onChange(side)}>
        {side === 'original' ? '查看原文' : '查看译文'}
      </button>
    ))}
  </div>
}
