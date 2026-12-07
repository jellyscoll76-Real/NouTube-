import { batch, Observable, observable } from '@legendapp/state'
import { syncObservable, type PersistOptions } from '@legendapp/state/sync'
import { ObservablePersistMMKV } from '@legendapp/state/persist-plugins/mmkv'
import { genId, isWeb } from '@/lib/utils'
import { getIndexedDBPlugin } from './indexeddb'
import { getBookmarkKey, normalizeUrl } from '@/lib/url'
import { isAllowedBookmarkUrl } from '@/lib/bookmark-url'
import { showUndoToast } from './undo-toast'
import { t } from 'i18next'

export interface Bookmark {
  id: string
  url: string
  title: string
  thumbnail?: string
  created_at: Date
  updated_at: Date
  json: {
    id?: string
    thumbnail?: string
    deleted?: boolean
    folder?: string
  }
}

interface Store {
  bookmarks: Bookmark[]
  updatedAt: Date
  getBookmarkByUrl: (url: string) => Observable<Bookmark> | undefined
  toggleBookmark: (bookmark: Bookmark) => boolean
  addBookmark: (bookmark: Bookmark) => boolean
  saveBookmark: (bookmark: Bookmark) => boolean
  importBookmarks: (bookmarks: Bookmark[]) => number
  removeByFolder: (folderId: string) => void
  removeById: (bookmarkId: string) => boolean
  restoreByIds: (bookmarkIds: string[]) => void
  moveToFolder: (bookmarkId: string, folderId: string | undefined) => boolean
  setUpdatedTime: () => void
}

const getBookmarkIndex = (bookmark: Bookmark) =>
  bookmarks$.bookmarks.findIndex((x) => x?.id && x.id.get() == bookmark.id)

// By key, not by url: the page the user is on rarely spells its url the way the
// bookmark was saved. A library can hold several entries for one page -- urls
// that only the key tells apart, saved before it existed -- so this is a list.
const getBookmarksByKey = (url: string): Observable<Bookmark>[] => {
  const key = getBookmarkKey(url)
  if (!key) {
    return []
  }
  return bookmarks$.bookmarks.filter((x) => x?.url && getBookmarkKey(x.url.get() || '') == key)
}

// A channel reaches us under spellings no key can tie together, like a legacy
// /name url and its @handle, so its id is the other way to find it.
const getBookmarksByChannelId = (id: string | undefined): Observable<Bookmark>[] => {
  if (!id) {
    return []
  }
  return bookmarks$.bookmarks.filter((x) => x?.json && x.json.id.get() == id)
}

const setDeleted = (bookmark: Observable<Bookmark>, deleted: boolean) => {
  bookmark.assign({
    updated_at: new Date(),
    json: {
      ...bookmark.json.get(),
      deleted,
    },
  })
}

