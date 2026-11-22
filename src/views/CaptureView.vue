<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  Aperture,
  Check,
  Copy,
  Crosshair,
  LoaderCircle,
  Maximize2,
  MousePointer2,
  RotateCcw,
  Send,
  X,
} from 'lucide-vue-next'
import type { CaptureAction, CaptureContext, Rect, WindowRegion } from '../shared'
import {
  RESIZE_HANDLES,
  clampPoint,
  containsPoint,
  dragRect,
  hitSelection,
  isDrag,
  moveRect,
  pixelSize,
  resizeRect,
  sameRect,
  windowAtPoint,
} from '../capture/geometry'
import type { Point, ResizeHandle } from '../capture/geometry'

interface Gesture {
  kind: 'draw' | 'move' | 'resize'
  handle?: ResizeHandle
  origin: Point
  active: boolean
  rect: Rect | null
  title: string
}
interface Pixel {
  x: number
  y: number
  r: number
  g: number
  b: number
}

const ZOOM_COLUMNS = 23
const ZOOM_ROWS = 15
const ZOOM_CELL = 8
const HANDLE_CURSORS: Record<ResizeHandle, string> = {
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
}
const ARROW_STEPS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
}
const ACTION_PROGRESS: Record<CaptureAction, string> = {
  edit: '正在截取',
  copy: '正在复制',
  localsend: '正在发送到 LocalSend',
}

const context = ref<CaptureContext | null>(null)
const stage = ref<HTMLElement>()
const toolbar = ref<HTMLElement>()
const magnifier = ref<HTMLElement>()
const zoomCanvas = ref<HTMLCanvasElement>()
const pointer = ref<Point | null>(null)
const pointerInside = ref(false)
const gesture = ref<Gesture | null>(null)
const busy = ref(false)
const busyAction = ref<CaptureAction>('edit')
const error = ref('')
const hoveredWindow = ref<WindowRegion | null>(null)
const selected = ref<Rect | null>(null)
const selectedTitle = ref('')
const viewport = ref({ width: window.innerWidth, height: window.innerHeight })
const pixelRatio = ref(window.devicePixelRatio || 1)
const toolbarSize = ref({ width: 0, height: 0 })
const magnifierSize = ref({ width: 0, height: 0 })
const sourceReady = ref(false)
const pixel = ref<Pixel | null>(null)
const colorFormat = ref<'hex' | 'rgb'>('hex')
const copiedColor = ref('')
const isDesktop = Boolean(window.fanhua)
let activePointerId: number | null = null
let unmounted = false
let contextRevision = 0
let unsubscribe: (() => void) | undefined
let source: { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } | null = null
let paintFrame = 0
let copiedTimer = 0
let focusRequestedAt = 0
let pendingNudge = { dx: 0, dy: 0 }
let nudging = false

