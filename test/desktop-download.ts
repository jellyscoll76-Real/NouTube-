// Run in a separate process so Electron mocks do not affect other tests.
import { mock } from 'bun:test'
import * as childProcess from 'node:child_process'

const mode = process.argv[2]
let invoke: (_event: unknown, name: string, ...args: unknown[]) => Promise<void>
const progress: unknown[] = []
let finish!: () => void
const finished = new Promise<void>((resolve) => { finish = resolve })
const spawn = childProcess.spawn

mock.module('electron', () => ({
  app: { getPath: () => '/tmp' }, BrowserWindow: class {}, safeStorage: {}, net: {}, session: {}, shell: {}, dialog: {},
  ipcMain: { handle(_channel: string, handler: typeof invoke) { invoke = handler } },
}))
// The main channel only answers the app renderer (webContents id 1 below).
mock.module('main/lib/main-window.js', () => ({
  mainWindow: { isDestroyed: () => false, webContents: { id: 1 } },
}))
mock.module('main/lib/intercept.js', () => ({
  setInterceptionBlockAds() {}, setInterceptionBlocklist() {}, toggleInterception() {},
}))
mock.module('main/lib/login-window.js', () => ({ openLoginWindow() {} }))
mock.module('main/lib/deeplink.js', () => ({ consumePendingDeeplinks() {} }))
mock.module('main/lib/proxy.js', () => ({ applyProxy() {}, getProxyUrl: () => null }))
mock.module('main/lib/discord.js', () => ({
  discordLogin() {}, discordLogout() {}, getDiscordStatus() {}, setDiscordPlayback() {}, setDiscordPresence() {},
}))
mock.module('main/lib/thumbar.js', () => ({ setTaskbarControls() {} }))
mock.module('main/lib/auto-update.js', () => ({
  isUpdateSupported: false, checkForUpdate() {}, quitAndInstall() {},
}))
mock.module('main/lib/ytdlp.js', () => ({
  async ensureYtDlp() {
    if (mode === 'setup') throw new Error('Failed to download yt-dlp: 503 Service Unavailable')
    return '/missing/noutube-test-yt-dlp'
  },
  updateYtDlp() {},
}))
mock.module('../desktop/src/main/ipc/ui', () => ({
  uiClient: { downloadProgress(payload: { done: boolean }) {
    progress.push(payload)
    if (payload.done) finish()
  } },
}))
mock.module('child_process', () => ({
  ...childProcess,
  spawn(binary: string, args: string[]) {
    if (mode === 'missing') return spawn(binary, args)
    const script = mode === 'success'
      ? 'console.log("[download] Destination: /tmp/example.mp4"); process.exit(0)'
      : 'console.error("ERROR: Requested format is not available"); process.exit(1)'
    return spawn(process.execPath, ['--eval', script])
  },
}))

const { initMainChannel } = await import('../desktop/src/main/ipc/main')
initMainChannel()
let error = ''
try {
  await invoke!({ sender: { id: 1 } }, 'downloadVideo', 'https://www.youtube.com/watch?v=abcdefghijk', 'bestaudio', '/tmp', false)
} catch (e) {
  error = (e as Error).message
}
if (mode !== 'setup') await finished

// Values the renderer is not allowed to send, and a caller that is not the app
// renderer, are refused before any process or network work happens.
async function refusal(senderId: number, name: string, ...args: unknown[]) {
  try {
    await invoke!({ sender: { id: senderId } }, name, ...args)
    return ''
  } catch (e) {
    return (e as Error).message
  }
}
const refusals = {
  otherSender: await refusal(2, 'fetchFeed', 'https://www.youtube.com/feeds/videos.xml'),
  feedHost: await refusal(1, 'fetchFeed', 'https://evil.example/feeds/videos.xml'),
  feedScheme: await refusal(1, 'fetchFeed', 'file:///etc/passwd'),
  downloadHost: await refusal(1, 'downloadVideo', 'file:///etc/passwd', 'bestaudio', '/tmp', false),
  formatFlag: await refusal(1, 'downloadVideo', 'https://www.youtube.com/watch?v=abcdefghijk', '--exec=id', '/tmp'),
  relativeDir: await refusal(1, 'downloadVideo', 'https://www.youtube.com/watch?v=abcdefghijk', 'bestaudio', 'tmp'),
  rootDir: await refusal(1, 'downloadVideo', 'https://www.youtube.com/watch?v=abcdefghijk', 'bestaudio', '/'),
  unknownMethod: await refusal(1, 'notARealMethod'),
}
console.log(JSON.stringify({ error, progress, refusals }))