export const bookmarks$ = observable<Store>({
  bookmarks: [],
  updatedAt: new Date(1970),
  getBookmarkByUrl: (url): Observable<Bookmark> | undefined => {
    const matches = getBookmarksByKey(url)
    // The live entry is the one callers mean; a deleted one is only a fallback.
    return matches.find((x) => !x.json.deleted.get()) ?? matches[0]
  },
  toggleBookmark: (bookmark) => {
    const entry = sanitizeBookmark(bookmark)
    if (!entry) {
      return false
    }
    const matches = getBookmarksByKey(entry.url)
    const active = matches.filter((x) => !x.json.deleted.get())
    if (active.length) {
      // Every live entry for the page, or the star would come straight back on
      // the duplicate that unstarring left behind.
      batch(() => active.forEach((x) => setDeleted(x, true)))
    } else {
      // Restores a deleted entry, unless the channel is live under another url.
      bookmarks$.addBookmark(entry)
    }
    bookmarks$.setUpdatedTime()
    return true
  },
  addBookmark: (bookmark) => {
    // Acceptance boundary: a url that is not a page of this app never reaches
    // the store, so it is neither persisted nor synced; neither does an entry
    // whose shape would break the library (`json.deleted`, `json.folder`, ...).
    const entry = sanitizeBookmark(bookmark)
    if (!entry) {
      return false
    }
    entry.url = normalizeUrl(entry.url)
    const matches = [...getBookmarksByKey(entry.url), ...getBookmarksByChannelId(entry.json.id)]
    // A live entry under either match wins over restoring a deleted one.
    const existing = matches.find((x) => !x.json.deleted.get()) ?? matches[0]
    if (!existing) {
      bookmarks$.bookmarks.unshift(entry)
      bookmarks$.setUpdatedTime()
    } else if (existing.json.deleted.get()) {
      // Starring a page that was unstarred before brings its entry back.
      setDeleted(existing, false)
      bookmarks$.setUpdatedTime()
    }
    return true
  },
  saveBookmark: (bookmark) => {
    // Editing re-saves a whole entry, so the url and the shape are checked here too.
    const entry = sanitizeBookmark(bookmark)
    if (!entry) {
      return false
    }
    const index = getBookmarkIndex(entry)
    if (index != -1) {
      entry.updated_at = new Date()
      bookmarks$.bookmarks[index].set(entry)
    } else {
      bookmarks$.bookmarks.unshift(entry)
    }
    bookmarks$.setUpdatedTime()
    return true
  },
  importBookmarks: (bookmarks: Bookmark[]): number => {
    if (!bookmarks.length) {
      return 0
    }
    const bookmarkUrls = getBookmarkUrls()
    const channelIds = new Set(
      bookmarks$.bookmarks
        .get()
        .filter((x) => x?.json && !x.json.deleted && x.json.id)
        .map((x) => x.json.id),
    )
    const xs = sanitizeBookmarks(bookmarks)
      // An imported file or account is untrusted input: an entry whose url this
      // app cannot open, or whose shape is not a bookmark, is dropped rather
      // than stored. The url was checked above, before it is normalized here.
      .map((x) => {
        x.url = normalizeUrl(x.url)
        return x
      })
      .filter((x) => {
        const key = getBookmarkKey(x.url)
        const known = bookmarkUrls.has(key) || (!!x.json.id && channelIds.has(x.json.id))
        // The batch can repeat itself too, and a skipped entry is still an
        // alias for the channel it matched.
        bookmarkUrls.add(key)
        if (x.json.id) {
          channelIds.add(x.json.id)
        }
        return !known
      })
    bookmarks$.bookmarks.unshift(...xs)
    bookmarks$.setUpdatedTime()
    return xs.length
  },
  removeByFolder: (folderId: string) => {
    const bookmarks = bookmarks$.bookmarks.filter((x) => x?.json?.folder && x.json.folder.get() == folderId)
    const now = new Date()
    batch(() => {
      bookmarks.forEach((x) => {
        x.updated_at.set(now)
        x.json.deleted.set(true)
      })
      bookmarks$.setUpdatedTime()
    })
  },
  removeById: (bookmarkId) => {
    const bookmark = bookmarks$.bookmarks.find((x) => x?.id && x.id.get() === bookmarkId)
    if (!bookmark || bookmark.json?.deleted.get()) {
      return false
    }
    const json = bookmark.json.get()
    bookmark.updated_at.set(new Date())
    bookmark.json.set({ ...json, deleted: true })
    bookmarks$.setUpdatedTime()
    return true
  },
  restoreByIds: (bookmarkIds) => {
    const ids = new Set(bookmarkIds)
    const bookmarks = bookmarks$.bookmarks.filter((x) => x?.id && ids.has(x.id.get()))
    const now = new Date()
    batch(() => {
      bookmarks.forEach((x) => {
        const json = x.json.get()
        x.updated_at.set(now)
        x.json.set({ ...json, deleted: false })
      })
      bookmarks$.setUpdatedTime()
    })
  },
  moveToFolder: (bookmarkId, folderId) => {
    const bookmark = bookmarks$.bookmarks.find((x) => x?.id && x.id.get() === bookmarkId)
    if (!bookmark || bookmark.json?.deleted.get()) {
      return false
    }
    const json = bookmark.json.get()
    bookmark.updated_at.set(new Date())
    bookmark.json.set({ ...json, folder: folderId })
    bookmarks$.setUpdatedTime()
    return true
  },
  setUpdatedTime() {
    bookmarks$.updatedAt.set(new Date())
  },
})

