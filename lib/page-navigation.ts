import { isSupportedUrl } from './supported-url'

// A page message carries a URL picked out of the page's own DOM. Longer than a
// browser url limit means it is not something the user could have clicked.
const MAX_URL_LENGTH = 2048

/**
 * Whether a page inside a webview may navigate the app to `url`.
 *
 * The page is remote content, so this is the same policy external links get
 * (see lib/supported-url.ts): only the YouTube hosts the app knows how to show.
 * Without it a page could drive the browsing webview to any destination,
 * including phishing pages rendered inside the app's own chrome.
 */
export function isAllowedBrowseUrl(url: unknown): url is string {
  if (typeof url !== 'string' || !url || url.length > MAX_URL_LENGTH) {
    return false
  }
  return isSupportedUrl(url)
}

/**
 * Whether `url` is an absolute http(s) destination that belongs in a browser.
 *
 * This is the rest of the app's external-link policy: a link the app cannot show
 * itself goes to the system browser (desktop: `shell.openExternal` through the
 * window-open handler, native: `Linking`/`expo-web-browser`). Everything that is
 * not plainly http(s) - custom schemes such as `javascript:`, `file:`, `intent:`
 * or `noutube:` - stays refused, and malformed values never get this far.
 */
export function isExternalHttpUrl(url: unknown): url is string {
  if (typeof url !== 'string' || !url || url.length > MAX_URL_LENGTH) {
    return false
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false
  }
  return parsed.host !== ''
}

/** What the app should do with a destination a page asked it to follow. */
export type PageNavigation =
  /** A page the app renders itself. */
  | { kind: 'browse'; url: string }
  /** A destination the app does not render: hand it to the system browser. */
  | { kind: 'external'; url: string }
  /** Not something the user could have clicked, or a scheme the app never follows. */
  | { kind: 'blocked' }

/**
 * Classifies an `open-page` destination.
 *
 * Supported pages keep being shown in the app; other http(s) destinations are
 * handed to the browser, which is what a link out of a video already does on
 * desktop (`setWindowOpenHandler` -> `shell.openExternal`) and native
 * (`NouLink` -> `openBrowserAsync`). Dangerous schemes and malformed values are
 * still dropped rather than opened.
 */
export function classifyPageNavigation(url: unknown): PageNavigation {
  if (isAllowedBrowseUrl(url)) {
    return { kind: 'browse', url }
  }
  if (isExternalHttpUrl(url)) {
    // The parsed form, so nothing raw (whitespace, controls) reaches the browser.
    return { kind: 'external', url: new URL(url).href }
  }
  return { kind: 'blocked' }
}