const fullRect = computed<Rect | null>(() =>
  context.value ? { x: 0, y: 0, width: context.value.width, height: context.value.height } : null,
)
const currentRect = computed(() => selected.value || hoveredWindow.value || (pointer.value ? fullRect.value : null))
const selectionStyle = computed(() => (currentRect.value ? rectStyle(currentRect.value) : {}))
const size = computed(() => {
  const c = context.value
  return c && currentRect.value ? pixelSize(currentRect.value, c.width, c.height, c.pixelWidth, c.pixelHeight) : null
})
const label = computed(() =>
  selected.value ? selectedTitle.value || '自由框选' : hoveredWindow.value?.title || '整个屏幕',
)
const labelStyle = computed(() => {
  if (!currentRect.value || !context.value) return {}
  const rect = currentRect.value
  return {
    left: `${Math.max(1, Math.min(80, (rect.x / context.value.width) * 100))}%`,
    top: `${Math.max(8, (rect.y / context.value.height) * window.innerHeight - 38)}px`,
  }
})
const shades = computed<Rect[]>(() => {
  if (!context.value) return []
  const { width, height } = context.value
  const r = currentRect.value
  if (!r) return []
  return [
    { x: 0, y: 0, width, height: r.y },
    { x: 0, y: r.y, width: r.x, height: r.height },
    { x: r.x + r.width, y: r.y, width: width - r.x - r.width, height: r.height },
    { x: 0, y: r.y + r.height, width, height: height - r.y - r.height },
  ]
})
const dragging = computed(() => !!gesture.value?.active)
const stageCursor = computed(() => {
  const g = gesture.value
  const target = g
    ? g.kind === 'move'
      ? 'move'
      : g.handle
    : selected.value && pointer.value
      ? hitSelection(selected.value, pointer.value)
      : null
  return !target ? 'crosshair' : target === 'move' ? 'move' : HANDLE_CURSORS[target]
})
const hint = computed(() =>
  selected.value
    ? '拖动调整选区 · Enter 编辑 · Ctrl+C 复制 · 右键重选'
    : context.value?.windowDetectionAvailable
      ? '单击选中窗口 · 拖动自由框选'
      : '拖动自由框选 · 单击选中全屏',
)
const toolbarBox = computed<Rect | null>(() => {
  const c = context.value
  if (!c || dragging.value) return null
  const { width: vw, height: vh } = viewport.value
  const { width, height } = toolbarSize.value
  const r = selected.value
  if (!r) return { x: (vw - width) / 2, y: vh - 26 - height, width, height }
  const sx = vw / c.width,
    sy = vh / c.height
  const top = r.y * sy,
    bottom = (r.y + r.height) * sy,
    right = (r.x + r.width) * sx
  const gap = 8,
    margin = 8
  const y =
    bottom + gap + height <= vh - margin
      ? bottom + gap
      : top - gap - height >= margin
        ? top - gap - height
        : Math.max(margin, bottom - height - 12)
  return { x: Math.max(margin, Math.min(right - width, vw - width - margin)), y, width, height }
})
const toolbarStyle = computed(() =>
  selected.value && toolbarBox.value ? { left: `${toolbarBox.value.x}px`, top: `${toolbarBox.value.y}px` } : undefined,
)

const magnifierVisible = computed(
  () =>
    !!context.value &&
    !!pointer.value &&
    pointerInside.value &&
    sourceReady.value &&
    !busy.value &&
    (!selected.value || gesture.value?.kind === 'draw' || gesture.value?.kind === 'resize'),
)
const zoomCell = computed(() => Math.max(1, Math.round(ZOOM_CELL * pixelRatio.value)))
const zoomStyle = computed(() => ({
  width: `${(zoomCell.value * ZOOM_COLUMNS) / pixelRatio.value}px`,
  height: `${(zoomCell.value * ZOOM_ROWS) / pixelRatio.value}px`,
}))
const magnifierStyle = computed(() => {
  const c = context.value,
    p = pointer.value
  if (!c || !p) return {}
  const { width: vw, height: vh } = viewport.value
  const { width, height } = magnifierSize.value
  const x = (p.x / c.width) * vw,
    y = (p.y / c.height) * vh
  const offset = 20,
    margin = 4,
    bar = toolbarBox.value
  const candidates = [x + offset, x - offset - width].flatMap(left =>
    [y + offset, y - offset - height].map(top => ({ left, top })),
  )
  const fits = ({ left, top }: { left: number; top: number }) =>
    left >= margin && top >= margin && left + width <= vw - margin && top + height <= vh - margin
  const clear = ({ left, top }: { left: number; top: number }) =>
    !bar || left >= bar.x + bar.width || left + width <= bar.x || top >= bar.y + bar.height || top + height <= bar.y
  const { left, top } = candidates.find(item => fits(item) && clear(item)) || candidates.find(fits) || candidates[0]
  return {
    transform: `translate(${Math.max(margin, Math.min(vw - width - margin, left))}px, ${Math.max(margin, Math.min(vh - height - margin, top))}px)`,
  }
})
const hexColor = computed(() =>
  pixel.value
    ? `#${[pixel.value.r, pixel.value.g, pixel.value.b]
        .map(value => value.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase()}`
    : '',
)
const colorText = computed(() =>
  !pixel.value
    ? ''
    : colorFormat.value === 'hex'
      ? hexColor.value
      : `RGB(${pixel.value.r}, ${pixel.value.g}, ${pixel.value.b})`,
)
const infoWindow = computed(() => (selected.value ? null : hoveredWindow.value))

const resizeObserver = new ResizeObserver(entries => {
  for (const entry of entries) {
    const box = { width: entry.borderBoxSize[0]?.inlineSize ?? 0, height: entry.borderBoxSize[0]?.blockSize ?? 0 }
    if (entry.target === toolbar.value) toolbarSize.value = box
    else if (entry.target === magnifier.value) magnifierSize.value = box
  }
})
watch(
  [toolbar, magnifier],
  (elements, previous) => {
    for (const element of previous || []) if (element && !elements.includes(element)) resizeObserver.unobserve(element)
    for (const element of elements) if (element) resizeObserver.observe(element)
  },
  { flush: 'post' },
)
watch(
  [pointer, sourceReady, zoomCell, magnifierVisible],
  () => {
    if (magnifierVisible.value) queuePaint()
  },
  { flush: 'post' },
)

