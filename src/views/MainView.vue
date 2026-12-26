<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  Button as AButton,
  Dropdown as ADropdown,
  Input as AInput,
  Menu as AMenu,
  MenuDivider as AMenuDivider,
  MenuItem as AMenuItem,
  Modal,
  Select as ASelect,
  SubMenu as ASubMenu,
  message,
} from 'ant-design-vue'
import {
  Camera,
  Check,
  Clapperboard,
  Ellipsis,
  FileText,
  Folder,
  FolderOpen,
  Images,
  Inbox,
  LayoutGrid,
  List,
  LoaderCircle,
  Plus,
  Search,
  Settings2,
  Star,
  Trash2,
  X,
} from 'lucide-vue-next'
import FlowerLogo from '../components/FlowerLogo.vue'
import SettingsView from './SettingsView.vue'
import LibraryCard from '../components/LibraryCard.vue'
import LibraryRow from '../components/LibraryRow.vue'
import LibraryNameDialog, { type NameDialog } from '../components/LibraryNameDialog.vue'
import {
  inView,
  KIND_LABELS,
  selectItems,
  splitSections,
  TAG_COLORS,
  type LibraryLayout,
  type LibraryMode,
  type LibrarySort,
  type LibraryView,
} from '../library/view'
import { formatCaptureShortcut } from '../settings/capture-shortcut'
import type {
  AppSettings,
  LibraryGroup,
  LibraryItem,
  LibraryItemPatch,
  LibraryKind,
  LibrarySnapshot,
  LibraryTag,
} from '../shared'

const PAGE_SIZE = 200
const api = window.fanhua
const [modal, ModalHolder] = Modal.useModal()
const library = ref<LibrarySnapshot>({ items: [], groups: [], tags: [] })
const settings = ref<AppSettings>()
const version = ref('')
const loading = ref(true)
const loadError = ref('')
const page = ref<'library' | 'settings'>('library')
const view = ref<LibraryView>({ kind: 'image', scope: 'all' })
const activeTags = ref<string[]>([])
const query = ref('')
const sort = ref<LibrarySort>('updated')
const layout = ref<LibraryLayout>('date')
const mode = ref<LibraryMode>('card')
const selected = ref(new Set<string>())
const anchor = ref<string>()
const limit = ref(PAGE_SIZE)
const content = ref<HTMLElement>()
const dialog = ref<NameDialog>()
type Drag = { type: 'items' } | { type: 'group'; group: LibraryGroup }
const drag = ref<Drag>()
const dropTarget = ref<{ id: string; position: 'into' | 'before' | 'after' }>()
const unsubscribe: (() => void)[] = []

const sortOptions = [
  { value: 'updated', label: '最近更新' },
  { value: 'newest', label: '最近创建' },
  { value: 'oldest', label: '最早创建' },
  { value: 'title', label: '按名称' },
]
const layoutOptions = [
  { value: 'date', label: '按日期归类' },
  { value: 'group', label: '按分组归类' },
  { value: 'none', label: '不归类' },
]
const modeOptions = [
  { value: 'card' as const, label: '卡片排列', icon: LayoutGrid },
  { value: 'list' as const, label: '列表排列', icon: List },
]
const KIND_ICONS = { image: Images, pdf: FileText, video: Clapperboard }
const navigation = computed(() =>
  (['image', 'pdf', 'video'] as const).map(kind => ({
    kind,
    title: KIND_LABELS[kind].group,
    scopes: [
      { scope: 'all', label: KIND_LABELS[kind].all, icon: KIND_ICONS[kind] },
      ...(kind !== 'video'
        ? [
            { scope: 'favorite', label: '收藏', icon: Star },
            { scope: 'ungrouped', label: '未分组', icon: Inbox },
          ]
        : []),
    ].map(entry => ({ ...entry, count: countIn({ kind, scope: entry.scope }) })),
    groups: groupsOf(kind).map(group => ({ group, count: countIn({ kind, scope: group.id }) })),
  })),
)
const viewTitle = computed(
  () =>
    library.value.groups.find(group => group.id === view.value.scope)?.name ||
    navigation.value.find(section => section.kind === view.value.kind)!.scopes.find(s => s.scope === view.value.scope)
      ?.label ||
    '',
)
const filtered = computed(() => !!query.value.trim() || activeTags.value.length > 0)
const items = computed(() => selectItems(library.value, view.value, activeTags.value, query.value, sort.value))
const sections = computed(() =>
  splitSections(items.value, library.value, layout.value, sort.value).map(section => ({
    ...section,
    ids: section.items.map(item => item.id),
  })),
)
const orderedIds = computed(() => sections.value.flatMap(section => section.ids))
const visibleSections = computed(() => {
  let left = limit.value
  return sections.value.flatMap(section => {
    const shown = section.items.slice(0, Math.max(0, left))
    left -= shown.length
    return shown.length ? [{ ...section, shown }] : []
  })
})
const groupNames = computed(() => new Map(library.value.groups.map(group => [group.id, group.name])))
const selection = computed(() => library.value.items.filter(item => selected.value.has(item.id)))
const single = computed(() => (selection.value.length === 1 ? selection.value[0] : undefined))
const allFavorite = computed(() => selection.value.length > 0 && selection.value.every(item => item.favorite))
const shortcut = computed(() => formatCaptureShortcut(settings.value?.captureShortcut || 'Alt+A'))
const tagCounts = computed(
  () =>
    new Map(library.value.tags.map(tag => [tag.id, library.value.items.filter(i => i.tagIds.includes(tag.id)).length])),
)

