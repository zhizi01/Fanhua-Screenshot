import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import type {
  OcrParagraph,
  TranslationCapabilities,
  TranslationDirection,
  TranslationMode,
  TranslationProgress,
  TranslationResult,
} from '../shared'

export type TranslatedParagraph = TranslationResult['paragraphs'][number] & { direction: TranslationDirection }
function failureMessage(cause: unknown, fallback: string) {
  if (!(cause instanceof Error)) return fallback
  return cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') || fallback
}

/** Chinese characters count as words; mostly-Chinese text translates to English. */
function detectDirection(text: string): TranslationDirection | undefined {
  const han = (text.match(/\p{Script=Han}/gu) || []).length
  const words = (text.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g) || []).length
  if (!han && !words) return undefined
  return han >= words ? 'zh-en' : 'en-zh'
}

export interface TranslationViewState {
  open: boolean
  busy: boolean
  checking: boolean
  available: boolean
  reason: string
  mode: TranslationMode
  overlay: boolean
  error: string
  notice: string
  status: string
  completed: number
  total: number
  results: Record<string, TranslatedParagraph>
  activeIds: string[]
  /** Paragraphs already in the target language (or without words); shown unchanged. */
  skippedIds: string[]
}

/** Translation is preview state only. It never enters image layers or exports.
 * Opening translation translates every paragraph automatically; edited
 * paragraphs are re-translated after a short pause. */
