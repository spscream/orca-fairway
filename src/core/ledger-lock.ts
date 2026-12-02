import { spawn } from 'node:child_process'
import { constants, type BigIntStats } from 'node:fs'
import { link, lstat, open, unlink } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { requireThat, RouterError } from './config.ts'

const stat = (path: string) => lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
  if (error.code !== 'ENOENT') throw error
})
const sameFile = (a: BigIntStats | void, b: BigIntStats) => a?.dev === b.dev && a.ino === b.ino
const tools = process.platform === 'darwin' ? [{ file: '/usr/bin/lockf', args: ['-t', '0', '3'], busy: 75 }]
  : process.platform === 'linux' ? ['/usr/bin/flock', '/bin/flock'].map(file => ({ file, args: ['-n', '3'], busy: 1 })) : []

// flock belongs to the open file description. The helper takes it on the inherited
// descriptor and exits. The worker holds the same description through the action.
function lockWithTool(tool: typeof tools[number], fd: number): Promise<'held' | 'busy' | 'unavailable'> {
  return new Promise((resolve, reject) => {
    const child = spawn(tool.file, tool.args, { stdio: ['ignore', 'ignore', 'ignore', fd] })
    child.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') resolve('unavailable')
      else reject(new RouterError('ledger_lock_unavailable'))
    })
    child.once('exit', code => {
      if (code === 0) resolve('held')
      else if (code === tool.busy) resolve('busy')
      else reject(new RouterError('ledger_lock_unavailable'))
    })
  })
}

async function lockDescriptor(fd: number): Promise<'held' | 'busy'> {
  for (const tool of tools) {
    const result = await lockWithTool(tool, fd)
    if (result !== 'unavailable') return result
  }
  throw new RouterError('ledger_lock_unavailable')
}

export async function withLedgerLock<T>(lock: string, action: () => Promise<T>): Promise<T> {
  requireThat(tools.length > 0, 'ledger_lock_unavailable')
  const deadline = performance.now() + 2000
  // This inode is the stable rendezvous for upgraded workers. Never unlink it.
  const guard = lock + '.guard'
  while (true) {
    const file = await open(guard, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600)
    try {
      const owner = await file.stat({ bigint: true })
      requireThat(owner.isFile() && (owner.mode & 0o077n) === 0n && sameFile(await stat(guard), owner), 'ledger_path_refused')
      if (await lockDescriptor(file.fd) === 'held') {
        // This hard link excludes legacy mkdir-based workers. A link left by a killed
        // kernel-lock owner is reusable. A legacy directory has no ownership proof.
        await link(guard, lock).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'EEXIST') throw error
        })
        if (sameFile(await stat(lock), owner)) {
          try { return await action() }
          finally {
            requireThat(sameFile(await stat(lock), owner), 'ledger_lock_lost')
            await unlink(lock)
          }
        }
      }
    } finally { await file.close() }
    requireThat(performance.now() < deadline, 'ledger_locked')
    await delay(25)
  }
}
