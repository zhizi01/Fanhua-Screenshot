'use strict'
const { parentPort, workerData } = require('node:worker_threads')
const path = require('node:path')

// The outer worker allows cancellation during initialization as well as OCR.
// All language files and the WebAssembly core are bundled; no network is used.
async function recognize() {
  const { createWorker } = require(workerData.modulePath)
  const packageRoot = path.dirname(path.dirname(workerData.modulePath))
  const languages = workerData.language === 'en-US' ? 'eng' : 'eng+chi_sim'
  let worker
  try {
    worker = await createWorker(languages, 1, {
      workerPath: path.join(packageRoot, 'src/worker-script/node/index.js'),
      langPath: workerData.langPath,
      gzip: workerData.gzip,
      cacheMethod: 'none',
      logger() {},
      errorHandler() {},
    })
    // Input is enlarged 2-3x from ~96 DPI screen pixels before recognition.
    await worker.setParameters({ tessedit_pageseg_mode: '3', user_defined_dpi: '300', preserve_interword_spaces: '1' })
    const { data } = await worker.recognize(Buffer.from(workerData.buffer), {}, { text: true, blocks: true })
    const paragraphs = (data.blocks || []).flatMap(block =>
      (block.paragraphs || []).map(paragraph => ({
        lines: (paragraph.lines || []).map(line => ({
          text: line.text,
          bounds: {
            x: line.bbox.x0,
            y: line.bbox.y0,
            width: line.bbox.x1 - line.bbox.x0,
            height: line.bbox.y1 - line.bbox.y0,
          },
          words: (line.words || []).map(word => ({
            text: word.text,
            bounds: {
              x: word.bbox.x0,
              y: word.bbox.y0,
              width: word.bbox.x1 - word.bbox.x0,
              height: word.bbox.y1 - word.bbox.y0,
            },
          })),
        })),
      })),
    )
    return {
      paragraphs,
      lines: paragraphs.flatMap(paragraph => paragraph.lines),
      language: workerData.language === 'en-US' ? 'en-US' : 'zh-Hans-CN',
    }
  } finally {
    if (worker) await worker.terminate()
  }
}
recognize()
  .then(result => parentPort.postMessage(result))
  .catch(() => parentPort.postMessage({ error: true }))
