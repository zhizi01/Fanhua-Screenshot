'use strict'
const fs = require('node:fs')
const path = require('node:path')

// Windows binds taskbar icons and notification clicks to a Start menu shortcut
// through this id. Source runs use electron.exe, so sharing the id would make an
// installed copy show Electron's icon and open Electron's own welcome window.
const INSTALLED = { id: 'cn.fanhua.screenshot', activator: '{7E38391D-AB99-4858-96FF-8672D8C91D55}' }
const DEVELOPMENT = { id: 'cn.fanhua.screenshot.dev', activator: '{43825CAC-AB40-40FF-90E4-D3FA4D649A88}' }

function getAppIdentity(app) {
  const base = app.isPackaged ? INSTALLED : DEVELOPMENT
  return {
    ...base,
    relaunchCommand: app.isPackaged
      ? `"${process.execPath}" --show-window`
      : `"${process.execPath}" "${app.getAppPath()}" --show-window`,
  }
}

/** Drop the shortcut older source runs left behind under the installed id. */
function removeStaleShortcut(shell, programs) {
  try {
    const file = path.join(programs, 'Electron.lnk')
    if (!fs.existsSync(file)) return
    const { target, appUserModelId } = shell.readShortcutLink(file)
    const isElectron =
      target.toLowerCase() === process.execPath.toLowerCase() || path.basename(target).toLowerCase() === 'electron.exe'
    if (appUserModelId === INSTALLED.id && isElectron) fs.unlinkSync(file)
  } catch (error) {
    console.warn('旧开发快捷方式未清理:', error)
  }
}

/** Must run before the first window or notification. */
function applyAppIdentity({ app, shell, icon }) {
  if (process.platform !== 'win32') return
  const { id, activator } = getAppIdentity(app)
  app.setAppUserModelId(id)
  // A fixed activator keeps older notifications clickable after a restart.
  app.setToastActivatorCLSID(activator)
  const programs = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs')
  removeStaleShortcut(shell, programs)
  if (app.isPackaged) return
  try {
    shell.writeShortcutLink(path.join(programs, '繁花有图（开发）.lnk'), {
      target: process.execPath,
      args: `"${app.getAppPath()}" --show-window`,
      cwd: app.getAppPath(),
      description: '繁花有图',
      icon,
      iconIndex: 0,
      appUserModelId: id,
      toastActivatorClsid: activator,
    })
  } catch (error) {
    console.warn('开发快捷方式未更新:', error)
  }
}

module.exports = { applyAppIdentity, getAppIdentity }
