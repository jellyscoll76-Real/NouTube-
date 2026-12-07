import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { bookmarks$, getBookmarkUrls, newBookmark, newPageBookmark } from '@/states/bookmarks'
import { getBookmarkKey } from '@/lib/url'

// Ids no other test file uses: these stores are module singletons shared by
// every test file bun runs in this process, so a fixture here must not collide
// with a fixture elsewhere (see `lib/export.test.ts`).
const watch = 'https://www.youtube.com/watch?v=f8store0001'
const normalizedWatch = 'https://m.youtube.com/watch?v=f8store0001'
const another = 'https://m.youtube.com/watch?v=f8store0002'
// What a page, an account sync or an imported file could deliver.
const unsafe = [
  'javascript:alert(1)',
  'data:text/html,<script>alert(1)</script>',
  'file:///etc/passwd',
  'blob:https://www.youtube.com/1234',
  'intent://scan/#Intent;scheme=zxing;end',
  'vbscript:msgbox(1)',
  '//evil.example/watch?v=abc',
  'not a url',
  '',
]
// Entries that are not bookmarks at all.
const malformed = [undefined, null, 'x', 42, true, [], ['x'], {}, { url: 42 }, { url: null }, { url: unsafe[0] }]

const original = bookmarks$.bookmarks.get()
// `addBookmark` and friends stamp `updatedAt`, which the app's sync reads, so it
// is restored with the entries.
const originalUpdatedAt = bookmarks$.updatedAt.get()

