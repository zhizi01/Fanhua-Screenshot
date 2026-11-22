export interface Rect {
  x: number
  y: number
  width: number
  height: number
}
export interface WindowRegion extends Rect {
  title: string
  id: string
  className?: string
  processName?: string
  processId?: number
  bounds?: Rect
}
export interface CaptureContext {
  sessionId?: string
  cursor?: { x: number; y: number }
  displayId: number
  dataUrl: string
  width: number
  height: number
  pixelWidth: number
  pixelHeight: number
  windows: WindowRegion[]
  windowDetectionAvailable: boolean
}
export type CaptureAction = 'edit' | 'copy' | 'localsend'
export interface Screenshot {
  id: string
  dataUrl: string
  width: number
  height: number
  createdAt: string
  initialEditing?: boolean
  pdf?: { name: string; bytes: Uint8Array }
}
export interface AppState {
  shortcut: string
  shortcutRegistered: boolean
  shortcutReason?: string
  launchAtLogin: boolean
  launchAtLoginReason?: string
  version: string
  platform: string
  isPackaged: boolean
  contextMenu: ContextMenuState
  settingsError?: string
}
export interface ContextMenuState {
  available: boolean
  enabled: boolean
  registered: number
  total: number
  legacyMachine: boolean
  conflict: boolean
  reason?: string
}
export interface EditorPreferences {
  font: string
  size: number
  color: string
  markerStyle: 'number' | 'letter' | 'chinese'
  markerHeadSize: number
  arrowLineWidth: number
  arrowHeadSize: number
  shapeLineWidth: number
  shapeBorderStyle: 'solid' | 'dashed' | 'dotted'
  mosaicStrength: number
}
export interface AppSettings {
  captureShortcut: string
  startupNotification: boolean
  contextMenuEnabled: boolean
  ocrLanguage: string
  translationDirection: TranslationMode
  imageFormat: ImageFormat | 'pdf'
  imageQuality: number
  pdfScope: 'all' | 'current'
  editor: EditorPreferences
}
export type SettingsPatch = Partial<Omit<AppSettings, 'editor'>> & { editor?: Partial<EditorPreferences> }
export type ImageFormat = 'png' | 'jpeg' | 'webp' | 'bmp'
export interface ImageSaveOptions {
  format: ImageFormat
  quality?: number
}
export interface ExportOptions {
  format: ImageFormat | 'pdf'
  quality?: number
  scope?: 'current' | 'all'
}
export interface PdfSaveOptions {
  pageCount: number
  name?: string
}
export interface PdfPageInput {
  dataUrl: string
  widthPoints: number
  heightPoints: number
}
export interface ImageCopyResult {
  format: 'png'
  bytes: number
}
export interface OcrLine {
  text: string
  bounds: Rect
}
export interface OcrParagraph {
  id: string
  text: string
  bounds: Rect
  lines: OcrLine[]
}
export interface OcrResult {
  text: string
  lines: OcrLine[]
  paragraphs: OcrParagraph[]
  language: string
  width: number
  height: number
}
export interface OcrCapabilities {
  available: boolean
  languages: { tag: string; name: string }[]
  reason?: string
}
export type TranslationDirection = 'en-zh' | 'zh-en'
/** uto detects each paragraph's language and translates to the other one. */
export type TranslationMode = 'auto' | TranslationDirection
export interface TranslationParagraph {
  id: string
  sourceText: string
  text: string
}
export interface TranslationRequest {
  requestId: string
  direction: TranslationDirection
  paragraphs: { id: string; text: string }[]
}
export interface TranslationResult {
  requestId: string
  direction: TranslationDirection
  paragraphs: TranslationParagraph[]
}
export interface TranslationCapabilities {
  available: boolean
  directions: TranslationDirection[]
  reason?: string
}
export interface TranslationProgress {
  requestId: string
  direction: TranslationDirection
  completed: number
  total: number
  paragraph?: TranslationParagraph
  status: 'loading' | 'translating' | 'done'
}
export type WatermarkPlacement =
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'center-left'
  | 'center'
  | 'center-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right'
  | 'tile'
