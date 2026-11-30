/**
 * Split streaming Markdown into completed blocks plus the active tail block.
 * Splits on blank lines only when outside open fenced code blocks (``` / ~~~)
 * and outside open display-math blocks ($$), so memoized QaAnswerBody instances
 * for completed blocks do not re-parse on every delta flush.
 */
export function splitStreamingMarkdownBlocks(text: string): string[] {
  if (!text) return []
  const lines = text.split('\n')
  const blocks: string[] = []
  let current: string[] = []
  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0
  let inDisplayMath = false

  for (const rawLine of lines) {
    const line = rawLine.replace(/\r$/, '')
    const trimmed = line.trim()

    if (fenceChar !== null) {
      const closeMatch = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/)
      if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        fenceChar = null
        fenceLen = 0
      }
      current.push(line)
      continue
    }

    if (inDisplayMath) {
      if (trimmed === '$$' || trimmed.endsWith('$$')) {
        inDisplayMath = false
      }
      current.push(line)
      continue
    }

    if (trimmed === '') {
      if (current.length > 0) {
        blocks.push(current.join('\n'))
        current = []
      }
      continue
    }

    const openFence = line.match(/^ {0,3}(`{3,}|~{3,})/)
    if (openFence) {
      fenceChar = openFence[1][0] as '`' | '~'
      fenceLen = openFence[1].length
      current.push(line)
      continue
    }

    if (trimmed === '$$' || (trimmed.startsWith('$$') && !trimmed.endsWith('$$'))) {
      inDisplayMath = true
    }
    current.push(line)
  }

  if (current.length > 0) {
    blocks.push(current.join('\n'))
  }
  return blocks
}
