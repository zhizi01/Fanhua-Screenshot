'use strict'
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  Notification,
  ipcMain,
  globalShortcut,
  desktopCapturer,
  screen,
  nativeImage,
  dialog,
  clipboard,
  ClipboardItem,
  session,
  utilityProcess,
  protocol,
  shell,
} = require('electron')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { promisify } = require('node:util')
const inflate = promisify(require('node:zlib').inflateRaw)
const { NativeHelper } = require('./native-helper.cjs')
const { watchCaptureWindow } = require('./capture-lifecycle.cjs')
const { createFeatureHandlers } = require('./features.cjs')
const { createTranslationService } = require('./translation.cjs')
const { createImageClipboard } = require('./image-clipboard.cjs')
const { createLocalSendService } = require('./localsend.cjs')
const { OPEN_EXTENSIONS, parseEditImageArgs, readPreviewFile } = require('./image-open.cjs')
const { createPdfService } = require('./pdf.cjs')
const { createSettingsStore } = require('./settings.cjs')
const { createContextMenuService } = require('./context-menu.cjs')
const { createStartupNotifier } = require('./startup-notification.cjs')
const { createLoginItemService } = require('./login-item.cjs')
const { createShortcutService, formatShortcut, shortcutKeyCodes } = require('./shortcut.cjs')
const { createLibraryStore } = require('./library.cjs')
const { isGameWindow, gameRegion, isBlackRegion, pasteWindow } = require('./game-window.cjs')
const { selectionToPixels, intersectRect, decodePngDataUrl } = require('./geometry.cjs')

app.setName('繁花有图')
const APP_ID = 'cn.fanhua.screenshot'
const MEDIA_SCHEME = 'fanhua-media'
const HISTORY_CLEANUP_INTERVAL = 6 * 60 * 60 * 1000
protocol.registerSchemesAsPrivileged([{ scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true } }])
const devUrl = !app.isPackaged && process.env.VITE_DEV_SERVER_URL
const helper = new NativeHelper({ onReady: watchGameHotkey, onEvent: onHelperEvent })
const managedWindows = new Map()
const captures = new Map()
const previews = new Map()
// Title and history entry of each preview window; the id stays null until recorded.
const previewRecords = new Map()
const previewFlushes = new Map()
const closingPreviews = new Map()
const overlayPool = new Map()
const features = createFeatureHandlers({ app, dialog, nativeImage, clipboard, helper })
const imageClipboard = createImageClipboard({ clipboard, ClipboardItem, nativeImage })
const localSend = createLocalSendService({ app, dialog, nativeImage })
const pdfService = createPdfService({ app, dialog })
const contextMenu = createContextMenuService({ app })
const shortcutService = createShortcutService({
  globalShortcut,
  onCapture: () => captureFromHotkey(splitHotkeys() ? 'regular' : 'auto'),
  onChanged: shortcutsChanged,
})
const gameShortcutService = createShortcutService({
  globalShortcut,
  onCapture: () => captureFromHotkey('game'),
  onChanged: shortcutsChanged,
})
const settingsStore = createSettingsStore({
  directory: app.getPath('userData'),
  contextMenu,
  shortcut: shortcutService,
  gameShortcut: gameShortcutService,
  onChanged: settings => {
    broadcastSettings(settings)
    shortcutsChanged()
  },
})
const loginItem = createLoginItemService({ app })
const library = createLibraryStore({
  directory: path.join(app.getPath('userData'), 'library'),
  onChanged: snapshot => broadcast(['main'], 'library:changed', snapshot),
})
const translation = createTranslationService({
  modelRoot: app.isPackaged
    ? path.join(process.resourcesPath, 'translation')
    : path.join(__dirname, '..', 'resources', 'translation'),
  forkProcess: (file, options) => utilityProcess.fork(file, [], options),
})
let mainWindow = null
let mainSize = { width: 1180, height: 760 }
let settingsWindow = null
let startupNotifier = null
let tray = null
let captureSession = null
let lastHotkeyAt = 0
let quitting = false
let shutdownReady = false
let poolRefreshTimer = null
let monitorCache = null
let historyTimer = null
let historyErrorShown = false

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

function createIcon() {
  const size = 32
  const bitmap = Buffer.alloc(size * size * 4)
  const petals = Array.from({ length: 5 }, (_, i) => {
    const angle = (i * Math.PI * 2) / 5 - Math.PI / 2
    return { x: 15.5 + Math.cos(angle) * 7.2, y: 15.5 + Math.sin(angle) * 7.2 }
  })
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const index = (y * size + x) * 4
      if (petals.some(p => Math.hypot(x - p.x, y - p.y) < 7)) {
        bitmap[index] = 210
        bitmap[index + 1] = 96
        bitmap[index + 2] = 120
        bitmap[index + 3] = 255
      }
      if (Math.hypot(x - 15.5, y - 15.5) < 4.5) {
        bitmap[index] = 246
        bitmap[index + 1] = 240
        bitmap[index + 2] = 255
        bitmap[index + 3] = 255
      }
    }
  return nativeImage.createFromBitmap(bitmap, { width: size, height: size, scaleFactor: 1 })
}