function rectStyle(rect: Rect) {
  const c = context.value!
  return {
    left: `${(rect.x / c.width) * 100}%`,
    top: `${(rect.y / c.height) * 100}%`,
    width: `${(rect.width / c.width) * 100}%`,
    height: `${(rect.height / c.height) * 100}%`,
  }
}

function eventPoint(event: MouseEvent): Point {
  const bounds = stage.value!.getBoundingClientRect()
  const c = context.value!
  return clampPoint(
    {
      x: ((event.clientX - bounds.left) / bounds.width) * c.width,
      y: ((event.clientY - bounds.top) / bounds.height) * c.height,
    },
    c.width,
    c.height,
  )
}

function updateHover(point: Point) {
  const c = context.value!
  hoveredWindow.value = windowAtPoint(c.windows, point, c.width, c.height) || null
}

function select(rect: Rect | null, title = '') {
  selected.value = rect && { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
  selectedTitle.value = rect ? title : ''
}

function applyGesture(g: Gesture, point: Point) {
  const { width, height } = context.value!
  if (!g.active && isDrag(g.origin, point, g.kind === 'draw' ? 4 : g.kind === 'move' ? 3 : 0.5)) g.active = true
  if (!g.active) return
  if (g.kind === 'draw' || !g.rect) {
    select(dragRect(g.origin, point, width, height))
    return
  }
  const dx = point.x - g.origin.x,
    dy = point.y - g.origin.y
  const next =
    g.kind === 'move' ? moveRect(g.rect, dx, dy, width, height) : resizeRect(g.rect, g.handle!, dx, dy, width, height)
  select(next, sameRect(next, g.rect) ? g.title : '')
}

function requestFocus() {
  if (document.hasFocus() || !window.fanhua || !context.value || performance.now() - focusRequestedAt < 500) return
  focusRequestedAt = performance.now()
  void window.fanhua.focusCapture(context.value.sessionId).catch(() => {})
}

function onPointerMove(event: PointerEvent) {
  if (!context.value || busy.value) return
  requestFocus()
  const point = eventPoint(event)
  pointer.value = point
  pointerInside.value = true
  const g = gesture.value
  if (!g) {
    if (!selected.value) updateHover(point)
  } else if (event.pointerId === activePointerId) {
    if (event.buttons & 1) applyGesture(g, point)
    else finishGesture(point)
  }
}

function onPointerDown(event: PointerEvent) {
  if (event.button !== 0 || !context.value || busy.value) return
  error.value = ''
  const point = eventPoint(event)
  if (gesture.value) finishGesture(pointer.value || point)
  pointer.value = point
  pointerInside.value = true
  const rect = selected.value
  const target = rect ? hitSelection(rect, point) : null
  if (!rect) updateHover(point)
  gesture.value = {
    kind: target === 'move' ? 'move' : target ? 'resize' : 'draw',
    handle: target && target !== 'move' ? target : undefined,
    origin: point,
    active: false,
    rect: rect && { ...rect },
    title: selectedTitle.value,
  }
  activePointerId = event.pointerId
  stage.value?.setPointerCapture(event.pointerId)
}

function onPointerUp(event: PointerEvent) {
  if (event.button !== 0 || event.pointerId !== activePointerId || !gesture.value || !context.value || busy.value)
    return
  finishGesture(eventPoint(event))
}

function onLostPointerCapture() {
  if (gesture.value && context.value && !busy.value) finishGesture(pointer.value || gesture.value.origin)
}

function finishGesture(point: Point) {
  const g = gesture.value
  if (!g) return
  applyGesture(g, point)
  clearPointer()
  if (!g.active) {
    if (g.kind === 'draw' && !g.rect) {
      const target = hoveredWindow.value
      if (target) select(target, target.title)
      else select(fullRect.value, '整个屏幕')
    }
    return
  }
  if (selected.value && selected.value.width >= 1 && selected.value.height >= 1) return
  select(g.rect, g.title)
  if (!g.rect) updateHover(point)
}

function onDoubleClick(event: MouseEvent) {
  if (!context.value || busy.value || gesture.value || !selected.value) return
  if (containsPoint(selected.value, eventPoint(event))) void capture(selected.value)
}

function clearPointer() {
  const id = activePointerId
  activePointerId = null
  gesture.value = null
  if (id !== null && stage.value?.hasPointerCapture(id)) stage.value.releasePointerCapture(id)
}

function abortGesture() {
  const g = gesture.value
  if (!g) return
  select(g.rect, g.title)
  clearPointer()
  if (!g.rect && pointer.value) updateHover(pointer.value)
}

function resetSelection() {
  if (busy.value) return
  select(null)
  if (pointer.value && context.value) updateHover(pointer.value)
}

function selectFullScreen() {
  if (!busy.value && fullRect.value) select(fullRect.value, '整个屏幕')
}

function onContextMenu() {
  if (busy.value) return
  if (gesture.value) abortGesture()
  else if (selected.value) resetSelection()
  else void cancel()
}

function confirm(action: CaptureAction = 'edit') {
  const rect = selected.value || currentRect.value || fullRect.value
  if (rect) void capture(rect, action)
}

async function capture(rect: Rect, action: CaptureAction = 'edit') {
  if (busy.value || !context.value) return
  const revision = contextRevision
  busy.value = true
  busyAction.value = action
  error.value = ''
  try {
    if (!window.fanhua) throw new Error('截图功能仅在 Windows 桌面版中可用，请启动繁花有图桌面应用。')
    // A hovered window comes from a Vue reactive proxy. Electron's context
    // bridge can only clone plain data, so explicitly copy the numeric fields.
    await window.fanhua.completeCapture(
      { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      context.value.sessionId,
      action,
    )
  } catch (cause) {
    if (revision !== contextRevision || unmounted) return
    error.value = cause instanceof Error ? cause.message : '截图未完成，请重试'
    busy.value = false
  }
}

async function cancel() {
  if (busy.value) return
  const revision = contextRevision
  clearPointer()
  try {
    if (window.fanhua) await window.fanhua.cancelCapture(context.value?.sessionId)
  } catch {
    if (revision !== contextRevision || unmounted) return
    error.value = '暂时无法关闭截图，请按 Esc 重试'
  }
}

async function nudgeCursor(dx: number, dy: number) {
  const c = context.value
  if (!window.fanhua || !c) return
  const limit = (value: number) => Math.max(-10, Math.min(10, value))
  pendingNudge = { dx: limit(pendingNudge.dx + dx), dy: limit(pendingNudge.dy + dy) }
  if (nudging) return
  nudging = true
  try {
    while ((pendingNudge.dx || pendingNudge.dy) && context.value?.sessionId === c.sessionId) {
      const step = pendingNudge
      pendingNudge = { dx: 0, dy: 0 }
      if (!(await window.fanhua.nudgeCursor(step.dx, step.dy, c.sessionId).catch(() => false))) break
    }
  } finally {
    nudging = false
    pendingNudge = { dx: 0, dy: 0 }
  }
}

async function copyColor() {
  const text = colorText.value,
    c = context.value
  if (!text || !c || !window.fanhua) return
  try {
    await window.fanhua.copyColor(text, c.sessionId)
    copiedColor.value = text
    clearTimeout(copiedTimer)
    copiedTimer = window.setTimeout(() => {
      copiedColor.value = ''
    }, 1500)
  } catch {
    error.value = '色号复制失败，请重试'
  }
}

function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    void cancel()
    return
  }
  if (!context.value || busy.value) return
  const step = ARROW_STEPS[event.key]
  if (event.key === 'Enter') {
    event.preventDefault()
    if (!gesture.value) confirm()
  } else if ((event.ctrlKey || event.metaKey) && (event.code === 'KeyC' || event.key.toLowerCase() === 'c')) {
    event.preventDefault()
    if (!gesture.value && !event.repeat) confirm('copy')
  } else if (step) {
    event.preventDefault()
    void nudgeCursor(...step)
  } else if (event.key === 'Shift' && !event.repeat && magnifierVisible.value) {
    colorFormat.value = colorFormat.value === 'hex' ? 'rgb' : 'hex'
  } else if (
    (event.code === 'KeyC' || event.key.toLowerCase() === 'c') &&
    !event.repeat &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    magnifierVisible.value
  ) {
    event.preventDefault()
    void copyColor()
  }
}

