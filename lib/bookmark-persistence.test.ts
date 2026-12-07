import { afterEach, describe, expect, it } from 'bun:test'
import { observable, syncState, when } from '@legendapp/state'
import { syncObservable, type PersistOptions } from '@legendapp/state/sync'
import {
  Bookmark,
  bookmarks$,
  bookmarksPersistOptions,
  isStoredBookmarkList,
  loadStoredBookmarks,
} from '@/states/bookmarks'
import { loadStoredQueue, queue$, queuePersistOptions } from '@/states/queue'
import { bookmarksSyncer } from '@/lib/supabase/sync/bookmarks'
import { exportBookmarksCsv } from '@/lib/export'
import { getNextQueueUrl } from '@/lib/queue'
import { isAllowedBookmarkUrl } from '@/lib/bookmark-url'

/**
 * What storage hands back, and what Legend does with it.
 *
 * The transform is the production one (`loadStoredBookmarks`, `loadStoredQueue`);
 * only the storage behind it is a double. MMKV and IndexedDB are driven through
 * the same contract Legend calls: `getTable`/`set` for MMKV, and the async
 * `initialize`/`loadTable` first for IndexedDB. Neither backend is available in
 * this runtime, so nothing here proves how they behave on a device.
 */

const page = (suffix: string) => `https://m.youtube.com/watch?v=persist0${suffix}`
const VALID_URL = page('001')
const OTHER_URL = page('002')

const validEntry = (url = VALID_URL, overrides: Record<string, unknown> = {}) => ({
  id: `id-${url.slice(-4)}`,
  url,
  title: `title ${url.slice(-3)}`,
  thumbnail: 'https://i.ytimg.com/vi/x/hq.jpg',
  created_at: new Date('2020-01-02T03:04:05.000Z'),
  updated_at: new Date('2021-02-03T04:05:06.000Z'),
  json: { folder: 'folder-1', id: 'channel-1', thumbnail: 'thumb' },
  ...overrides,
})

const bookmarksOf = (value: unknown) => (value as { bookmarks: Bookmark[] }).bookmarks

const urlsOf = (value: unknown) => {
  const bookmarks = (value as { bookmarks?: { url?: unknown }[] } | undefined)?.bookmarks
  return Array.isArray(bookmarks) ? bookmarks.map((x) => x?.url) : []
}

type Change = { path: string[]; valueAtPath: unknown; pathTypes?: string[] }

/** The persist-plugin contract Legend calls, filled in the way MMKV's is. */
class MemoryPersistPlugin {
  tables: Record<string, unknown>
  writes = 0
  constructor(tables: Record<string, unknown> = {}) {
    this.tables = { ...tables }
  }
  getTable(table: string, init?: unknown) {
    return table in this.tables ? this.tables[table] : init
  }
  getMetadata() {
    return {}
  }
  setMetadata() {}
  deleteMetadata() {}
  deleteTable(table: string) {
    delete this.tables[table]
  }
  set(table: string, changes: Change[]) {
    this.writes++
    let value = this.tables[table]
    for (const change of changes) {
      const path = [...change.path]
      let node = value as Record<string, unknown>
      for (const key of path.slice(0, -1)) {
        node[key] ??= {}
        node = node[key] as Record<string, unknown>
      }
      if (path.length) {
        node[path[path.length - 1]] = change.valueAtPath
      } else {
        value = change.valueAtPath
      }
    }
    this.tables[table] = value
  }
  save() {}
  setValue(table: string, value: unknown) {
    this.writes++
    this.tables[table] = value
  }
}

/**
 * A plugin with IndexedDB's timing: legend awaits `initialize` and `loadTable`
 * before it reads a table, so hydration happens after `syncObservable` returns.
 */
class DeferredPersistPlugin extends MemoryPersistPlugin {
  private release?: () => void
  released = false
  initialize() {
    return new Promise<void>((resolve) => {
      this.release = () => {
        this.released = true
        resolve()
      }
    })
  }
  async loadTable() {
    await when(() => this.released)
  }
  start() {
    this.release?.()
  }
}

/**
 * Legend keeps one plugin instance per plugin class, so every test builds a
 * class of its own -- otherwise a second test would reuse the first one's table.
 */
const makePlugin = (tables: Record<string, unknown>, deferred = false) => {
  const holder: { instance?: MemoryPersistPlugin & DeferredPersistPlugin } = {}
  class TestPlugin extends (deferred ? DeferredPersistPlugin : MemoryPersistPlugin) {
    constructor() {
      super(tables)
      holder.instance = this as unknown as MemoryPersistPlugin & DeferredPersistPlugin
    }
  }
  // The double implements the contract Legend calls; the cast is only for the
  // nominal plugin type, which asks for the real plugins' exact signatures.
  const Plugin = TestPlugin as unknown as NonNullable<PersistOptions['plugin']>
  return { Plugin, instance: () => holder.instance! }
}