export interface WatermarkConfig {
  enabled: boolean
  kind: 'text' | 'image'
  text: string
  font: string
  fontSize: number
  color: string
  imageDataUrl: string
  imageWidth: number
  imageHeight: number
  scale: number
  placement: WatermarkPlacement
  opacity: number
  rotation: number
  margin: number
  spacing: number
}
export interface WatermarkPreset {
  id: string
  name: string
  config: WatermarkConfig
  updatedAt: string
}
export interface DesktopAPI {
  getAppState(): Promise<AppState>
  getSettings(): Promise<AppSettings>
  updateSettings(patch: SettingsPatch): Promise<AppSettings>
  onSettingsChanged(callback: (settings: AppSettings) => void): () => void
  openSettings(): Promise<void>
  retryShortcut(): Promise<AppState>
  startCapture(): Promise<void>
  hideWindow(): Promise<void>
  minimizeWindow(): Promise<void>
  closeWindow(): Promise<void>
  quitApp(): Promise<void>
  setLaunchAtLogin(enabled: boolean): Promise<boolean>
  getCaptureContext(): Promise<CaptureContext | null>
  onCaptureContext(callback: (context: CaptureContext | null) => void): () => void
  captureReady(sessionId?: string): Promise<void>
  completeCapture(rect: Rect, sessionId?: string, action?: CaptureAction): Promise<void>
  cancelCapture(sessionId?: string): Promise<void>
  focusCapture(sessionId?: string): Promise<void>
  nudgeCursor(dx: number, dy: number, sessionId?: string): Promise<boolean>
  copyColor(text: string, sessionId?: string): Promise<void>
  getPreview(): Promise<Screenshot>
  setPinned(pinned: boolean): Promise<boolean>
  setEditing(editing: boolean): Promise<void>
  setPreviewLayout(layout: { editing: boolean; ocr: boolean }): Promise<void>
  saveImage(dataUrl: string, options?: ImageSaveOptions): Promise<{ canceled: boolean; filePath?: string }>
  beginPdfSave(options: PdfSaveOptions): Promise<{ canceled: boolean; jobId?: string }>
  appendPdfPage(jobId: string, page: PdfPageInput): Promise<void>
  finishPdfSave(jobId: string): Promise<{ canceled: boolean; filePath?: string }>
  cancelPdfSave(jobId: string): Promise<void>
  copyImage(dataUrl: string): Promise<ImageCopyResult>
  shareViaLocalSend(dataUrl: string): Promise<{ canceled: boolean; fileName?: string }>
  getLocalSendSettings(): Promise<{ executable: string | null }>
  chooseLocalSendExecutable(): Promise<{ executable: string | null } | null>
  resetLocalSendExecutable(): Promise<{ executable: string | null }>
  openImage(): Promise<void>
  getFonts(refresh?: boolean): Promise<string[]>
  getOcrCapabilities(): Promise<OcrCapabilities>
  recognizeText(dataUrl: string, language?: string): Promise<OcrResult>
  getTranslationCapabilities(): Promise<TranslationCapabilities>
  translateParagraphs(request: TranslationRequest): Promise<TranslationResult>
  cancelTranslation(requestId: string): Promise<boolean>
  onTranslationProgress(callback: (progress: TranslationProgress) => void): () => void
  copyText(text: string): Promise<void>
  chooseWatermarkImage(): Promise<{ dataUrl: string; width: number; height: number } | null>
  listWatermarkPresets(): Promise<WatermarkPreset[]>
  saveWatermarkPreset(preset: { id?: string; name: string; config: WatermarkConfig }): Promise<WatermarkPreset>
  deleteWatermarkPreset(id: string): Promise<void>
}
declare global {
  interface Window {
    fanhua?: DesktopAPI
  }
}