function groupsOf(kind: LibraryKind) {
  return library.value.groups.filter(group => group.kind === kind)
}
function countIn(target: LibraryView) {
  return library.value.items.reduce((sum, item) => sum + Number(inView(item, target)), 0)
}
function reason(cause: unknown) {
  return cause instanceof Error
    ? cause.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
    : '操作失败，请重试'
}
async function run(work: () => Promise<unknown> | undefined, success = '') {
  try {
    await work()
    if (success) message.success(success)
  } catch (cause) {
    message.error(reason(cause))
  }
}
function accept(snapshot: LibrarySnapshot) {
  library.value = snapshot
  const ids = new Set(snapshot.items.map(item => item.id))
  selected.value = new Set([...selected.value].filter(id => ids.has(id)))
  activeTags.value = activeTags.value.filter(id => snapshot.tags.some(tag => tag.id === id))
  const { kind, scope } = view.value
  if (!['all', 'favorite', 'ungrouped'].includes(scope) && !snapshot.groups.some(group => group.id === scope))
    view.value = { kind, scope: 'all' }
}
async function load() {
  if (!api) {
    loading.value = false
    loadError.value = '请在 Windows 桌面版中查看历史记录。'
    return
  }
  loading.value = true
  loadError.value = ''
  try {
    const [snapshot, preferences] = await Promise.all([api.getLibrary(), api.getSettings()])
    accept(snapshot)
    settings.value = preferences
  } catch (cause) {
    loadError.value = reason(cause)
  } finally {
    loading.value = false
  }
}

const PREFERENCES_KEY = 'fanhua.library.view'
function restorePreferences() {
  try {
    const stored = JSON.parse(localStorage.getItem(PREFERENCES_KEY) || '{}')
    if (modeOptions.some(option => option.value === stored.mode)) mode.value = stored.mode
    if (sortOptions.some(option => option.value === stored.sort)) sort.value = stored.sort
    if (layoutOptions.some(option => option.value === stored.layout)) layout.value = stored.layout
  } catch {
    /* The default arrangement remains usable. */
  }
}
restorePreferences()
watch([mode, sort, layout], () =>
  localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ mode: mode.value, sort: sort.value, layout: layout.value })),
)
watch([view, activeTags, query, sort, layout, mode], () => {
  limit.value = PAGE_SIZE
  if (content.value) content.value.scrollTop = 0
})
// Bulk actions must never reach pictures the current filter hides.
watch(items, list => {
  const ids = new Set(list.map(item => item.id))
  if ([...selected.value].some(id => !ids.has(id)))
    selected.value = new Set([...selected.value].filter(id => ids.has(id)))
})
function onScroll() {
  const element = content.value
  if (
    element &&
    element.scrollTop + element.clientHeight > element.scrollHeight - 900 &&
    limit.value < items.value.length
  )
    limit.value += PAGE_SIZE
}
function show(kind: LibraryKind, scope: string) {
  page.value = 'library'
  view.value = { kind, scope }
  selected.value = new Set()
}
function toggleTagFilter(id: string) {
  page.value = 'library'
  activeTags.value = activeTags.value.includes(id)
    ? activeTags.value.filter(tag => tag !== id)
    : [...activeTags.value, id]
}
function clearFilters() {
  query.value = ''
  activeTags.value = []
}

function toggle(id: string) {
  const next = new Set(selected.value)
  if (!next.delete(id)) next.add(id)
  selected.value = next
  anchor.value = id
}
function select(event: MouseEvent | KeyboardEvent, id: string) {
  if (event.shiftKey && anchor.value) {
    const from = orderedIds.value.indexOf(anchor.value),
      to = orderedIds.value.indexOf(id)
    if (from >= 0 && to >= 0) {
      const range = orderedIds.value.slice(Math.min(from, to), Math.max(from, to) + 1)
      selected.value = new Set(event.ctrlKey ? [...selected.value, ...range] : range)
      return
    }
  }
  if (event.ctrlKey) return toggle(id)
  selected.value = new Set([id])
  anchor.value = id
}
function selectSection(ids: string[]) {
  const complete = ids.every(id => selected.value.has(id))
  selected.value = new Set(complete ? [...selected.value].filter(id => !ids.includes(id)) : [...selected.value, ...ids])
}
function onContextMenu(event: MouseEvent) {
  const id = (event.target as HTMLElement).closest<HTMLElement>('[data-item-id]')?.dataset.itemId
  if (!id) selected.value = new Set()
  else if (!selected.value.has(id)) {
    selected.value = new Set([id])
    anchor.value = id
  }
}
function onContentClick(event: MouseEvent) {
  if (!(event.target as HTMLElement).closest('[data-item-id],button')) selected.value = new Set()
}