function queuePaint() {
  if (!paintFrame) paintFrame = requestAnimationFrame(paintMagnifier)
}

function paintMagnifier() {
  paintFrame = 0
  const c = context.value,
    p = pointer.value,
    canvas = zoomCanvas.value
  const draw = canvas?.getContext('2d')
  if (!c || !p || !source || !draw) return
  const { width, height } = source.canvas
  const x = Math.min(width - 1, Math.floor((p.x * width) / c.width))
  const y = Math.min(height - 1, Math.floor((p.y * height) / c.height))
  const halfX = (ZOOM_COLUMNS - 1) / 2,
    halfY = (ZOOM_ROWS - 1) / 2
  const data = source.context.getImageData(x - halfX, y - halfY, ZOOM_COLUMNS, ZOOM_ROWS).data
  const cell = zoomCell.value
  const fill = (index: number) =>
    data[index + 3] ? `rgb(${data[index]},${data[index + 1]},${data[index + 2]})` : '#17141f'
  for (let row = 0; row < ZOOM_ROWS; row++) {
    for (let column = 0; column < ZOOM_COLUMNS; column++) {
      draw.fillStyle = fill((row * ZOOM_COLUMNS + column) * 4)
      draw.fillRect(column * cell, row * cell, cell, cell)
    }
  }
  draw.fillStyle = 'rgba(170, 140, 255, .32)'
  draw.fillRect(0, halfY * cell, canvas!.width, cell)
  draw.fillRect(halfX * cell, 0, cell, canvas!.height)
  const center = (halfY * ZOOM_COLUMNS + halfX) * 4
  const cx = halfX * cell,
    cy = halfY * cell
  const line = Math.max(1, Math.round(pixelRatio.value))
  draw.fillStyle = fill(center)
  draw.fillRect(cx, cy, cell, cell)
  draw.lineWidth = line
  draw.strokeStyle = '#000'
  draw.strokeRect(cx + line / 2, cy + line / 2, cell - line, cell - line)
  draw.strokeStyle = '#fff'
  draw.strokeRect(cx - line / 2, cy - line / 2, cell + line, cell + line)
  pixel.value = { x, y, r: data[center], g: data[center + 1], b: data[center + 2] }
}