export function removeBookmark(bookmark: Bookmark) {
  let existing = bookmarks$.bookmarks.find((item) => item.id.get() === bookmark.id)
  if (!existing) {
    let normalizedUrl: string
    try {
      normalizedUrl = normalizeUrl(bookmark.url)
    } catch {
      return
    }
    const key = getBookmarkKey(normalizedUrl)
    existing = bookmarks$.bookmarks.find((item) => getBookmarkKey(item.url.get()) === key && !item.json.deleted.get())
  }
  const bookmarkId = existing?.id.get()
  if (!bookmarkId || !bookmarks$.removeById(bookmarkId)) {
    return
  }
  showUndoToast(t('bookmarks.removed'), () => bookmarks$.restoreByIds([bookmarkId]))
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  try {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  } catch {
    // A revoked proxy throws even on `Array.isArray`.
    return false
  }
}

/** Reads one field, so a getter or a proxy trap cannot escape into the caller. */
export const readStoredField = (value: unknown, key: string): unknown => {
  if (!isPlainRecord(value)) {
    return undefined
  }
  try {
    return value[key]
  } catch {
    return undefined
  }
}

/** Whether a value survives the JSON round-trip the persister and the server do. */
const isSerializable = (value: unknown) => {
  try {
    JSON.stringify(value)
    return true
  } catch {
    // A cycle, a bigint, or a proxy that throws while being written.
    return false
  }
}

/** A date from storage or a server row, or the fallback when it cannot be read. */
const toDate = (value: unknown, fallback: Date) => {
  if (value instanceof Date) {
    // `new Date('nonsense')` is a Date too, and an invalid one throws from
    // `toISOString()` and poisons every comparison it reaches.
    return Number.isNaN(value.getTime()) ? fallback : value
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const date = new Date(value)
    if (!Number.isNaN(date.getTime())) {
      return date
    }
  }
  return fallback
}

const toText = (value: unknown) => (typeof value === 'string' ? value : '')

// Every consumer of an entry reads `json.deleted`, `json.folder` and the rest as
// a plain object, so anything else is replaced rather than stored. The copy goes
// through JSON so a cycle or a bigint in there cannot reach the persister, whose
// own `JSON.stringify` would throw and lose the save.
const toJson = (value: unknown) => {
  if (!isPlainRecord(value)) {
    return {}
  }
  try {
    return JSON.parse(JSON.stringify(value)) as Bookmark['json']
  } catch {
    return {}
  }
}

const toId = (value: unknown) => (typeof value === 'string' && value ? value : genId())

const MODEL_FIELDS = new Set(['id', 'url', 'title', 'thumbnail', 'json', 'created_at', 'updated_at'])
// A field named `__proto__` is never metadata: assigning it would set the
// prototype of the copy rather than store a value.
const isUnsafeKey = (key: string) => key === '__proto__'
const STORE_FIELDS = new Set(['bookmarks', 'updatedAt'])

/**
 * The shape half of the store's trust boundary.
 *
 * An entry reaching the library has to be an object carrying a url this app can
 * open and a plain `json` every consumer can read. Everything else -- a string,
 * an array, null, a missing url, a primitive or array `json`, a date stored as
 * text -- is read here, never at render time: what is refused is not stored, so
 * it cannot break a render, an export or a sync. The url is only checked, not
 * rewritten; the callers that normalize do so after this returns (see
 * `addBookmark` and `importBookmarks`).
 */
export function sanitizeBookmark(value: unknown): Bookmark | undefined {
  try {
    return readBookmark(value)
  } catch {
    // A getter or a proxy trap threw while the record was being read. Refuse
    // this entry instead of letting it abort the batch -- or a startup.
    return undefined
  }
}

function readBookmark(value: unknown): Bookmark | undefined {
  if (!isPlainRecord(value)) {
    return undefined
  }
  const url = readStoredField(value, 'url')
  if (typeof url !== 'string' || !isAllowedBookmarkUrl(url)) {
    return undefined
  }
  const now = new Date()
  const bookmark: Record<string, unknown> = {}
  // Fields the app does not model are kept, so metadata another build wrote is
  // not lost, but only when storage could write them back.
  for (const key of Object.keys(value)) {
    if (MODEL_FIELDS.has(key) || isUnsafeKey(key)) {
      continue
    }
    const extra = readStoredField(value, key)
    if (isSerializable(extra)) {
      bookmark[key] = extra
    }
  }
  bookmark.id = toId(readStoredField(value, 'id'))
  bookmark.url = url.trim()
  bookmark.title = toText(readStoredField(value, 'title'))
  const thumbnail = readStoredField(value, 'thumbnail')
  bookmark.thumbnail = typeof thumbnail === 'string' ? thumbnail : undefined
  bookmark.json = toJson(readStoredField(value, 'json'))
  bookmark.created_at = toDate(readStoredField(value, 'created_at'), now)
  bookmark.updated_at = toDate(readStoredField(value, 'updated_at'), now)
  return bookmark as unknown as Bookmark
}

