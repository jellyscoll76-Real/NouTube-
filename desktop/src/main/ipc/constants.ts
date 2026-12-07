export const MAIN_CHANNEL = 'channel:main'

export const UI_CHANNEL = 'channel:ui'

// Preload -> main: whether a text field has focus (see main/lib/shortcuts.ts).
export const EDITING_CHANNEL = 'channel:editing'

// Added to the main window's renderer argv only (see main/index.ts). The preload
// runs in the app renderer and in every <webview> guest, which load remote pages,
// and only the app renderer may get the full IPC bridge.
export const APP_RENDERER_ARG = '--noutube-app-renderer'
