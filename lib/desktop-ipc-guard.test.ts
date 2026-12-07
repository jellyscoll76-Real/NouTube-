import { describe, expect, it } from 'bun:test'
import {
  createApprovedFileSet,
  isAllowedDownloadUrl,
  isAllowedFeedUrl,
  isBlockedOpenExtension,
  isFilesystemRoot,
  isPathInside,
  isReportedPathInside,
  isSafeCookiePair,
  isSafeFormatId,
  normalizeProxySettings,
  sanitizeOutputDir,
} from './desktop-ipc-guard'

describe('isAllowedFeedUrl', () => {
  it('accepts the feeds the renderer actually fetches', () => {
    expect(isAllowedFeedUrl('https://www.youtube.com/feeds/videos.xml?channel_id=UC123')).toBe(true)
    expect(isAllowedFeedUrl('https://www.youtube.com/channel/UC123/posts?hl=en')).toBe(true)
    expect(isAllowedFeedUrl('https://github.com/nonbili/NouTube-Desktop/releases.atom')).toBe(true)
    expect(isAllowedFeedUrl('https://music.youtube.com/')).toBe(true)
  })

  it('refuses other hosts, schemes and confusing urls', () => {
    expect(isAllowedFeedUrl('http://www.youtube.com/feeds/videos.xml')).toBe(false)
    expect(isAllowedFeedUrl('https://evil.example/feeds/videos.xml')).toBe(false)
    expect(isAllowedFeedUrl('https://www.youtube.com.evil.example/')).toBe(false)
    expect(isAllowedFeedUrl('https://127.0.0.1:8080/')).toBe(false)
    expect(isAllowedFeedUrl('file:///etc/passwd')).toBe(false)
    expect(isAllowedFeedUrl('https://user:pass@www.youtube.com/feeds/videos.xml')).toBe(false)
    expect(isAllowedFeedUrl('https://www.youtube.com/feeds/videos.xml\n--exec=id')).toBe(false)
    expect(isAllowedFeedUrl('not a url')).toBe(false)
    expect(isAllowedFeedUrl('')).toBe(false)
    expect(isAllowedFeedUrl(undefined)).toBe(false)
    expect(isAllowedFeedUrl(42)).toBe(false)
  })
})

