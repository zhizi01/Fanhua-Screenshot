'use strict'
const { intersectRect } = require('./geometry.cjs')

// Window classes registered by common engines and game frameworks (2D and 3D).
const ENGINE_CLASS =
  /^(UnityWndClass|UnrealWindow|LaunchUnrealUWindowsClient|SDL_app|SDL_Window|GLFW\d+|LWJGL|Valve001|CryENGINE|YYGameMakerYY|RGSS Player|RGSS\d* Player|TTVPWindow|Cocos2dxWin32|Cocos2dWin32|AllegroWindow|raylib|D3D\s?Window|grcWindow|Respawn001|OgreD3D\d+Wnd)$/i
const GAME_PATH =
  /\\(steamapps\\common|Epic Games|WeGameApps|Riot Games|Battle\.net|GOG Galaxy\\Games|GOG Games|XboxGames|Ubisoft Game Launcher\\games|EA Games|Origin Games|StarCitizen|Roberts Space Industries|\.minecraft|miHoYo|HoYoPlay|Genshin Impact)\\/i
const BLACK_LEVEL = 4

/** Presentation, not genre, decides: fullscreen, engine windows and captured mice. */
function isGameWindow(info) {
  if (!info) return false
  return (
    info.exclusive ||
    info.fullscreen ||
    GAME_PATH.test(info.processPath || '') ||
    ENGINE_CLASS.test(info.className || '') ||
    (info.cursorHidden && info.cursorClipped)
  )
}

/** The game window inside a screen frame, in frame pixels. */
function gameRegion(game, screenBounds, frameSize) {
  const visible = intersectRect(game, screenBounds)
  if (!visible) return null
  const sx = frameSize.width / screenBounds.width,
    sy = frameSize.height / screenBounds.height
  return intersectRect(
    {
      x: Math.round((visible.x - screenBounds.x) * sx),
      y: Math.round((visible.y - screenBounds.y) * sy),
      width: Math.round(visible.width * sx),
      height: Math.round(visible.height * sy),
    },
    { x: 0, y: 0, ...frameSize },
  )
}

function isBlackRegion(bitmap, frameWidth, region) {
  const columns = Math.min(64, region.width),
    rows = Math.min(64, region.height)
  for (let row = 0; row < rows; row++)
    for (let column = 0; column < columns; column++) {
      const x = region.x + Math.floor(((column + 0.5) * region.width) / columns)
      const y = region.y + Math.floor(((row + 0.5) * region.height) / rows)
      const index = (y * frameWidth + x) * 4
      if (bitmap[index] > BLACK_LEVEL || bitmap[index + 1] > BLACK_LEVEL || bitmap[index + 2] > BLACK_LEVEL)
        return false
    }
  return true
}

/** Copy a BGRA window picture into a BGRA screen frame; parts off screen are clipped. */
function pasteWindow(frame, frameSize, picture, pictureSize, left, top) {
  const target = intersectRect({ x: left, y: top, ...pictureSize }, { x: 0, y: 0, ...frameSize })
  if (!target) return
  for (let y = target.y; y < target.y + target.height; y++) {
    const source = ((y - top) * pictureSize.width + target.x - left) * 4
    const start = (y * frameSize.width + target.x) * 4,
      end = start + target.width * 4
    picture.copy(frame, start, source, source + target.width * 4)
    for (let alpha = start + 3; alpha < end; alpha += 4) frame[alpha] = 255
  }
}

module.exports = { isGameWindow, gameRegion, isBlackRegion, pasteWindow }