export function useParagraphTranslation(paragraphs: Ref<OcrParagraph[]>, imageId: () => string | undefined) {
  const open = ref(false)
  const overlay = ref(true)
  const running = ref(false)
  const checking = ref(false)
  const canceling = ref(false)
  const capabilities = ref<TranslationCapabilities>()
  const mode = ref<TranslationMode>('auto')
  const error = ref('')
  const notice = ref('')
  const status = ref('')
  const completed = ref(0)
  const total = ref(0)
  const results = ref<Record<string, TranslatedParagraph>>({})
  const activeIds = ref<string[]>([])
  const pending = new Set<string>()
  let active:
    | {
        requestId: string
        direction: TranslationDirection
        imageId?: string
        source: Map<string, string>
        base: number
      }
    | undefined
  let generation = 0
  let capabilityRequest = 0
  let disposed = false
  let unsubscribe: (() => void) | undefined
  let cancelPromise: Promise<void> | undefined
  let pumpTimer = 0
  let previousTexts = new Map<string, string>()

  function directionFor(paragraph: OcrParagraph): TranslationDirection | undefined {
    if (!paragraph.text.trim()) return undefined
    const detected = detectDirection(paragraph.text)
    return detected && (mode.value === 'auto' || detected === mode.value) ? detected : undefined
  }
  function isCurrent(paragraph: OcrParagraph) {
    const result = results.value[paragraph.id]
    return !!result && result.sourceText === paragraph.text && result.direction === directionFor(paragraph)
  }
  const skippedIds = computed(() =>
    paragraphs.value.filter(item => item.text.trim() && !directionFor(item)).map(item => item.id),
  )

  const state = computed<TranslationViewState>(() => ({
    open: open.value,
    busy: running.value || canceling.value,
    checking: checking.value,
    available:
      !!capabilities.value?.available &&
      (mode.value === 'auto'
        ? capabilities.value.directions.length > 0
        : capabilities.value.directions.includes(mode.value)),
    reason: !window.fanhua ? '本地翻译需在桌面版运行。' : capabilities.value?.reason || '本地中英翻译暂不可用。',
    mode: mode.value,
    overlay: overlay.value,
    error: error.value,
    notice: notice.value,
    status: canceling.value ? '正在停止翻译…' : status.value,
    completed: completed.value,
    total: total.value,
    results: results.value,
    activeIds: activeIds.value,
    skippedIds: skippedIds.value,
  }))

  async function refreshCapabilities() {
    const request = ++capabilityRequest
    checking.value = true
    try {
      const result = window.fanhua?.getTranslationCapabilities
        ? await window.fanhua.getTranslationCapabilities()
        : { available: false, directions: [], reason: '本地翻译需在桌面版运行。' }
      if (request === capabilityRequest && !disposed) capabilities.value = result
    } catch (cause) {
      if (request === capabilityRequest && !disposed)
        capabilities.value = {
          available: false,
          directions: [],
          reason: failureMessage(cause, '无法读取本地翻译模型，请重试。'),
        }
    } finally {
      if (request === capabilityRequest && !disposed) checking.value = false
    }
  }

  async function cancel(showNotice = true) {
    generation++
    clearTimeout(pumpTimer)
    pumpTimer = 0
    pending.clear()
    const request = active
    active = undefined
    activeIds.value = []
    running.value = false
    if (request && showNotice) notice.value = '已停止，已完成的译文已保留。'
    if (!request) return cancelPromise
    canceling.value = true
    cancelPromise = Promise.resolve(window.fanhua?.cancelTranslation(request.requestId))
      .then(() => undefined)
      .catch(() => {
        if (!disposed) error.value = '停止翻译失败，请稍后重试。'
      })
      .finally(() => {
        canceling.value = false
        cancelPromise = undefined
        if (pending.size && !pumpTimer) schedule(0)
      })
    return cancelPromise
  }

  function reset() {
    void cancel(false)
    previousTexts = new Map()
    results.value = {}
    completed.value = 0
    total.value = 0
    error.value = ''
    notice.value = ''
  }

  function accepts(requestId: string, resultDirection: TranslationDirection) {
    return (
      !disposed &&
      !!active &&
      active.requestId === requestId &&
      active.direction === resultDirection &&
      active.imageId === imageId()
    )
  }
  function acceptParagraph(paragraph: TranslationResult['paragraphs'][number], direction: TranslationDirection) {
    if (active?.source.get(paragraph.id) !== paragraph.sourceText) return
    if (paragraphs.value.find(item => item.id === paragraph.id)?.text !== paragraph.sourceText) return
    results.value = { ...results.value, [paragraph.id]: { ...paragraph, direction } }
  }
  function progress(event: TranslationProgress) {
    if (!active || !accepts(event.requestId, event.direction)) return
    completed.value = active.base + event.completed
    status.value = event.status === 'loading' ? '正在加载本地翻译模型…' : '正在本机翻译…'
    if (event.paragraph) acceptParagraph(event.paragraph, event.direction)
  }

  function schedule(delay: number) {
    clearTimeout(pumpTimer)
    pumpTimer = window.setTimeout(() => {
      pumpTimer = 0
      void pump()
    }, delay)
  }
  function enqueue(ids: string[], delay = 0) {
    for (const id of ids) pending.add(id)
    if (open.value) schedule(delay)
  }

  /** Translate queued paragraphs, one request per detected direction. */
  async function pump() {
    if (running.value || canceling.value || disposed || !open.value || !pending.size) return
    const token = ++generation
    error.value = ''
    if (!capabilities.value?.available) await refreshCapabilities()
    if (token !== generation || disposed || !open.value) return
    if (!window.fanhua || !capabilities.value?.available) {
      pending.clear()
      error.value = state.value.reason
      return
    }
    const groups = new Map<TranslationDirection, { id: string; text: string }[]>()
    for (const item of paragraphs.value) {
      if (!pending.has(item.id)) continue
      const direction = directionFor(item)
      if (!direction || isCurrent(item)) continue
      if (!groups.has(direction)) groups.set(direction, [])
      groups.get(direction)!.push({ id: item.id, text: item.text })
    }
    pending.clear()
    const missing = [...groups.keys()].filter(direction => !capabilities.value!.directions.includes(direction))
    for (const direction of missing) groups.delete(direction)
    if (missing.length)
      error.value = `缺少${missing.map(direction => (direction === 'en-zh' ? '英译中' : '中译英')).join('、')}模型，相关段落未翻译。`
    if (!groups.size) return
    const count = [...groups.values()].reduce((sum, list) => sum + list.length, 0)
    notice.value = ''
    running.value = true
    completed.value = 0
    total.value = count
    status.value = '正在准备本地翻译…'
    try {
      for (const [direction, list] of groups) {
        if (token !== generation) return
        const request = { requestId: crypto.randomUUID(), direction, paragraphs: list }
        active = {
          requestId: request.requestId,
          direction,
          imageId: imageId(),
          source: new Map(list.map(item => [item.id, item.text])),
          base: completed.value,
        }
        activeIds.value = list.map(item => item.id)
        const result = await window.fanhua.translateParagraphs(request)
        if (!accepts(result.requestId, result.direction)) return
        result.paragraphs.forEach(paragraph => acceptParagraph(paragraph, direction))
        completed.value = active.base + list.length
      }
      notice.value = `已完成 ${count} 段翻译。`
    } catch (cause) {
      if (token === generation && !disposed) error.value = failureMessage(cause, '翻译失败，请重试。')
    } finally {
      if (token === generation) {
        active = undefined
        activeIds.value = []
        running.value = false
        if (pending.size && !pumpTimer) schedule(0)
      }
    }
  }

  /** Translate everything that does not yet have an up-to-date translation. */
  function translateAll() {
    enqueue(paragraphs.value.filter(item => !isCurrent(item)).map(item => item.id))
  }
  /** Explicitly translate again, replacing existing translations. */
  async function retranslate(id?: string) {
    if (!open.value) open.value = true
    error.value = ''
    if (running.value && (!id || activeIds.value.includes(id))) await cancel(false)
    const ids = paragraphs.value.filter(item => !id || item.id === id).map(item => item.id)
    const retained = { ...results.value }
    for (const item of ids) delete retained[item]
    results.value = retained
    enqueue(ids)
  }

  async function setOpen(value: boolean) {
    open.value = value
    if (!value) {
      await cancel(false)
      return
    }
    error.value = ''
    await refreshCapabilities()
    if (open.value) translateAll()
  }
  function changeMode(value: TranslationMode) {
    if (value === mode.value) return
    reset()
    mode.value = value
    if (open.value) translateAll()
  }
  function setOverlay(value: boolean) {
    overlay.value = value
  }

  watch(
    () => paragraphs.value.map(item => [item.id, item.text]),
    () => {
      const current = new Map(paragraphs.value.map(item => [item.id, item.text]))
      const changed = [...current].filter(([id, text]) => previousTexts.get(id) !== text).map(([id]) => id)
      const edit = changed.length === 1 && previousTexts.has(changed[0]!)
      previousTexts = current
      const retained = Object.fromEntries(
        Object.entries(results.value).filter(([id, result]) => current.get(id) === result.sourceText),
      )
      if (Object.keys(retained).length !== Object.keys(results.value).length) results.value = retained
      if (active && [...active.source].some(([id, sourceText]) => current.get(id) !== sourceText)) {
        // Restart the interrupted batch together with the edited text.
        const interrupted = [...active.source.keys()]
        void cancel(false)
        enqueue(interrupted, 900)
      }
      // Wait for typing to pause before re-translating a manually edited paragraph.
      if (changed.length) enqueue(changed, edit ? 900 : 0)
    },
    { flush: 'sync' },
  )
  watch(imageId, reset)
  onMounted(() => {
    unsubscribe = window.fanhua?.onTranslationProgress?.(progress)
  })
  onBeforeUnmount(() => {
    disposed = true
    capabilityRequest++
    void cancel(false)
    clearTimeout(pumpTimer)
    unsubscribe?.()
  })
  return { state, setOpen, retranslate, cancel, reset, changeMode, setOverlay }
}