const originalBookmarks = bookmarks$.bookmarks.get()
const originalUpdatedAt = bookmarks$.updatedAt.get()
const originalQueue = queue$.bookmarks.get()
const originalLastPlayedUrl = queue$.lastPlayedUrl.get()
const originalLastPlayedEnded = queue$.lastPlayedEnded.get()

afterEach(() => {
  bookmarks$.bookmarks.set(originalBookmarks)
  bookmarks$.updatedAt.set(originalUpdatedAt)
  queue$.bookmarks.set(originalQueue)
  queue$.lastPlayedUrl.set(originalLastPlayedUrl)
  queue$.lastPlayedEnded.set(originalLastPlayedEnded)
})

describe('loadStoredBookmarks', () => {
  it('returns a library that needs nothing untouched, so a normal launch writes nothing', () => {
    const stored = { bookmarks: [validEntry()], updatedAt: new Date('2022-01-01T00:00:00.000Z') }
    expect(loadStoredBookmarks(stored)).toBe(stored)
    expect(isStoredBookmarkList(stored.bookmarks)).toBe(true)
  })

  it('leaves a library alone when its dates were stored as text', () => {
    // Both backends can hand dates back as text; the readers (`toDate`, `time`)
    // already accept that, so converting them would copy the whole library on
    // every launch for no gain.
    const stored = {
      bookmarks: [
        {
          ...validEntry(),
          created_at: '2020-01-02T03:04:05.000Z',
          updated_at: '2021-02-03T04:05:06.000Z',
        },
      ],
      updatedAt: new Date(),
    }
    expect(loadStoredBookmarks(stored)).toBe(stored)
  })

  it('trims a stored url that was written with spaces around it', () => {
    const padded = {
      bookmarks: [{ id: 'padded', url: `  ${VALID_URL}  `, title: 't', json: {} }],
      updatedAt: new Date(),
    }
    expect(urlsOf(loadStoredBookmarks(padded))).toEqual([VALID_URL])
  })

  it('drops every unsupported scheme and keeps the valid siblings', () => {
    const stored = {
      bookmarks: [
        validEntry(VALID_URL),
        { url: 'javascript:alert(1)', id: 'j' },
        { url: 'data:text/html,<script>alert(1)</script>', id: 'd' },
        { url: 'file:///etc/passwd', id: 'f' },
        { url: 'blob:https://m.youtube.com/123', id: 'b' },
        { url: 'intent://watch#Intent;scheme=https;end', id: 'i' },
        { url: 'vbscript:msgbox(1)', id: 'v' },
        { url: '//evil.example/watch?v=x', id: 'p' },
        { url: 'https://evil.example/watch?v=x', id: 'e' },
        { url: 42, id: 'n' },
        { url: '', id: 'z' },
        null,
        'javascript:alert(1)',
        validEntry(OTHER_URL),
      ],
      updatedAt: new Date(),
    }

    expect(urlsOf(loadStoredBookmarks(stored))).toEqual([VALID_URL, OTHER_URL])
  })

  it('keeps folders, thumbnails, channel metadata and sync tombstones', () => {
    const tombstone = validEntry(OTHER_URL, { json: { deleted: true, folder: 'f9', id: 'channel-9' } })
    const bookmarks = bookmarksOf(loadStoredBookmarks({ bookmarks: [validEntry(), tombstone], updatedAt: new Date() }))

    expect(bookmarks.map((x) => x.id)).toEqual(['id-0001', 'id-0002'])
    expect(bookmarks[0].json).toEqual({ folder: 'folder-1', id: 'channel-1', thumbnail: 'thumb' })
    expect(bookmarks[0].thumbnail).toBe('https://i.ytimg.com/vi/x/hq.jpg')
    expect(bookmarks[0].created_at.toISOString()).toBe('2020-01-02T03:04:05.000Z')
    expect(bookmarks[1].json).toEqual({ deleted: true, folder: 'f9', id: 'channel-9' })
  })

  it('repairs a missing or malformed json instead of letting a render meet it', () => {
    const loaded = loadStoredBookmarks({
      bookmarks: [
        validEntry(VALID_URL, { json: undefined }),
        validEntry(OTHER_URL, { json: null }),
        validEntry(page('003'), { json: 'nope' }),
        validEntry(page('004'), { json: ['a'] }),
      ],
      updatedAt: new Date(),
    })
    const bookmarks = bookmarksOf(loaded)

    expect(bookmarks).toHaveLength(4)
    for (const bookmark of bookmarks) {
      expect(bookmark.json).toEqual({})
    }
  })

  it('replaces invalid dates, including an invalid Date instance', () => {
    const loaded = loadStoredBookmarks({
      bookmarks: [
        validEntry(VALID_URL, { created_at: new Date('nonsense'), updated_at: 'nonsense' }),
        validEntry(OTHER_URL, { created_at: 42, updated_at: '2020-05-06T07:08:09.000Z' }),
      ],
      updatedAt: 'nonsense',
    })
    const result = loaded as { bookmarks: Bookmark[]; updatedAt: Date }

    for (const bookmark of result.bookmarks) {
      expect(bookmark.created_at).toBeInstanceOf(Date)
      expect(Number.isNaN(bookmark.created_at.getTime())).toBe(false)
      expect(Number.isNaN(bookmark.updated_at.getTime())).toBe(false)
      expect(bookmark.created_at.toISOString()).toMatch(/^\d{4}-/)
    }
    expect(result.updatedAt).toBeInstanceOf(Date)
    expect(Number.isNaN(result.updatedAt.getTime())).toBe(false)
  })

  it('does not carry circular metadata into storage', () => {
    const circular: Record<string, unknown> = { folder: 'f1' }
    circular.self = circular
    const extra: Record<string, unknown> = {}
    extra.self = extra

    const loaded = loadStoredBookmarks({
      bookmarks: [
        validEntry(VALID_URL, { json: circular, circularExtra: extra }),
        validEntry(OTHER_URL, { json: { folder: 'f2' } }),
        validEntry(page('003'), { json: { big: BigInt(1) } }),
      ],
      updatedAt: new Date(),
    })

    expect(() => JSON.stringify(loaded)).not.toThrow()
    expect(urlsOf(loaded)).toEqual([VALID_URL, OTHER_URL, page('003')])
    const bookmarks = bookmarksOf(loaded) as unknown as Record<string, unknown>[]
    expect(bookmarks[0].json).toEqual({})
    expect('circularExtra' in bookmarks[0]).toBe(false)
    expect(bookmarks[1].json).toEqual({ folder: 'f2' })
  })

  it('ignores an own __proto__ key instead of adopting it', () => {
    const stored = {
      bookmarks: [JSON.parse(`{"id":"p","url":"${VALID_URL}","json":{},"__proto__":{"polluted":true}}`)],
      updatedAt: new Date(),
    }
    const loaded = bookmarksOf(loadStoredBookmarks(stored)) as unknown as Record<string, unknown>[]

    expect(Object.getPrototypeOf(loaded[0])).toBe(Object.prototype)
    expect(Object.hasOwn(loaded[0], '__proto__')).toBe(false)
    expect((loaded[0] as { polluted?: boolean }).polluted).toBeUndefined()
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()
  })

  it('neutralises a field that throws, and drops a record whose url cannot be read', () => {
    const throwing = (key: string) => {
      const record: Record<string, unknown> = { id: `boom-${key}`, url: VALID_URL, json: {} }
      Object.defineProperty(record, key, {
        enumerable: true,
        get() {
          throw new Error(`${key} getter`)
        },
      })
      return record
    }
    const hostileProxy = new Proxy(
      { url: OTHER_URL },
      {
        ownKeys() {
          throw new Error('ownKeys')
        },
        get() {
          throw new Error('get')
        },
      },
    )

    const stored = {
      bookmarks: [
        throwing('url'),
        throwing('json'),
        throwing('title'),
        throwing('created_at'),
        throwing('extra'),
        hostileProxy,
        validEntry(page('009')),
      ],
      updatedAt: new Date(),
    }

    let loaded: unknown
    expect(() => {
      loaded = loadStoredBookmarks(stored)
    }).not.toThrow()

    // The record whose url threw is refused, and so is the proxy that throws
    // when it is read at all. The other four keep a readable url, so they are
    // kept with the field that threw replaced rather than the entry dropped.
    const bookmarks = bookmarksOf(loaded) as unknown as Record<string, unknown>[]
    expect(bookmarks.map((x) => x.url)).toEqual([VALID_URL, VALID_URL, VALID_URL, VALID_URL, page('009')])
    for (const bookmark of bookmarks.slice(0, 4)) {
      expect(bookmark.title).toBe('')
      expect(bookmark.json).toEqual({})
      expect((bookmark.created_at as Date).getTime()).not.toBeNaN()
    }
    expect(() => JSON.stringify(loaded)).not.toThrow()
  })

  it('gives an entry stored without an id the same id on every launch', () => {
    const stored = {
      bookmarks: [
        { url: VALID_URL, title: 'a', json: {} },
        { url: VALID_URL, title: 'b', json: {} },
        { url: OTHER_URL, title: 'c', json: {} },
      ],
      updatedAt: new Date(),
    }
    const first = bookmarksOf(loadStoredBookmarks(stored))
    const second = bookmarksOf(loadStoredBookmarks(stored))

    expect(first.map((x) => x.id)).toEqual(second.map((x) => x.id))
    expect(new Set(first.map((x) => x.id)).size).toBe(3)
    expect(first.every((x) => x.id.startsWith('legacy-'))).toBe(true)
  })

  it('survives a stored value that is not a library', () => {
    for (const stored of [null, undefined, 'text', 42, [], { bookmarks: 'nope' }, { bookmarks: null }]) {
      expect(bookmarksOf(loadStoredBookmarks(stored))).toEqual([])
    }

    // A legacy array of entries is salvaged rather than thrown away.
    expect(urlsOf(loadStoredBookmarks([{ url: VALID_URL }, { url: 'javascript:alert(1)' }]))).toEqual([VALID_URL])

    // A hole in a sparse array is not an entry, and `every` would skip it.
    const sparse = new Array(2)
    sparse[1] = validEntry(OTHER_URL)
    expect(isStoredBookmarkList(sparse)).toBe(false)
    expect(urlsOf(loadStoredBookmarks({ bookmarks: sparse, updatedAt: new Date() }))).toEqual([OTHER_URL])
  })
})

