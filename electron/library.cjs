'use strict'
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { pngSize } = require('./geometry.cjs')

const DAY = 24 * 60 * 60 * 1000
const KINDS = ['image', 'pdf', 'video']
const MAX_PIXELS = 100000000
const MAX_DOCUMENT_LENGTH = 192 * 1024 * 1024
const MAX_GROUPS = 200
const MAX_TAGS = 100
const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const COLOR = /^#[a-f0-9]{6}$/i
const MEDIA_FILE = /^([a-f0-9-]{36})\.(png|pdf|edited\.png|edit\.json|thumb\.webp)(?:\.[a-f0-9-]{36}\.tmp)?$/

const record = value => !!value && typeof value === 'object' && !Array.isArray(value)
const validId = value => typeof value === 'string' && ID.test(value)
const validDate = value => typeof value === 'string' && !Number.isNaN(Date.parse(value))
const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : 0)
const sourceSuffix = item => (item.kind === 'pdf' ? 'pdf' : 'png')
const isKept = item => item.favorite || !!item.groupId || item.tagIds.length > 0
const ageFrom = item => Math.max(Date.parse(item.updatedAt), item.releasedAt ? Date.parse(item.releasedAt) : 0)

function cleanName(value, limit, label) {
  const name = typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]+/g, ' ').trim() : ''
  if (!name) throw new Error(`请输入${label}`)
  if (name.length > limit) throw new Error(`${label}最多 ${limit} 个字符`)
  return name
}

function captureTitle(date = new Date(), label = '截图') {
  const pad = value => String(value).padStart(2, '0')
  return `${label} ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}.${pad(date.getMinutes())}.${pad(date.getSeconds())}`
}

/** Keep every readable entry of an index; drop references that no longer resolve. */
function readState(data) {
  if (!record(data) || data.version !== 1 || !['items', 'groups', 'tags'].every(key => Array.isArray(data[key])))
    throw new SyntaxError('历史记录索引格式无效')
  const unique = list => [...new Map(list.map(entry => [entry.id, entry])).values()]
  const named = entry => record(entry) && validId(entry.id) && typeof entry.name === 'string' && !!entry.name
  const groups = unique(data.groups.filter(group => named(group) && KINDS.includes(group.kind))).map(
    ({ id, kind, name }) => ({ id, kind, name }),
  )
  const tags = unique(data.tags.filter(tag => named(tag) && COLOR.test(tag.color))).map(({ id, name, color }) => ({
    id,
    name,
    color,
  }))
  const groupKinds = new Map(groups.map(group => [group.id, group.kind]))
  const tagIds = new Set(tags.map(tag => tag.id))
  const items = unique(
    data.items.filter(
      item =>
        record(item) &&
        validId(item.id) &&
        KINDS.includes(item.kind) &&
        validDate(item.createdAt) &&
        validDate(item.updatedAt),
    ),
  ).map(item => ({
    id: item.id,
    kind: item.kind,
    origin: item.origin === 'file' ? 'file' : 'capture',
    title: typeof item.title === 'string' && item.title ? item.title : captureTitle(new Date(item.createdAt)),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    ...(validDate(item.releasedAt) ? { releasedAt: item.releasedAt } : {}),
    width: count(item.width),
    height: count(item.height),
    pages: count(item.pages),
    bytes: count(item.bytes),
    revision: count(item.revision),
    edited: item.edited === true,
    favorite: item.favorite === true,
    groupId: groupKinds.get(item.groupId) === item.kind ? item.groupId : null,
    tagIds: Array.isArray(item.tagIds) ? [...new Set(item.tagIds)].filter(id => tagIds.has(id)) : [],
  }))
  return { items, groups, tags }
}

/**
 * Local history of captures and edits. Media files live beside a small JSON
 * index; every mutation runs in one queue and the index write is its commit.
 */