describe('bookmark acceptance', () => {
  beforeEach(() => bookmarks$.bookmarks.set([]))
  // Whatever a test did -- including throwing -- the store is left as it was,
  // so no later test file inherits an entry of ours.
  afterEach(() => {
    bookmarks$.bookmarks.set(original)
    bookmarks$.updatedAt.set(originalUpdatedAt)
  })

  it('newBookmark leaves the url empty when the page cannot be opened', () => {
    for (const url of unsafe) {
      expect(newBookmark({ url }).url).toBe('')
    }
  })

  it('newBookmark normalises an allowed url and keeps the payload', () => {
    const bookmark = newBookmark({ url: watch, title: 'A video', json: { thumbnail: 'x', id: 'UC123' } })
    expect(bookmark.url).toBe(normalizedWatch)
    expect(bookmark.title).toBe('A video')
    expect(bookmark.json).toEqual({ thumbnail: 'x', id: 'UC123' })
    expect(typeof bookmark.id).toBe('string')
  })

  it('newBookmark rejects an unexpected payload shape', () => {
    const bookmark = newBookmark({
      url: 42 as unknown as string,
      title: { nope: true } as unknown as string,
      thumbnail: ['x'] as unknown as string,
      json: 'nope' as unknown as never,
      id: 7 as unknown as string,
    })
    expect(bookmark.url).toBe('')
    expect(bookmark.title).toBe('')
    expect(bookmark.thumbnail).toBeUndefined()
    expect(bookmark.json).toEqual({})
    expect(typeof bookmark.id).toBe('string')
    expect(bookmark.id).not.toBe('7')
  })

  it('newPageBookmark takes only the url and title from a page message', () => {
    const entry = newPageBookmark({
      url: watch,
      title: 'A video',
      id: 'collides-with-someone',
      thumbnail: 'https://evil.example/x.jpg',
      json: { deleted: true, folder: 'somewhere', id: 'UC123' },
    } as never)
    expect(entry.url).toBe(normalizedWatch)
    expect(entry.title).toBe('A video')
    expect(entry.json).toEqual({})
    expect(entry.thumbnail).toBeUndefined()
    expect(entry.id).not.toBe('collides-with-someone')
  })

  it('addBookmark refuses an unsafe entry and does not persist it', () => {
    for (const url of unsafe) {
      expect(bookmarks$.addBookmark(newBookmark({ url }))).toBe(false)
    }
    expect(bookmarks$.bookmarks.get()).toHaveLength(0)
  })

  it('addBookmark refuses a raw entry that skipped newBookmark', () => {
    expect(bookmarks$.addBookmark({ url: 'javascript:alert(1)' } as never)).toBe(false)
    expect(bookmarks$.bookmarks.get()).toHaveLength(0)
  })

  it('addBookmark refuses malformed entries without throwing', () => {
    for (const entry of malformed) {
      expect(bookmarks$.addBookmark(entry as never)).toBe(false)
    }
    expect(bookmarks$.bookmarks.get()).toHaveLength(0)
  })

  it('addBookmark repairs an entry whose json is not a plain object', () => {
    for (const json of ['nope', 42, null, [], ['x'], undefined, true]) {
      expect(bookmarks$.addBookmark({ url: watch, json } as never)).toBe(true)
      const [stored] = bookmarks$.bookmarks.get()
      expect(stored.json).toEqual({})
      expect(typeof stored.id).toBe('string')
      expect(stored.url).toBe(normalizedWatch)
      bookmarks$.bookmarks.set([])
    }
  })

  it('keeps a date that storage restored as text', () => {
    expect(
      bookmarks$.saveBookmark({ ...newBookmark({ url: watch }), created_at: '2024-01-02T03:04:05.000Z' } as never),
    ).toBe(true)
    const [stored] = bookmarks$.bookmarks.get()
    expect(stored.created_at).toBeInstanceOf(Date)
    expect(stored.created_at.toISOString()).toBe('2024-01-02T03:04:05.000Z')
  })

  it('addBookmark stores a second page of its own', () => {
    expect(bookmarks$.addBookmark(newBookmark({ url: another }))).toBe(true)
    expect(bookmarks$.bookmarks.get()).toHaveLength(1)
    bookmarks$.bookmarks.set([])
  })

  it('addBookmark stores an allowed entry, normalised', () => {
    expect(bookmarks$.addBookmark(newBookmark({ url: watch, title: 'A video' }))).toBe(true)
    const stored = bookmarks$.bookmarks.get()
    expect(stored).toHaveLength(1)
    expect(stored[0].url).toBe(normalizedWatch)
    expect(stored[0].title).toBe('A video')
  })

  it('toggleBookmark and saveBookmark refuse unsafe and malformed entries', () => {
    expect(bookmarks$.toggleBookmark(newBookmark({ url: 'javascript:alert(1)' }))).toBe(false)
    expect(bookmarks$.saveBookmark({ ...newBookmark({ url: watch }), url: 'file:///etc/passwd' })).toBe(false)
    expect(bookmarks$.toggleBookmark(null as never)).toBe(false)
    expect(bookmarks$.saveBookmark([] as never)).toBe(false)
    expect(bookmarks$.bookmarks.get()).toHaveLength(0)
    expect(bookmarks$.toggleBookmark(newBookmark({ url: watch }))).toBe(true)
    expect(bookmarks$.bookmarks.get()).toHaveLength(1)
  })

  it('importBookmarks drops entries this app cannot open', () => {
    const count = bookmarks$.importBookmarks([
      newBookmark({ url: watch }),
      newBookmark({ url: 'javascript:alert(1)' }),
      { url: 'data:text/html,x' } as never,
      { url: 42 } as never,
      newBookmark({ url: 'https://m.youtube.com/@channel' }),
    ])
    expect(count).toBe(2)
    expect(
      bookmarks$.bookmarks
        .get()
        .map((x) => x.url)
        .sort(),
    ).toEqual(['https://m.youtube.com/@channel', normalizedWatch])
  })

  it('importBookmarks survives an entry with no json', () => {
    expect(bookmarks$.importBookmarks([{ url: watch } as never])).toBe(1)
    expect(bookmarks$.bookmarks.get()[0].json).toEqual({})
  })

  it('reads a store holding records written before this boundary existed', () => {
    bookmarks$.bookmarks.set([
      { url: 'javascript:alert(1)' },
      null,
      'x',
      { url: watch },
      { url: 'data:text/html,x' },
    ] as never)
    // A junk record contributes no key at all -- not even a rewritten one.
    expect(getBookmarkUrls()).toEqual(new Set([getBookmarkKey(watch)]))
    expect(bookmarks$.importBookmarks([newBookmark({ url: 'https://m.youtube.com/@channel' })])).toBe(1)
    expect(bookmarks$.addBookmark(newBookmark({ url: 'https://m.youtube.com/@other' }))).toBe(true)
  })
})