function makeWindow(view, options = {}) {
  const win = new BrowserWindow({
    width: 1140,
    height: 820,
    minWidth: 840,
    minHeight: 620,
    show: false,
    frame: false,
    backgroundColor: '#f6f5f8',
    title: '繁花有图',
    icon: createIcon(),
    autoHideMenuBar: true,
    ...options,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  })
  managedWindows.set(win.webContents.id, { win, view })
  win.setMenu(null)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.on('will-attach-webview', event => event.preventDefault())
  win.webContents.on('before-input-event', (event, input) => {
    if (view === 'capture' && input.key === 'Escape') {
      event.preventDefault()
      cancelCapture()
    }
    if (input.type === 'keyDown' && (input.control || input.meta) && ['+', '-', '=', '0'].includes(input.key)) {
      // Browser zoom changes DIP mapping; image zoom is managed by the editor.
      event.preventDefault()
    }
  })
  const webContentsId = win.webContents.id
  win.webContents.on('render-process-gone', () => {
    translation.cancelOwner(webContentsId)
    void pdfService.cancelOwner(webContentsId).catch(console.error)
    previewFlushes.get(webContentsId)?.()
  })
  if (view === 'preview') win.on('close', event => closePreview(event, win))
  if (view === 'capture') {
    watchCaptureWindow(
      win,
      () => captures.get(webContentsId),
      () => captureSession,
      (current, reason) => {
        finishSession(current)
        showError(new Error(reason))
      },
    )
  }
  win.on('closed', () => {
    translation.cancelOwner(webContentsId)
    void pdfService.cancelOwner(webContentsId).catch(console.error)
    managedWindows.delete(webContentsId)
    previews.delete(webContentsId)
    previewRecords.delete(webContentsId)
    previewFlushes.get(webContentsId)?.()
    const capture = captures.get(webContentsId)
    captures.delete(webContentsId)
    if (capture && captureSession === capture.session && !capture.session.finishing) cancelCapture()
    for (const [id, pooled] of overlayPool) if (pooled.win === win) overlayPool.delete(id)
  })
  if (view === 'capture') {
    // Discard a stalled renderer as well as a crashed one. Reusing it would
    // otherwise make every later session time out waiting for capture:ready.
    const discardOverlay = () => {
      for (const [id, pooled] of overlayPool) if (pooled.win === win) overlayPool.delete(id)
      if (!win.isDestroyed()) win.destroy()
    }
    win.webContents.on('render-process-gone', discardOverlay)
    win.on('unresponsive', discardOverlay)
  } else if (view === 'settings' || view === 'main') {
    const discard = () => {
      if (!win.isDestroyed()) win.destroy()
    }
    win.webContents.on('render-process-gone', discard)
    win.on('unresponsive', discard)
  }
  return win
}

async function loadView(win, view) {
  if (devUrl) {
    const url = new URL(devUrl)
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') throw new Error('开发服务器必须使用本机地址')
    url.searchParams.set('view', view)
    await win.loadURL(url.toString())
  } else await win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { query: { view } })
}

function revealWindow(win) {
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

async function openMain() {
  if (quitting) return
  if (mainWindow && !mainWindow.isDestroyed()) return revealWindow(mainWindow)
  const work = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  const width = Math.min(mainSize.width, work.width),
    height = Math.min(mainSize.height, work.height)
  const win = makeWindow('main', {
    x: Math.round(work.x + (work.width - width) / 2),
    y: Math.round(work.y + (work.height - height) / 2),
    width,
    height,
    minWidth: Math.min(860, work.width),
    minHeight: Math.min(540, work.height),
    frame: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#ffffff', symbolColor: '#5b5268', height: 48 },
    backgroundColor: '#ffffff',
  })
  mainWindow = win
  win.on('close', () => {
    mainSize = win.getNormalBounds()
  })
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })
  try {
    await loadView(win, 'main')
    if (!win.isDestroyed()) revealWindow(win)
  } catch (error) {
    if (!win.isDestroyed()) win.destroy()
    throw error
  }
}

async function openSettings() {
  if (quitting) return
  if (settingsWindow && !settingsWindow.isDestroyed()) return revealWindow(settingsWindow)
  const work = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  const width = Math.min(660, work.width),
    height = Math.min(640, work.height)
  settingsWindow = makeWindow('settings', {
    width,
    height,
    minWidth: Math.min(480, work.width),
    minHeight: Math.min(420, work.height),
    maximizable: false,
    x: Math.round(work.x + (work.width - width) / 2),
    y: Math.round(work.y + (work.height - height) / 2),
  })
  const win = settingsWindow
  win.on('closed', () => {
    if (settingsWindow === win) settingsWindow = null
  })
  try {
    await loadView(win, 'settings')
    if (!win.isDestroyed()) {
      win.show()
      win.focus()
    }
  } catch (error) {
    win.destroy()
    throw error
  }
}

function showError(error) {
  if (quitting) return
  const message = error instanceof Error ? error.message : String(error)
  void dialog.showMessageBox({ type: 'error', title: '繁花有图', message: '暂时无法完成操作', detail: message })
}

function splitHotkeys() {
  return settingsStore.snapshot().hotkeyMode === 'split'
}

function shortcutsChanged() {
  updateTray()
  watchGameHotkey()
}

/** The combination that starts an in-game capture: its own one, or the shared one. */
function gameHotkeyState() {
  return (splitHotkeys() ? gameShortcutService : shortcutService).getState()
}

/** Arm the raw input fallback for games that suppress system hotkeys. */
function watchGameHotkey() {
  if (quitting) return
  const { shortcut, shortcutRegistered } = gameHotkeyState()
  void helper
    .request('hotkey', shortcutRegistered ? shortcutKeyCodes(shortcut) : { key: 0, modifiers: 0 })
    .catch(error => console.warn('游戏热键备用监听未启用:', error))
}

function onHelperEvent(event) {
  if (event !== 'hotkey') return
  // The system hotkey normally arrives too; step in only when it was suppressed.
  setTimeout(() => {
    if (quitting || Date.now() - lastHotkeyAt < 600 || !gameHotkeyState().shortcutRegistered) return
    captureFromHotkey(splitHotkeys() ? 'game' : 'auto')
  }, 120)
}

function captureFromHotkey(mode) {
  lastHotkeyAt = Date.now()
  void startCapture(undefined, mode).catch(showError)
}