const openItem = (id: string, editing = false) => run(() => api?.openLibraryItem(id, editing))
const copyItem = (id: string) => run(() => api?.copyLibraryItem(id), '已复制图片')
const revealItem = (id: string) => run(() => api?.revealLibraryItem(id))
const capture = () => run(() => api?.startCapture())
const openFile = () => run(() => api?.openImage())
function openSettings() {
  selected.value = new Set()
  page.value = 'settings'
}
async function followRequestedPage() {
  if ((await api?.takeRequestedPage()) === 'settings') openSettings()
}
function updateSelection(patch: LibraryItemPatch, success = '') {
  const ids = [...selected.value]
  return ids.length ? run(() => api?.updateLibraryItems(ids, patch), success) : undefined
}
function favorite(item: LibraryItem) {
  void run(() => api?.updateLibraryItems([item.id], { favorite: !item.favorite }))
}
function moveSelection(groupId: string | null) {
  void updateSelection({ groupId }, groupId ? `已移到“${groupNames.value.get(groupId)}”` : '已移出分组')
}
const hasTag = (id: string) => selection.value.length > 0 && selection.value.every(item => item.tagIds.includes(id))
function toggleTag(id: string) {
  void updateSelection(hasTag(id) ? { removeTagIds: [id] } : { addTagIds: [id] })
}
function confirmDelete(title: string, text: string, work: () => Promise<unknown> | undefined) {
  modal.confirm({
    title,
    content: text,
    okText: '删除',
    okType: 'danger',
    cancelText: '取消',
    onOk: () => run(work),
  })
}
function deleteSelection() {
  const ids = [...selected.value]
  if (!ids.length) return
  confirmDelete(
    ids.length === 1 ? '删除这项历史记录？' : `删除 ${ids.length} 项历史记录？`,
    '原图和编辑记录会一并删除，无法恢复。已另存到其他位置的文件不受影响。',
    () => api?.deleteLibraryItems(ids),
  )
}
function renameItem(item: LibraryItem) {
  dialog.value = {
    title: '重命名',
    label: '名称',
    name: item.title,
    limit: 200,
    save: async title => api?.updateLibraryItems([item.id], { title }),
  }
}
function editGroup(kind: LibraryKind, group?: LibraryGroup, moveIds: string[] = []) {
  dialog.value = {
    title: group ? '重命名分组' : KIND_LABELS[kind].create,
    label: '分组名称',
    name: group?.name || '',
    limit: 40,
    save: async name => {
      const saved = await api?.saveLibraryGroup({ ...(group ? { id: group.id } : {}), kind, name })
      if (saved && moveIds.length) await api?.updateLibraryItems(moveIds, { groupId: saved.id })
    },
  }
}
function editTag(tag?: LibraryTag, tagIds: string[] = []) {
  dialog.value = {
    title: tag ? '编辑标签' : '新建标签',
    label: '标签名称',
    name: tag?.name || '',
    limit: 20,
    color: tag?.color || TAG_COLORS[library.value.tags.length % TAG_COLORS.length],
    save: async (name, color) => {
      const saved = await api?.saveLibraryTag({ ...(tag ? { id: tag.id } : {}), name, color })
      if (saved && tagIds.length) await api?.updateLibraryItems(tagIds, { addTagIds: [saved.id] })
    },
  }
}
function deleteGroup(group: LibraryGroup) {
  confirmDelete(`删除分组“${group.name}”？`, '分组内的内容会保留，并移到“未分组”。', () =>
    api?.deleteLibraryGroup(group.id),
  )
}
function deleteTag(tag: LibraryTag) {
  confirmDelete(`删除标签“${tag.name}”？`, '标签会从所有内容上移除，内容本身会保留。', () =>
    api?.deleteLibraryTag(tag.id),
  )
}
function placeGroup(group: LibraryGroup, index: number) {
  const ids = groupsOf(group.kind)
    .map(entry => entry.id)
    .filter(id => id !== group.id)
  ids.splice(index, 0, group.id)
  void run(() => api?.orderLibraryGroups(group.kind, ids))
}
const groupIndex = (group: LibraryGroup) => groupsOf(group.kind).findIndex(entry => entry.id === group.id)

function dragItems(event: DragEvent, id: string) {
  if (!selected.value.has(id)) {
    selected.value = new Set([id])
    anchor.value = id
  }
  startDrag(event, { type: 'items' })
}
function startDrag(event: DragEvent, value: Drag) {
  drag.value = value
  event.dataTransfer!.effectAllowed = 'move'
  event.dataTransfer!.setData('text/plain', '')
}
function endDrag() {
  drag.value = undefined
  dropTarget.value = undefined
}
function dragOverGroup(event: DragEvent, group: LibraryGroup) {
  if (!drag.value || group.kind !== (drag.value.type === 'group' ? drag.value.group.kind : view.value.kind)) return
  event.preventDefault()
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  dropTarget.value = {
    id: group.id,
    position: drag.value.type === 'items' ? 'into' : event.clientY < box.top + box.height / 2 ? 'before' : 'after',
  }
}
function dropOnGroup(group: LibraryGroup) {
  const source = drag.value,
    position = dropTarget.value?.position
  endDrag()
  if (source?.type === 'items') moveSelection(group.id)
  else if (source && source.group.id !== group.id) {
    const others = groupsOf(group.kind).filter(entry => entry.id !== source.group.id)
    placeGroup(source.group, others.findIndex(entry => entry.id === group.id) + Number(position === 'after'))
  }
}
function dragOverTarget(event: DragEvent, id: string) {
  if (drag.value?.type !== 'items') return
  event.preventDefault()
  dropTarget.value = { id, position: 'into' }
}
function dropOnTag(id: string) {
  endDrag()
  void updateSelection({ addTagIds: [id] }, '已添加标签')
}
function dropOnScope(scope: string) {
  endDrag()
  if (scope === 'favorite') void updateSelection({ favorite: true }, '已收藏')
  else if (scope === 'ungrouped') moveSelection(null)
}

