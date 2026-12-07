// Run in a separate process so the module mocks do not affect other tests.
// Loads the real preload and reports what it exposed to the page, which is how
// a <webview> guest is kept away from the main IPC channel.
import { mock } from 'bun:test'

const mode = process.argv[2]
const exposed: Record<string, any> = {}
const ipcCalls: string[] = []

mock.module('electron', () => ({
  contextBridge: {
    exposeInMainWorld(name: string, api: unknown) {
      exposed[name] = api
    },
  },
  ipcRenderer: {
    send(channel: string) {
      ipcCalls.push(`send:${channel}`)
    },
    sendToHost(channel: string) {
      ipcCalls.push(`sendToHost:${channel}`)
    },
  },
}))
mock.module('@electron-toolkit/preload', () => ({
  electronAPI: {
    __fullApi: true,
    ipcRenderer: { invoke() {}, on() {}, send() {} },
    process: { platform: 'linux' },
  },
}))

// Electron sets this on the preload's process object; bun has no such field.
;(process as unknown as { contextIsolated?: boolean }).contextIsolated = true

if (mode === 'app') {
  process.argv.push('--noutube-app-renderer')
}

await import('../desktop/src/preload/index')

const bridge = exposed.electron ?? {}
const ipcRenderer = bridge.ipcRenderer ?? {}
// Exercise the one method content scripts use, to prove it reaches the host.
ipcRenderer.sendToHost?.('[content]', { ping: true })

console.log(
  JSON.stringify({
    exposedNames: Object.keys(exposed),
    fullApi: bridge.__fullApi === true,
    methods: Object.keys(ipcRenderer).sort(),
    hasProcess: Boolean(bridge.process),
    ipcCalls,
  }),
)
