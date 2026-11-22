import type { Rect, WindowRegion } from '../shared'

export interface Point {
  x: number
  y: number
}

/** All capture geometry uses display-local DIP coordinates, never CSS or image pixels. */
export function clampPoint(point: Point, width: number, height: number): Point {
  return {
    x: Math.max(0, Math.min(width, point.x)),
    y: Math.max(0, Math.min(height, point.y)),
  }
}

function clipRect(rect: Rect, width: number, height: number): Rect {
  const left = Math.max(0, Math.min(width, rect.x))
  const top = Math.max(0, Math.min(height, rect.y))
  const right = Math.max(left, Math.min(width, rect.x + rect.width))
  const bottom = Math.max(top, Math.min(height, rect.y + rect.height))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export function dragRect(start: Point, end: Point, width: number, height: number): Rect {
  const a = clampPoint(start, width, height)
  const b = clampPoint(end, width, height)
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  }
}

export function containsPoint(rect: Rect, point: Point): boolean {
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    point.x >= rect.x &&
    point.y >= rect.y &&
    point.x < rect.x + rect.width &&
    point.y < rect.y + rect.height
  )
}

/** EnumWindows supplies front-to-back order; the first containing window wins. */
export function windowAtPoint(
  windows: WindowRegion[],
  point: Point,
  width: number,
  height: number,
): WindowRegion | undefined {
  const window = windows.find(candidate => containsPoint(candidate, point))
  if (!window) return undefined
  const clipped = clipRect(window, width, height)
  if (clipped.width < 1 || clipped.height < 1) return undefined
  return { ...window, ...clipped }
}

export function isDrag(start: Point, end: Point, threshold = 4): boolean {
  return Math.hypot(end.x - start.x, end.y - start.y) >= threshold
}

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
export const RESIZE_HANDLES: ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

export function hitSelection(rect: Rect, point: Point, tolerance = 6): ResizeHandle | 'move' | null {
  const t = Math.min(tolerance, Math.max(2, Math.min(rect.width, rect.height) / 4))
  const right = rect.x + rect.width
  const bottom = rect.y + rect.height
  if (point.x < rect.x - t || point.x > right + t || point.y < rect.y - t || point.y > bottom + t) return null
  const left = Math.abs(point.x - rect.x),
    east = Math.abs(point.x - right)
  const top = Math.abs(point.y - rect.y),
    south = Math.abs(point.y - bottom)
  const vertical = top <= t && top <= south ? 'n' : south <= t ? 's' : ''
  const horizontal = left <= t && left <= east ? 'w' : east <= t ? 'e' : ''
  if (vertical || horizontal) return `${vertical}${horizontal}` as ResizeHandle
  return containsPoint(rect, point) ? 'move' : null
}

export function moveRect(rect: Rect, dx: number, dy: number, width: number, height: number): Rect {
  return {
    x: Math.max(0, Math.min(width - rect.width, rect.x + dx)),
    y: Math.max(0, Math.min(height - rect.height, rect.y + dy)),
    width: rect.width,
    height: rect.height,
  }
}

export function resizeRect(
  rect: Rect,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  width: number,
  height: number,
): Rect {
  const a = { x: rect.x, y: rect.y }
  const b = { x: rect.x + rect.width, y: rect.y + rect.height }
  if (handle.includes('w')) a.x += dx
  if (handle.includes('e')) b.x += dx
  if (handle.includes('n')) a.y += dy
  if (handle.includes('s')) b.y += dy
  return dragRect(a, b, width, height)
}

export function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

/** Use the same endpoint rounding as the main process's selectionToPixels. */
function pixelRect(rect: Rect, width: number, height: number, pixelWidth: number, pixelHeight: number): Rect {
  const left = Math.max(0, Math.min(width, rect.x))
  const top = Math.max(0, Math.min(height, rect.y))
  const right = Math.max(left, Math.min(width, rect.x + rect.width))
  const bottom = Math.max(top, Math.min(height, rect.y + rect.height))
  const x = Math.floor((left * pixelWidth) / width)
  const y = Math.floor((top * pixelHeight) / height)
  return {
    x,
    y,
    width: Math.min(pixelWidth, Math.ceil((right * pixelWidth) / width)) - x,
    height: Math.min(pixelHeight, Math.ceil((bottom * pixelHeight) / height)) - y,
  }
}

export function pixelSize(rect: Rect, width: number, height: number, pixelWidth: number, pixelHeight: number) {
  const pixels = pixelRect(rect, width, height, pixelWidth, pixelHeight)
  return { width: pixels.width, height: pixels.height }
}
