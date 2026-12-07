import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { Bookmark, bookmarks$, sanitizeBookmark, sanitizeBookmarks } from '@/states/bookmarks'
import { exportBookmarksCsv } from './export'
import { bookmarksSyncer } from './supabase/sync/bookmarks'

// The sync boundary is the one place a row written by another device -- an older
// client, a broken client, or a hostile one -- reaches the local library.
const row = (value: unknown, extra: Partial<Bookmark> = {}) =>
  ({
    id: 'f8sync00001',
    url: value,
    title: 'A video',
    json: {},
    created_at: new Date('2024-01-02T03:04:05.000Z'),
    updated_at: new Date('2024-01-02T03:04:05.000Z'),
    ...extra,
  }) as unknown as Bookmark

const original = { bookmarks: bookmarks$.bookmarks.get(), updatedAt: bookmarks$.updatedAt.get() }

describe('account sync ingestion', () => {
  beforeEach(() => {
    bookmarks$.bookmarks.set([])
    bookmarks$.updatedAt.set(new Date(1970))
  })
  afterEach(() => {
    bookmarks$.bookmarks.set(original.bookmarks)
    bookmarks$.updatedAt.set(original.updatedAt)
  })

  it('keeps a row that is a page this app can open', () => {
    const valid = row('https://m.youtube.com/watch?v=f8sync00001')
    bookmarksSyncer.setRows([valid])
    const stored = bookmarks$.bookmarks.get()
    expect(stored).toHaveLength(1)
    expect(stored[0].url).toBe(valid.url)
    expect(stored[0].id).toBe('f8sync00001')
    expect(stored[0].title).toBe('A video')
    expect(stored[0].created_at).toBeInstanceOf(Date)
  })

  it('keeps a tombstone, so a deletion still reaches the other devices', () => {
    bookmarksSyncer.setRows([row('https://m.youtube.com/watch?v=f8sync00001', { json: { deleted: true } })])
    const stored = bookmarks$.bookmarks.get()
    expect(stored).toHaveLength(1)
    expect(stored[0].json.deleted).toBe(true)
  })

  it('drops rows that are not pages this app can open', () => {
    bookmarksSyncer.setRows([
      row('javascript:alert(1)', { id: 'f8sync00002' }),
      row('data:text/html,<script>alert(1)</script>', { id: 'f8sync00003' }),
      row('file:///etc/passwd', { id: 'f8sync00004' }),
      row('//evil.example/watch?v=abc', { id: 'f8sync00005' }),
      row('https://evil.example/watch?v=abc', { id: 'f8sync00006' }),
      row('https://m.youtube.com/watch?v=f8sync00001'),
    ])
    const stored = bookmarks$.bookmarks.get()
    expect(stored.map((x) => x.url)).toEqual(['https://m.youtube.com/watch?v=f8sync00001'])
  })

  it('drops malformed rows without throwing', () => {
    bookmarksSyncer.setRows([
      null,
      'x',
      42,
      [],
      { id: 'f8sync00007' },
      { url: 42 },
      row('https://m.youtube.com/watch?v=f8sync00001'),
    ] as never)
    expect(bookmarks$.bookmarks.get().map((x) => x.url)).toEqual(['https://m.youtube.com/watch?v=f8sync00001'])
  })

  it('repairs a row whose json is not a plain object', () => {
    for (const json of ['nope', 42, null, [], undefined]) {
      bookmarksSyncer.setRows([row('https://m.youtube.com/watch?v=f8sync00001', { json: json as never })])
      const [stored] = bookmarks$.bookmarks.get()
      expect(stored.json).toEqual({})
    }
  })

  it('leaves nothing unsafe for an export to write out', () => {
    bookmarksSyncer.setRows([
      row('javascript:alert(1)', { id: 'f8sync00002' }),
      row('https://m.youtube.com/watch?v=f8sync00001'),
    ])
    const csv = exportBookmarksCsv()
    expect(csv).toContain('f8sync00001')
    expect(csv).not.toContain('javascript')
  })
})

describe('sanitizers', () => {
  it('refuses anything that is not a bookmark', () => {
    for (const value of [undefined, null, 'x', 42, true, [], {}, { url: 42 }, { url: 'javascript:alert(1)' }]) {
      expect(sanitizeBookmark(value)).toBeUndefined()
    }
  })

  it('keeps a legacy record, including a date storage restored as text', () => {
    const entry = sanitizeBookmark({
      url: 'https://www.youtube.com/watch?v=f8sync00001',
      title: 42,
      json: [],
      created_at: '2023-05-06T07:08:09.000Z',
    })
    expect(entry?.url).toBe('https://www.youtube.com/watch?v=f8sync00001')
    expect(entry?.title).toBe('')
    expect(entry?.json).toEqual({})
    expect(entry?.created_at.toISOString()).toBe('2023-05-06T07:08:09.000Z')
    expect(typeof entry?.id).toBe('string')
  })

  it('drops everything from a batch that is not a bookmark', () => {
    expect(sanitizeBookmarks(undefined)).toEqual([])
    expect(sanitizeBookmarks({ url: 'x' })).toEqual([])
    expect(sanitizeBookmarks('x')).toEqual([])
    expect(
      sanitizeBookmarks([
        { url: 'javascript:alert(1)' },
        null,
        { url: 'https://m.youtube.com/watch?v=f8sync00001' },
      ]).map((x) => x.url),
    ).toEqual(['https://m.youtube.com/watch?v=f8sync00001'])
  })
})
