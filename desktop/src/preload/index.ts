import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import { APP_RENDERER_ARG, EDITING_CHANNEL } from '../main/ipc/constants'

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
//
// The same preload runs in three places:
//   - the app renderer, which drives the UI and needs the full bridge,
//   - <webview> guests playing YouTube, i.e. remote pages,
//   - the tiny about:blank/chrome frames Chromium creates on the way.
// Only the app renderer is passed APP_RENDERER_ARG by main/index.ts. Everyone
// else gets the single method the injected content scripts use, so a YouTube
// page cannot invoke main-process methods such as downloadVideo/openPath.
const isAppRenderer = process.argv.includes(APP_RENDERER_ARG)

if (isAppRenderer) {
  if (process.contextIsolated) {
    try {
      contextBridge.exposeInMainWorld('electron', electronAPI)
      // contextBridge.exposeInMainWorld('api', api)
    } catch (error) {
      console.error(error)
    }
  } else {
    // @ts-ignore (define in dts)
    window.electron = electronAPI
    // @ts-ignore (define in dts)
    // window.api = api
  }
} else {
  // content/utils.ts detects the desktop app by `window.electron` and forwards
  // content-script events to the embedder with `ipcRenderer.sendToHost`.
  const contentBridge = {
    ipcRenderer: {
      sendToHost: (channel: string, ...args: unknown[]): void => {
        ipcRenderer.sendToHost(channel, ...args)
      },
    },
  }
  try {
    contextBridge.exposeInMainWorld('electron', contentBridge)
  } catch (error) {
    console.error(error)
  }
}

// Tell the main process whether a text field has focus, so shortcuts that
// clash with text editing (Ctrl+B...) are left to the field. Reported for the
// app renderer and each webview, all of which are main frames of their own
// webContents.
if (process.isMainFrame) {
  const isEditable = (el: Element | null) => {
    const tag = el?.tagName
    return (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      (el as HTMLElement | null)?.isContentEditable === true
    )
  }
  // A new page starts with nothing focused; reset what the previous page left.
  let editing = false
  ipcRenderer.send(EDITING_CHANNEL, false)
  const report = () => {
    // Focus inside an iframe is reported on the iframe element; treat it as not editing.
    const next = isEditable(document.activeElement)
    if (next !== editing) {
      editing = next
      ipcRenderer.send(EDITING_CHANNEL, next)
    }
  }
  window.addEventListener('focusin', report, true)
  window.addEventListener('focusout', () => setTimeout(report, 0), true)
}
