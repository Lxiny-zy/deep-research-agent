import dictionaryUrl from '../assets/reader-words.json?url'

// Multiword research terms supplement (not replace) ECDICT's general-language senses.
const terms = new Map(Object.entries({
  'ablation study': '消融实验', 'confidence interval': '置信区间',
  'control group': '对照组', 'effect size': '效应量', 'ground truth': '真实标注；参考真值',
  'loss function': '损失函数', 'sample size': '样本量', 'standard deviation': '标准差',
  'training set': '训练集', 'test set': '测试集', 'validation set': '验证集',
  'regularization': '正则化', 'self-attention': '自注意力',
}))
let dictionary: Promise<Record<string, string>> | undefined

export function selectedTerm(raw: string) {
  if (raw.length > 100) return ''
  const term = raw.trim().toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, ' ')
  return /^[a-z]+(?:[-' ][a-z]+){0,4}$/.test(term) ? term : ''
}

export async function lookupReaderWord(term: string): Promise<string | null> {
  if (terms.has(term)) return terms.get(term)!
  // Only a static same-origin asset is loaded. The selected text never enters an HTTP request.
  dictionary ??= fetch(dictionaryUrl).then(async response => {
    if (!response.ok) throw new Error('暂时无法加载本地词表。')
    return await response.json() as Record<string, string>
  }).catch((error: unknown) => { dictionary = undefined; throw error })
  const entries = await dictionary
  return Object.hasOwn(entries, term) ? entries[term] : null
}
