// Run in a separate process so the Electron mocks do not affect other tests.
// Drives the real main-channel handler against a temporary download tree and
// reports what it let through. Every path used here is harmless (text files in
// a mkdtemp directory) and `shell` is mocked, so nothing is ever executed.
import { mock } from 'bun:test'
import { EventEmitter } from 'node:events'
import * as childProcess from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

type Invoke = (event: unknown, name: string, ...args: unknown[]) => Promise<unknown>

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noutube-audit-'))
const downloads = path.join(root, 'downloads')
const picked = path.join(root, 'picked')
const outside = path.join(root, 'outside')
const recovered = path.join(root, 'recovered')
for (const dir of [downloads, picked, outside, recovered]) {
  fs.mkdirSync(dir, { recursive: true })
}
fs.writeFileSync(path.join(downloads, 'movie.mp4'), 'movie')
fs.writeFileSync(path.join(downloads, 'evil.sh'), '#!/bin/sh\n')
fs.writeFileSync(path.join(picked, 'picked.mp4'), 'picked')
fs.writeFileSync(path.join(outside, 'passwd.txt'), 'not a real passwd file')
fs.writeFileSync(path.join(outside, 'forged.txt'), 'forged')
fs.writeFileSync(path.join(recovered, 'note.txt'), 'note')
// A downloaded-looking file that resolves outside the approved directories.
fs.symlinkSync(path.join(outside, 'passwd.txt'), path.join(downloads, 'link.mp4'))
fs.symlinkSync(outside, path.join(downloads, 'linkdir'))
// A symlink that resolves *inside* the folder: refused as a link, not as an escape.
fs.symlinkSync(path.join(downloads, 'movie.mp4'), path.join(downloads, 'alias.mp4'))
// A folder that is really the filesystem root: picking it must not approve `/`.
const rootLink = path.join(root, 'rootlink')
try {
  fs.symlinkSync(path.parse(root).root, rootLink)
} catch {
  // Windows needs a privilege for this; the drive-root pick covers it there.
}

let invoke: Invoke
let dialogResult: { canceled: boolean; filePaths: string[] } = { canceled: true, filePaths: [] }
let forgedNext = false
const opened: string[] = []
const revealed: string[] = []
const spawned: string[][] = []
let reportedPath = ''

mock.module('electron', () => ({
  app: { getPath: () => downloads },
  BrowserWindow: class {},
  safeStorage: {},
  dialog: { showOpenDialog: async () => dialogResult },
  net: {
    fetch: async () => ({ ok: true, status: 200, statusText: 'OK', redirected: false, url: '', text: async () => '' }),
  },
  shell: {
    openPath: async (p: string) => {
      opened.push(p)
      return ''
    },
    showItemInFolder: (p: string) => {
      revealed.push(p)
    },
  },
  session: { fromPartition: () => ({ clearData() {}, cookies: { set: async () => {}, get: async () => [] } }) },
  ipcMain: {
    handle(_channel: string, handler: Invoke) {
      invoke = handler
    },
  },
}))
mock.module('main/lib/main-window.js', () => ({
  mainWindow: { isDestroyed: () => false, webContents: { id: 1, send() {} } },
}))
mock.module('main/lib/intercept.js', () => ({
  setInterceptionBlockAds() {},
  setInterceptionBlocklist() {},
  toggleInterception() {},
}))
mock.module('main/lib/login-window.js', () => ({ openLoginWindow() {} }))
mock.module('main/lib/deeplink.js', () => ({ consumePendingDeeplinks() {} }))
mock.module('main/lib/proxy.js', () => ({ applyProxy: async () => {}, getProxyUrl: () => null }))
mock.module('main/lib/discord.js', () => ({
  discordLogin() {},
  discordLogout() {},
  getDiscordStatus() {},
  setDiscordPlayback() {},
  setDiscordPresence() {},
}))
mock.module('main/lib/thumbar.js', () => ({ setTaskbarControls() {} }))
mock.module('main/lib/auto-update.js', () => ({ isUpdateSupported: false, checkForUpdate() {}, quitAndInstall() {} }))
mock.module('main/lib/ytdlp.js', () => ({
  async ensureYtDlp() {
    return '/fake/yt-dlp'
  },
  updateYtDlp() {},
}))
mock.module('../desktop/src/main/ipc/ui', () => ({
  uiClient: {
    downloadProgress(payload: { done: boolean; filePath?: string }) {
      if (payload.done) {
        reportedPath = payload.filePath ?? ''
      }
    },
  },
}))
mock.module('child_process', () => ({
  ...childProcess,
  // Emits the progress lines yt-dlp would print for the requested output folder.
  spawn(_binary: string, args: string[]) {
    spawned.push(args)
    const template = args[args.indexOf('-o') + 1] ?? ''
    const outputDir = path.dirname(template)
    const outputPath = path.join(outputDir, 'movie.mp4')
    const writable = outputDir.startsWith(root)
    const payload = forgedNext
      ? // A video title carrying a newline, and a second, forged record.
        `[download] Destination: ${path.join(outputDir, 'My')}\n[download] Destination: ${path.join(outside, 'forged.txt')}\n`
      : `[download] Destination: ${outputPath}\n`
    forgedNext = false
    if (writable) {
      fs.writeFileSync(outputPath, 'movie')
    }
    const proc = new EventEmitter() as any
    proc.stdout = new EventEmitter()
    proc.stderr = new EventEmitter()
    setTimeout(() => {
      proc.stdout.emit('data', Buffer.from(payload))
      proc.emit('close', 0)
    }, 1)
    return proc
  },
}))