function moveFocus(event: KeyboardEvent) {
  const cards = [...(content.value?.querySelectorAll<HTMLElement>('[data-item-id]') || [])]
  const current = cards.indexOf(document.activeElement as HTMLElement)
  if (current < 0) return
  event.preventDefault()
  let next: HTMLElement | undefined
  if (event.key === 'ArrowLeft') next = cards[current - 1]
  else if (event.key === 'ArrowRight') next = cards[current + 1]
  else {
    // Nearest card in the closest row above or below, across sections.
    const box = cards[current]!.getBoundingClientRect()
    const down = event.key === 'ArrowDown'
    const candidates = cards
      .map(card => ({ card, rect: card.getBoundingClientRect() }))
      .filter(({ rect }) => (down ? rect.top > box.top + 1 : rect.top < box.top - 1))
    const row = down
      ? Math.min(...candidates.map(({ rect }) => rect.top))
      : Math.max(...candidates.map(({ rect }) => rect.top))
    next = candidates
      .filter(({ rect }) => Math.abs(rect.top - row) < 2)
      .sort((a, b) => Math.abs(a.rect.left - box.left) - Math.abs(b.rect.left - box.left))[0]?.card
  }
  if (!next) return
  next.focus()
  select(event, next.dataset.itemId!)
}
function onKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement
  if (
    page.value === 'settings' ||
    dialog.value ||
    target.closest('input,textarea,.ant-select,.ant-modal-root,.ant-dropdown')
  )
    return
  const key = event.key.toLowerCase()
  if (event.ctrlKey && key === 'f') {
    event.preventDefault()
    document.querySelector<HTMLInputElement>('.search input')?.focus()
  } else if (event.ctrlKey && key === 'a') {
    event.preventDefault()
    selected.value = new Set(orderedIds.value)
  } else if (event.ctrlKey && key === 'c' && single.value?.kind === 'image') void copyItem(single.value.id)
  else if (key === 'escape') selected.value = new Set()
  else if (key === 'delete') deleteSelection()
  else if (key === 'f2' && single.value) renameItem(single.value)
  else if (key.startsWith('arrow')) moveFocus(event)
  else if (target.dataset.itemId && key === 'enter') void openItem(target.dataset.itemId)
  else if (target.dataset.itemId && key === ' ') {
    event.preventDefault()
    toggle(target.dataset.itemId)
  }
}
onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  if (api) {
    unsubscribe.push(
      api.onLibraryChanged(accept),
      api.onSettingsChanged(value => (settings.value = value)),
      api.onPageRequested(() => void run(followRequestedPage)),
    )
    void run(followRequestedPage)
    void api
      .getAppState()
      .then(state => (version.value = state.version))
      .catch(() => {})
  }
  void load()
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  for (const stop of unsubscribe) stop()
})
</script>