describe('bookmarks hydration through the real persistence machinery', () => {
  it('merges only sanitised entries, before anything can read them', () => {
    const stored = {
      bookmarks: [{ url: 'javascript:alert(1)', id: 'junk' }, validEntry(VALID_URL)],
      updatedAt: new Date(),
    }
    const { Plugin } = makePlugin({ bookmarks: stored })
    const store$ = observable({ bookmarks: [] as { url: string }[], updatedAt: new Date(0) })
    const seen: string[][] = []
    store$.bookmarks.onChange(({ value }) => seen.push(value.map((x: { url?: string }) => String(x?.url))))

    syncObservable(store$, { persist: bookmarksPersistOptions(Plugin, false) })

    expect(syncState(store$).isPersistLoaded.get()).toBe(true)
    expect(store$.bookmarks.get().map((x) => x.url)).toEqual([VALID_URL])
    for (const observed of seen) {
      expect(observed).not.toContain('javascript:alert(1)')
    }
  })

  it('hydrates nothing until an asynchronous backend has finished, then only sanitised entries', async () => {
    const stored = {
      bookmarks: [{ url: 'data:text/html,<script>alert(1)</script>', id: 'junk' }, validEntry(OTHER_URL)],
      updatedAt: new Date(),
    }
    const { Plugin, instance } = makePlugin({ store: stored }, true)
    const store$ = observable({ bookmarks: [] as { url: string }[], updatedAt: new Date(0) })
    const seen: string[][] = []
    store$.bookmarks.onChange(({ value }) => seen.push(value.map((x: { url?: string }) => String(x?.url))))

    // The web configuration: table `store`, item `bookmarks`, IndexedDB timing.
    syncObservable(store$, { persist: bookmarksPersistOptions(Plugin, true) })
    expect(bookmarksPersistOptions(Plugin, true).name).toBe('store')

    // Nothing is readable until the database has opened.
    expect(syncState(store$).isPersistLoaded.get()).toBe(false)
    expect(store$.bookmarks.get()).toEqual([])

    instance().start()
    await when(() => syncState(store$).isPersistLoaded.get())

    expect(store$.bookmarks.get().map((x) => x.url)).toEqual([OTHER_URL])
    expect(seen.every((observed) => !observed.includes('data:text/html,<script>alert(1)</script>'))).toBe(true)
  })

  it('ships both backend configurations with the same transform', () => {
    const native = bookmarksPersistOptions(undefined, false)
    const web = bookmarksPersistOptions(undefined, true)

    expect(native.name).toBe('bookmarks')
    expect(native.indexedDB).toBeUndefined()
    expect(web.name).toBe('store')
    expect(web.indexedDB).toEqual({ itemID: 'bookmarks' })
    expect(native.transform?.load).toBe(loadStoredBookmarks)
    expect(web.transform?.load).toBe(loadStoredBookmarks)
    expect(web.transform?.save).toBeUndefined()
  })
})

