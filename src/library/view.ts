import type { LibraryItem, LibraryKind, LibrarySnapshot } from '../shared'

/** `scope` is a built-in collection or the id of a group. */
export interface LibraryView {
  kind: LibraryKind
  scope: 'all' | 'favorite' | 'ungrouped' | string
}
export type LibrarySort = 'updated' | 'newest' | 'oldest' | 'title'
export type LibraryLayout = 'date' | 'group' | 'none'
export type LibraryMode = 'card' | 'list'
export interface LibrarySection {
  key: string
  title: string
  items: LibraryItem[]
}

export const TAG_COLORS = ['#e5484d', '#e8833a', '#d9a514', '#3f9c6c', '#2f8fb8', '#4f6fdc', '#7860d2', '#c2559d']
export const KIND_LABELS: Record<LibraryKind, { group: string; all: string; create: string }> = {
  image: { group: '图片组', all: '全部图片', create: '新建图片分组' },
  pdf: { group: 'PDF 组', all: '全部 PDF', create: '新建 PDF 分组' },
  video: { group: '视频组', all: '全部视频', create: '新建视频分组' },
}

export function thumbnailUrl(item: LibraryItem) {
  return `fanhua-media://thumbnail/${item.id}?v=${item.revision}`
}

export function dimensions(item: LibraryItem) {
  if (item.kind === 'pdf') return item.pages ? `${item.pages} 页` : ''
  return `${item.width} × ${item.height}`
}
export function fileSize(bytes: number) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function inView(item: LibraryItem, view: LibraryView) {
  if (item.kind !== view.kind) return false
  if (view.scope === 'all') return true
  if (view.scope === 'favorite') return item.favorite
  if (view.scope === 'ungrouped') return !item.groupId
  return item.groupId === view.scope
}

const comparators: Record<LibrarySort, (a: LibraryItem, b: LibraryItem) => number> = {
  updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  newest: (a, b) => b.createdAt.localeCompare(a.createdAt),
  oldest: (a, b) => a.createdAt.localeCompare(b.createdAt),
  title: (a, b) => a.title.localeCompare(b.title, 'zh-CN', { numeric: true }),
}

export function selectItems(
  library: LibrarySnapshot,
  view: LibraryView,
  tagIds: string[],
  query: string,
  sort: LibrarySort,
) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const names = new Map([...library.groups, ...library.tags].map(entry => [entry.id, entry.name]))
  return library.items
    .filter(item => {
      if (!inView(item, view) || !tagIds.every(id => item.tagIds.includes(id))) return false
      if (!words.length) return true
      const text = [item.title, names.get(item.groupId || ''), ...item.tagIds.map(id => names.get(id))]
        .join(' ')
        .toLowerCase()
      return words.every(word => text.includes(word))
    })
    .sort(comparators[sort])
}

function dayTitle(date: Date) {
  const now = new Date()
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86400000)
  if (days === 0) return '今天'
  if (days === 1) return '昨天'
  return date.toLocaleDateString('zh-CN', {
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  })
}

export function splitSections(
  items: LibraryItem[],
  library: LibrarySnapshot,
  layout: LibraryLayout,
  sort: LibrarySort,
): LibrarySection[] {
  if (layout === 'group')
    return [...library.groups.map(({ id, name }) => ({ id, name })), { id: null, name: '未分组' }]
      .map(({ id, name }) => ({ key: id || 'ungrouped', title: name, items: items.filter(i => i.groupId === id) }))
      .filter(section => section.items.length)
  if (layout === 'none' || sort === 'title') return items.length ? [{ key: 'all', title: '', items }] : []
  const sections = new Map<string, LibrarySection>()
  for (const item of items) {
    const date = new Date(sort === 'updated' ? item.updatedAt : item.createdAt)
    const key = date.toDateString()
    const section = sections.get(key) || { key, title: dayTitle(date), items: [] }
    section.items.push(item)
    sections.set(key, section)
  }
  return [...sections.values()]
}