<template>
  <div class="main-window">
    <ModalHolder />
    <LibraryNameDialog :dialog="dialog" :format-error="reason" @close="dialog = undefined" />
    <aside class="sidebar">
      <header class="brand drag-region">
        <FlowerLogo :size="28" />
        <h1>繁花有图</h1>
        <small v-if="version">v{{ version }}</small>
      </header>
      <nav aria-label="历史记录分类">
        <section v-for="section in navigation" :key="section.kind">
          <div class="nav-heading">
            <h2>{{ section.title }}</h2>
            <button
              type="button"
              :aria-label="KIND_LABELS[section.kind].create"
              :title="KIND_LABELS[section.kind].create"
              @click="editGroup(section.kind)"
            >
              <Plus :size="15" />
            </button>
          </div>
          <button
            v-for="entry in section.scopes"
            :key="entry.scope"
            type="button"
            class="nav-item"
            :class="{
              active: page === 'library' && view.kind === section.kind && view.scope === entry.scope,
              'drop-into': dropTarget?.id === entry.scope,
            }"
            :aria-current="
              page === 'library' && view.kind === section.kind && view.scope === entry.scope ? 'page' : undefined
            "
            @click="show(section.kind, entry.scope)"
            @dragover="entry.scope !== 'all' && dragOverTarget($event, entry.scope)"
            @dragleave="dropTarget = undefined"
            @drop.prevent="dropOnScope(entry.scope)"
          >
            <component :is="entry.icon" :size="16" /><span>{{ entry.label }}</span
            ><em>{{ entry.count }}</em>
          </button>
          <div
            v-for="{ group, count } in section.groups"
            :key="group.id"
            class="nav-row"
            :class="dropTarget?.id === group.id && `drop-${dropTarget.position}`"
            draggable="true"
            @dragstart="startDrag($event, { type: 'group', group })"
            @dragend="endDrag"
            @dragover="dragOverGroup($event, group)"
            @dragleave="dropTarget = undefined"
            @drop.prevent="dropOnGroup(group)"
          >
            <button
              type="button"
              class="nav-item"
              :class="{ active: page === 'library' && view.scope === group.id }"
              :aria-current="page === 'library' && view.scope === group.id ? 'page' : undefined"
              :title="group.name"
              @click="show(section.kind, group.id)"
            >
              <Folder :size="16" /><span>{{ group.name }}</span
              ><em>{{ count }}</em>
            </button>
            <ADropdown :trigger="['click']" placement="bottomRight">
              <button type="button" class="more" :aria-label="`管理分组 ${group.name}`"><Ellipsis :size="15" /></button>
              <template #overlay>
                <AMenu>
                  <AMenuItem key="rename" @click="editGroup(section.kind, group)">重命名</AMenuItem>
                  <AMenuItem
                    key="up"
                    :disabled="groupIndex(group) === 0"
                    @click="placeGroup(group, groupIndex(group) - 1)"
                    >上移</AMenuItem
                  >
                  <AMenuItem
                    key="down"
                    :disabled="groupIndex(group) === section.groups.length - 1"
                    @click="placeGroup(group, groupIndex(group) + 1)"
                    >下移</AMenuItem
                  >
                  <AMenuDivider />
                  <AMenuItem key="delete" danger @click="deleteGroup(group)">删除分组</AMenuItem>
                </AMenu>
              </template>
            </ADropdown>
          </div>
        </section>
        <section>
          <div class="nav-heading">
            <h2>标签</h2>
            <button type="button" aria-label="新建标签" title="新建标签" @click="editTag()"><Plus :size="15" /></button>
          </div>
          <p v-if="!library.tags.length" class="nav-empty">用颜色标签标记内容，点击标签即可筛选。</p>
          <div
            v-for="tag in library.tags"
            :key="tag.id"
            class="nav-row"
            :class="{ 'drop-into': dropTarget?.id === tag.id }"
            @dragover="dragOverTarget($event, tag.id)"
            @dragleave="dropTarget = undefined"
            @drop.prevent="dropOnTag(tag.id)"
          >
            <button
              type="button"
              class="nav-item"
              :class="{ active: page === 'library' && activeTags.includes(tag.id) }"
              :aria-pressed="activeTags.includes(tag.id)"
              :title="tag.name"
              @click="toggleTagFilter(tag.id)"
            >
              <i class="tag-dot" :style="{ background: tag.color }"></i><span>{{ tag.name }}</span
              ><em>{{ tagCounts.get(tag.id) }}</em>
            </button>
            <ADropdown :trigger="['click']" placement="bottomRight">
              <button type="button" class="more" :aria-label="`管理标签 ${tag.name}`"><Ellipsis :size="15" /></button>
              <template #overlay>
                <AMenu>
                  <AMenuItem key="edit" @click="editTag(tag)">编辑名称和颜色</AMenuItem>
                  <AMenuItem key="delete" danger @click="deleteTag(tag)">删除标签</AMenuItem>
                </AMenu>
              </template>
            </ADropdown>
          </div>
        </section>
      </nav>
      <footer>
        <button
          type="button"
          class="nav-item"
          :class="{ active: page === 'settings' }"
          :aria-current="page === 'settings' ? 'page' : undefined"
          @click="openSettings"
        >
          <Settings2 :size="16" /><span>设置</span>
        </button>
      </footer>
    </aside>
    <SettingsView v-if="page === 'settings'" @close="page = 'library'" />
    <main v-show="page === 'library'">
      <header class="topbar drag-region">
        <h2>{{ viewTitle }}</h2>
        <span class="count">{{ items.length }} 项</span>
        <div class="top-actions no-drag">
          <AButton size="small" @click="openFile"
            ><template #icon><FolderOpen :size="15" /></template>打开文件</AButton
          >
          <AButton size="small" type="primary" :title="`开始截图 ${shortcut}`" @click="capture"
            ><template #icon><Camera :size="15" /></template>截图</AButton
          >
        </div>
      </header>
      <div class="filters">
        <AInput
          v-model:value="query"
          class="search"
          allow-clear
          placeholder="搜索名称、分组或标签"
          aria-label="搜索历史记录"
          ><template #prefix><Search :size="14" /></template
        ></AInput>
        <button
          v-for="tag in library.tags.filter(entry => activeTags.includes(entry.id))"
          :key="tag.id"
          type="button"
          class="filter-tag"
          :aria-label="`取消筛选 ${tag.name}`"
          @click="toggleTagFilter(tag.id)"
        >
          <i class="tag-dot" :style="{ background: tag.color }"></i>{{ tag.name }}<X :size="12" />
        </button>
        <div class="mode-switch" role="group" aria-label="排列方式">
          <button
            v-for="option in modeOptions"
            :key="option.value"
            type="button"
            :aria-label="option.label"
            :title="option.label"
            :aria-pressed="mode === option.value"
            @click="mode = option.value"
          >
            <component :is="option.icon" :size="16" />
          </button>
        </div>
        <ASelect v-model:value="layout" class="layout-select" :options="layoutOptions" aria-label="归类方式" />
        <ASelect v-model:value="sort" class="sort-select" :options="sortOptions" aria-label="排序方式" />
      </div>
      <p v-if="settings && !settings.historyEnabled" class="notice">
        历史记录已关闭，新的截图和编辑不会显示在这里。<button type="button" @click="openSettings">前往设置</button>
      </p>
      <ADropdown :trigger="['contextmenu']">
        <div
          ref="content"
          class="content"
          tabindex="-1"
          @scroll.passive="onScroll"
          @click="onContentClick"
          @contextmenu.capture="onContextMenu"
        >
          <div v-if="loading || loadError" class="empty">
            <LoaderCircle v-if="loading" :size="24" class="spinning" />
            <template v-else>
              <h3>历史记录暂时无法读取</h3>
              <p>{{ loadError }}</p>
              <AButton v-if="api" @click="load">重新读取</AButton>
            </template>
          </div>
          <div v-else-if="!items.length" class="empty">
            <component :is="KIND_ICONS[view.kind]" :size="34" :stroke-width="1.4" />
            <template v-if="filtered">
              <h3>没有符合条件的内容</h3>
              <p>换个关键词，或减少标签筛选。</p>
              <AButton @click="clearFilters">清除筛选</AButton>
            </template>
            <template v-else-if="view.kind === 'video'">
              <h3>还没有视频</h3>
              <p>当前版本尚未提供录屏和视频导入，可以先建立视频分组。</p>
            </template>
            <template v-else-if="view.kind === 'pdf' && view.scope === 'all'">
              <h3>还没有 PDF</h3>
              <p>打开 PDF 并添加标注或水印后，会作为一份文档保存在这里，各页编辑可继续修改。</p>
              <AButton type="primary" @click="openFile">打开文件</AButton>
            </template>
            <template v-else-if="view.scope === 'all'">
              <h3>还没有历史记录</h3>
              <p>按 {{ shortcut }} 截图，截图和之后的编辑会自动出现在这里。</p>
              <AButton type="primary" @click="capture">开始截图</AButton>
            </template>
            <template v-else>
              <h3>“{{ viewTitle }}”里还没有内容</h3>
              <p>
                {{ view.scope === 'favorite' ? '点击星标即可收藏。' : '把内容拖到左侧分组，或在右键菜单中移动。' }}
              </p>
            </template>
          </div>
          <section v-for="section in visibleSections" v-else :key="section.key" class="group-section">
            <h3 v-if="section.title">
              <button type="button" title="选择或取消选择这一组" @click="selectSection(section.ids)">
                {{ section.title }}<small>{{ section.items.length }}</small>
              </button>
            </h3>
            <div :class="mode === 'card' ? 'grid' : 'list'">
              <component
                :is="mode === 'card' ? LibraryCard : LibraryRow"
                v-for="item in section.shown"
                :key="item.id"
                :item="item"
                :tags="library.tags"
                :group-name="layout === 'group' ? undefined : groupNames.get(item.groupId || '')"
                :selected="selected.has(item.id)"
                tabindex="0"
                draggable="true"
                @click="select($event, item.id)"
                @dblclick="openItem(item.id)"
                @toggle="toggle(item.id)"
                @favorite="favorite(item)"
                @dragstart="dragItems($event, item.id)"
                @dragend="endDrag"
              />
            </div>
          </section>
        </div>
        <template #overlay>
          <AMenu v-if="selection.length" class="item-menu" :selectable="false">
            <template v-if="single">
              <AMenuItem key="open" @click="openItem(single.id)">打开</AMenuItem>
              <AMenuItem key="edit" @click="openItem(single.id, true)">编辑</AMenuItem>
              <AMenuItem v-if="single.kind === 'image'" key="copy" @click="copyItem(single.id)">复制图片</AMenuItem>
              <AMenuItem key="rename" @click="renameItem(single)">重命名</AMenuItem>
              <AMenuItem key="reveal" @click="revealItem(single.id)">在文件夹中显示</AMenuItem>
              <AMenuDivider />
            </template>
            <AMenuItem key="favorite" @click="updateSelection({ favorite: !allFavorite })">{{
              allFavorite ? '取消收藏' : '收藏'
            }}</AMenuItem>
            <ASubMenu key="groups" title="移动到分组">
              <AMenuItem key="group-none" @click="moveSelection(null)">未分组</AMenuItem>
              <AMenuItem v-for="group in groupsOf(view.kind)" :key="group.id" @click="moveSelection(group.id)">{{
                group.name
              }}</AMenuItem>
              <AMenuDivider />
              <AMenuItem key="group-new" @click="editGroup(view.kind, undefined, [...selected])">新建分组…</AMenuItem>
            </ASubMenu>
            <ASubMenu key="tags" title="标签">
              <AMenuItem v-for="tag in library.tags" :key="tag.id" @click="toggleTag(tag.id)"
                ><span class="menu-tag"
                  ><i class="tag-dot" :style="{ background: tag.color }"></i>{{ tag.name
                  }}<Check v-if="hasTag(tag.id)" :size="14" /></span
              ></AMenuItem>
              <AMenuDivider v-if="library.tags.length" />
              <AMenuItem key="tag-new" @click="editTag(undefined, [...selected])">新建标签…</AMenuItem>
            </ASubMenu>
            <AMenuDivider />
            <AMenuItem key="delete" danger @click="deleteSelection">删除</AMenuItem>
          </AMenu>
          <AMenu v-else :selectable="false">
            <AMenuItem key="capture" @click="capture">开始截图</AMenuItem>
            <AMenuItem key="file" @click="openFile">打开文件</AMenuItem>
            <AMenuItem key="all" :disabled="!items.length" @click="selected = new Set(orderedIds)">全选</AMenuItem>
          </AMenu>
        </template>
      </ADropdown>
      <div v-if="selection.length" class="selection-bar" role="toolbar" aria-label="批量操作">
        <span>已选 {{ selection.length }} 项</span>
        <AButton v-if="single" size="small" @click="openItem(single.id, true)">编辑</AButton>
        <AButton v-if="single?.kind === 'image'" size="small" @click="copyItem(single.id)">复制</AButton>
        <ADropdown :trigger="['click']" placement="top">
          <AButton size="small">移动到分组</AButton>
          <template #overlay>
            <AMenu :selectable="false" class="scroll-menu">
              <AMenuItem key="none" @click="moveSelection(null)">未分组</AMenuItem>
              <AMenuItem v-for="group in groupsOf(view.kind)" :key="group.id" @click="moveSelection(group.id)">{{
                group.name
              }}</AMenuItem>
              <AMenuItem key="new" @click="editGroup(view.kind, undefined, [...selected])">新建分组…</AMenuItem>
            </AMenu>
          </template>
        </ADropdown>
        <ADropdown :trigger="['click']" placement="top">
          <AButton size="small">标签</AButton>
          <template #overlay>
            <AMenu :selectable="false" class="scroll-menu">
              <AMenuItem v-for="tag in library.tags" :key="tag.id" @click="toggleTag(tag.id)"
                ><span class="menu-tag"
                  ><i class="tag-dot" :style="{ background: tag.color }"></i>{{ tag.name
                  }}<Check v-if="hasTag(tag.id)" :size="14" /></span
              ></AMenuItem>
              <AMenuItem key="new" @click="editTag(undefined, [...selected])">新建标签…</AMenuItem>
            </AMenu>
          </template>
        </ADropdown>
        <AButton size="small" @click="updateSelection({ favorite: !allFavorite })">{{
          allFavorite ? '取消收藏' : '收藏'
        }}</AButton>
        <AButton size="small" danger @click="deleteSelection"
          ><template #icon><Trash2 :size="14" /></template>删除</AButton
        >
        <button
          type="button"
          class="icon-button"
          aria-label="取消选择"
          title="取消选择 Esc"
          @click="selected = new Set()"
        >
          <X :size="15" />
        </button>
      </div>
    </main>
  </div>
