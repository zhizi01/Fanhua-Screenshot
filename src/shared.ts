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
  /** Already listed in the history; edits are written back to that entry. */
  recorded?: boolean
  /** Serialized editor document of a history entry that was edited before. */
  document?: string
}
export interface ShortcutState {
  shortcut: string
  shortcutRegistered: boolean
  shortcutReason?: string
}
export interface AppState extends ShortcutState {
  /** Not registered while both captures share one hotkey. */
  gameShortcut: ShortcutState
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
  /** 'merged' starts both captures with captureShortcut. */
  hotkeyMode: 'merged' | 'split'
  gameShortcut: string
  startupNotification: boolean
  contextMenuEnabled: boolean
  ocrLanguage: string
  translationDirection: TranslationMode
  imageFormat: ImageFormat | 'pdf'
  imageQuality: number
  pdfScope: 'all' | 'current'
  historyEnabled: boolean
  historyRetentionDays: number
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
export type LibraryKind = 'image' | 'pdf' | 'video'
export interface LibraryItem {
  id: string
  kind: LibraryKind
  origin: 'capture' | 'file'
  title: string
  createdAt: string
  updatedAt: string
  width: number
  height: number
  bytes: number
  /** PDF only. */
  pages: number
  /** Changes with the picture, so a thumbnail URL can be cached forever. */
  revision: number
  edited: boolean
  favorite: boolean
  groupId: string | null
  tagIds: string[]
}
export interface LibraryGroup {
  id: string
  kind: LibraryKind
  name: string
}
export interface LibraryTag {
  id: string
  name: string
  color: string
}
export interface LibrarySnapshot {
  items: LibraryItem[]
  groups: LibraryGroup[]
  tags: LibraryTag[]
}
export interface LibraryItemPatch {
  title?: string
  groupId?: string | null
  favorite?: boolean
  addTagIds?: string[]
  removeTagIds?: string[]
}
export interface LibraryEdit {
  /** Empty when every change was undone. Holds all edited pages of a PDF. */
  document?: string
  /** Finished picture of an image. */
  png?: Uint8Array
  /** First page of a PDF, for its thumbnail. */
  cover?: Uint8Array
  pages?: number
}
export interface DesktopAPI {
  getAppState(): Promise<AppState>
  getSettings(): Promise<AppSettings>
  updateSettings(patch: SettingsPatch): Promise<AppSettings>
  onSettingsChanged(callback: (settings: AppSettings) => void): () => void
  /** Opens the settings page of the main window from an editor. */
  openSettings(): Promise<void>
  /** Page the main process wants shown, once; empty when there is none. */
  takeRequestedPage(): Promise<'settings' | ''>
  onPageRequested(callback: () => void): () => void
  retryShortcut(): Promise<AppState>
  startCapture(): Promise<void>
  minimizeWindow(): Promise<void>
  closeWindow(): Promise<void>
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
  getLibrary(): Promise<LibrarySnapshot>
  onLibraryChanged(callback: (snapshot: LibrarySnapshot) => void): () => void
  openLibraryItem(id: string, editing?: boolean): Promise<void>
  copyLibraryItem(id: string): Promise<void>
  revealLibraryItem(id: string): Promise<void>
  updateLibraryItems(ids: string[], patch: LibraryItemPatch): Promise<void>
  deleteLibraryItems(ids: string[]): Promise<void>
  saveLibraryGroup(group: { id?: string; kind: LibraryKind; name: string }): Promise<LibraryGroup>
  deleteLibraryGroup(id: string): Promise<void>
  orderLibraryGroups(kind: LibraryKind, ids: string[]): Promise<void>
  saveLibraryTag(tag: { id?: string; name: string; color: string }): Promise<LibraryTag>
  deleteLibraryTag(id: string): Promise<void>
  countExpiredHistory(days: number): Promise<number>
  saveLibraryEdit(edit: LibraryEdit): Promise<void>
  onLibraryFlush(callback: () => Promise<void>): () => void
}
declare global {
  interface Window {
    fanhua?: DesktopAPI
  }
}
