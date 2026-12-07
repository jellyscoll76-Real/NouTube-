import { describe, expect, it } from 'bun:test'
import { fileURLToPath } from 'node:url'

function run(mode: 'app' | 'guest') {
  const result = Bun.spawnSync([
    process.execPath,
    '--tsconfig-override',
    fileURLToPath(new URL('../tsconfig.json', import.meta.url)),
    fileURLToPath(new URL('../test/desktop-preload.ts', import.meta.url)),
    mode,
  ])
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
  return JSON.parse(result.stdout.toString().trim().split('\n').at(-1)!) as {
    exposedNames: string[]
    fullApi: boolean
    methods: string[]
    hasProcess: boolean
    ipcCalls: string[]
  }
}

describe('desktop preload bridge', () => {
  it('gives the app renderer the full electron api', () => {
    const result = run('app')
    expect(result.exposedNames).toEqual(['electron'])
    expect(result.fullApi).toBe(true)
    expect(result.methods).toContain('invoke')
    expect(result.hasProcess).toBe(true)
  })

  it('gives a webview guest only the content-script channel', () => {
    const result = run('guest')
    expect(result.exposedNames).toEqual(['electron'])
    expect(result.fullApi).toBe(false)
    // A remote YouTube page must not be able to invoke main-process methods.
    expect(result.methods).toEqual(['sendToHost'])
    expect(result.hasProcess).toBe(false)
    // ...but the one method content scripts use still reaches the embedder.
    expect(result.ipcCalls).toEqual(['sendToHost:[content]'])
  })
})