function updateTray() {
  if (!tray) return
  const { shortcut, shortcutRegistered } = shortcutService.getState()
  const label = formatShortcut(shortcut)
  const game = splitHotkeys() ? gameShortcutService.getState() : null
  const gameLabel = game && formatShortcut(game.shortcut)
  const retryItem = (name, registered) => ({
    label: registered ? `${name} 已启用` : `${name} 未启用 · 点击重试`,
    enabled: !registered,
    click: () => {
      try {
        registerShortcut()
      } catch (error) {
        showError(error)
      }
    },
  })
  tray.setToolTip(
    `繁花有图 · ${label} ${shortcutRegistered ? '截图' : '未启用'}${game ? ` · ${gameLabel} ${game.shortcutRegistered ? '游戏截图' : '未启用'}` : ''}`,
  )
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开主界面', click: () => void openMain().catch(showError) },
      { label: '开始截图', accelerator: shortcut, click: () => void startCapture().catch(showError) },
      { label: '设置…', click: () => void openSettings().catch(showError) },
      { label: '打开图片 / PDF…', click: () => void openImage().catch(showError) },
      { type: 'separator' },
      retryItem(label, shortcutRegistered),
      ...(game ? [retryItem(`游戏 ${gameLabel}`, game.shortcutRegistered)] : []),
      { type: 'separator' },
      { label: '退出繁花有图', click: () => app.quit() },
    ]),
  )
}

function registerShortcut() {
  shortcutService.retry()
  gameShortcutService.retry()
}

function broadcast(views, channel, value) {
  for (const { win, view } of managedWindows.values()) {
    if (views.includes(view) && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      try {
        win.webContents.send(channel, value)
      } catch {
        /* Window closed during broadcast. */
      }
    }
  }
}

function broadcastSettings(settings) {
  broadcast(['main', 'settings', 'preview'], 'settings:changed', settings)
  void cleanHistory()
}

function cleanHistory() {
  // Unreadable settings fall back to the default period. Never delete then:
  // the user may have chosen to keep everything.
  if (quitting || settingsStore.getError()) return Promise.resolve()
  const open = new Set([...previewRecords.values()].map(entry => entry.id))
  return library
    .cleanup(settingsStore.snapshot().historyRetentionDays, open)
    .catch(error => console.warn('历史记录清理未完成:', error))
}

/** Record a picture without delaying the capture; report a failing disk once. */
function recordHistory(add) {
  if (!settingsStore.snapshot().historyEnabled) return null
  const { id, saved } = add()
  saved.catch(error => {
    console.warn('历史记录保存失败:', error)
    if (!historyErrorShown) showError(new Error(`本次内容未能保存到历史记录。${error.message}`))
    historyErrorShown = true
  })
  return id
}

/** A selection snapped to a window is easier to find by that window's title. */
function selectedWindowTitle(windows, rect) {
  const match = windows.find(item => ['x', 'y', 'width', 'height'].every(key => Math.abs(item[key] - rect[key]) <= 1))
  return typeof match?.title === 'string' ? match.title : ''
}

/** Ask a preview to write its latest edits before the window disappears. */
function flushPreview(win) {
  const id = win.webContents.id
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer)
      previewFlushes.delete(id)
      resolve()
    }
    const timer = setTimeout(finish, 15000)
    previewFlushes.set(id, finish)
    win.webContents.send('library:flush')
  })
}

function closePreview(event, win) {
  if (quitting) return
  event.preventDefault()
  if (closingPreviews.has(win)) return
  win.hide()
  closingPreviews.set(
    win,
    flushPreview(win).finally(() => {
      closingPreviews.delete(win)
      if (!win.isDestroyed()) win.destroy()
    }),
  )
}

async function openLibraryItem(id, editing) {
  for (const [contentsId, entry] of previewRecords) {
    if (entry.id !== id) continue
    const win = managedWindows.get(contentsId)?.win
    if (closingPreviews.has(win)) await closingPreviews.get(win)
    else if (win) return revealWindow(win)
  }
  const { kind, data, document, title } = await library.read(id)
  if (kind === 'pdf')
    return openPreviewDocument(
      { pdf: { name: title, bytes: new Uint8Array(data) } },
      { editing, document, libraryId: id },
    )
  await openPreview(nativeImage.createFromBuffer(data), {
    editing,
    dataUrl: `data:image/png;base64,${data.toString('base64')}`,
    document,
    title,
    libraryId: id,
  })
}

async function saveLibraryEdit(win, edit) {
  const preview = previews.get(win.webContents.id),
    entry = previewRecords.get(win.webContents.id)
  if (!preview || !entry) throw new Error('图片已关闭')
  const { pdf } = preview
  const document = edit?.document
  const image = pdf ? edit?.cover : edit?.png
  if ((pdf || document) && !(image instanceof Uint8Array)) throw new Error('编辑后的图片数据无效')
  const save = id =>
    pdf
      ? library.savePdfEdit(id, { cover: Buffer.from(image), document })
      : document
        ? library.saveEdit(id, { png: Buffer.from(image), document })
        : library.clearEdit(id)
  if (entry.id && (await save(entry.id))) return
  // Not recorded yet, or deleted in the main window: list the edited file again.
  entry.id = null
  if (!document) return
  entry.id = recordHistory(() =>
    pdf
      ? library.addPdf({ bytes: Buffer.from(pdf.bytes), title: entry.title, pages: edit.pages })
      : library.add({ png: decodePngDataUrl(preview.dataUrl), title: entry.title, origin: 'file' }),
  )
  if (entry.id && !(await save(entry.id))) throw new Error('历史记录暂时无法写入')
}

async function appState() {
  let contextMenuState
  try {
    contextMenuState = await contextMenu.getState()
  } catch (error) {
    contextMenuState = {
      available: false,
      enabled: false,
      registered: 0,
      total: 6,
      legacyMachine: false,
      conflict: false,
      reason: error instanceof Error ? error.message : '无法读取右键菜单状态',
    }
  }
  const login = loginItem.getState()
  return {
    ...shortcutService.getState(),
    gameShortcut: gameShortcutService.getState(),
    launchAtLogin: login.enabled,
    ...(login.reason ? { launchAtLoginReason: login.reason } : {}),
    version: app.getVersion(),
    platform: process.platform,
    isPackaged: app.isPackaged,
    contextMenu: contextMenuState,
    ...(settingsStore.getError() ? { settingsError: settingsStore.getError() } : {}),
  }
}

