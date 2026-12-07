import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { advanceQueue, getNextQueueUrl } from './queue'
import { queue$ } from '@/states/queue'
import { newBookmark } from '@/states/bookmarks'

// Ids no other test file uses: the queue is a module singleton shared by every
// test file bun runs in this process.
const url = (id: string) => `https://m.youtube.com/watch?v=${id}`
const A = 'f8queue0001'
const B = 'f8queue0002'
const C = 'f8queue0003'
// An entry of the shape the queue persists, without the safety check: what an
// older build, an account sync or a hand-edited store could have left behind.
const stored = (value: unknown) =>
  ({ id: String(value), url: value, title: '', json: {}, created_at: new Date(), updated_at: new Date() }) as never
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
const malformed = [undefined, null, 'x', 42, [], {}, { url: 42 }, { url: unsafe[0] }]

const originalBookmarks = queue$.bookmarks.get()
const originalUrl = queue$.lastPlayedUrl.get()
const originalEnded = queue$.lastPlayedEnded.get()

const reset = () => {
  queue$.bookmarks.set(originalBookmarks)
  queue$.lastPlayedUrl.set(originalUrl)
  queue$.lastPlayedEnded.set(originalEnded)
}

describe('queue acceptance', () => {
  beforeEach(() => {
    queue$.bookmarks.set([])
    queue$.lastPlayedUrl.set('')
    queue$.lastPlayedEnded.set(false)
  })
  afterEach(reset)

  it('addBookmark and toggleBookmark refuse unsafe entries', () => {
    for (const value of unsafe) {
      expect(queue$.addBookmark(newBookmark({ url: value }))).toBe(false)
      expect(queue$.toggleBookmark(newBookmark({ url: value }))).toBe(false)
    }
    expect(queue$.bookmarks.get()).toHaveLength(0)
  })

  it('addBookmark and toggleBookmark refuse malformed entries without throwing', () => {
    for (const entry of malformed) {
      expect(queue$.addBookmark(entry as never)).toBe(false)
      expect(queue$.toggleBookmark(entry as never)).toBe(false)
    }
    expect(queue$.bookmarks.get()).toHaveLength(0)
  })

  it('queues an allowed entry and repairs a json that is not a plain object', () => {
    expect(queue$.addBookmark(newBookmark({ url: url(A) }))).toBe(true)
    expect(queue$.bookmarks.get().map((x) => x.url)).toEqual([url(A)])
    expect(queue$.addBookmark({ url: url(B), json: 'nope' } as never)).toBe(true)
    expect(queue$.bookmarks.get().find((x) => x.url === url(B))!.json).toEqual({})
    expect(queue$.addBookmark({ url: url(B) } as never)).toBe(false)
  })

  it('addBookmark refuses a raw entry that skipped newBookmark', () => {
    expect(queue$.addBookmark({ url: 'javascript:alert(1)' } as never)).toBe(false)
    expect(queue$.bookmarks.get()).toHaveLength(0)
  })

  it('reads a queue holding records written before this boundary existed', () => {
    queue$.bookmarks.set([null, 'x', { url: 42 }, { url: 'javascript:alert(1)' }, stored(url(A))] as never)
    expect(() => queue$.urls()).not.toThrow()
    expect(() => queue$.size()).not.toThrow()
    expect(getNextQueueUrl(url(C))).toBe(url(A))
  })
})

describe('advanceQueue with previously persisted entries', () => {
  beforeEach(() => {
    queue$.bookmarks.set([])
    queue$.lastPlayedUrl.set('')
    queue$.lastPlayedEnded.set(false)
  })
  afterEach(reset)

  it('skips an unsafe entry when picking the next video', () => {
    queue$.bookmarks.set([stored(url(A)), stored('javascript:alert(1)'), stored(url(B))])
    expect(getNextQueueUrl(url(A))).toBe(url(B))
    expect(getNextQueueUrl(url(B))).toBeUndefined()
  })

  it('never returns an unsafe url, even when it is the only entry left', () => {
    for (const value of unsafe) {
      queue$.bookmarks.set([stored(url(A)), stored(value)])
      expect(getNextQueueUrl(url(A))).toBeUndefined()
      expect(advanceQueue(url(A), { manual: true })).toBeUndefined()
      // A whole queue of unsafe entries yields nothing at all.
      queue$.bookmarks.set([stored(value)])
      expect(getNextQueueUrl(url(A))).toBeUndefined()
      expect(advanceQueue(url(A), { manual: true })).toBeUndefined()
    }
  })

  it('resumes at the first safe entry of a queue holding an unsafe one', () => {
    queue$.bookmarks.set([stored(url(A)), stored('file:///etc/passwd'), stored(url(B))])
    // Nothing from the queue played yet, so it starts at the top.
    expect(getNextQueueUrl(url(C))).toBe(url(A))
    queue$.markPlaying(url(A))
    expect(getNextQueueUrl(url(C))).toBe(url(A))
    queue$.markEnded(url(A))
    expect(getNextQueueUrl(url(C))).toBe(url(B))
  })

  it('keeps advancing over the safe entries only', () => {
    queue$.bookmarks.set([
      stored('data:text/html,x'),
      stored(url(A)),
      stored('vbscript:x'),
      stored(url(B)),
      stored('intent://x#Intent;end'),
    ])
    expect(getNextQueueUrl(url(A))).toBe(url(B))
    expect(advanceQueue(url(A), { manual: true })).toBe(url(B))
    expect(advanceQueue(url(B), { manual: true })).toBeUndefined()
  })
})