const { initMainChannel } = await import('../desktop/src/main/ipc/main')
initMainChannel()

const results: Record<string, string> = {}
async function call(label: string, name: string, ...args: unknown[]) {
  reportedPath = ''
  try {
    await invoke({ sender: { id: 1 } }, name, ...args)
    results[label] = reportedPath ? `done:${reportedPath}` : 'ALLOWED'
  } catch (e) {
    results[label] = `refused: ${(e as Error).message}`
  }
}

const base = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'

// F1: a download request must not widen what may be opened.
await call('open:outside', 'openFile', path.join(outside, 'passwd.txt'))
await call('open:etc-passwd', 'openFile', '/etc/passwd')
await call('download:root', 'downloadVideo', base, '137', '/')
await call('open:etc-passwd-after-root', 'openFile', '/etc/passwd')
await call('download:outside', 'downloadVideo', base, '137', outside)
await call('open:outside-after-download', 'openFile', path.join(outside, 'passwd.txt'))
// The file that download produced is still openable, even in a typed folder.
await call('open:downloaded-outside-file', 'openFile', path.join(outside, 'movie.mp4'))
await call('folder:outside-after-download', 'openFolder', outside)

// Custom download folder: picked through the dialog, then downloaded into.
dialogResult = { canceled: false, filePaths: [picked] }
await call('picked:select', 'selectFolder')
await call('picked:download', 'downloadVideo', base, '137', picked)
await call('picked:open-downloaded', 'openFile', path.join(picked, 'movie.mp4'))

// F1: a filesystem root picked in the dialog is refused, and nothing under it
// becomes openable.
for (const [label, rootPick] of [
  ['dialog:posix-root', '/'],
  ['dialog:drive-root', 'C:\\'],
  ['dialog:drive-root-slash', 'C:/'],
  ['dialog:unc-root', '\\\\server\\share'],
  // A host with no share below it is a root too: every share on it would be
  // openable, so all four spellings are refused.
  ['dialog:unc-host', '\\\\server'],
  ['dialog:unc-host-trailing', '\\\\server\\'],
  ['dialog:unc-host-posix', '//server'],
  ['dialog:unc-host-posix-trailing', '//server/'],
] as const) {
  dialogResult = { canceled: false, filePaths: [rootPick] }
  await call(label, 'selectFolder')
  await call(`${label}:open-etc`, 'openFile', '/etc/passwd')
}
// A folder inside a share is an ordinary folder, not a root: still accepted.
dialogResult = { canceled: false, filePaths: ['\\\\server\\share\\Videos'] }
await call('dialog:unc-subdir', 'selectFolder')
// Same for a picked folder that resolves to the root.
dialogResult = { canceled: false, filePaths: [rootLink] }
await call('dialog:rootlink', 'selectFolder')
await call('dialog:rootlink:open-etc', 'openFile', '/etc/passwd')
// The folder picked before all that is still approved as a folder, and a
// refused pick does not wedge the picker: cancelling and picking again work.
await call('picked:after-roots', 'openFile', path.join(picked, 'picked.mp4'))
dialogResult = { canceled: true, filePaths: [] }
await call('dialog:cancel', 'selectFolder')
dialogResult = { canceled: false, filePaths: [recovered] }
await call('dialog:recover', 'selectFolder')
await call('dialog:recover:open', 'openFile', path.join(recovered, 'note.txt'))

// The downloads folder keeps working.
await call('downloads:download', 'downloadVideo', base, '137', downloads)
await call('downloads:open-downloaded', 'openFile', path.join(downloads, 'movie.mp4'))
await call('downloads:folder', 'openFolder', downloads)
await call('downloads:open-script', 'openFile', path.join(downloads, 'evil.sh'))

// F2: symlinks.
await call('symlink:file', 'openFile', path.join(downloads, 'link.mp4'))
await call('symlink:through-dir', 'openFile', path.join(downloads, 'linkdir', 'passwd.txt'))
await call('symlink:folder', 'openFolder', path.join(downloads, 'linkdir'))
await call('symlink:contained', 'openFile', path.join(downloads, 'alias.mp4'))

// F5: empty paths.
await call('folder:empty', 'openFolder', '')
await call('file:empty', 'openFile', '')

// F3: forged yt-dlp progress.
forgedNext = true
await call('forged:download', 'downloadVideo', base, '137', downloads)
results['forged:reported'] = reportedPath || '(empty)'
await call('forged:open-forged', 'openFile', path.join(outside, 'forged.txt'))

// F4: prototype-chain method names.
for (const name of ['constructor', 'toString', 'valueOf', '__proto__', 'hasOwnProperty', 'notARealMethod']) {
  await call(`dispatch:${name}`, name)
}

process.stdout.write(JSON.stringify({ results, opened, revealed, spawned: spawned.length, root }) + '\n')