</template>

<style scoped>
.main-window {
  display: flex;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: #fff;
  font-size: 13px;
}
.sidebar {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  width: 224px;
  border-right: 1px solid #ebe7f0;
  background: #f8f6fa;
}
.brand {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-shrink: 0;
  height: 60px;
  padding: 0 16px;
}
.brand h1 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}
.brand small {
  color: #6f687b;
  font-size: 11px;
}
nav {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 10px 12px;
}
nav section + section {
  margin-top: 16px;
}
.nav-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 28px;
  padding: 0 3px 0 9px;
}
.nav-heading h2 {
  margin: 0;
  color: #6f687b;
  font-size: 12px;
  font-weight: 500;
}
.nav-heading button,
.more {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: #6f687b;
}
.nav-heading button:hover,
.more:hover {
  background: #e6e0ef;
  color: #3d3549;
}
.nav-item {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  height: 32px;
  padding: 0 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #443e50;
  text-align: left;
}
.nav-item span {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.nav-item em {
  color: #7a7386;
  font-size: 11px;
  font-style: normal;
  font-variant-numeric: tabular-nums;
}
.nav-item:hover {
  background: #eeeaf4;
}
.nav-item.active {
  background: #e7e0f8;
  color: #5b43b4;
  font-weight: 500;
}
.nav-item:focus-visible,
.nav-heading button:focus-visible,
.more:focus-visible {
  outline: 2px solid #9d86e2;
  outline-offset: -2px;
}
.nav-row {
  position: relative;
  border-radius: 7px;
}
.nav-row .more {
  position: absolute;
  top: 4px;
  right: 4px;
  opacity: 0;
}
.nav-row:hover .more,
.nav-row:focus-within .more {
  opacity: 1;
}
.nav-row:hover em,
.nav-row:focus-within em {
  visibility: hidden;
}
.drop-into {
  background: #ddd3f7;
  box-shadow: inset 0 0 0 1px #7860d2;
}
.drop-before {
  box-shadow: 0 -2px 0 #7860d2;
}
.drop-after {
  box-shadow: 0 2px 0 #7860d2;
}
.nav-empty {
  margin: 2px 9px;
  color: #6f687b;
  font-size: 12px;
  line-height: 1.6;
}
.tag-dot {
  flex-shrink: 0;
  width: 10px;
  height: 10px;
  margin: 0 3px;
  border-radius: 50%;
}
.sidebar footer {
  flex-shrink: 0;
  padding: 8px 10px;
  border-top: 1px solid #ebe7f0;
}
main {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}
.topbar {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-shrink: 0;
  height: 48px;
  padding: 0 150px 0 22px;
}
.topbar h2 {
  margin: 0;
  overflow: hidden;
  font-size: 16px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.count {
  flex-shrink: 0;
  color: #6f687b;
  font-size: 12px;
}
.top-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
  margin-left: auto;
}
main :deep(.ant-btn) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 30px;
  padding: 0 11px;
  border-radius: 7px;
  font-size: 12px;
  box-shadow: none;
}
main :deep(.ant-btn-icon) {
  display: inline-flex;
  margin: 0;
}
.filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex-shrink: 0;
  padding: 4px 22px 12px;
}
.search {
  width: 240px;
  height: 32px;
}
.mode-switch {
  display: flex;
  gap: 2px;
  margin-left: auto;
  padding: 2px;
  border-radius: 8px;
  background: #f0edf5;
}
.mode-switch button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #6f687b;
}
.mode-switch button:hover {
  color: #3d3549;
}
.mode-switch button[aria-pressed='true'] {
  background: #fff;
  color: #5b43b4;
  box-shadow: 0 1px 2px #34244124;
}
.mode-switch button:focus-visible {
  outline: 2px solid #9d86e2;
  outline-offset: 0;
}
.layout-select {
  width: 122px;
}
.sort-select {
  width: 108px;
}
.filters :deep(.ant-select-selector) {
  height: 32px;
}
.filters :deep(.ant-select-selection-item) {
  font-size: 12px;
  line-height: 30px;
}
.filter-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px 0 5px;
  border: 1px solid #ddd6e8;
  border-radius: 7px;
  background: #fff;
  color: #4c4559;
  font-size: 12px;
}
.filter-tag:hover {
  background: #f3f0f8;
}
.notice {
  flex-shrink: 0;
  margin: 0 22px 10px;
  padding: 8px 12px;
  border-radius: 7px;
  background: #fdf5e6;
  color: #7a5617;
  font-size: 12px;
}
.notice button {
  padding: 0 4px;
  border: 0;
  background: none;
  color: #5b43b4;
}
.content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 16px 76px;
  outline: 0;
}
.group-section h3 {
  margin: 0;
  padding: 10px 6px 6px;
  font-size: 13px;
  font-weight: 600;
}
.group-section h3 button {
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font-weight: inherit;
}
.group-section h3 small {
  margin-left: 7px;
  color: #6f687b;
  font-size: 11px;
  font-weight: 400;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(196px, 1fr));
  gap: 6px;
}
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  padding: 24px;
  color: #6f687b;
  text-align: center;
}
.empty h3 {
  margin: 14px 0 5px;
  color: #3b3546;
  font-size: 15px;
  font-weight: 600;
}
.empty p {
  max-width: 380px;
  margin: 0 0 16px;
  line-height: 1.7;
}
.selection-bar {
  position: absolute;
  bottom: 18px;
  left: 50%;
  display: flex;
  align-items: center;
  gap: 7px;
  max-width: calc(100% - 24px);
  padding: 8px 9px 8px 16px;
  transform: translateX(-50%);
  border: 1px solid #e0d9ea;
  border-radius: 12px;
  background: #fff;
  box-shadow: 0 6px 24px #3424411f;
  white-space: nowrap;
}
.selection-bar > span {
  margin-right: 6px;
  font-weight: 500;
}
.selection-bar .icon-button {
  width: 30px;
  height: 30px;
}
.menu-tag {
  display: flex;
  align-items: center;
  gap: 6px;
}
.menu-tag svg {
  margin-left: auto;
}
.item-menu {
  min-width: 160px;
}
.scroll-menu {
  max-height: 320px;
  overflow-y: auto;
}
.spinning {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
@media (max-width: 900px) {
  .sidebar {
    width: 196px;
  }
  .brand {
    gap: 7px;
    padding: 0 12px;
  }
  .topbar {
    gap: 7px;
    padding: 0 144px 0 16px;
  }
  .filters {
    padding: 4px 16px 12px;
  }
  .search {
    flex: 1 1 180px;
    width: auto;
    min-width: 140px;
  }
  .content {
    padding: 0 12px 76px;
  }
  .grid {
    grid-template-columns: repeat(auto-fill, minmax(168px, 1fr));
  }
}
@media (max-width: 760px) {
  .sidebar {
    width: 168px;
  }
  .brand {
    height: 52px;
    padding: 0 10px;
  }
  .brand h1 {
    font-size: 14px;
  }
  .brand small {
    display: none;
  }
  nav {
    padding: 0 8px 10px;
  }
  .sidebar footer {
    padding: 6px 8px;
  }
  .topbar {
    gap: 6px;
    padding: 0 142px 0 14px;
  }
  .topbar h2 {
    font-size: 15px;
  }
  .count {
    display: none;
  }
  .top-actions {
    gap: 6px;
  }
  main :deep(.ant-btn) {
    gap: 4px;
    padding: 0 9px;
  }
  .filters {
    gap: 6px;
    padding: 4px 14px 10px;
  }
  .search {
    flex: 1 1 100%;
    width: 100%;
  }
  .mode-switch {
    margin-left: 0;
  }
  .layout-select {
    flex: 1 1 104px;
    width: auto;
    min-width: 96px;
  }
  .sort-select {
    flex: 1 1 92px;
    width: auto;
    min-width: 88px;
  }
  .grid {
    grid-template-columns: repeat(auto-fill, minmax(156px, 1fr));
  }
  .selection-bar {
    flex-wrap: wrap;
    justify-content: center;
    gap: 5px;
    width: max-content;
    max-width: calc(100% - 20px);
    padding: 7px 10px;
  }
}
</style>