function ensureOverlay(display) {
  const old = overlayPool.get(display.id)
  if (old && !old.win.isDestroyed()) return old
  const bounds = display.bounds
  const win = makeWindow('capture', {
    ...bounds,
    minWidth: 1,
    minHeight: 1,
    maxWidth: bounds.width,
    maxHeight: bounds.height,
    useContentSize: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    roundedCorners: false,
    enableLargerThanScreen: true,
    backgroundColor: '#00000000',
    transparent: true,
  })
  win.setBounds(bounds)
  win.setAlwaysOnTop(true, 'screen-saver')
  const pooled = { win, loaded: null }
  overlayPool.set(display.id, pooled)
  pooled.loaded = loadView(win, 'capture').catch(error => {
    if (overlayPool.get(display.id) === pooled) overlayPool.delete(display.id)
    if (!win.isDestroyed()) win.destroy()
    throw error
  })
  // Prewarming is optional; a failed preload is retried by the next capture.
  pooled.loaded.catch(() => {})
  return pooled
}

function warmOverlays() {
  if (quitting) return
  void physicalMonitors()
  for (const display of screen.getAllDisplays()) ensureOverlay(display)
}

// Exact physical monitor rectangles from the per-monitor DPI aware helper.
function physicalMonitors() {
  if (!monitorCache) {
    const request = helper
      .request('monitors')
      .then(list =>
        (Array.isArray(list) ? list : []).filter(
          item =>
            ['x', 'y', 'width', 'height'].every(key => Number.isInteger(item?.[key])) &&
            item.width > 0 &&
            item.height > 0,
        ),
      )
      .catch(() => {
        if (monitorCache === request) monitorCache = null
        return []
      })
    monitorCache = request
  }
  return monitorCache
}

// desktopCapturer letterboxes (and resamples) every screen into thumbnailSize.
// Requesting each display's exact native size keeps the frame pixel-for-pixel.
function capturePixelSize(display, monitors) {
  const bounds =
    process.platform === 'win32'
      ? screen.dipToScreenRect(null, display.bounds)
      : {
          ...display.bounds,
          width: Math.round(display.bounds.width * display.scaleFactor),
          height: Math.round(display.bounds.height * display.scaleFactor),
        }
  const monitor = monitors.find(
    item =>
      Math.abs(item.x - bounds.x) <= 2 &&
      Math.abs(item.y - bounds.y) <= 2 &&
      Math.abs(item.width - bounds.width) <= 4 &&
      Math.abs(item.height - bounds.height) <= 4,
  )
  return monitor ? { width: monitor.width, height: monitor.height } : { width: bounds.width, height: bounds.height }
}

function layoutOverlay(win, display) {
  win.setMaximumSize(display.bounds.width, display.bounds.height)
  win.setBounds(display.bounds)
}

// An exclusive fullscreen game gives up its resolution when the overlay takes
// focus. The frozen frame is still valid, so refit the overlay and carry on.
function keepGameSession() {
  const current = captureSession
  if (!current?.game) return false
  const displays = new Map(screen.getAllDisplays().map(display => [display.id, display]))
  if (current.windows.some(item => item.win.isDestroyed() || !displays.has(item.display.id))) return false
  current.displaysDirty = true
  for (const item of current.windows) layoutOverlay(item.win, displays.get(item.display.id))
  return true
}

function displaysChanged() {
  if (keepGameSession()) return
  cancelCapture()
  monitorCache = null
  for (const pooled of overlayPool.values()) if (!pooled.win.isDestroyed()) pooled.win.destroy()
  overlayPool.clear()
  clearTimeout(poolRefreshTimer)
  poolRefreshTimer = setTimeout(warmOverlays, 250)
}

function finishSession(current, restoreWindows = true) {
  current.finishing = true
  clearTimeout(current.timer)
  if (current.escapeRegistered) globalShortcut.unregister('Escape')
  for (const item of current.windows) {
    captures.delete(item.webContentsId)
    item.resolveReady()
    if (!item.win.isDestroyed()) {
      item.win.hide()
      item.win.webContents.send('capture:context-changed', null)
    }
  }
  current.windows.length = 0
  if (captureSession === current) captureSession = null
  if (restoreWindows) {
    for (const win of current.hiddenWindows) if (!win.isDestroyed()) win.showInactive()
    if (current.focusedWindow && !current.focusedWindow.isDestroyed()) current.focusedWindow.focus()
    if (current.game && current.returnToGame) void activateWindow(current.game.id, true)
  }
  if (current.displaysDirty) displaysChanged()
}

function cancelCapture() {
  const current = captureSession
  if (current) finishSession(current)
}

function activateWindow(handle, restore) {
  return helper.request('activate', { handle, restore }).catch(() => false)
}

function screenSource(sources, display, displayCount) {
  return (
    sources.find(item => item.display_id === String(display.id)) ||
    (displayCount === 1 && sources.length === 1 ? sources[0] : null)
  )
}

/**
 * Duplicating the screen can return a black game: retry once for a transient
 * mode switch, then read the game window itself and place it into the frame.
 */
async function recoverGameFrame(game, display, displayCount, frame, size, screenBounds) {
  const region = gameRegion(game, screenBounds, size)
  if (!region) return frame
  const usable = image => {
    if (!image || image.isEmpty()) return false
    const actual = image.getSize()
    const visible = gameRegion(game, screenBounds, actual)
    return !!visible && !isBlackRegion(image.toBitmap(), actual.width, visible)
  }
  if (usable(frame)) return frame
  try {
    await delay(50)
    const screens = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: size,
      fetchWindowIcons: false,
    })
    const retried = screenSource(screens, display, displayCount)?.thumbnail
    if (usable(retried)) return retried
    const area = intersectRect(game, screenBounds)
    const { width, height } = area
    for (const print of [false, true]) {
      const data = await helper.request('picture', { handle: game.id, ...area, print })
      const bitmap = data ? await inflate(Buffer.from(data, 'base64')) : null
      // A genuinely dark scene is black in every source; keep the original frame.
      if (bitmap?.length !== width * height * 4 || isBlackRegion(bitmap, width, { x: 0, y: 0, width, height })) continue
      const intact = frame && !frame.isEmpty()
      const frameSize = intact ? frame.getSize() : size
      const pixels = intact ? Buffer.from(frame.toBitmap()) : Buffer.alloc(size.width * size.height * 4)
      if (!intact) for (let alpha = 3; alpha < pixels.length; alpha += 4) pixels[alpha] = 255
      pasteWindow(pixels, frameSize, bitmap, { width, height }, area.x - screenBounds.x, area.y - screenBounds.y)
      return nativeImage.createFromBitmap(pixels, { ...frameSize, scaleFactor: 1 })
    }
    return frame
  } catch (error) {
    console.warn('游戏画面补采未完成:', error)
    return frame
  }
}