function createLibraryStore({ directory, onChanged = () => {} }) {
  const media = path.join(directory, 'media')
  const indexFile = path.join(directory, 'index.json')
  let state = { items: [], groups: [], tags: [] },
    ready,
    tail = Promise.resolve(),
    disposed = false

  const file = (id, suffix) => path.join(media, `${id}.${suffix}`)
  const find = id => state.items.find(item => item.id === id)
  const snapshot = () => structuredClone(state)

  async function replaceFile(target, data) {
    const temp = `${target}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(temp, data, { flag: 'wx', flush: true })
      await fs.rename(temp, target)
    } catch {
      throw new Error('历史记录写入失败，请检查磁盘空间和用户数据目录权限')
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {})
    }
  }
  async function commit(next) {
    await replaceFile(indexFile, JSON.stringify({ version: 1, ...next }))
    state = next
    try {
      onChanged(snapshot())
    } catch {
      /* Delivery is best-effort; the index is already committed. */
    }
  }

  async function readIndex() {
    let text
    try {
      text = await fs.readFile(indexFile, 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') return { items: [], groups: [], tags: [] }
      throw new Error('无法读取历史记录，请检查用户数据目录权限')
    }
    try {
      return readState(JSON.parse(text))
    } catch {
      // Keep the damaged index for inspection. Media files are adopted below.
      await fs.rename(indexFile, path.join(directory, `index.damaged-${Date.now()}.json`))
      return { items: [], groups: [], tags: [] }
    }
  }
  /** Re-list a capture whose media reached the disk without its index entry. */
  async function adopt(id, files) {
    if (files.has(`${id}.pdf`)) {
      const { birthtime, mtime, size } = await fs.stat(file(id, 'pdf'))
      return newItem({
        id,
        kind: 'pdf',
        origin: 'file',
        bytes: size,
        edited: files.has(`${id}.edit.json`),
        title: captureTitle(birthtime, 'PDF'),
        createdAt: birthtime.toISOString(),
        updatedAt: mtime.toISOString(),
      })
    }
    const edited = files.has(`${id}.edited.png`) && files.has(`${id}.edit.json`)
    const target = file(id, edited ? 'edited.png' : 'png')
    const { birthtime, mtime, size } = await fs.stat(target)
    const handle = await fs.open(target, 'r')
    try {
      const header = Buffer.alloc(33)
      await handle.read(header, 0, 33, 0)
      return newItem({
        id,
        ...pngSize(header),
        bytes: size,
        edited,
        title: captureTitle(birthtime),
        createdAt: birthtime.toISOString(),
        updatedAt: mtime.toISOString(),
      })
    } finally {
      await handle.close()
    }
  }
  function initialize() {
    ready ||= (async () => {
      await fs.mkdir(media, { recursive: true })
      const stored = await readIndex()
      const files = new Set(await fs.readdir(media))
      const items = stored.items.filter(item => item.kind === 'video' || files.has(`${item.id}.${sourceSuffix(item)}`))
      const known = new Set(items.map(item => item.id))
      const adopted = []
      for (const name of files) {
        const [, id, suffix] = MEDIA_FILE.exec(name) || []
        if (!id || (known.has(id) && !name.endsWith('.tmp'))) continue
        if (['png', 'pdf'].includes(suffix) && !name.endsWith('.tmp')) {
          const item = await adopt(id, files).catch(() => null)
          if (item) adopted.push(item)
        } else if (name.endsWith('.tmp') || !['png', 'pdf'].some(source => files.has(`${id}.${source}`)))
          await fs.rm(path.join(media, name), { force: true }).catch(() => {})
      }
      state = { ...stored, items: [...items, ...adopted] }
      if (adopted.length) await commit(state)
    })().catch(error => {
      ready = undefined
      throw error
    })
    return ready
  }
  function mutate(work) {
    if (disposed) return Promise.reject(new Error('应用正在退出，无法修改历史记录'))
    const result = tail.then(async () => {
      await initialize()
      return work()
    })
    tail = result.catch(() => {})
    return result
  }

  function newItem(values) {
    const now = new Date().toISOString()
    return {
      kind: 'image',
      origin: 'capture',
      createdAt: now,
      updatedAt: now,
      width: 0,
      height: 0,
      pages: 0,
      revision: 0,
      edited: false,
      favorite: false,
      groupId: null,
      tagIds: [],
      ...values,
    }
  }
  async function writeThumbnail(id, png) {
    try {
      const sharp = require('sharp')
      const thumbnail = await sharp(png, { limitInputPixels: MAX_PIXELS })
        .resize({ width: 640, height: 480, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82 })
        .toBuffer()
      await replaceFile(file(id, 'thumb.webp'), thumbnail)
    } catch {
      // The full picture is served instead of a missing or stale thumbnail.
      await fs.rm(file(id, 'thumb.webp'), { force: true }).catch(() => {})
    }
  }
  /** Losing the last reason to keep an item restarts its retention period. */
  function changeItems(change) {
    const releasedAt = new Date().toISOString()
    return state.items.map(item => {
      const next = change(item)
      return next !== item && isKept(item) && !isKept(next) ? { ...next, releasedAt } : next
    })
  }
  function checkDocument(document) {
    if (typeof document !== 'string' || document.length > MAX_DOCUMENT_LENGTH || !record(JSON.parse(document)))
      throw new Error('编辑记录无效或过大')
  }
  function checkIds(ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 100000 || !ids.every(validId))
      throw new Error('所选历史记录无效')
    return new Set(ids)
  }
  async function removeItems(ids) {
    const removed = new Set()
    for (const id of ids) {
      try {
        // The source goes last, so a partial failure can still be opened.
        for (const suffix of ['thumb.webp', 'edit.json', 'edited.png', 'png', 'pdf'])
          await fs.rm(file(id, suffix), { force: true })
        removed.add(id)
      } catch {
        /* Files in use stay listed and can be removed again. */
      }
    }
    if (removed.size) await commit({ ...state, items: state.items.filter(item => !removed.has(item.id)) })
    return removed.size
  }
  function expired(days, skip = new Set()) {
    if (!Number.isInteger(days) || days < 0) throw new Error('历史保留天数无效')
    if (!days) return []
    const limit = Date.now() - days * DAY
    return state.items.filter(item => !isKept(item) && !skip.has(item.id) && ageFrom(item) < limit).map(item => item.id)
  }
  function assertUniqueName(list, id, name, label) {
    if (list.some(entry => entry.id !== id && entry.name.toLowerCase() === name.toLowerCase()))
      throw new Error(`已有同名${label}“${name}”`)
  }

  return {
    initialize,
    async get() {
      await initialize()
      return snapshot()
    },
    /** The id is available immediately; `saved` settles after the files are committed. */
    add({ png, title, origin = 'capture' }) {
      const id = randomUUID()
      const saved = mutate(async () => {
        const size = pngSize(png)
        await replaceFile(file(id, 'png'), png)
        await writeThumbnail(id, png)
        const name =
          String(title || '')
            .trim()
            .slice(0, 200) || captureTitle()
        await commit({
          ...state,
          items: [...state.items, newItem({ id, ...size, bytes: png.length, title: name, origin })],
        })
      })
      return { id, saved }
    },
    /** A PDF stays one entry: its source file, plus the edits of every page. */
    addPdf({ bytes, title, pages }) {
      const id = randomUUID()
      const saved = mutate(async () => {
        await replaceFile(file(id, 'pdf'), bytes)
        const name =
          String(title || '')
            .trim()
            .slice(0, 200) || captureTitle(new Date(), 'PDF')
        await commit({
          ...state,
          items: [
            ...state.items,
            newItem({ id, kind: 'pdf', origin: 'file', bytes: bytes.length, pages: count(pages), title: name }),
          ],
        })
      })
      return { id, saved }
    },
    /** Without a document every page is back to its original. */
    savePdfEdit(id, { cover, document }) {
      return mutate(async () => {
        if (document !== undefined) checkDocument(document)
        const current = find(id)
        if (!current) return false
        if (document === undefined && !current.edited) return true
        if (document !== undefined) await replaceFile(file(id, 'edit.json'), document)
        await writeThumbnail(id, cover)
        const change = {
          edited: document !== undefined,
          revision: current.revision + 1,
          ...(document === undefined ? {} : { updatedAt: new Date().toISOString() }),
        }
        await commit({ ...state, items: state.items.map(item => (item.id === id ? { ...item, ...change } : item)) })
        if (document === undefined) await fs.rm(file(id, 'edit.json'), { force: true }).catch(() => {})
        return true
      })
    },
    /** Returns false when the item was deleted while its editor stayed open. */
    saveEdit(id, { png, document }) {
      return mutate(async () => {
        const size = pngSize(png)
        checkDocument(document)
        if (!find(id)) return false
        await replaceFile(file(id, 'edited.png'), png)
        await replaceFile(file(id, 'edit.json'), document)
        await writeThumbnail(id, png)
        const updatedAt = new Date().toISOString()
        await commit({
          ...state,
          items: state.items.map(item =>
            item.id === id
              ? { ...item, ...size, bytes: png.length, updatedAt, edited: true, revision: item.revision + 1 }
              : item,
          ),
        })
        return true
      })
    },
    /** Undoing every change brings the entry back to its original picture. */
    clearEdit(id) {
      return mutate(async () => {
        const current = find(id)
        if (!current) return false
        if (!current.edited) return true
        const png = await fs.readFile(file(id, 'png'))
        await writeThumbnail(id, png)
        const change = { ...pngSize(png), bytes: png.length, edited: false, revision: current.revision + 1 }
        await commit({ ...state, items: state.items.map(item => (item.id === id ? { ...item, ...change } : item)) })
        await Promise.allSettled(['edited.png', 'edit.json'].map(suffix => fs.rm(file(id, suffix), { force: true })))
        return true
      })
    },
    /** Source file plus the editable document, or the finished picture. */
    read(id, finished = false) {
      return mutate(async () => {
        const item = validId(id) && find(id)
        if (!item) throw new Error('历史记录不存在或已被删除')
        if (item.kind === 'video') throw new Error('当前版本暂不支持打开视频')
        if (finished && item.kind !== 'image') throw new Error('仅支持复制图片')
        try {
          const data = await fs.readFile(file(id, finished && item.edited ? 'edited.png' : sourceSuffix(item)))
          const document = !finished && item.edited ? await fs.readFile(file(id, 'edit.json'), 'utf8') : undefined
          return { kind: item.kind, data, document, title: item.title }
        } catch {
          throw new Error('无法读取历史文件，可能已被移动或删除')
        }
      })
    },
    async thumbnail(id) {
      const item = validId(id) && find(id)
      if (!item) return null
      const thumb = await fs.readFile(file(id, 'thumb.webp')).catch(() => null)
      if (thumb) return { type: 'image/webp', data: thumb }
      if (item.kind !== 'image') return null
      const data = await fs.readFile(file(id, item.edited ? 'edited.png' : 'png')).catch(() => null)
      return data && { type: 'image/png', data }
    },
    filePath(id) {
      const item = validId(id) && find(id)
      if (!item) throw new Error('历史记录不存在或已被删除')
      return file(id, item.kind === 'image' && item.edited ? 'edited.png' : sourceSuffix(item))
    },
    updateItems(ids, patch) {
      return mutate(async () => {
        const selected = checkIds(ids)
        if (!record(patch)) throw new Error('历史记录修改内容无效')
        const { title, groupId, favorite, addTagIds = [], removeTagIds = [] } = patch
        const name = title === undefined ? undefined : cleanName(title, 200, '名称')
        const group = groupId ? state.groups.find(entry => entry.id === groupId) : undefined
        if (groupId && !group) throw new Error('分组不存在，请重新选择')
        if (![addTagIds, removeTagIds].every(list => Array.isArray(list))) throw new Error('标签修改内容无效')
        if (!addTagIds.every(id => state.tags.some(tag => tag.id === id))) throw new Error('标签不存在，请重新选择')
        if (favorite !== undefined && typeof favorite !== 'boolean') throw new Error('收藏状态无效')
        if (group && state.items.some(item => selected.has(item.id) && item.kind !== group.kind))
          throw new Error('图片、PDF 和视频只能移动到各自的分组')
        await commit({
          ...state,
          items: changeItems(item =>
            selected.has(item.id)
              ? {
                  ...item,
                  ...(name === undefined ? {} : { title: name }),
                  ...(groupId === undefined ? {} : { groupId: groupId || null }),
                  ...(favorite === undefined ? {} : { favorite }),
                  tagIds: [...new Set([...item.tagIds, ...addTagIds])].filter(id => !removeTagIds.includes(id)),
                }
              : item,
          ),
        })
      })
    },
    deleteItems(ids) {
      return mutate(async () => {
        const selected = [...checkIds(ids)].filter(find)
        const removed = await removeItems(selected)
        if (removed < selected.length) throw new Error(`${selected.length - removed} 项正被占用，暂未删除，请稍后重试`)
      })
    },
    saveGroup(input) {
      return mutate(async () => {
        const name = cleanName(input?.name, 40, '分组名称')
        const existing = input.id === undefined ? undefined : state.groups.find(group => group.id === input.id)
        if (input.id !== undefined && !existing) throw new Error('分组不存在，可能已被删除')
        const kind = existing?.kind || input.kind
        if (!KINDS.includes(kind)) throw new Error('分组类型无效')
        if (!existing && state.groups.length >= MAX_GROUPS) throw new Error(`最多创建 ${MAX_GROUPS} 个分组`)
        assertUniqueName(
          state.groups.filter(group => group.kind === kind),
          existing?.id,
          name,
          '分组',
        )
        const group = { id: existing?.id || randomUUID(), kind, name }
        await commit({
          ...state,
          groups: existing
            ? state.groups.map(entry => (entry.id === group.id ? group : entry))
            : [...state.groups, group],
        })
        return group
      })
    },
    deleteGroup(id) {
      return mutate(() =>
        commit({
          ...state,
          groups: state.groups.filter(group => group.id !== id),
          items: changeItems(item => (item.groupId === id ? { ...item, groupId: null } : item)),
        }),
      )
    },
    orderGroups(kind, ids) {
      return mutate(async () => {
        const groups = state.groups.filter(group => group.kind === kind)
        const ordered = Array.isArray(ids) ? ids.map(id => groups.find(group => group.id === id)) : []
        if (new Set(ordered).size !== groups.length || ordered.length !== groups.length || ordered.includes(undefined))
          throw new Error('分组列表已变化，请重新排序')
        await commit({ ...state, groups: [...state.groups.filter(group => group.kind !== kind), ...ordered] })
      })
    },
    saveTag(input) {
      return mutate(async () => {
        const name = cleanName(input?.name, 20, '标签名称')
        if (typeof input.color !== 'string' || !COLOR.test(input.color)) throw new Error('标签颜色无效')
        const existing = input.id === undefined ? undefined : state.tags.find(tag => tag.id === input.id)
        if (input.id !== undefined && !existing) throw new Error('标签不存在，可能已被删除')
        if (!existing && state.tags.length >= MAX_TAGS) throw new Error(`最多创建 ${MAX_TAGS} 个标签`)
        assertUniqueName(state.tags, existing?.id, name, '标签')
        const tag = { id: existing?.id || randomUUID(), name, color: input.color.toLowerCase() }
        await commit({
          ...state,
          tags: existing ? state.tags.map(entry => (entry.id === tag.id ? tag : entry)) : [...state.tags, tag],
        })
        return tag
      })
    },
    deleteTag(id) {
      return mutate(() =>
        commit({
          ...state,
          tags: state.tags.filter(tag => tag.id !== id),
          items: changeItems(item =>
            item.tagIds.includes(id) ? { ...item, tagIds: item.tagIds.filter(tag => tag !== id) } : item,
          ),
        }),
      )
    },
    async countExpired(days) {
      await initialize()
      return expired(days).length
    },
    cleanup: (days, skip) =>
      mutate(async () => {
        const ids = expired(days, skip)
        return ids.length ? removeItems(ids) : 0
      }),
    async dispose() {
      disposed = true
      await tail
    },
  }
}

module.exports = { createLibraryStore }
