import { describe, expect, it } from 'bun:test'
import { getBookmarkUrl, isAllowedBookmarkUrl, isBookmarkPayload } from './bookmark-url'

const watch = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'

describe('isAllowedBookmarkUrl', () => {
  it('accepts the pages this app can open', () => {
    for (const url of [
      watch,
      'https://m.youtube.com/@channel',
      'https://music.youtube.com/watch?v=abc',
      'https://youtu.be/dQw4w9WgXcQ',
      'http://www.youtube.com/watch?v=abc',
      ` ${watch} `,
      'https://www.youtube.com/playlist?list=PL123',
    ]) {
      expect(isAllowedBookmarkUrl(url)).toBe(true)
    }
  })

  it('refuses dangerous schemes', () => {
    for (const url of [
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      ' javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'blob:https://www.youtube.com/1234',
      'intent://scan/#Intent;scheme=zxing;end',
      'vbscript:msgbox(1)',
      'chrome://settings',
      'about:blank',
      'ftp://www.youtube.com/watch?v=abc',
      'mailto:someone@example.com',
      // The app's own scheme is not a url a webview can be pointed at.
      'noutube://www.youtube.com/watch?v=abc',
    ]) {
      expect(isAllowedBookmarkUrl(url)).toBe(false)
    }
  })

  it('refuses protocol-relative, malformed, empty and non-string values', () => {
    for (const url of [
      '//evil.example/watch?v=abc',
      'www.youtube.com/watch?v=abc',
      'not a url',
      'https://',
      '',
      '   ',
      '\n',
    ]) {
      expect(isAllowedBookmarkUrl(url)).toBe(false)
    }
    expect(isAllowedBookmarkUrl(undefined)).toBe(false)
    expect(isAllowedBookmarkUrl(null)).toBe(false)
    expect(isAllowedBookmarkUrl(42)).toBe(false)
    expect(isAllowedBookmarkUrl({ url: watch })).toBe(false)
    expect(isAllowedBookmarkUrl([watch])).toBe(false)
    expect(isAllowedBookmarkUrl(`https://www.youtube.com/${'a'.repeat(2048)}`)).toBe(false)
  })

  it('refuses hosts this app does not show', () => {
    for (const url of [
      'https://evil.example/watch?v=abc',
      'https://www.youtube.com.evil.example/watch?v=abc',
      'https://www.youtube.com@evil.example/',
      'http://127.0.0.1:8080/',
    ]) {
      expect(isAllowedBookmarkUrl(url)).toBe(false)
    }
  })
})

describe('getBookmarkUrl', () => {
  it('returns the url of a stored entry this app can open', () => {
    expect(getBookmarkUrl({ url: watch })).toBe(watch)
    expect(getBookmarkUrl({ url: ` ${watch} ` })).toBe(watch)
  })

  it('refuses a stored entry that would navigate somewhere else', () => {
    for (const entry of [
      { url: 'javascript:alert(1)' },
      { url: 'data:text/html,x' },
      { url: 'file:///etc/passwd' },
      { url: 'blob:https://www.youtube.com/1234' },
      { url: 'intent://scan/#Intent;end' },
      { url: 'vbscript:x' },
      { url: '//evil.example/' },
      { url: '' },
      { url: 42 },
      { url: { href: watch } },
      {},
    ]) {
      expect(getBookmarkUrl(entry)).toBeUndefined()
    }
    expect(getBookmarkUrl(null)).toBeUndefined()
    expect(getBookmarkUrl(undefined)).toBeUndefined()
  })
})

describe('isBookmarkPayload', () => {
  it('accepts a plain object carrying an allowed url', () => {
    expect(isBookmarkPayload({ url: watch })).toBe(true)
    expect(isBookmarkPayload({ url: watch, title: 'A video', json: { thumbnail: 'x' } })).toBe(true)
  })

  it('refuses unexpected shapes and unusable urls', () => {
    for (const payload of [
      null,
      undefined,
      watch,
      42,
      [watch],
      ['https://www.youtube.com/watch?v=abc'],
      {},
      { url: '' },
      { url: '   ' },
      { url: 42 },
      { url: null },
      { url: 'javascript:alert(1)' },
      { url: '//evil.example/' },
      { url: 'noutube://www.youtube.com/watch?v=abc' },
    ]) {
      expect(isBookmarkPayload(payload)).toBe(false)
    }
  })
})