function releaseSource() {
  if (source) source.canvas.width = source.canvas.height = 0
  source = null
  sourceReady.value = false
  pixel.value = null
}

function prepareSource(image: HTMLImageElement, revision: number) {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (unmounted || revision !== contextRevision) return
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const draw = canvas.getContext('2d', { willReadFrequently: true })
      if (!draw) return
      draw.drawImage(image, 0, 0)
      source = { canvas, context: draw }
      sourceReady.value = true
    }),
  )
}

function onResize() {
  viewport.value = { width: window.innerWidth, height: window.innerHeight }
  pixelRatio.value = window.devicePixelRatio || 1
}

async function receiveContext(result: CaptureContext | null) {
  if (result?.sessionId && result.sessionId === context.value?.sessionId) return
  const revision = ++contextRevision
  clearPointer()
  releaseSource()
  busy.value = false
  error.value = ''
  select(null)
  hoveredWindow.value = null
  pointer.value = null
  pointerInside.value = false
  copiedColor.value = ''
  context.value = null
  if (!result || unmounted) return
  try {
    const image = new Image()
    image.src = result.dataUrl
    await image.decode()
    if (unmounted || revision !== contextRevision) return
    context.value = result
    if (
      result.cursor &&
      result.cursor.x >= 0 &&
      result.cursor.y >= 0 &&
      result.cursor.x < result.width &&
      result.cursor.y < result.height
    ) {
      pointer.value = result.cursor
      pointerInside.value = true
      updateHover(result.cursor)
    }
    await nextTick()
    if (unmounted || revision !== contextRevision) return
    if (window.fanhua) await window.fanhua.captureReady(result.sessionId)
    stage.value?.focus()
    prepareSource(image, revision)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取屏幕，请取消后重试'
  }
}
onMounted(async () => {
  window.addEventListener('resize', onResize)
  if (!window.fanhua) {
    error.value = '截图功能仅在 Windows 桌面版中可用，请启动繁花有图桌面应用。'
    return
  }
  document.addEventListener('keydown', keydown)
  unsubscribe = window.fanhua.onCaptureContext(receiveContext)
  try {
    await receiveContext(await window.fanhua.getCaptureContext())
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取屏幕'
  }
})
onBeforeUnmount(() => {
  unmounted = true
  contextRevision++
  unsubscribe?.()
  document.removeEventListener('keydown', keydown)
  window.removeEventListener('resize', onResize)
  cancelAnimationFrame(paintFrame)
  clearTimeout(copiedTimer)
  resizeObserver.disconnect()
  clearPointer()
  releaseSource()
})
</script>