/**
 * mode: 'regular' keeps the desktop flow, 'game' treats the foreground window as
 * a game, and 'auto' (merged hotkey) decides from the foreground window.
 */
async function startCapture(originWindow, mode = 'regular') {
  if (captureSession || quitting) return
  const current = {
    id: randomUUID(),
    windows: [],
    finishing: false,
    hiddenWindows: originWindow instanceof BrowserWindow && originWindow.isVisible() ? [originWindow] : [],
    focusedWindow: BrowserWindow.getFocusedWindow(),
    escapeRegistered: false,
    game: null,
    returnToGame: true,
    displaysDirty: false,
    timer: null,
  }
  captureSession = current
  current.escapeRegistered = globalShortcut.register('Escape', cancelCapture)
  // A hotkey keeps the current desktop intact. Only an explicitly clicked
  // settings/preview window is hidden before taking the frozen background.
  for (const win of current.hiddenWindows) win.hide()
  current.timer = setTimeout(() => {
    if (captureSession !== current) return
    finishSession(current)
    showError(new Error('截图准备超时，请重试'))
  }, 20000)
  try {
    // Windows needs a composition frame after hiding a window.
    if (current.hiddenWindows.length) await delay(65)
    if (captureSession !== current) return
    const displays = screen.getAllDisplays()
    // Ask before any overlay appears; afterwards the game is no longer in front.
    const foregroundRequest =
      mode === 'regular'
        ? Promise.resolve(null)
        : helper.request('foreground', { excludeProcessId: process.pid }).catch(() => null)
    // Pooled overlays are hidden here and filtered by IsWindowVisible.
    // Visible pinned previews must remain eligible for window snapping.
    const windowsRequest = helper.request('windows').then(
      data => ({ available: true, data }),
      () => ({ available: false, data: [] }),
    )
    const monitors = await physicalMonitors()
    if (captureSession !== current) return
    const captureSizes = new Map(displays.map(display => [display.id, capturePixelSize(display, monitors)]))
    const sourcesBySize = new Map()
    for (const size of captureSizes.values()) {
      const key = `${size.width}x${size.height}`
      if (!sourcesBySize.has(key))
        sourcesBySize.set(
          key,
          await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size, fetchWindowIcons: false }),
        )
      if (captureSession !== current) return
    }
    const foreground = await foregroundRequest
    if (captureSession !== current) return
    if (foreground && (mode === 'game' || isGameWindow(foreground))) current.game = foreground
    const nativeWindows = await windowsRequest
    if (captureSession !== current) return
    let gameDisplay = null
    if (current.game) {
      const area = display => {
        const overlap = intersectRect(current.game, screen.dipToScreenRect(null, display.bounds))
        return overlap ? overlap.width * overlap.height : 0
      }
      gameDisplay = displays.reduce((best, display) => (area(display) > area(best) ? display : best))
    }
    for (const display of displays) {
      const captureSize = captureSizes.get(display.id)
      const sources = sourcesBySize.get(`${captureSize.width}x${captureSize.height}`)
      const bounds = display.bounds
      // Clip in physical coordinates first: a window can span monitors with
      // different DPI factors, so converting its whole rect at once is wrong.
      const physicalBounds = process.platform === 'win32' ? screen.dipToScreenRect(null, bounds) : bounds
      let image = screenSource(sources, display, displays.length)?.thumbnail
      if (display === gameDisplay) {
        image = await recoverGameFrame(current.game, display, displays.length, image, captureSize, physicalBounds)
        if (captureSession !== current) return
      }
      if (!image || image.isEmpty()) throw new Error('未能读取屏幕画面，请确认屏幕录制权限后重试')
      const pixelSize = image.getSize()
      const regions = nativeWindows.data.flatMap(item => {
        const intersection = intersectRect(item, physicalBounds)
        if (!intersection) return []
        return [
          {
            x: ((intersection.x - physicalBounds.x) * bounds.width) / physicalBounds.width,
            y: ((intersection.y - physicalBounds.y) * bounds.height) / physicalBounds.height,
            width: (intersection.width * bounds.width) / physicalBounds.width,
            height: (intersection.height * bounds.height) / physicalBounds.height,
            id: item.id,
            title: item.title,
            className: typeof item.className === 'string' ? item.className : '',
            processName: typeof item.processName === 'string' ? item.processName : '',
            processId: Number.isInteger(item.processId) ? item.processId : 0,
            bounds: { x: item.x, y: item.y, width: item.width, height: item.height },
          },
        ]
      })
      const pooled = ensureOverlay(display)
      const win = pooled.win
      let resolveReady
      const ready = new Promise(resolve => {
        resolveReady = resolve
      })
      const context = {
        sessionId: current.id,
        cursor: { x: screen.getCursorScreenPoint().x - bounds.x, y: screen.getCursorScreenPoint().y - bounds.y },
        displayId: display.id,
        dataUrl: image.toDataURL(),
        width: bounds.width,
        height: bounds.height,
        pixelWidth: pixelSize.width,
        pixelHeight: pixelSize.height,
        windows: regions,
        windowDetectionAvailable: nativeWindows.available,
      }
      const item = {
        win,
        webContentsId: win.webContents.id,
        display,
        image,
        context,
        session: current,
        resolveReady,
        ready,
        loaded: pooled.loaded,
      }
      captures.set(win.webContents.id, item)
      current.windows.push(item)
    }
    await Promise.all(
      current.windows.map(async item => {
        await item.loaded
        if (captureSession !== current || item.win.isDestroyed()) return
        item.win.webContents.send('capture:context-changed', item.context)
        await item.ready
      }),
    )
    if (captureSession !== current) return
    clearTimeout(current.timer)
    const activeDisplay = gameDisplay || screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    for (const item of current.windows) {
      item.win.showInactive()
      // Borderless games may be topmost themselves; go above them again.
      if (current.game) {
        item.win.setAlwaysOnTop(true, 'screen-saver')
        item.win.moveTop()
      }
    }
    const active = current.windows.find(item => item.display.id === activeDisplay.id) || current.windows[0]
    active.win.show()
    active.win.focus()
    if (current.game) void activateWindow(active.win.getNativeWindowHandle().readBigUInt64LE().toString(), false)
  } catch (error) {
    if (captureSession === current) {
      finishSession(current)
      throw error
    }
  }
}

