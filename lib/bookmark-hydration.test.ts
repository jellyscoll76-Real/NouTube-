import { afterAll, afterEach, beforeAll, describe, expect, it, mock } from 'bun:test'
import { bookmarks$ } from '@/states/bookmarks'
import { auth$ } from '@/states/auth'
import type { StoredState } from '../extension/lib/app/store'

// The extension loads its library out of `browser.storage.local`, which every
// version of the extension that ever ran wrote to. The store is replaced here so
// the hydration path can be driven with a stored state of our choosing.
let stored: StoredState
mock.module('../extension/lib/app/store', () => ({
  loadStoredState: async () => stored,
  saveStoredState: async () => {},
}))

type Hydrate = typeof import('../extension/lib/app/hydrate')
let hydrate: Hydrate

const original = { bookmarks: bookmarks$.bookmarks.get(), updatedAt: bookmarks$.updatedAt.get() }
// Hydration also assigns the session, which is a shared singleton like the rest.
// A copy, not the value itself: `get()` hands back the live object, so assigning
// it back would be a no-op.
const originalAuth = { ...auth$.get() }

const withItems = (items: unknown[]) =>
  ({
    ...hydrate.snapshotStoredState(),
    auth: { loaded: true, plan: 'free' },
    bookmarks: { items, updatedAt: '2024-01-02T03:04:05.000Z' },
  }) as unknown as StoredState

describe('extension hydration', () => {
  beforeAll(async () => {
    hydrate = await import('../extension/lib/app/hydrate')
  })
  afterEach(() => {
    bookmarks$.bookmarks.set(original.bookmarks)
    bookmarks$.updatedAt.set(original.updatedAt)
    auth$.assign(originalAuth)
  })
  afterAll(() => mock.restore())

  it('loads only the items that are pages this app can open', async () => {
    stored = withItems([
      { id: 'f8hyd000001', url: 'javascript:alert(1)', title: 'evil', json: {} },
      { id: 'f8hyd000002', url: 'data:text/html,x', json: {} },
      { id: 'f8hyd000003', url: 'file:///etc/passwd', json: {} },
      { id: 'f8hyd000004', url: 'https://m.youtube.com/watch?v=f8hyd000005', title: 'A video', json: {} },
      null,
      'x',
      { url: 42 },
      { id: 'f8hyd000006' },
    ])
    await hydrate.hydrateAppState()
    expect(bookmarks$.bookmarks.get().map((x) => x.url)).toEqual(['https://m.youtube.com/watch?v=f8hyd000005'])
  })

  it('keeps a valid record, its id and its date revival', async () => {
    stored = withItems([
      {
        id: 'f8hyd000004',
        url: 'https://m.youtube.com/watch?v=f8hyd000005',
        title: 'A video',
        json: { folder: 'f8' },
        created_at: '2021-02-03T04:05:06.000Z',
        updated_at: '2021-02-03T04:05:06.000Z',
      },
    ])
    await hydrate.hydrateAppState()
    const [entry] = bookmarks$.bookmarks.get()
    expect(entry.id).toBe('f8hyd000004')
    expect(entry.title).toBe('A video')
    expect(entry.json).toEqual({ folder: 'f8' })
    expect(entry.created_at).toBeInstanceOf(Date)
    expect(entry.created_at.toISOString()).toBe('2021-02-03T04:05:06.000Z')
  })

  it('survives a stored collection that is missing or the wrong shape', async () => {
    for (const bookmarks of [undefined, {}, { items: undefined }, { items: 'x' }, { items: 42 }]) {
      stored = { ...withItems([]), bookmarks } as unknown as StoredState
      await expect(hydrate.hydrateAppState()).resolves.toBeDefined()
      expect(bookmarks$.bookmarks.get()).toEqual([])
    }
  })
})
