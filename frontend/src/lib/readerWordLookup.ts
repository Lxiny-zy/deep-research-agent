import dictionaryUrl from '../assets/reader-words.json?url'

// Research terms supplement (and, for the same headword, take precedence over) ECDICT's
// general-language senses. Weighted to computational spectral imaging (CASSI, DOE).
const terms = new Map(Object.entries({
  'ablation study': '消融实验', 'confidence interval': '置信区间',
  'control group': '对照组', 'effect size': '效应量', 'ground truth': '真实标注；参考真值',
  'loss function': '损失函数', 'sample size': '样本量', 'standard deviation': '标准差',
  'training set': '训练集', 'test set': '测试集', 'validation set': '验证集',
  'regularization': '正则化', 'self-attention': '自注意力',
  // Spectral imaging
  'spectral': '光谱的；谱的', 'spectrum': '光谱；谱', 'spectra': '光谱（spectrum 的复数）',
  'hyperspectral': '高光谱的', 'multispectral': '多光谱的',
  'hyperspectral image': '高光谱图像', 'hyperspectral imaging': '高光谱成像',
  'spectral imaging': '光谱成像', 'computational imaging': '计算成像',
  'spectral band': '光谱波段', 'band': '波段；频带；带', 'wavelength': '波长',
  'spectral resolution': '光谱分辨率', 'spatial resolution': '空间分辨率',
  'data cube': '数据立方体', 'datacube': '数据立方体', 'spectral cube': '光谱立方体', 'hypercube': '高光谱数据立方体',
  'snapshot': '快照；单次曝光', 'snapshot imaging': '快照式成像（单次曝光获取）',
  'snapshot compressive imaging': '快照压缩成像（SCI）',
  'coded aperture': '编码孔径', 'aperture': '孔径；光阑',
  'coded aperture snapshot spectral imaging': '编码孔径快照光谱成像（CASSI）',
  'compressive': '压缩的（压缩感知语境）', 'compressive sensing': '压缩感知', 'compressed sensing': '压缩感知',
  'compressive imaging': '压缩成像', 'sensing matrix': '感知矩阵', 'measurement matrix': '测量矩阵',
  'measurement': '测量；观测值', 'mask': '掩模；编码模板；面具', 'modulation': '调制', 'modulate': '调制',
  'dispersion': '色散', 'dispersive': '色散的', 'disperser': '色散元件', 'prism': '棱镜', 'grating': '光栅',
  'diffraction': '衍射', 'diffractive': '衍射的', 'diffractive optical element': '衍射光学元件（DOE）',
  'metasurface': '超表面', 'point spread function': '点扩散函数（PSF）', 'aberration': '像差',
  'chromatic aberration': '色差', 'focal length': '焦距', 'field of view': '视场', 'monochromatic': '单色的',
  'calibration': '标定；校准', 'detector': '探测器', 'spectrometer': '光谱仪', 'interferometer': '干涉仪',
  'filter array': '滤光片阵列', 'multispectral filter array': '多光谱滤光片阵列（MSFA）',
  'radiance': '辐亮度', 'reflectance': '反射率', 'illumination': '照明；光照', 'throughput': '光通量；吞吐量',
  'remote sensing': '遥感', 'spectral unmixing': '光谱解混', 'unmixing': '解混', 'endmember': '端元', 'abundance': '丰度',
  'demosaicing': '去马赛克', 'voxel': '体素',
  // Reconstruction and optimisation
  'reconstruction': '重建；重构', 'reconstruct': '重建；重构', 'forward model': '前向模型', 'imaging model': '成像模型',
  'inverse problem': '逆问题', 'ill-posed': '不适定的；病态的', 'prior': '先验；先前的', 'posterior': '后验',
  'unfolding': '展开（把迭代算法展开为网络层）', 'deep unfolding': '深度展开', 'unrolling': '展开（算法展开）',
  'algorithm unrolling': '算法展开', 'denoiser': '去噪器', 'denoising': '去噪', 'deconvolution': '反卷积',
  'total variation': '全变分', 'sparsity': '稀疏性', 'sparse': '稀疏的', 'low-rank': '低秩的', 'tensor': '张量',
  'norm': '范数；规范', 'proximal': '近端的', 'proximal gradient': '近端梯度', 'iterative': '迭代的',
  'alternating direction method of multipliers': '交替方向乘子法（ADMM）', 'fourier transform': '傅里叶变换',
  'end-to-end': '端到端的', 'end-to-end optimization': '端到端优化', 'differentiable': '可微的',
  'physics-based': '基于物理的', 'physics-informed': '物理信息约束的', 'super-resolution': '超分辨率',
  'downsampling': '下采样', 'upsampling': '上采样',
  // Learning and evaluation
  'encoder': '编码器', 'decoder': '解码器', 'transformer': 'Transformer（基于注意力的网络结构）；变压器',
  'attention mechanism': '注意力机制', 'convolution': '卷积', 'convolutional': '卷积的',
  'convolutional neural network': '卷积神经网络', 'backbone': '主干网络；骨干', 'fine-tuning': '微调',
  'overfitting': '过拟合', 'generalization': '泛化', 'benchmark': '基准；基准测试', 'baseline': '基线方法；基准',
  'state-of-the-art': '当前最先进的', 'ablation': '消融', 'quantitative': '定量的', 'qualitative': '定性的',
  'dataset': '数据集', 'inference': '推理；推断', 'epoch': '训练轮次；时期', 'learning rate': '学习率',
  'batch size': '批大小', 'mean squared error': '均方误差', 'signal-to-noise ratio': '信噪比',
  'peak signal-to-noise ratio': '峰值信噪比（PSNR）', 'structural similarity': '结构相似性（SSIM）',
  'spectral angle mapper': '光谱角制图（SAM）',
  // Reading aids
  'e.g': '例如', 'i.e': '即；也就是', 'et al': '等人', 'etc': '等等', 'cf': '参见；比较', 'vs': '对比；相对于',
  'w.r.t': '关于；相对于',
}))