async function openPreview(
  image,
  { editing = false, dataUrl = image?.toDataURL(), document, title = '', libraryId = null } = {},
) {
  if (!image || image.isEmpty()) throw new Error('图片数据为空')
  const size = image.getSize()
  if (size.width * size.height > 100000000) throw new Error('图片尺寸过大，最多支持一亿像素')
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const width = Math.min(display.workArea.width, Math.max(editing ? 760 : 420, Math.min(1280, size.width + 32)))
  const height = Math.min(display.workArea.height, Math.max(editing ? 500 : 260, Math.min(900, size.height + 132)))
  const win = makeWindow('preview', {
    width,
    height,
    minWidth: Math.min(editing ? 760 : 360, display.workArea.width),
    minHeight: Math.min(editing ? 500 : 240, display.workArea.height),
    x: Math.round(display.workArea.x + (display.workArea.width - width) / 2),
    y: Math.round(display.workArea.y + (display.workArea.height - height) / 2),
  })
  previews.set(win.webContents.id, {
    id: randomUUID(),
    dataUrl,
    width: size.width,
    height: size.height,
    createdAt: new Date().toISOString(),
    initialEditing: editing,
    recorded: !!libraryId,
    ...(document ? { document } : {}),
  })
  previewRecords.set(win.webContents.id, { title, id: libraryId })
  try {
    await loadView(win, 'preview')
    if (!win.isDestroyed()) {
      win.show()
      win.focus()
    }
  } catch (error) {
    win.destroy()
    throw error
  }
}

async function openImage(parent) {
  const options = {
    title: '打开图片或 PDF · 繁花有图',
    properties: ['openFile'],
    filters: [
      { name: '图片和 PDF', extensions: OPEN_EXTENSIONS },
      { name: 'PDF 文档', extensions: ['pdf'] },
    ],
  }
  const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)
  if (result.canceled || !result.filePaths[0]) return
  await openPreviewDocument(await readPreviewFile(result.filePaths[0], nativeImage))
}

async function openPreviewDocument(source, { editing = false, document, libraryId = null } = {}) {
  if (!source.pdf) return openPreview(source.image, { editing, title: source.name })
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const width = Math.min(display.workArea.width, 1000),
    height = Math.min(display.workArea.height, 800)
  const win = makeWindow('preview', {
    width,
    height,
    minWidth: Math.min(760, display.workArea.width),
    minHeight: Math.min(500, display.workArea.height),
    x: Math.round(display.workArea.x + (display.workArea.width - width) / 2),
    y: Math.round(display.workArea.y + (display.workArea.height - height) / 2),
  })
  previews.set(win.webContents.id, {
    id: randomUUID(),
    dataUrl: '',
    width: 0,
    height: 0,
    createdAt: new Date().toISOString(),
    initialEditing: editing,
    pdf: source.pdf,
    recorded: !!libraryId,
    ...(document ? { document } : {}),
  })
  previewRecords.set(win.webContents.id, { title: source.pdf.name, id: libraryId })
  try {
    await loadView(win, 'preview')
    if (!win.isDestroyed()) {
      win.show()
      win.focus()
    }
  } catch (error) {
    win.destroy()
    throw error
  }
}

async function handleLaunch(argv, secondary = false) {
  const file = parseEditImageArgs(argv)
  if (file) {
    const document = await readPreviewFile(file, nativeImage)
    if (captureSession) {
      captureSession.returnToGame = false
      finishSession(captureSession)
    }
    await openPreviewDocument(document, { editing: true })
  } else if (argv.includes('--show-settings')) await openSettings()
  else if (secondary || argv.includes('--show-window')) await openMain()
}

function trustedHandler(channel, views, callback) {
  ipcMain.handle(channel, async (event, ...args) => {
    const entry = managedWindows.get(event.sender.id)
    if (
      !entry ||
      entry.win.isDestroyed() ||
      event.senderFrame !== event.sender.mainFrame ||
      !views.includes(entry.view)
    ) {
      throw new Error('不允许此窗口执行该操作')
    }
    return callback(entry.win, ...args)
  })
}

function resizePreview(win, layout) {
  if (!layout || typeof layout.editing !== 'boolean' || typeof layout.ocr !== 'boolean') throw new Error('窗口布局无效')
  const { editing, ocr } = layout
  const pdf = !!previews.get(win.webContents.id)?.pdf
  const bounds = win.getBounds()
  const work = screen.getDisplayMatching(bounds).workArea
  const minWidth = Math.min(editing && ocr ? 1040 : editing || pdf ? 760 : ocr ? 720 : 360, work.width)
  const minHeight = Math.min(editing && ocr ? 540 : editing || ocr || pdf ? 500 : 240, work.height)
  win.setMinimumSize(minWidth, minHeight)
  if (editing || ocr) {
    const width = Math.max(minWidth, Math.min(bounds.width, work.width))
    const height = Math.max(minHeight, Math.min(bounds.height, work.height))
    win.setBounds({
      width,
      height,
      x: Math.max(work.x, Math.min(bounds.x, work.x + work.width - width)),
      y: Math.max(work.y, Math.min(bounds.y, work.y + work.height - height)),
    })
  }
}

