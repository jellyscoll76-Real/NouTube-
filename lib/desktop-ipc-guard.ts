import path from 'node:path'

/*
 * Validation for values the desktop renderer sends over the main IPC channel.
 *
 * The renderer is the app's own UI, but it runs remote-adjacent content (YouTube
 * pages in <webview>, the Discord login window) and every value below ends up in
 * `net.fetch`, `spawn(yt-dlp, ...)` or `shell.openPath`. Keeping the checks here,
 * free of Electron imports, lets them be unit tested without an Electron runtime.
 */

// lib/feeder.ts fetches YouTube RSS feeds and channel pages on the renderer's
// behalf; lib/changelog-feed.web.ts fetches the desktop release notes.
const ALLOWED_FEED_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'github.com',
  'www.github.com',
])

// Same hosts lib/supported-url.ts accepts, duplicated so this module stays free
// of the `noutube/*` imports the desktop bundle resolves at build time.
const ALLOWED_VIDEO_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
])

const MAX_URL_LENGTH = 2048
const MAX_COOKIE_LENGTH = 4096
const MAX_PATH_LENGTH = 4096
const MAX_FORMAT_ID_LENGTH = 128

// Control characters have no business in a URL, a path or an argv element and
// are the usual way a value gets split into a second argument downstream.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

function parseUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string') {
    return null
  }
  const value = raw.trim()
  if (!value || value.length > MAX_URL_LENGTH || CONTROL_CHARS.test(value)) {
    return null
  }
  try {
    return new URL(value)
  } catch {
    return null
  }
}

/** True for an https URL on a host the desktop app is allowed to fetch. */
export function isAllowedFeedUrl(raw: unknown): boolean {
  const url = parseUrl(raw)
  if (!url) {
    return false
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    return false
  }
  return ALLOWED_FEED_HOSTS.has(url.hostname.toLowerCase())
}

/** True for a link yt-dlp is allowed to be pointed at. */
export function isAllowedDownloadUrl(raw: unknown): boolean {
  const url = parseUrl(raw)
  if (!url) {
    return false
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) {
    return false
  }
  return ALLOWED_VIDEO_HOSTS.has(url.hostname.toLowerCase())
}

/**
 * yt-dlp format selectors (`137+140/best`, `bestvideo[height<=1080]+bestaudio`,
 * `opus:251`, `bestaudio-mp3`). Anything else is refused so a value can never
 * turn into an extra argv flag.
 */
export function isSafeFormatId(raw: unknown): boolean {
  if (typeof raw !== 'string') {
    return false
  }
  const value = raw.trim()
  if (!value || value.length > MAX_FORMAT_ID_LENGTH || value.startsWith('-')) {
    return false
  }
  return /^[A-Za-z0-9][A-Za-z0-9_.+:<>=[\]/-]*$/.test(value)
}

/**
 * A download directory as typed in the settings, returned normalised, or null
 * when it is not an absolute, control-character-free path. The directory is not
 * stat-ed here: that stays in the main process, which is the only place that
 * knows whether the path is usable.
 *
 * Filesystem roots and network shares are refused: downloads never belong there,
 * and a root would make every path on the volume a download folder.
 */
export function sanitizeOutputDir(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const value = raw.trim()
  if (!value || value.length > MAX_PATH_LENGTH || CONTROL_CHARS.test(value)) {
    return null
  }
  // `//host/share` and `\\host\share` (UNC) put the destination on another
  // machine; the app has no business writing there on the renderer's request.
  if (/^[\\/]{2}/.test(value)) {
    return null
  }
  // Windows drive-relative paths (`C:foo`, which resolves against the drive's
  // working directory) are already relative per win32 rules.
  if (!path.posix.isAbsolute(value) && !path.win32.isAbsolute(value)) {
    return null
  }
  const normalized = path.normalize(value)
  if (isFilesystemRoot(normalized)) {
    return null
  }
  // Drop a trailing separator so the value matches what a folder picker returns.
  return normalized.replace(/[\\/]+$/, '')
}

/**
 * True for a filesystem root: `/`, a drive root (`C:`, `C:\`, `C:/`) and a UNC
 * root - either a host on its own (`\\server`, `\\server\`, `//server`) or a
 * share root (`\\server\share`, `\\server\share\`, `//server/share`).
 *
 * Approving one of these as a download folder would make every path on the
 * volume, on the host or on the share openable, so both the renderer-supplied
 * output directory and the folder picker refuse them. A folder *inside* a share
 * (`\\server\share\Videos`) is an ordinary folder and is not a root.
 */
export function isFilesystemRoot(value: string): boolean {
  // `//` is the POSIX spelling of the root and the start of a UNC path.
  if (value === '/' || value === '//') {
    return true
  }
  if (/^[A-Za-z]:[\\/]?$/.test(value)) {
    return true
  }
  // A UNC root is the host with nothing but an optional share below the leading
  // `\\`/`//`, each part optionally followed by one trailing separator. Anything
  // deeper is an ordinary folder.
  return /^[\\/]{2}[^\\/]+(?:[\\/][^\\/]+)?[\\/]?$/.test(value)
}