// Only matched in capitals so that common words (doe, sam, gap) keep their ordinary sense.
const acronyms = new Map(Object.entries({
  CASSI: '编码孔径快照光谱成像', 'SD-CASSI': '单色散编码孔径快照光谱成像', 'DD-CASSI': '双色散编码孔径快照光谱成像',
  SCI: '快照压缩成像', DOE: '衍射光学元件', HSI: '高光谱图像；高光谱成像', MSI: '多光谱图像；多光谱成像',
  PSF: '点扩散函数', MSFA: '多光谱滤光片阵列', DMD: '数字微镜器件', SLM: '空间光调制器',
  PSNR: '峰值信噪比', SSIM: '结构相似性', SAM: '光谱角制图（光谱角距离）', ERGAS: '相对无量纲全局误差',
  RMSE: '均方根误差', MSE: '均方误差', SNR: '信噪比', ADMM: '交替方向乘子法', ISTA: '迭代收缩阈值算法',
  GAP: '广义交替投影', TV: '全变分', CNN: '卷积神经网络', NIR: '近红外', SWIR: '短波红外', VNIR: '可见光-近红外',
  FOV: '视场', RGB: '红绿蓝三通道（彩色图像）',
}))

type Dictionary = { words: Record<string, string>; forms: Record<string, string> }
export type ReaderWordEntry = { headword: string; text: string }
let dictionary: Promise<Dictionary> | undefined

// U+2010 hyphen, U+2011 non-breaking hyphen, U+2012 figure dash, U+2013 en dash, and look-alikes.
const HYPHENS = /[‐-–⁃﹣－]/g
const APOSTROPHES = /[‘’ʼ′]/g
const EDGE_PUNCTUATION = /^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu

/** Clean a PDF text-layer selection into a short Latin-letter term, or '' when it is not one. */
export function selectedTerm(raw: string) {
  if (raw.length > 100) return ''
  const term = raw.normalize('NFKC') // ligatures such as U+FB03 become plain letters
    .replace(/­\s*/g, '') // a soft hyphen only marks where a word was broken
    .replace(HYPHENS, '-').replace(APOSTROPHES, "'")
    .normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/-\s+/g, '-') // "recon-\nstruction": a hyphen at a line break
    .replace(/\s+/g, ' ').replace(EDGE_PUNCTUATION, '')
  return /^[A-Za-z]+(?:(?:[-' ]|\.(?=[A-Za-z]))[A-Za-z]+){0,4}$/.test(term) ? term : ''
}

const DOUBLED = /([b-df-hj-np-tv-z])\1$/
/** Regular English inflections, most likely first. Keep in sync with
 * `regular_lemmas` in scripts/build_reader_dictionary.py, which stores only the irregular rest. */
export function regularLemmas(word: string): string[] {
  const out: string[] = []
  const add = (stem: string, tail = '') => { if (stem.length >= 2) out.push(stem + tail) }
  const strip = (suffix: string, keep: number, tails: string[]) => {
    if (!word.endsWith(suffix)) return
    const stem = word.slice(0, word.length - suffix.length)
    if (keep) add(word.slice(0, word.length - suffix.length + keep))
    for (const tail of tails) add(stem, tail)
    if (DOUBLED.test(stem)) add(stem.slice(0, -1))
  }
  if (word.endsWith('ies')) add(word.slice(0, -3), 'y')
  if (word.endsWith('ied')) add(word.slice(0, -3), 'y')
  if (word.endsWith('ier')) add(word.slice(0, -3), 'y')
  if (word.endsWith('iest')) add(word.slice(0, -4), 'y')
  if (!word.endsWith('ss')) strip('s', 0, [''])
  strip('es', 0, [''])
  strip('ed', 1, [''])
  strip('ing', 0, ['e', ''])
  strip('er', 1, [''])
  strip('est', 1, [''])
  return out
}

function candidates(term: string): string[] {
  const variants = [term]
  if (term.endsWith("'s")) variants.push(term.slice(0, -2))
  else if (term.endsWith("'")) variants.push(term.slice(0, -1))
  const ordered = [...variants, ...variants.flatMap(regularLemmas)]
  // A hyphen across a line break may be typesetting; try the joined word only after the hyphenated one.
  const joined = term.includes('-') ? candidates(term.replace(/-/g, '')) : []
  return [...new Set([...ordered, ...joined])]
}

function acronym(term: string): ReaderWordEntry | null {
  if (!/^[A-Z][A-Z-]*[A-Z]s?$/.test(term)) return null
  for (const headword of [term, term.replace(/s$/, '')]) {
    const text = acronyms.get(headword)
    if (text) return { headword, text }
  }
  return null
}

function loadDictionary(): Promise<Dictionary> {
  // Only a static same-origin asset is loaded. The selected text never enters an HTTP request.
  dictionary ??= fetch(dictionaryUrl).then(async response => {
    if (!response.ok) throw new Error('暂时无法加载本地词表。')
    const data = await response.json() as Partial<Dictionary>
    if (!data || typeof data.words !== 'object' || typeof data.forms !== 'object') throw new Error('本地词表格式不对。')
    return data as Dictionary
  }).catch((error: unknown) => { dictionary = undefined; throw error })
  return dictionary
}

export async function lookupReaderEntry(term: string): Promise<ReaderWordEntry | null> {
  const found = acronym(term)
  if (found) return found
  const list = candidates(term.toLowerCase())
  for (const headword of list) {
    const text = terms.get(headword)
    if (text) return { headword, text }
  }
  if (!term) return null
  const { words, forms } = await loadDictionary()
  for (const headword of list) {
    if (Object.hasOwn(words, headword)) return { headword, text: words[headword] }
    const lemma = Object.hasOwn(forms, headword) ? forms[headword] : undefined
    if (lemma && Object.hasOwn(words, lemma)) return { headword: lemma, text: words[lemma] }
  }
  return null
}

export async function lookupReaderWord(term: string): Promise<string | null> {
  return (await lookupReaderEntry(term))?.text ?? null
}