/** `sanitizeBookmark` over a batch -- an import, an account, a stored library. */
export function sanitizeBookmarks(values: unknown): Bookmark[] {
  if (!Array.isArray(values)) {
    return []
  }
  return values.map(sanitizeBookmark).filter((x): x is Bookmark => Boolean(x))
}

/** A date this app can read back: a valid Date, or text or a number it can parse. */
const isStoredDate = (value: unknown) => {
  if (value instanceof Date) {
    return !Number.isNaN(value.getTime())
  }
  return (typeof value === 'string' || typeof value === 'number') && !Number.isNaN(new Date(value).getTime())
}

/**
 * Whether a stored entry needs no repair at all -- the same checks
 * `sanitizeBookmark` applies, asked as a question so an untouched library can
 * stay untouched.
 */
const isStoredBookmark = (value: unknown) => {
  if (!isPlainRecord(value)) {
    return false
  }
  const url = readStoredField(value, 'url')
  if (typeof url !== 'string' || url !== url.trim() || !isAllowedBookmarkUrl(url)) {
    return false
  }
  const id = readStoredField(value, 'id')
  if (typeof id !== 'string' || !id) {
    return false
  }
  if (typeof readStoredField(value, 'title') !== 'string') {
    return false
  }
  const thumbnail = readStoredField(value, 'thumbnail')
  if (thumbnail !== undefined && typeof thumbnail !== 'string') {
    return false
  }
  const json = readStoredField(value, 'json')
  if (!isPlainRecord(json) || !isSerializable(json)) {
    return false
  }
  if (!isStoredDate(readStoredField(value, 'created_at')) || !isStoredDate(readStoredField(value, 'updated_at'))) {
    return false
  }
  for (const key of Object.keys(value)) {
    if (MODEL_FIELDS.has(key)) {
      continue
    }
    if (isUnsafeKey(key) || !isSerializable(readStoredField(value, key))) {
      return false
    }
  }
  return true
}

/** Whether every stored entry is already one `sanitizeBookmark` would keep as it is. */
export const isStoredBookmarkList = (values: unknown) => {
  if (!Array.isArray(values)) {
    return false
  }
  for (let index = 0; index < values.length; index++) {
    // A hole in a sparse array is not an entry, however `every` reads it.
    if (!(index in values) || !isStoredBookmark(values[index])) {
      return false
    }
  }
  return true
}

/**
 * An id for a stored entry that arrived without one.
 *
 * `sanitizeBookmark` mints a random id, which is right for a new entry and
 * wrong for a stored one: the id would change on every launch, so sync would
 * treat the same entry as a new row each time and the account would collect
 * copies. This one is derived from the page, and only made unique within the
 * batch when two entries describe the same page.
 */
const storedBookmarkId = (url: string, used: Set<string>) => {
  const base = `legacy-${getBookmarkKey(url) || 'bookmark'}`
  let id = base
  for (let suffix = 2; used.has(id); suffix++) {
    id = `${base}-${suffix}`
  }
  return id
}

/** `sanitizeBookmark` over a stored list, keeping the ids a stored entry needs. */
export function sanitizeStoredBookmarks(values: unknown[]): Bookmark[] {
  const used = new Set<string>()
  const bookmarks: Bookmark[] = []
  for (const value of values) {
    const bookmark = sanitizeBookmark(value)
    if (!bookmark) {
      continue
    }
    const id = readStoredField(value, 'id')
    if (typeof id !== 'string' || !id) {
      bookmark.id = storedBookmarkId(bookmark.url, used)
    }
    used.add(bookmark.id)
    bookmarks.push(bookmark)
  }
  return bookmarks
}

/** The stored value's own fields, minus the two the store defines, when serialisable. */
const copySerializableExtras = (value: Record<string, unknown>) => {
  const copy: Record<string, unknown> = {}
  for (const key of Object.keys(value)) {
    if (STORE_FIELDS.has(key) || isUnsafeKey(key)) {
      continue
    }
    const extra = readStoredField(value, key)
    if (isSerializable(extra)) {
      copy[key] = extra
    }
  }
  return copy
}

