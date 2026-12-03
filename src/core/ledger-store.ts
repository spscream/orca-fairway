import { constants } from 'node:fs'
import { mkdir, lstat, open, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { requireThat } from './config.ts'
import { dispatchJournal, dispatchRollbacks, DISPATCH_ROLLBACK_LIMIT } from './dispatch-journal.ts'
import { withLedgerLock } from './ledger-lock.ts'
import { parseJson } from './json.ts'
import type { Store } from './types.ts'

async function checkExistingDirectory(candidate: string): Promise<void> {
  const info = await lstat(candidate).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    requireThat(error.code !== 'ENOTDIR' && error.code !== 'ELOOP', 'ledger_path_refused')
    throw error
  })
  if (!info) return checkExistingDirectory(dirname(candidate))
  requireThat(info.isDirectory() && await realpath(candidate) === candidate, 'ledger_path_refused')
}

/** Accounting and dispatch state shared by local workers, independent of host storage caching. */
export function withDiskLedger(store: Store, root: string, { isolated = false } = {}): Store {
  const directory = isolated ? resolve(root) : root
  const path = join(directory, 'ledger.json')
  const lock = join(directory, 'ledger.lock')
  const initialized = join(directory, 'ledger.initialized')
  async function prepare(): Promise<void> {
    if (isolated) await checkExistingDirectory(directory)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const info = await lstat(directory)
    requireThat(info.isDirectory() && await realpath(directory) === resolve(directory) &&
      (process.platform === 'win32' || (info.mode & 0o077) === 0), 'ledger_path_refused')
  }
  async function syncDirectory(): Promise<void> {
    const parent = await open(directory, 'r')
    try { await parent.sync() } finally { await parent.close() }
  }
  async function write(path: string, value: unknown, durable = false): Promise<void> {
    const temporary = join(dirname(path), 'state-' + randomUUID())
    try {
      await writeFile(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
      const file = await open(temporary, 'r+')
      try { await file.sync() } finally { await file.close() }
      await rename(temporary, path)
      if (durable) await syncDirectory()
    } finally { await unlink(temporary).catch(() => {}) }
  }
  async function read(path: string, errorCode: string, limit = 1024): Promise<unknown> {
    let file
    try { file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    try {
      const info = await file.stat()
      requireThat(info.isFile() && info.nlink === 1 && info.size <= limit, errorCode)
      const buffer = Buffer.alloc(limit + 1)
      const { bytesRead } = await file.read(buffer)
      requireThat(bytesRead <= limit, errorCode)
      return parseJson(buffer.subarray(0, bytesRead).toString('utf8'))
    } finally { await file.close() }
  }
  const workspaceFile = (prefix: string, workspaceHash: string) => join(directory, prefix + workspaceHash + '.json')
  return {
    keys: store.keys?.bind(store),
    async get(key) {
      const workspaceHash = /^dispatchBlocked:([0-9a-f]{64})$/.exec(key)?.[1]
      const rollbackHash = /^dispatchRollbacks:([0-9a-f]{64})$/.exec(key)?.[1]
      if (isolated && (workspaceHash || rollbackHash || key === 'ledger')) await prepare()
      if (workspaceHash) {
        const barrier = await read(workspaceFile('dispatch-boundary-', workspaceHash), 'invalid_dispatch_state')
        const value = await read(workspaceFile('dispatch-', workspaceHash), 'invalid_dispatch_state')
        requireThat(value !== null, 'invalid_dispatch_state')
        const journal = dispatchJournal(value)
        if (barrier !== undefined && (typeof journal !== 'object' || journal?.phase !== 'on_boundary' ||
          !isDeepStrictEqual(dispatchJournal(barrier), journal))) return true
        return journal
      }
      if (rollbackHash) return dispatchRollbacks(await read(workspaceFile('dispatch-rollbacks-', rollbackHash),
        'invalid_dispatch_state', DISPATCH_ROLLBACK_LIMIT * 128))
      if (key !== 'ledger') return store.get(key)
      const value = await read(path, 'invalid_ledger')
      if (value !== undefined) return value
      const marker = await lstat(initialized).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      // An isolated package starts without host accounting, including legacy migration state.
      requireThat(!marker && (isolated || await store.get('diskLedgerInitialized') == null), 'invalid_ledger')
      return isolated ? null : store.get(key)
    },
    async set(key, value) {
      const workspaceHash = /^dispatchBlocked:([0-9a-f]{64})$/.exec(key)?.[1]
      const rollbackHash = /^dispatchRollbacks:([0-9a-f]{64})$/.exec(key)?.[1]
      if (isolated && (workspaceHash || rollbackHash || key === 'ledger')) await prepare()
      if (workspaceHash) {
        const journal = dispatchJournal(value)
        requireThat(journal !== null, 'invalid_dispatch_state')
        const barrier = workspaceFile('dispatch-boundary-', workspaceHash)
        // Write the independent barrier first. If the journal is lost, the
        // remaining barrier blocks even a worker with stale host storage.
        if (typeof journal === 'object' && journal.phase === 'on_boundary') await write(barrier, journal, true)
        else {
          await unlink(barrier).then(syncDirectory, (error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error
          })
        }
        return write(workspaceFile('dispatch-', workspaceHash), journal, true)
      }
      if (rollbackHash) return write(workspaceFile('dispatch-rollbacks-', rollbackHash), dispatchRollbacks(value), true)
      if (key !== 'ledger') return store.set(key, value)
      await write(path, value)
      await writeFile(initialized, '', { flag: 'wx', mode: 0o600 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
      })
      if (!isolated && await store.get('diskLedgerInitialized') !== true) await store.set('diskLedgerInitialized', true)
    },
    async exclusive(action) {
      await prepare()
      return withLedgerLock(lock, action)
    },
  }
}