describe('what reads the library after hydration', () => {
  const storedWithJunk = () => ({
    bookmarks: [
      { url: 'javascript:alert(1)', id: 'junk', title: 'junk', json: {} },
      { url: VALID_URL, id: 'no-json', title: 'no json' },
      validEntry(OTHER_URL),
    ],
    updatedAt: new Date('2020-01-01T00:00:00.000Z'),
  })

  it('never hands a rejected record to sync', () => {
    const raw = storedWithJunk().bookmarks
    bookmarks$.bookmarks.set(raw as never)
    expect(bookmarksSyncer.getRows().map((row) => row.url)).toEqual(['javascript:alert(1)', VALID_URL, OTHER_URL])

    const loaded = loadStoredBookmarks(storedWithJunk()) as { bookmarks: Bookmark[]; updatedAt: Date }
    bookmarks$.bookmarks.set(loaded.bookmarks)
    bookmarks$.updatedAt.set(loaded.updatedAt)

    const rows = bookmarksSyncer.getRows()
    expect(rows.map((row) => row.url)).toEqual([VALID_URL, OTHER_URL])
    for (const row of rows) {
      expect(isAllowedBookmarkUrl(row.url)).toBe(true)
      expect(() => JSON.stringify(bookmarksSyncer.toRemote('user-1', row))).not.toThrow()
    }
  })

  it('exports the hydrated library without throwing', () => {
    expect(() => exportBookmarksCsv()).not.toThrow()

    bookmarks$.bookmarks.set(bookmarksOf(loadStoredBookmarks(storedWithJunk())))

    const rows = exportBookmarksCsv().split('\r\n')
    expect(rows).toHaveLength(3)
    expect(exportBookmarksCsv()).not.toContain('javascript:')
    expect(exportBookmarksCsv()).toContain(VALID_URL)
  })
})

