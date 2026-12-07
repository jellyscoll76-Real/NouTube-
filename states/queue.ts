import { observable } from '@legendapp/state'
import { syncObservable, type PersistOptions } from '@legendapp/state/sync'
import { ObservablePersistMMKV } from '@legendapp/state/persist-plugins/mmkv'
import { isAllowedBookmarkUrl } from '@/lib/bookmark-url'
import { Bookmark, isStoredBookmarkList, readStoredField, sanitizeBookmark, sanitizeStoredBookmarks } from './bookmarks'

interface Store {
  bookmarks: Bookmark[]
  /** Url of the queue video that was played most recently. */
  lastPlayedUrl: string
  /** Whether that video played to the end, so the queue should resume after it. */
  lastPlayedEnded: boolean
  urls: () => Set<string>
  size: () => number
  toggleBookmark: (bookmark: Bookmark) => boolean
  addBookmark: (bookmark: Bookmark) => boolean
  moveUp: (index: number) => void
  moveDown: (index: number) => void
  markPlaying: (url: string) => void
  markEnded: (url: string) => void
}

export const queue$ = observable<Store>({
  bookmarks: [],
  lastPlayedUrl: '',
  lastPlayedEnded: false,
  urls: (): Set<string> => {
    // An entry persisted before its shape was checked still must not crash here.
    return new Set(
      queue$.bookmarks
        .get()
        .filter((x) => typeof x?.url === 'string')
        .map((x) => x.url),
    )
  },
  size: (): number => {
    return queue$.urls().size
  },
  toggleBookmark: (bookmark) => {
    const entry = sanitizeBookmark(bookmark)
    if (!entry) {
      return false
    }
    if (queue$.urls().has(entry.url)) {
      const filtered = queue$.bookmarks.get().filter((x) => x.url != entry.url)
      queue$.bookmarks.set(filtered)
    } else {
      queue$.bookmarks.unshift(entry)
    }
    return true
  },
  addBookmark: (bookmark) => {
    // Acceptance boundary: only a page this app can open -- in an entry the
    // queue can render -- is queued, so a rejected entry is never persisted
    // with the queue.
    const entry = sanitizeBookmark(bookmark)
    if (!entry) {
      return false
    }
    if (!queue$.urls().has(entry.url)) {
      queue$.bookmarks.push(entry)
      return true
    }
    return false
  },
  markPlaying: (url) => {
    if (!url) return
    queue$.lastPlayedUrl.set(url)
    queue$.lastPlayedEnded.set(false)
  },
  markEnded: (url) => {
    if (!url) return
    queue$.lastPlayedUrl.set(url)
    queue$.lastPlayedEnded.set(true)
  },
  moveUp: (index) => {
    const bookmarks = [...queue$.bookmarks.get()]
    if (index <= 0 || index >= bookmarks.length) return
    const temp = bookmarks[index]
    bookmarks[index] = bookmarks[index - 1]
    bookmarks[index - 1] = temp
    queue$.bookmarks.set(bookmarks)
  },
  moveDown: (index) => {
    const bookmarks = [...queue$.bookmarks.get()]
    if (index < 0 || index >= bookmarks.length - 1) return
    const temp = bookmarks[index]
    bookmarks[index] = bookmarks[index + 1]
    bookmarks[index + 1] = temp
    queue$.bookmarks.set(bookmarks)
  },
})

/**
 * The stored queue, checked before it becomes the queue.
 *
 * Legend calls this with what MMKV hands back and merges the result into
 * `queue$`, so an entry persisted before its shape was checked, or written by a
 * build that did not check, is stopped here -- before the queue screen renders
 * it and before `getNextQueueUrl` can pick it. The resume markers are held to
 * the same rule: a url the app cannot open is not a video it played.
 *
 * A queue that is already valid is returned as it is, so a normal launch
 * changes nothing and writes nothing back.
 */
export function loadStoredQueue(stored: unknown): unknown {
  try {
    if (Array.isArray(stored)) {
      return { bookmarks: sanitizeStoredBookmarks(stored) }
    }
    const list = readStoredField(stored, 'bookmarks')
    const lastPlayedUrl = readStoredField(stored, 'lastPlayedUrl')
    const lastPlayedEnded = readStoredField(stored, 'lastPlayedEnded')
    const listIsValid = isStoredBookmarkList(list)
    const playedIsValid = typeof lastPlayedUrl === 'string' && (!lastPlayedUrl || isAllowedBookmarkUrl(lastPlayedUrl))
    const endedIsValid = typeof lastPlayedEnded === 'boolean'
    if (listIsValid && playedIsValid && endedIsValid) {
      return stored
    }
    return {
      ...(stored && typeof stored === 'object' ? stored : {}),
      bookmarks: listIsValid ? list : sanitizeStoredBookmarks(Array.isArray(list) ? list : []),
      lastPlayedUrl: playedIsValid ? lastPlayedUrl : '',
      lastPlayedEnded: endedIsValid ? lastPlayedEnded : false,
    }
  } catch (error) {
    // Unreachable for JSON data; keep the bytes rather than drop the queue.
    console.warn('[queue] could not read the stored queue', error)
    return stored
  }
}

/** How the queue is persisted. The transform is what sanitises it on load. */
export function queuePersistOptions(plugin: PersistOptions['plugin']): PersistOptions {
  return { plugin, name: 'queue', transform: { load: loadStoredQueue } }
}

syncObservable(queue$, { persist: queuePersistOptions(ObservablePersistMMKV) })