function installIpc() {
  const normal = ['main', 'settings', 'preview']
  trustedHandler('app:state', normal, appState)
  trustedHandler('app:settings', normal, openSettings)
  trustedHandler('settings:get', normal, () => settingsStore.get())
  trustedHandler('settings:update', ['settings'], (_win, patch) => settingsStore.update(patch))
  trustedHandler('app:retry-shortcut', ['settings'], () => {
    registerShortcut()
    return appState()
  })
  trustedHandler('window:minimize', normal, win => win.minimize())
  trustedHandler('window:close', normal, win => win.close())
  trustedHandler('app:launch-at-login', ['settings'], (_win, enabled) => loginItem.setEnabled(enabled))
  trustedHandler('capture:start', normal, win => startCapture(win))
  trustedHandler('capture:context', ['capture'], win => {
    const item = captures.get(win.webContents.id)
    return item && captureSession === item.session ? item.context : null
  })
  trustedHandler('capture:ready', ['capture'], (win, sessionId) => {
    const item = captures.get(win.webContents.id)
    if (item && item.context.sessionId === sessionId) item.resolveReady()
  })
  trustedHandler('capture:cancel', ['capture'], (win, sessionId) => {
    const item = captures.get(win.webContents.id)
    if (item && item.context.sessionId === sessionId) cancelCapture()
  })
  const activeCapture = (win, sessionId) => {
    const item = captures.get(win.webContents.id)
    return item && captureSession === item.session && item.context.sessionId === sessionId ? item : null
  }
  trustedHandler('capture:focus', ['capture'], (win, sessionId) => {
    if (activeCapture(win, sessionId) && !win.isFocused()) win.focus()
  })
  trustedHandler('capture:nudge-cursor', ['capture'], async (win, dx, dy, sessionId) => {
    if (![dx, dy].every(value => Number.isInteger(value) && Math.abs(value) <= 10)) throw new Error('光标移动距离无效')
    return (
      !!activeCapture(win, sessionId) && (dx !== 0 || dy !== 0) && (await helper.request('cursor', { dx, dy })) === true
    )
  })
  trustedHandler('capture:copy-color', ['capture'], (win, text, sessionId) => {
    if (typeof text !== 'string' || !/^(#[0-9A-F]{6}|RGB\((\d{1,3}), (\d{1,3}), (\d{1,3})\))$/.test(text))
      throw new Error('色号格式无效')
    if (!activeCapture(win, sessionId)) throw new Error('截图会话已结束')
    clipboard.writeText(text)
  })
  trustedHandler('capture:complete', ['capture'], async (win, rect, sessionId, action = 'edit') => {
    if (!['edit', 'copy', 'localsend'].includes(action)) throw new Error('截图操作无效')
    const item = activeCapture(win, sessionId)
    if (!item) throw new Error('截图会话已结束')
    const pixels = selectionToPixels(rect, item.display.bounds, item.image.getSize())
    const image = item.image.crop(pixels)
    if (image.isEmpty()) throw new Error('截图区域为空，请重新选择')
    const dataUrl = image.toDataURL()
    const title = selectedWindowTitle(item.context.windows, rect)
    // Write before closing the overlay so a failure keeps the selection.
    if (action === 'copy') await imageClipboard.copy(dataUrl)
    // LocalSend discovery may take a moment; hide the frozen desktop first.
    item.session.returnToGame = action === 'copy'
    finishSession(item.session)
    const libraryId = recordHistory(() => library.add({ png: decodePngDataUrl(dataUrl), title }))
    if (action === 'localsend') void localSend.share(undefined, dataUrl).catch(showError)
    else if (action === 'edit') await openPreview(image, { editing: true, dataUrl, title, libraryId })
  })
  trustedHandler('preview:get', ['preview'], win => {
    const data = previews.get(win.webContents.id)
    if (!data) throw new Error('图片已关闭')
    return data
  })
  trustedHandler('preview:pin', ['preview'], (win, pinned) => {
    if (typeof pinned !== 'boolean') throw new Error('固定状态无效')
    // On Windows, use the native topmost flag without taskbar-relative ordering.
    // The "floating" level can lose topmost status on Windows 11 desktops.
    win.setAlwaysOnTop(pinned, process.platform === 'win32' ? 'normal' : 'floating')
    const actual = win.isAlwaysOnTop()
    if (actual !== pinned) throw new Error('系统未能更新窗口置顶状态，请重试')
    return actual
  })
  trustedHandler('preview:layout', ['preview'], resizePreview)
  trustedHandler('image:save', ['preview'], (win, dataUrl, options) => features.saveImage(win, dataUrl, options))
  trustedHandler('pdf:begin-save', ['preview'], (win, options) => pdfService.begin(win, options))
  trustedHandler('pdf:append-page', ['preview'], (win, jobId, page) => pdfService.append(win, jobId, page))
  trustedHandler('pdf:finish-save', ['preview'], (win, jobId) => pdfService.finish(win, jobId))
  trustedHandler('pdf:cancel-save', ['preview'], (win, jobId) => pdfService.cancel(win, jobId))
  trustedHandler('image:copy', ['preview'], (_win, dataUrl) => imageClipboard.copy(dataUrl))
  trustedHandler('localsend:share', ['preview'], (win, dataUrl) => localSend.share(win, dataUrl))
  trustedHandler('localsend:settings', ['settings'], () => localSend.getSettings())
  trustedHandler('localsend:choose-executable', ['settings'], win => localSend.chooseExecutable(win))
  trustedHandler('localsend:reset-executable', ['settings'], () => localSend.resetExecutable())
  trustedHandler('image:open', normal, openImage)
  trustedHandler('app:fonts', normal, (_win, refresh) => features.getFonts(refresh))
  trustedHandler('ocr:capabilities', normal, () => features.getOcrCapabilities())
  trustedHandler('ocr:recognize', ['preview'], (win, dataUrl, language) =>
    features.recognizeText(win, dataUrl, language),
  )
  trustedHandler('translation:capabilities', normal, () => translation.getCapabilities())
  trustedHandler('translation:translate', ['preview'], (win, request) =>
    translation.translate(request, {
      ownerId: win.webContents.id,
      onProgress: progress => {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('translation:progress', progress)
      },
    }),
  )
  trustedHandler('translation:cancel', ['preview'], (win, requestId) =>
    translation.cancel(requestId, win.webContents.id),
  )
  trustedHandler('text:copy', ['preview'], (_win, text) => features.copyText(text))
  trustedHandler('watermark:choose-image', ['preview'], win => features.chooseWatermarkImage(win))
  trustedHandler('watermark:list-presets', ['preview'], () => features.listWatermarkPresets())
  trustedHandler('watermark:save-preset', ['preview'], (_win, preset) => features.saveWatermarkPreset(preset))
  trustedHandler('watermark:delete-preset', ['preview'], (_win, id) => features.deleteWatermarkPreset(id))
  trustedHandler('library:get', ['main'], () => library.get())
  trustedHandler('library:open', ['main'], (_win, id, editing) => openLibraryItem(id, editing === true))
  trustedHandler('library:copy', ['main'], async (_win, id) => {
    const { data } = await library.read(id, true)
    await imageClipboard.copy(`data:image/png;base64,${data.toString('base64')}`)
  })
  trustedHandler('library:reveal', ['main'], (_win, id) => shell.showItemInFolder(library.filePath(id)))
  trustedHandler('library:update-items', ['main'], (_win, ids, patch) => library.updateItems(ids, patch))
  trustedHandler('library:delete-items', ['main'], (_win, ids) => library.deleteItems(ids))
  trustedHandler('library:save-group', ['main'], (_win, group) => library.saveGroup(group))
  trustedHandler('library:delete-group', ['main'], (_win, id) => library.deleteGroup(id))
  trustedHandler('library:order-groups', ['main'], (_win, kind, ids) => library.orderGroups(kind, ids))
  trustedHandler('library:save-tag', ['main'], (_win, tag) => library.saveTag(tag))
  trustedHandler('library:delete-tag', ['main'], (_win, id) => library.deleteTag(id))
  trustedHandler('library:count-expired', ['settings'], (_win, days) => library.countExpired(days))
  trustedHandler('library:save-edit', ['preview'], saveLibraryEdit)
  trustedHandler('library:flushed', ['preview'], win => previewFlushes.get(win.webContents.id)?.())
}

// Chromium can reorder Windows commandLine arguments before second-instance.
// Preserve the original flag/value pairs through Electron's additionalData.
if (!app.requestSingleInstanceLock({ launchArgs: process.argv })) app.quit()
else {
  const readyForActions = app.whenReady().then(async () => {
    if (process.platform === 'win32') app.setAppUserModelId(APP_ID)
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
    await settingsStore.initialize()
    protocol.handle(MEDIA_SCHEME, async request => {
      const thumbnail = await library.thumbnail(new URL(request.url).pathname.slice(1))
      return thumbnail
        ? new Response(thumbnail.data, {
            headers: { 'content-type': thumbnail.type, 'cache-control': 'max-age=31536000, immutable' },
          })
        : new Response(null, { status: 404 })
    })
    installIpc()
    void cleanHistory()
    historyTimer = setInterval(cleanHistory, HISTORY_CLEANUP_INTERVAL)
    void localSend.initialize().catch(() => {
      /* Sharing retries cleanup without blocking tray startup. */
    })
    tray = new Tray(createIcon())
    tray.on('double-click', () => void openMain().catch(showError))
    const { captureShortcut, gameShortcut, hotkeyMode } = settingsStore.snapshot()
    shortcutService.initialize(captureShortcut)
    gameShortcutService.initialize(gameShortcut, hotkeyMode === 'split')
    void helper.start().catch(() => {
      /* Manual area capture remains available. */
    })
    screen.on('display-removed', displaysChanged)
    screen.on('display-added', displaysChanged)
    screen.on('display-metrics-changed', displaysChanged)
    warmOverlays()
    startupNotifier = createStartupNotifier({
      Notification,
      openMain,
      icon: createIcon(),
      onError: error => console.warn('启动通知未显示:', error),
    })
    startupNotifier.show({
      enabled: settingsStore.snapshot().startupNotification,
      ...shortcutService.getState(),
      game: gameShortcutService.getState(),
    })
  })
  app.on('second-instance', (_event, argv, _workingDirectory, additionalData) => {
    const launchArgs = Array.isArray(additionalData?.launchArgs) ? additionalData.launchArgs : argv
    void readyForActions.then(() => handleLaunch(launchArgs, true)).catch(showError)
  })
  void readyForActions.then(() => handleLaunch(process.argv)).catch(showError)
  app.on('window-all-closed', () => {
    /* Keep the tray and global shortcut alive. */
  })
  app.on('activate', () => void readyForActions.then(openMain).catch(showError))
  app.on('before-quit', event => {
    if (shutdownReady) return
    // Wait for an in-flight PDF write to close and remove its temporary file
    // before Electron exits. The second quit proceeds after cleanup.
    event.preventDefault()
    if (quitting) return
    quitting = true
    startupNotifier?.dispose()
    if (captureSession) finishSession(captureSession, false)
    helper.stop()
    clearTimeout(poolRefreshTimer)
    clearInterval(historyTimer)
    void features.dispose()
    void translation.dispose()
    if (tray) tray.destroy()
    tray = null
    const openPreviews = [...managedWindows.values()].filter(
      ({ win, view }) => view === 'preview' && !win.isDestroyed() && !closingPreviews.has(win),
    )
    const edits = Promise.allSettled([...closingPreviews.values(), ...openPreviews.map(({ win }) => flushPreview(win))])
    void Promise.allSettled([pdfService.dispose(), settingsStore.dispose(), edits.then(() => library.dispose())])
      .then(results => {
        for (const result of results) if (result.status === 'rejected') console.error(result.reason)
      })
      .finally(() => {
        for (const service of [shortcutService, gameShortcutService]) {
          try {
            service.dispose()
          } catch (error) {
            console.error(error)
          }
        }
        try {
          globalShortcut.unregisterAll()
        } catch (error) {
          console.error(error)
        }
        shutdownReady = true
        app.quit()
      })
  })
}