describe('queue hydration', () => {
  const storedQueue = () => ({
    bookmarks: [
      { url: 'vbscript:msgbox(1)', id: 'junk' },
      { url: OTHER_URL, id: 'queued', title: 'queued', json: {} },
    ],
    lastPlayedUrl: 'javascript:alert(1)',
    lastPlayedEnded: 'yes',
  })

  it('drops rejected entries and repairs the resume markers', () => {
    const loaded = loadStoredQueue(storedQueue()) as {
      bookmarks: { url: string }[]
      lastPlayedUrl: string
      lastPlayedEnded: boolean
    }

    expect(loaded.bookmarks.map((x) => x.url)).toEqual([OTHER_URL])
    expect(loaded.lastPlayedUrl).toBe('')
    expect(loaded.lastPlayedEnded).toBe(false)
  })

  it('returns a valid queue untouched', () => {
    const stored = {
      bookmarks: [validEntry(OTHER_URL)],
      lastPlayedUrl: OTHER_URL,
      lastPlayedEnded: true,
    }
    expect(loadStoredQueue(stored)).toBe(stored)
  })

  it('hydrates the queue through the persistence machinery, and navigation only sees safe urls', async () => {
    const { Plugin } = makePlugin({ queue: storedQueue() })
    const store$ = observable({
      bookmarks: [] as { url: string }[],
      lastPlayedUrl: '',
      lastPlayedEnded: false,
    })
    syncObservable(store$, { persist: queuePersistOptions(Plugin) })
    expect(syncState(store$).isPersistLoaded.get()).toBe(true)
    expect(store$.bookmarks.get().map((x) => x.url)).toEqual([OTHER_URL])

    // The same output in the app's own queue: nothing unsafe is queued or played.
    const loaded = loadStoredQueue(storedQueue()) as {
      bookmarks: Bookmark[]
      lastPlayedUrl: string
      lastPlayedEnded: boolean
    }
    queue$.bookmarks.set(loaded.bookmarks)
    queue$.lastPlayedUrl.set(loaded.lastPlayedUrl)
    queue$.lastPlayedEnded.set(loaded.lastPlayedEnded)

    for (const url of queue$.urls()) {
      expect(isAllowedBookmarkUrl(url)).toBe(true)
    }
    expect(getNextQueueUrl(VALID_URL)).toBe(OTHER_URL)
  })

  it('ships the queue configuration with the transform', () => {
    const options = queuePersistOptions(undefined)
    expect(options.name).toBe('queue')
    expect(options.transform?.load).toBe(loadStoredQueue)
    expect(options.transform?.save).toBeUndefined()
  })
})
