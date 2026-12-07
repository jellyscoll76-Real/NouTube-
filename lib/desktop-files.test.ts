import { describe, expect, it } from 'bun:test'
import { fileURLToPath } from 'node:url'

function run() {
  const result = Bun.spawnSync([
    process.execPath,
    '--tsconfig-override',
    fileURLToPath(new URL('../tsconfig.json', import.meta.url)),
    fileURLToPath(new URL('../test/desktop-files.ts', import.meta.url)),
  ])
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
  const parsed = JSON.parse(result.stdout.toString().trim().split('\n').at(-1)!) as {
    results: Record<string, string>
    opened: string[]
    revealed: string[]
    root: string
  }
  return parsed
}

describe('desktop file access', () => {
  const { results, opened, revealed, root } = run()
  const downloads = `${root}/downloads`
  const picked = `${root}/picked`
  const outside = `${root}/outside`

  it('refuses to open files outside the approved folders', () => {
    expect(results['open:outside']).toContain('outside the download folders')
    expect(results['open:etc-passwd']).toContain('outside the download folders')
    expect(results['folder:outside-after-download']).toContain('Refusing to open')
  })

  it('does not let a download request approve its output directory (F1)', () => {
    expect(results['download:root']).toContain('Invalid download folder')
    expect(results['open:etc-passwd-after-root']).toContain('outside the download folders')
    expect(results['open:outside-after-download']).toContain('outside the download folders')
    // A folder inside a share is not a root and is still accepted.
    expect(results['dialog:unc-subdir']).toBe('ALLOWED')
    expect(opened).not.toContain('/etc/passwd')
    expect(opened).not.toContain(`${outside}/passwd.txt`)
    // A finished download in that folder stays openable: it is the file this
    // app produced, not anything else in the folder.
    expect(results['open:downloaded-outside-file']).toBe('ALLOWED')
    expect(opened).toContain(`${outside}/movie.mp4`)
  })

  it('still downloads to, and opens from, a user-picked folder', () => {
    expect(results['picked:select']).toBe('ALLOWED')
    expect(results['picked:download']).toContain('done:')
    expect(results['picked:open-downloaded']).toBe('ALLOWED')
    expect(opened).toContain(`${picked}/movie.mp4`)
  })

  it('refuses a filesystem root returned by the folder picker (F1)', () => {
    for (const label of [
      'dialog:posix-root',
      'dialog:drive-root',
      'dialog:drive-root-slash',
      'dialog:unc-root',
      'dialog:unc-host',
      'dialog:unc-host-trailing',
      'dialog:unc-host-posix',
      'dialog:unc-host-posix-trailing',
      'dialog:rootlink',
    ]) {
      // The pick is rejected outright rather than silently ignored.
      expect(results[label]).toContain('Refusing to use a filesystem root')
      // And nothing under it became openable.
      expect(results[`${label}:open-etc`]).toContain('outside the download folders')
    }
    expect(opened).not.toContain('/etc/passwd')
    // A root pick does not revoke a folder approved earlier.
    expect(results['picked:after-roots']).toBe('ALLOWED')
    // Cancelling still returns null, and a later pick is still approved.
    expect(results['dialog:cancel']).toBe('ALLOWED')
    expect(results['dialog:recover']).toBe('ALLOWED')
    expect(results['dialog:recover:open']).toBe('ALLOWED')
  })

  it('still opens downloads from the downloads folder, but not executables', () => {
    expect(results['downloads:open-downloaded']).toBe('ALLOWED')
    expect(results['downloads:folder']).toBe('ALLOWED')
    expect(results['downloads:open-script']).toContain('Refusing to open an executable file')
    expect(opened).toContain(`${downloads}/movie.mp4`)
    expect(revealed).toContain(downloads)
  })

  it('refuses symlinks, and paths that only resolve outside through one (F2)', () => {
    expect(results['symlink:file']).toContain('Refusing to open')
    expect(results['symlink:through-dir']).toContain('outside the download folders')
    expect(results['symlink:folder']).toContain('Refusing to open')
    expect(results['symlink:contained']).toContain('Refusing to open a symbolic link')
    expect(opened.some((p) => p.includes('link') || p.includes('alias'))).toBe(false)
    expect(revealed.some((p) => p.includes('link'))).toBe(false)
  })

  it('treats an empty path as nothing to open, not an error (F5)', () => {
    expect(results['folder:empty']).toBe('ALLOWED')
    expect(results['file:empty']).toContain('Refusing to open')
  })

  it('ignores forged yt-dlp progress records (F3)', () => {
    expect(results['forged:reported']).not.toContain('outside')
    expect(results['forged:open-forged']).toContain('outside the download folders')
    expect(opened).not.toContain(`${outside}/forged.txt`)
  })

  it('refuses prototype-chain method names (F4)', () => {
    for (const name of ['constructor', 'toString', 'valueOf', '__proto__', 'hasOwnProperty', 'notARealMethod']) {
      expect(results[`dispatch:${name}`]).toContain('Unknown main channel method')
    }
  })
})