/**
 * The stored library, checked before it becomes the library.
 *
 * Legend calls this with what storage hands back -- MMKV's parsed JSON or the
 * IndexedDB table -- and merges the result into `bookmarks$`, so this is the one
 * place where a record written by an older build, a hand-edited store or a
 * broken device is stopped. It runs before `isPersistLoaded` is set, and the
 * sync layer only starts once that is true, so neither a reader nor a push can
 * observe an entry that has not been through `sanitizeBookmark`.
 *
 * A library that is already valid is returned as it is -- same reference, no
 * copies -- so a normal launch changes nothing and writes nothing back.
 */
export function loadStoredBookmarks(stored: unknown): unknown {
  try {
    if (Array.isArray(stored)) {
      return { bookmarks: sanitizeStoredBookmarks(stored) }
    }
    if (!isPlainRecord(stored)) {
      // Not a library at all: a number, a string, a Date... nothing to keep.
      return { bookmarks: [] }
    }
    const list = readStoredField(stored, 'bookmarks')
    const updatedAt = readStoredField(stored, 'updatedAt')
    const listIsValid = isStoredBookmarkList(list)
    const dateIsValid = isStoredDate(updatedAt)
    if (listIsValid && dateIsValid) {
      return stored
    }
    return {
      ...copySerializableExtras(stored),
      bookmarks: listIsValid ? list : sanitizeStoredBookmarks(Array.isArray(list) ? list : []),
      updatedAt: dateIsValid ? updatedAt : toDate(updatedAt, new Date()),
    }
  } catch (error) {
    // Unreachable for JSON or structured-clone data. If it ever happens, keep
    // the bytes and say so rather than drop a library that may be fine.
    console.warn('[bookmarks] could not read the stored library', error)
    return stored
  }
}

/**
 * How the library is persisted, for either backend. The transform is the point:
 * a stored record is held to the same rules as one from sync, a page message or
 * an import, before anything can read it.
 */
export function bookmarksPersistOptions(plugin: PersistOptions['plugin'], web = isWeb): PersistOptions {
  return {
    plugin,
    name: web ? 'store' : 'bookmarks',
    ...(web ? { indexedDB: { itemID: 'bookmarks' } } : {}),
    transform: { load: loadStoredBookmarks },
  }
}

/**
 * The bookmark a page message asks for.
 *
 * A page message is remote content and only describes a page: its url and the
 * title shown. The entry's id, json (folder, channel, deleted), thumbnail and
 * dates stay the app's to fill in, so a page cannot file an entry somewhere,
 * hide it as deleted, or collide with another entry's id.
 */
export function newPageBookmark(data: { url: string; title?: unknown }): Bookmark {
  return newBookmark({ url: data.url, title: typeof data.title === 'string' ? data.title : '' })
}

/**
 * Builds a bookmark out of a payload -- a page message, a feed item, an import
 * row or the app's own page url. Only a url this app can open becomes the entry
 * url; anything else leaves it empty, so the store refuses the entry instead of
 * persisting a page it cannot show (and `normalizeUrl` never sees junk).
 */
export function newBookmark(bookmark?: Partial<Bookmark>): Bookmark {
  const input = bookmark ?? {}
  const url = typeof input.url === 'string' ? input.url : ''
  return {
    ...input,
    url: isAllowedBookmarkUrl(url) ? normalizeUrl(url) : '',
    title: toText(input.title),
    thumbnail: typeof input.thumbnail === 'string' ? input.thumbnail : undefined,
    id: toId(input.id),
    json: toJson(input.json),
    created_at: toDate(input.created_at, new Date()),
    updated_at: toDate(input.updated_at, new Date()),
  }
}

export function getBookmarkUrls(): Set<string> {
  return new Set(
    bookmarks$.bookmarks
      .get()
      .filter((x) => !x?.json?.deleted && isAllowedBookmarkUrl(x?.url))
      .map((x) => getBookmarkKey(x.url)),
  )
}

if (isWeb) {
  syncObservable(bookmarks$, { persist: bookmarksPersistOptions(getIndexedDBPlugin(), true) })
} else {
  syncObservable(bookmarks$, { persist: bookmarksPersistOptions(ObservablePersistMMKV, false) })
}
