import { isSupportedUrl } from './supported-url'

// A stored entry's url travels through persistence, account sync and the page
// message bus, so it is checked where an entry is accepted and again where it is
// opened. A bookmark is a page of this app, so only the hosts it renders are
// allowed; anything else would either be stored as a page that cannot open or be
// rewritten by `normalizeUrl` into an apparently valid url.
const MAX_BOOKMARK_URL_LENGTH = 2048

/**
 * Whether `value` may be stored as a bookmark or queue entry and later opened.
 *
 * Refused: `javascript:`, `data:`, `file:`, `blob:`, `intent:`, `vbscript:` and
 * every other scheme, protocol-relative urls, malformed values, empty and
 * whitespace-only ones, non-strings, over-long values, and hosts this app cannot
 * show. The `noutube:` spelling of a supported url is refused too: it is not a
 * url a webview can be pointed at.
 */
export function isAllowedBookmarkUrl(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false
  }
  const url = value.trim()
  if (!url || url.length > MAX_BOOKMARK_URL_LENGTH || !/^https?:\/\//i.test(url)) {
    return false
  }
  return isSupportedUrl(url)
}

/**
 * The url to open for a stored entry, or undefined when it must not be opened.
 * Called right before navigation, so entries that were persisted before this
 * check existed -- or that arrived through account sync -- are refused as well.
 */
export function getBookmarkUrl(entry: { url?: unknown } | null | undefined): string | undefined {
  const url = entry?.url
  return isAllowedBookmarkUrl(url) ? url.trim() : undefined
}

/**
 * Whether a page message may be accepted as a bookmark or queue entry.
 *
 * The page is remote content, so the payload has to be a plain object that
 * carries an allowed url; a string, an array, null or an entry without a usable
 * url is dropped instead of being stored.
 */
export function isBookmarkPayload(value: unknown): value is { url: string; [key: string]: unknown } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  return isAllowedBookmarkUrl((value as { url?: unknown }).url)
}