<template>
  <main
    ref="stage"
    class="capture-stage"
    tabindex="-1"
    aria-label="截图框选区域"
    :style="{ cursor: stageCursor }"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="abortGesture"
    @lostpointercapture="onLostPointerCapture"
    @pointerleave="pointerInside = false"
    @dblclick="onDoubleClick"
    @contextmenu.prevent="onContextMenu"
  >
    <img v-if="context" class="screen-image" :src="context.dataUrl" alt="当前屏幕的冻结画面" draggable="false" />
    <div v-for="(shade, index) in shades" :key="index" class="shade" :style="rectStyle(shade)" />
    <div v-if="currentRect" class="selection" :style="selectionStyle">
      <template v-if="selected"
        ><span v-for="handle in RESIZE_HANDLES" :key="handle" class="handle" :class="handle"
      /></template>
    </div>
    <div v-if="size && !busy" class="selection-label" :style="labelStyle" aria-live="polite">
      <Crosshair :size="13" />
      <span class="window-title">{{ label }}</span>
      <span class="label-divider" />
      <span class="dimensions">{{ size.width }} × {{ size.height }}</span>
    </div>

    <div
      v-if="context"
      ref="magnifier"
      class="magnifier"
      :class="{ hidden: !magnifierVisible }"
      :style="magnifierStyle"
      aria-hidden="true"
    >
      <canvas
        ref="zoomCanvas"
        class="magnifier-zoom"
        :width="zoomCell * ZOOM_COLUMNS"
        :height="zoomCell * ZOOM_ROWS"
        :style="zoomStyle"
      />
      <div class="magnifier-info" :style="{ width: zoomStyle.width }">
        <div class="info-row">
          <span class="info-key">坐标</span><span class="info-value">{{ pixel ? `${pixel.x}, ${pixel.y}` : '—' }}</span>
        </div>
        <div class="info-row">
          <span class="swatch" :style="{ background: hexColor || 'transparent' }" />
          <span class="info-value color-value">{{ colorText || '—' }}</span>
          <span v-if="copiedColor && copiedColor === colorText" class="copied">已复制</span>
        </div>
        <template v-if="infoWindow">
          <div class="magnifier-window">{{ infoWindow.title }}</div>
          <div class="info-row">
            <span class="info-key">进程</span
            ><span class="info-value"
              >{{ infoWindow.processName || '未知'
              }}<template v-if="infoWindow.processId">（{{ infoWindow.processId }}）</template></span
            >
          </div>
          <div v-if="infoWindow.className" class="info-row">
            <span class="info-key">类名</span><span class="info-value">{{ infoWindow.className }}</span>
          </div>
          <template v-if="infoWindow.bounds">
            <div class="info-row">
              <span class="info-key">尺寸</span
              ><span class="info-value">{{ infoWindow.bounds.width }} × {{ infoWindow.bounds.height }}</span>
            </div>
            <div class="info-row">
              <span class="info-key">位置</span
              ><span class="info-value">{{ infoWindow.bounds.x }}, {{ infoWindow.bounds.y }}</span>
            </div>
          </template>
        </template>
        <div class="magnifier-keys">
          <span><kbd>C</kbd>复制色号</span><span><kbd>Shift</kbd>切换</span><span><kbd>↑↓←→</kbd>微调</span>
        </div>
      </div>
    </div>

    <div v-if="busy" class="capture-progress">
      <LoaderCircle :size="14" class="spin" />{{ ACTION_PROGRESS[busyAction] }}
    </div>

    <div
      v-if="error"
      class="capture-error"
      role="alert"
      @pointerdown.stop
      @pointermove.stop
      @pointerup.stop
      @dblclick.stop
    >
      {{ error }}
      <button v-if="isDesktop" type="button" @click="cancel">取消截图</button>
    </div>

    <footer
      v-if="context && !dragging"
      ref="toolbar"
      class="capture-toolbar"
      :class="{ attached: !!selected }"
      :style="toolbarStyle"
      @pointerdown.stop
      @pointermove.stop
      @pointerup.stop
      @dblclick.stop
      @contextmenu.stop.prevent
      @pointerenter="pointerInside = false"
    >
      <template v-if="!selected">
        <div class="capture-brand"><Aperture :size="19" /><span>繁花有图</span></div>
        <span class="toolbar-divider" />
      </template>
      <div class="capture-hint">
        <MousePointer2 :size="15" /><span>{{ hint }}</span>
      </div>
      <span class="toolbar-divider" />
      <button
        v-if="selected"
        type="button"
        class="toolbar-action"
        aria-label="重新选择"
        title="重新选择（右键）"
        :disabled="busy"
        @click="resetSelection"
      >
        <RotateCcw :size="16" />
      </button>
      <button
        type="button"
        class="toolbar-action"
        aria-label="选择整个屏幕"
        title="选择整个屏幕"
        :disabled="!context || busy"
        @click="selectFullScreen"
      >
        <Maximize2 :size="16" />
      </button>
      <span class="toolbar-divider" />
      <button
        type="button"
        class="toolbar-action"
        aria-label="复制截图到剪贴板"
        title="复制到剪贴板（Ctrl+C）"
        :disabled="!context || busy"
        @click="confirm('copy')"
      >
        <Copy :size="16" />
      </button>
      <button
        type="button"
        class="toolbar-action"
        aria-label="快速发送到 LocalSend"
        title="快速发送到 LocalSend"
        :disabled="!context || busy || !isDesktop"
        @click="confirm('localsend')"
      >
        <Send :size="16" />
      </button>
      <button
        type="button"
        class="toolbar-action confirm"
        aria-label="确认选区并进入编辑"
        title="确认选区并进入编辑（Enter / 双击选区）"
        :disabled="!context || busy"
        @click="confirm()"
      >
        <Check :size="17" />
      </button>
      <button
        type="button"
        class="toolbar-action"
        aria-label="取消截图"
        title="取消截图（Esc）"
        :disabled="busy"
        @click="cancel"
      >
        <X :size="17" />
      </button>
      <kbd v-if="!selected">Esc</kbd>
    </footer>
    <div v-if="context && !context.windowDetectionAvailable" class="detection-note" role="status">
      窗口识别暂不可用，仍可拖动框选截图
    </div>
  </main>
