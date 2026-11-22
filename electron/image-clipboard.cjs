'use strict'
const { Blob } = require('node:buffer')
const { decodePngDataUrl } = require('./geometry.cjs')

const MAX_PIXELS = 100000000

function createImageClipboard({ clipboard, ClipboardItem, nativeImage }) {
  return {
    async copy(dataUrl) {
      const decoded = nativeImage.createFromBuffer(decodePngDataUrl(dataUrl))
      if (decoded.isEmpty()) throw new Error('图片解码失败')
      const size = decoded.getSize()
      if (
        size.width < 1 ||
        size.height < 1 ||
        size.width > 32768 ||
        size.height > 32768 ||
        size.width * size.height > MAX_PIXELS
      )
        throw new Error('图片尺寸超出支持范围')
      const png = decoded.toPNG()
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })])
      return { format: 'png', bytes: png.length }
    },
  }
}

module.exports = { createImageClipboard }
