import { describe, expect, it } from 'bun:test'
import { classifyPageNavigation, isAllowedBrowseUrl, isExternalHttpUrl } from './page-navigation'

describe('isAllowedBrowseUrl', () => {
  it('accepts the pages a YouTube page links to', () => {
    for (const url of [
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://www.youtube.com/@channel',
      'https://www.youtube.com/playlist?list=PL123',
      'https://www.youtube.com/results?search_query=cats',
      'https://www.youtube.com/channel/UC123/videos',
      'https://music.youtube.com/watch?v=abc',
      'https://youtu.be/dQw4w9WgXcQ',
      'https://m.youtube.com/watch?v=abc',
    ]) {
      expect(isAllowedBrowseUrl(url)).toBe(true)
    }
  })

  it('refuses destinations the app does not support', () => {
    for (const url of [
      'https://evil.example/login',
      'https://www.youtube.com.evil.example/watch?v=abc',
      'https://www.youtube.com@evil.example/',
      'http://127.0.0.1:8080/',
      'javascript:alert(document.cookie)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'intent://scan/#Intent;scheme=zxing;end',
      'noutube://evil.example/path',
      '//evil.example/watch?v=abc',
      'not a url',
      '',
    ]) {
      expect(isAllowedBrowseUrl(url)).toBe(false)
    }
  })

  it('refuses values that are not a plain url string', () => {
    expect(isAllowedBrowseUrl(undefined)).toBe(false)
    expect(isAllowedBrowseUrl(null)).toBe(false)
    expect(isAllowedBrowseUrl({ href: 'https://www.youtube.com/watch?v=abc' })).toBe(false)
    expect(isAllowedBrowseUrl(['https://www.youtube.com/'])).toBe(false)
    expect(isAllowedBrowseUrl(`https://www.youtube.com/${'a'.repeat(2048)}`)).toBe(false)
  })
})

describe('isExternalHttpUrl', () => {
  it('accepts absolute http(s) destinations', () => {
    for (const url of [
      'https://evil.example/login',
      'http://example.com/',
      'https://en.wikipedia.org/wiki/Cat',
      'https://example.com/path?q=1#frag',
      'HTTPS://Example.COM/Path',
    ]) {
      expect(isExternalHttpUrl(url)).toBe(true)
    }
  })

  it('refuses other schemes, relative references and junk', () => {
    for (const url of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'intent://scan/#Intent;scheme=zxing;end',
      'noutube:evil.example',
      'ftp://example.com/file',
      'chrome://settings',
      '//evil.example/x',
      'example.com',
      'not a url',
      '',
    ]) {
      expect(isExternalHttpUrl(url)).toBe(false)
    }
    expect(isExternalHttpUrl(undefined)).toBe(false)
    expect(isExternalHttpUrl(null)).toBe(false)
    expect(isExternalHttpUrl({ href: 'https://example.com/' })).toBe(false)
    expect(isExternalHttpUrl(`https://example.com/${'a'.repeat(2048)}`)).toBe(false)
  })
})

describe('classifyPageNavigation', () => {
  it('keeps supported pages inside the app', () => {
    expect(classifyPageNavigation('https://www.youtube.com/@channel')).toEqual({
      kind: 'browse',
      url: 'https://www.youtube.com/@channel',
    })
    expect(classifyPageNavigation('https://music.youtube.com/watch?v=abc').kind).toBe('browse')
    expect(classifyPageNavigation('https://youtu.be/dQw4w9WgXcQ').kind).toBe('browse')
    // The app's own scheme is rewritten to https by the supported-url policy.
    expect(classifyPageNavigation('noutube://www.youtube.com/watch?v=abc').kind).toBe('browse')
  })

  it('sends other web destinations to the system browser', () => {
    expect(classifyPageNavigation('https://evil.example/login')).toEqual({
      kind: 'external',
      url: 'https://evil.example/login',
    })
    // A lookalike host is an ordinary site, not a YouTube page: still external.
    expect(classifyPageNavigation('https://www.youtube.com.evil.example/watch?v=abc').kind).toBe('external')
    expect(classifyPageNavigation('http://example.com/')).toEqual({
      kind: 'external',
      url: 'http://example.com/',
    })
    // The parsed form is what gets opened, so the host is lowercased and
    // whitespace in the path is encoded instead of passing through raw.
    expect(classifyPageNavigation('HTTPS://Example.COM/a b')).toEqual({
      kind: 'external',
      url: 'https://example.com/a%20b',
    })
  })

  it('drops dangerous schemes, malformed values and non-strings', () => {
    for (const url of [
      'javascript:alert(document.cookie)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'intent://scan/#Intent;scheme=zxing;end',
      'vbscript:msgbox(1)',
      '//evil.example/watch?v=abc',
      'not a url',
      '',
    ]) {
      expect(classifyPageNavigation(url)).toEqual({ kind: 'blocked' })
    }
    expect(classifyPageNavigation(undefined)).toEqual({ kind: 'blocked' })
    expect(classifyPageNavigation(null)).toEqual({ kind: 'blocked' })
    expect(classifyPageNavigation({ url: 'https://www.youtube.com/' })).toEqual({ kind: 'blocked' })
    expect(classifyPageNavigation(`https://example.com/${'a'.repeat(2048)}`)).toEqual({ kind: 'blocked' })
  })
})