</template>

<style scoped>
.capture-stage {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  outline: 0;
  cursor: crosshair;
  touch-action: none;
  user-select: none;
  background: transparent;
  color: #fff;
  font-family: 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
}
.screen-image {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  object-fit: fill;
}
.shade {
  position: absolute;
  background: rgba(14, 12, 24, 0.15);
  pointer-events: none;
}
.selection {
  position: absolute;
  border: 2px solid #b59bff;
  box-shadow: inset 0 0 0 1px rgba(23, 16, 45, 0.22);
  pointer-events: none;
}
.handle {
  position: absolute;
  width: 7px;
  height: 7px;
  border: 1px solid #8c6cdd;
  background: #fff;
  border-radius: 1px;
}
.nw {
  top: -4.5px;
  left: -4.5px;
}
.n {
  top: -4.5px;
  left: calc(50% - 3.5px);
}
.ne {
  top: -4.5px;
  right: -4.5px;
}
.w {
  top: calc(50% - 3.5px);
  left: -4.5px;
}
.e {
  top: calc(50% - 3.5px);
  right: -4.5px;
}
.sw {
  bottom: -4.5px;
  left: -4.5px;
}
.s {
  bottom: -4.5px;
  left: calc(50% - 3.5px);
}
.se {
  bottom: -4.5px;
  right: -4.5px;
}
.selection-label {
  position: absolute;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 11px;
  max-width: min(480px, 90vw);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 7px;
  background: rgba(31, 27, 42, 0.94);
  box-shadow: 0 3px 12px rgba(0, 0, 0, 0.1);
  font-size: 11px;
  white-space: nowrap;
  pointer-events: none;
}
.window-title {
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 260px;
}
.dimensions {
  font-variant-numeric: tabular-nums;
  color: #e8dcff;
}
.label-divider {
  width: 1px;
  height: 12px;
  background: rgba(255, 255, 255, 0.22);
}
.capture-toolbar {
  position: absolute;
  bottom: 26px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: calc(100% - 32px);
  padding: 11px 13px 11px 17px;
  background: rgba(30, 27, 39, 0.96);
  border: 1px solid rgba(255, 255, 255, 0.15);
  border-radius: 13px;
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.2);
  cursor: default;
  white-space: nowrap;
}
.capture-toolbar.attached {
  bottom: auto;
  transform: none;
  gap: 6px;
  padding: 6px 7px 6px 12px;
  border-radius: 10px;
}
.capture-brand {
  display: flex;
  align-items: center;
  gap: 8px;
  color: #f0eafa;
  font-size: 12px;
  font-weight: 600;
}
.capture-brand > svg {
  color: #c2aaff;
}
.capture-hint {
  display: flex;
  align-items: center;
  gap: 7px;
  color: #d3cbdc;
  font-size: 11px;
}
.toolbar-divider {
  width: 1px;
  height: 19px;
  background: rgba(255, 255, 255, 0.15);
  margin: 0 3px;
}
.toolbar-action {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: 6px;
  color: #e2d9ec;
  cursor: pointer;
}
.toolbar-action:hover {
  background: #4d435f;
  color: #fff;
}
.toolbar-action:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.toolbar-action.confirm {
  color: #c4a8ff;
}
.toolbar-action.confirm:hover {
  background: #645083;
}
.capture-toolbar kbd {
  min-width: 24px;
  background: #3b3546;
  color: #c5bcd0;
  border-color: #574f63;
  font-size: 10px;
  padding: 2px 5px;
}
.capture-progress {
  position: absolute;
  bottom: 12px;
  right: 16px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  border-radius: 6px;
  background: #211c2fea;
  font-size: 11px;
  pointer-events: none;
}
.spin {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.capture-error {
  position: absolute;
  left: 50%;
  bottom: 100px;
  transform: translateX(-50%);
  max-width: calc(100% - 40px);
  padding: 12px 16px;
  border: 1px solid #a65e62;
  border-radius: 9px;
  background: #39282cf5;
  color: #ffe4e8;
  font-size: 12px;
  cursor: default;
}
.capture-error button {
  margin-left: 16px;
  border: 0;
  border-radius: 4px;
  background: #613d48;
  color: #fff;
  padding: 4px 8px;
  cursor: pointer;
}
.detection-note {
  position: absolute;
  bottom: 6px;
  left: 50%;
  transform: translateX(-50%);
  font-size: 10px;
  color: #fff;
  text-shadow: 0 1px 3px #000;
  pointer-events: none;
}
.magnifier {
  position: absolute;
  left: 0;
  top: 0;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 8px;
  background: rgba(30, 27, 39, 0.97);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
  color: #ebe5f3;
  font-size: 11px;
  line-height: 16px;
  pointer-events: none;
  will-change: transform;
}
.magnifier.hidden {
  visibility: hidden;
}
.magnifier-zoom {
  display: block;
  border-bottom: 1px solid rgba(255, 255, 255, 0.14);
}
.magnifier-info {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 6px 8px 7px;
}
.info-row {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  white-space: nowrap;
}
.info-key {
  flex: none;
  color: #a198b0;
}
.info-value {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
}
.color-value {
  font-family: Consolas, 'Cascadia Mono', 'Segoe UI', monospace;
  letter-spacing: 0.2px;
}
.swatch {
  flex: none;
  width: 14px;
  height: 14px;
  border: 1px solid rgba(255, 255, 255, 0.6);
  border-radius: 3px;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.35);
}
.copied {
  flex: none;
  margin-left: auto;
  color: #c9b1ff;
}
.magnifier-window {
  margin-top: 4px;
  padding-top: 5px;
  border-top: 1px solid rgba(255, 255, 255, 0.1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  color: #f4effa;
}
.magnifier-keys {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 8px;
  margin-top: 4px;
  padding-top: 5px;
  border-top: 1px solid rgba(255, 255, 255, 0.1);
  color: #a198b0;
  font-size: 10px;
}
.magnifier-keys kbd {
  min-width: 0;
  margin-right: 3px;
  padding: 0 4px;
  border-color: #574f63;
  border-bottom-width: 1px;
  background: #3b3546;
  color: #ddd4e8;
  font-size: 9px;
  line-height: 14px;
}
@media (max-width: 650px) {
  .capture-hint {
    font-size: 10px;
  }
  .capture-brand > span {
    display: none;
  }
  .capture-toolbar {
    gap: 5px;
    padding: 9px;
  }
  .toolbar-divider {
    margin: 0;
  }
  .capture-toolbar kbd {
    display: none;
  }
}
</style>