/**
 * A bounded set of approved file paths with least-recently-used eviction.
 *
 * Retention policy: the newest `limit` paths stay approved, where "used" means
 * the path was approved by a finished download or accepted by an open request.
 * A file the user keeps opening is therefore never evicted while older, unused
 * entries exist. A `Set` iterates in insertion order, so touching an entry is a
 * delete-and-re-add, and the first value is always the least recently used.
 *
 * The limit only bounds a memory list: a folder the user picked through the
 * dialog is approved as a folder and is not subject to it.
 */
export type ApprovedFileSet = {
  /** Approves `value` as the most recently used path, evicting the oldest. */
  add: (value: string) => void
  /** True when `value` is approved; a hit counts as a use. */
  has: (value: string) => boolean
  readonly size: number
}

export function createApprovedFileSet(limit: number): ApprovedFileSet {
  const entries = new Set<string>()
  const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0
  const touch = (value: string) => {
    entries.delete(value)
    entries.add(value)
  }
  return {
    add(value) {
      touch(value)
      while (entries.size > max) {
        const oldest = entries.values().next().value
        if (oldest === undefined) {
          break
        }
        entries.delete(oldest)
      }
    },
    has(value) {
      if (!entries.has(value)) {
        return false
      }
      // LRU: opening a file keeps it approved for longer.
      touch(value)
      return true
    },
    get size() {
      return entries.size
    },
  }
}

/**
 * True when a path reported by yt-dlp stays inside the folder that download was
 * given. The value is rendered from the video title, so it is attacker-
 * controlled text, not a path the app chose.
 */
export function isReportedPathInside(candidate: unknown, dir: string): boolean {
  if (typeof candidate !== 'string') {
    return false
  }
  const value = candidate.trim()
  if (!value || value.length > MAX_PATH_LENGTH || CONTROL_CHARS.test(value)) {
    return false
  }
  if (!path.isAbsolute(value)) {
    return false
  }
  return isPathInside(dir, value)
}

/** True when `target` is `dir` or something below it. */
export function isPathInside(dir: string, target: string): boolean {
  if (!dir || !target) {
    return false
  }
  const relative = path.relative(path.resolve(dir), path.resolve(target))
  if (!relative) {
    return true
  }
  return !relative.startsWith('..') && !path.isAbsolute(relative)
}

const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

/** True for a cookie name/value pair that cannot smuggle attributes or controls. */
export function isSafeCookiePair(name: unknown, value: unknown): boolean {
  if (typeof name !== 'string' || typeof value !== 'string') {
    return false
  }
  if (!name || !COOKIE_NAME.test(name)) {
    return false
  }
  if (value.length > MAX_COOKIE_LENGTH || CONTROL_CHARS.test(value)) {
    return false
  }
  return true
}

export type SafeProxySettings = {
  enabled: boolean
  type: 'http' | 'socks'
  host: string
  port: string
  username: string
  password: string
}

const PROXY_HOST = /^[A-Za-z0-9.\-:[\]]+$/

/**
 * Normalises the proxy settings sent by the renderer. The proxy URL is handed to
 * `session.setProxy` and to yt-dlp's `--proxy`, so a host carrying a scheme, a
 * path or an `@` (which would rewrite the userinfo) is refused.
 */
export function normalizeProxySettings(config: unknown): SafeProxySettings | null {
  if (!config || typeof config !== 'object') {
    return null
  }
  const raw = config as Record<string, unknown>
  const enabled = raw.enabled !== false
  if (!enabled) {
    return { enabled: false, type: 'http', host: '', port: '', username: '', password: '' }
  }
  const host = typeof raw.host === 'string' ? raw.host.trim() : ''
  const port = typeof raw.port === 'string' ? raw.port.trim() : String(raw.port ?? '').trim()
  const username = typeof raw.username === 'string' ? raw.username : ''
  const password = typeof raw.password === 'string' ? raw.password : ''
  if (!host || host.length > 255 || !PROXY_HOST.test(host)) {
    return null
  }
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    return null
  }
  if (CONTROL_CHARS.test(username) || CONTROL_CHARS.test(password) || username.length > 256 || password.length > 256) {
    return null
  }
  return {
    enabled: true,
    type: raw.type === 'socks' ? 'socks' : 'http',
    host,
    port,
    username,
    password,
  }
}

// Types `shell.openPath` would launch as code rather than display. yt-dlp only
// ever writes media, so nothing the app produces is refused by this list.
const BLOCKED_OPEN_EXTENSIONS = new Set([
  '.action',
  '.app',
  '.appimage',
  '.bat',
  '.cmd',
  '.command',
  '.deb',
  '.desktop',
  '.dmg',
  '.exe',
  '.hta',
  '.jar',
  '.js',
  '.jse',
  '.lnk',
  '.msi',
  '.pkg',
  '.ps1',
  '.reg',
  '.rpm',
  '.scr',
  '.sh',
  '.url',
  '.vb',
  '.vbs',
  '.wsf',
])

/** True when opening the file could execute it instead of showing it. */
export function isBlockedOpenExtension(filePath: unknown): boolean {
  if (typeof filePath !== 'string') {
    return true
  }
  return BLOCKED_OPEN_EXTENSIONS.has(path.extname(filePath).toLowerCase())
}