describe('isAllowedDownloadUrl', () => {
  it('accepts YouTube links', () => {
    expect(isAllowedDownloadUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(true)
    expect(isAllowedDownloadUrl('https://youtu.be/dQw4w9WgXcQ')).toBe(true)
    expect(isAllowedDownloadUrl('https://music.youtube.com/watch?v=abc')).toBe(true)
  })

  it('refuses anything yt-dlp should not be pointed at', () => {
    expect(isAllowedDownloadUrl('https://evil.example/watch?v=abc')).toBe(false)
    expect(isAllowedDownloadUrl('file:///home/user/.ssh/id_rsa')).toBe(false)
    expect(isAllowedDownloadUrl('javascript:alert(1)')).toBe(false)
    expect(isAllowedDownloadUrl('--exec=id')).toBe(false)
    expect(isAllowedDownloadUrl(null)).toBe(false)
  })
})

describe('isSafeFormatId', () => {
  it('accepts the selectors lib/list-formats and buildFormatOptions produce', () => {
    for (const id of [
      '137',
      '137+140',
      '137+bestaudio/best',
      'bestvideo[height<=1080]+bestaudio/best[height<=1080]',
      'bestvideo+bestaudio/best',
      'bestaudio-mp3',
      'opus:251',
      'bestaudio/best',
    ]) {
      expect(isSafeFormatId(id)).toBe(true)
    }
  })

  it('refuses flags, spaces and control characters', () => {
    for (const id of ['', ' --exec=id', '--exec=id', '-f', '137 && id', '137;id', 'best\n137', 'a'.repeat(200)]) {
      expect(isSafeFormatId(id)).toBe(false)
    }
    expect(isSafeFormatId(undefined)).toBe(false)
    expect(isSafeFormatId(137)).toBe(false)
  })
})

describe('sanitizeOutputDir', () => {
  it('accepts absolute paths and normalises them', () => {
    expect(sanitizeOutputDir('/home/user/Videos')).toBe('/home/user/Videos')
    expect(sanitizeOutputDir(' /home/user/Videos/ ')).toBe('/home/user/Videos')
    expect(sanitizeOutputDir('C:\\Users\\user\\Videos')).toBe('C:\\Users\\user\\Videos')
  })

  it('refuses relative, drive-relative and malformed paths', () => {
    expect(sanitizeOutputDir('Videos')).toBeNull()
    expect(sanitizeOutputDir('./Videos')).toBeNull()
    expect(sanitizeOutputDir('C:Videos')).toBeNull()
    expect(sanitizeOutputDir('/home/user/Videos\u0000')).toBeNull()
    expect(sanitizeOutputDir('/home/user/Videos\n--exec=id')).toBeNull()
    expect(sanitizeOutputDir('')).toBeNull()
    expect(sanitizeOutputDir(undefined)).toBeNull()
  })

  it('refuses filesystem roots and network shares', () => {
    // A root would make every path on the volume a download folder.
    expect(sanitizeOutputDir('/')).toBeNull()
    expect(sanitizeOutputDir('//')).toBeNull()
    expect(sanitizeOutputDir('C:\\')).toBeNull()
    expect(sanitizeOutputDir('C:/')).toBeNull()
    expect(sanitizeOutputDir('c:')).toBeNull()
    // UNC paths write to another machine.
    expect(sanitizeOutputDir('\\\\server\\share')).toBeNull()
    expect(sanitizeOutputDir('//server/share')).toBeNull()
    expect(sanitizeOutputDir('//server/share/folder')).toBeNull()
    // Real folders keep working.
    expect(sanitizeOutputDir('/home/user/Videos')).toBe('/home/user/Videos')
    expect(sanitizeOutputDir('/media/user/disk/Videos')).toBe('/media/user/disk/Videos')
    expect(sanitizeOutputDir('C:\\Users\\user\\Videos')).toBe('C:\\Users\\user\\Videos')
  })
})

describe('isFilesystemRoot', () => {
  it('recognises posix, drive and share roots', () => {
    for (const value of [
      '/',
      '//',
      'C:',
      'C:\\',
      'C:/',
      'c:',
      '\\\\server\\share',
      '\\\\server\\share\\',
      '//server/share',
      '//server/share/',
    ]) {
      expect(isFilesystemRoot(value)).toBe(true)
    }
  })

  it('recognises a UNC host root in every spelling', () => {
    // A host with no share below it is as broad as a share root: every share on
    // that host would be inside it.
    for (const value of ['\\\\server', '\\\\server\\', '//server', '//server/']) {
      expect(isFilesystemRoot(value)).toBe(true)
    }
  })

  it('leaves ordinary folders and deeper share paths alone', () => {
    for (const value of [
      '/home',
      '/home/user/Videos',
      '/media/user/disk/Videos',
      'C:\\Users\\user\\Videos',
      'c:/Users/user',
      '\\\\server\\share\\Videos',
      '\\\\server\\share\\Videos\\',
      '\\\\server\\share\\Videos\\movie.mp4',
      '//server/share/Videos',
      '//server/share/Videos/movie.mp4',
    ]) {
      expect(isFilesystemRoot(value)).toBe(false)
    }
  })
})

describe('createApprovedFileSet', () => {
  it('keeps approved files in least-recently-used order', () => {
    const files = createApprovedFileSet(3)
    files.add('/dl/a.mp4')
    files.add('/dl/b.mp4')
    files.add('/dl/c.mp4')
    expect(files.size).toBe(3)
    for (const value of ['/dl/a.mp4', '/dl/b.mp4', '/dl/c.mp4']) {
      expect(files.has(value)).toBe(true)
    }
  })

  it('evicts the least recently used file once the limit is reached', () => {
    const files = createApprovedFileSet(3)
    files.add('/dl/a.mp4')
    files.add('/dl/b.mp4')
    files.add('/dl/c.mp4')
    files.add('/dl/d.mp4')
    // a was never used again, so it is the one that goes.
    expect(files.has('/dl/a.mp4')).toBe(false)
    expect(files.size).toBe(3)
    for (const value of ['/dl/b.mp4', '/dl/c.mp4', '/dl/d.mp4']) {
      expect(files.has(value)).toBe(true)
    }
  })

  it('keeps a file that was opened recently, even if it is the oldest download', () => {
    const files = createApprovedFileSet(3)
    files.add('/dl/a.mp4')
    files.add('/dl/b.mp4')
    files.add('/dl/c.mp4')
    // Opening a keeps it approved: it is now the most recently used entry.
    expect(files.has('/dl/a.mp4')).toBe(true)
    files.add('/dl/d.mp4')
    // b is the oldest *unused* entry now.
    expect(files.has('/dl/b.mp4')).toBe(false)
    for (const value of ['/dl/a.mp4', '/dl/c.mp4', '/dl/d.mp4']) {
      expect(files.has(value)).toBe(true)
    }
    expect(files.size).toBe(3)
  })

  it('does not grow when an approved file is approved again', () => {
    const files = createApprovedFileSet(2)
    files.add('/dl/a.mp4')
    files.add('/dl/b.mp4')
    files.add('/dl/a.mp4')
    expect(files.size).toBe(2)
    // Re-approving a moved it to the most recent slot, so b goes next.
    files.add('/dl/c.mp4')
    expect(files.has('/dl/b.mp4')).toBe(false)
    expect(files.has('/dl/a.mp4')).toBe(true)
    expect(files.has('/dl/c.mp4')).toBe(true)
  })

  it('reports misses without disturbing the entries', () => {
    const files = createApprovedFileSet(2)
    files.add('/dl/a.mp4')
    files.add('/dl/b.mp4')
    expect(files.has('/dl/missing.mp4')).toBe(false)
    expect(files.size).toBe(2)
    expect(files.has('/dl/a.mp4')).toBe(true)
    expect(files.has('/dl/b.mp4')).toBe(true)
  })

  it('never exceeds its limit, including when the limit is zero', () => {
    const files = createApprovedFileSet(1)
    for (const value of ['/dl/a.mp4', '/dl/b.mp4', '/dl/c.mp4']) {
      files.add(value)
      expect(files.size).toBeLessThanOrEqual(1)
    }
    expect(files.has('/dl/c.mp4')).toBe(true)
    expect(files.has('/dl/a.mp4')).toBe(false)

    const none = createApprovedFileSet(0)
    none.add('/dl/a.mp4')
    expect(none.size).toBe(0)
    expect(none.has('/dl/a.mp4')).toBe(false)
  })
})

describe('isReportedPathInside', () => {
  const dir = '/home/user/Videos'

  it('accepts a path yt-dlp reported inside the download folder', () => {
    expect(isReportedPathInside('/home/user/Videos/movie [137].mp4', dir)).toBe(true)
    expect(isReportedPathInside('/home/user/Videos/nested/movie.mp4', dir)).toBe(true)
    expect(isReportedPathInside(' /home/user/Videos/movie.mp4 ', dir)).toBe(true)
  })

  it('refuses a path outside the folder, relative, or carrying control characters', () => {
    expect(isReportedPathInside('/etc/passwd', dir)).toBe(false)
    expect(isReportedPathInside('/home/user/Videos/../.ssh/id_rsa', dir)).toBe(false)
    expect(isReportedPathInside('/home/user/Videos2/movie.mp4', dir)).toBe(false)
    expect(isReportedPathInside('Videos/movie.mp4', dir)).toBe(false)
    expect(isReportedPathInside('/home/user/Videos/movie\u0000.mp4', dir)).toBe(false)
    expect(isReportedPathInside('', dir)).toBe(false)
    expect(isReportedPathInside(undefined, dir)).toBe(false)
  })
})

describe('isPathInside', () => {
  it('matches children and the directory itself', () => {
    expect(isPathInside('/home/user/Videos', '/home/user/Videos/a.mp4')).toBe(true)
    expect(isPathInside('/home/user/Videos', '/home/user/Videos/nested/a.mp4')).toBe(true)
    expect(isPathInside('/home/user/Videos', '/home/user/Videos')).toBe(true)
  })

  it('does not match siblings, parents or prefix lookalikes', () => {
    expect(isPathInside('/home/user/Videos', '/home/user/Videos2/a.mp4')).toBe(false)
    expect(isPathInside('/home/user/Videos', '/home/user/a.mp4')).toBe(false)
    expect(isPathInside('/home/user/Videos', '/etc/passwd')).toBe(false)
    expect(isPathInside('/home/user/Videos', '/home/user/Videos/../.ssh/id_rsa')).toBe(false)
    expect(isPathInside('', '/etc/passwd')).toBe(false)
  })
})

describe('isSafeCookiePair', () => {
  it('accepts the cookie formats the modal parses', () => {
    expect(isSafeCookiePair('SID', 'g.a000abc-def_ghi')).toBe(true)
    expect(isSafeCookiePair('__Secure-3PSID', 'value/with+chars==')).toBe(true)
  })

  it('refuses names or values that could smuggle attributes', () => {
    expect(isSafeCookiePair('SID; Domain=evil.example', 'x')).toBe(false)
    expect(isSafeCookiePair('', 'x')).toBe(false)
    expect(isSafeCookiePair('SID', 'x\u0000')).toBe(false)
    expect(isSafeCookiePair('SID', 'x'.repeat(5000))).toBe(false)
    expect(isSafeCookiePair('SID', undefined)).toBe(false)
  })
})

describe('normalizeProxySettings', () => {
  const base = { enabled: true, type: 'http' as const, host: 'proxy.example', port: '8080' }

  it('normalises valid settings', () => {
    expect(normalizeProxySettings({ ...base, username: 'u', password: 'p' })).toEqual({
      enabled: true,
      type: 'http',
      host: 'proxy.example',
      port: '8080',
      username: 'u',
      password: 'p',
    })
    expect(normalizeProxySettings({ ...base, type: 'socks' })?.type).toBe('socks')
    expect(normalizeProxySettings({ ...base, type: 'weird' })?.type).toBe('http')
  })

  it('keeps the disabled state without a host', () => {
    expect(normalizeProxySettings({ enabled: false, host: '', port: '' })).toEqual({
      enabled: false,
      type: 'http',
      host: '',
      port: '',
      username: '',
      password: '',
    })
  })

  it('refuses hosts that would rewrite the proxy url', () => {
    expect(normalizeProxySettings({ ...base, host: 'http://proxy.example' })).toBeNull()
    expect(normalizeProxySettings({ ...base, host: 'proxy.example/path' })).toBeNull()
    expect(normalizeProxySettings({ ...base, host: 'user@proxy.example' })).toBeNull()
    expect(normalizeProxySettings({ ...base, host: '' })).toBeNull()
  })

  it('refuses ports outside the tcp range', () => {
    expect(normalizeProxySettings({ ...base, port: '0' })).toBeNull()
    expect(normalizeProxySettings({ ...base, port: '65536' })).toBeNull()
    expect(normalizeProxySettings({ ...base, port: 'http' })).toBeNull()
    expect(normalizeProxySettings({ ...base, port: '' })).toBeNull()
  })

  it('refuses control characters in the credentials', () => {
    expect(normalizeProxySettings({ ...base, password: 'p\n' })).toBeNull()
    expect(normalizeProxySettings(null)).toBeNull()
  })
})

describe('isBlockedOpenExtension', () => {
  it('blocks executables but lets media through', () => {
    expect(isBlockedOpenExtension('/home/user/Videos/a.mp4')).toBe(false)
    expect(isBlockedOpenExtension('/home/user/Videos/a.MP4')).toBe(false)
    expect(isBlockedOpenExtension('/home/user/Videos/a.webm')).toBe(false)
    expect(isBlockedOpenExtension('/home/user/Videos/a.mp3')).toBe(false)
    expect(isBlockedOpenExtension('/home/user/Videos/a.sh')).toBe(true)
    expect(isBlockedOpenExtension('/home/user/Videos/a.EXE')).toBe(true)
    expect(isBlockedOpenExtension('/home/user/a.desktop')).toBe(true)
    expect(isBlockedOpenExtension(undefined)).toBe(true)
  })
})
