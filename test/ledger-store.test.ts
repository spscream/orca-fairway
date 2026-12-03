import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, rmdir, symlink, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_CONFIG } from '../src/core/config.ts'
import { Engine } from '../src/core/engine.ts'
import { withDiskLedger } from '../src/core/ledger-store.ts'
import { RESERVATION_MICROUSD } from '../src/core/limits.ts'
import type { Runtime, Store, Transport } from '../src/core/types.ts'

test('the isolated ledger refuses a linked ancestor before creating directories or writing state', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'fairway-ledger-ancestor-'))
  const standard = join(root, 'accounting'), alias = join(root, 'alias')
  const ledger = '{"calls":2,"reservedMicrousd":26216}'
  const host: Store = { get: async () => assert.fail('host fallback'), set: async () => assert.fail('host write') }
  try {
    await mkdir(standard, { mode: 0o700 })
    await writeFile(join(standard, 'ledger.json'), ledger)
    await symlink(standard, alias, 'dir')
    const store = withDiskLedger(host, join(alias, 'missing-parent', 'accounting-local.fairway'), { isolated: true })
    await assert.rejects(store.get('ledger'), /ledger_path_refused/)
    await assert.rejects(store.exclusive!(async () => assert.fail('acquired a lock through a link')), /ledger_path_refused/)
    await assert.rejects(store.set('ledger', { calls: 0, reservedMicrousd: 0 }), /ledger_path_refused/)
    assert.deepEqual(await readdir(standard), ['ledger.json'])
    assert.equal(await readFile(join(standard, 'ledger.json'), 'utf8'), ledger)

    const clean = join(root, 'missing-parent', 'accounting-local.fairway')
    assert.equal(await withDiskLedger(host, clean, { isolated: true }).get('ledger'), null)
    assert.ok((await lstat(clean)).isDirectory())
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('an old live or killed legacy owner requires explicit quiescent recovery', async () => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'fairway-legacy-lock-'))
  const lock = join(directory, 'ledger.lock')
  const store = withDiskLedger({ get: async () => null, set: async () => {} }, directory)
  const account = join(directory, 'ledger.json')
  const journal = join(directory, 'dispatch-' + 'a'.repeat(64) + '.json')
  await writeFile(account, '{"calls":1,"reservedMicrousd":13108}')
  await writeFile(journal, 'true')
  const legacy = spawn(process.execPath, ['-e', `
    const fs = require('node:fs')
    fs.mkdirSync(process.argv[1], { mode: 0o700 })
    fs.writeSync(1, 'held')
    setInterval(() => {}, 1000)
  `, lock], { stdio: ['ignore', 'pipe', 'inherit'] })
  const exited = once(legacy, 'exit')
  try {
    await once(legacy.stdout, 'data', { signal: AbortSignal.timeout(5000) })
    await utimes(lock, new Date(0), new Date(0))
    const owner = await lstat(lock, { bigint: true })
    await assert.rejects(store.exclusive!(async () => assert.fail('legacy owner was bypassed')), /ledger_locked/)
    assert.equal((await lstat(lock, { bigint: true })).ino, owner.ino)
    assert.equal(legacy.kill('SIGKILL'), true)
    assert.deepEqual(await exited, [null, 'SIGKILL'])
    await assert.rejects(store.exclusive!(async () => assert.fail('legacy directory was bypassed')), /ledger_locked/)
    assert.equal((await lstat(lock, { bigint: true })).ino, owner.ino)
    const unexpected = join(lock, 'unexpected')
    await writeFile(unexpected, '')
    await assert.rejects(rmdir(lock), { code: 'ENOTEMPTY' })
    await unlink(unexpected)
    await rmdir(lock)
    await store.exclusive!(async () => {
      assert.equal((await lstat(lock)).isFile(), true)
      assert.deepEqual({ ...await store.get('ledger') as object }, { calls: 1, reservedMicrousd: 13108 })
      assert.equal(await store.get('dispatchBlocked:' + 'a'.repeat(64)), true)
    })
    assert.equal(await readFile(account, 'utf8'), '{"calls":1,"reservedMicrousd":13108}')
    assert.equal(await readFile(journal, 'utf8'), 'true')
  } finally {
    if (legacy.exitCode === null && legacy.signalCode === null) legacy.kill('SIGKILL')
    await exited
    await rm(directory, { recursive: true, force: true })
  }
})

test('Linux without either flock executable fails closed without creating or changing a legacy lock', {
  skip: process.platform !== 'linux' || ['/usr/bin/flock', '/bin/flock'].some(path => existsSync(path)),
}, async () => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'fairway-no-flock-'))
  const lock = join(directory, 'ledger.lock')
  const store = withDiskLedger({ get: async () => null, set: async () => {} }, directory)
  const acquire = () => store.exclusive!(async () => assert.fail('operation proceeded without a kernel lock'))
  try {
    await assert.rejects(acquire(), { message: 'ledger_lock_unavailable' })
    await assert.rejects(lstat(lock), { code: 'ENOENT' })
    await mkdir(lock, { mode: 0o700 })
    const owner = await lstat(lock)
    await assert.rejects(acquire(), { message: 'ledger_lock_unavailable' })
    assert.equal((await lstat(lock)).ino, owner.ino)
    assert.equal((await lstat(lock)).isDirectory(), true)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('unlock preserves a replacement at the lock path', async () => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'fairway-lock-replacement-'))
  const lock = join(directory, 'ledger.lock')
  const store = withDiskLedger({ get: async () => null, set: async () => {} }, directory)
  try {
    await assert.rejects(store.exclusive!(async () => {
      await rename(lock, join(directory, 'original'))
      await mkdir(lock)
    }), /ledger_lock_lost/)
    assert.equal((await lstat(lock)).isDirectory(), true)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('independent stores share one durable JEV reservation and a missing migrated ledger fails closed', async () => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'fairway-ledger-'))
  const config = { ...DEFAULT_CONFIG, live: true, maxCalls: 2 }
  const host = () => {
    const values = new Map<string, unknown>([['config', config], ['ledger', { calls: 1, reservedMicrousd: RESERVATION_MICROUSD }]])
    return { get: async key => values.get(key) ?? null, set: async (key, value) => { values.set(key, value) } } satisfies Store
  }
  const a = host(), b = host()
  const runtime: Runtime = { verify: async () => ({ verified: true, source: 'synthetic' }), launch: async () => { throw new Error('unexpected') } }
  let decisions = 0
  const transport: Transport = async (_url, opts) => {
    if (!opts.body) return { data: { id: 'typesafe/jev-1.14', context_length: 262144, pricing: { prompt: '0.000000042', completion: '0' } } }
    decisions++
    return { answers: { profile: { type: 'choice', choice: 'standard', confidence: 1, probabilities: { routine: 0, standard: 1, deep: 0 } } }, usage: { cost: 0 } }
  }
  const workspace = { id: 'synthetic', path: '/synthetic', host: 'local' as const }
  try {
    const engines = [a, b].map(store => new Engine(withDiskLedger(store, directory), runtime, async () => 'synthetic-key', transport))
    const plans = await Promise.all(engines.map(engine => engine.plan('Synthetic task', 'codex', workspace)))
    assert.deepEqual(plans.map(p => p.reason).sort(), ['budget_exhausted', 'selected'])
    assert.equal(decisions, 1)
    for (const engine of engines) assert.deepEqual({ ...await engine.ledger() }, { calls: 2, reservedMicrousd: 2 * RESERVATION_MICROUSD })
    await unlink(join(directory, 'ledger.json'))
    for (const engine of engines) await assert.rejects(engine.ledger(), /invalid_ledger/)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('a surviving barrier blocks another worker with stale host storage after loss of the dispatch journal', async () => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'fairway-dispatch-'))
  const config = { ...DEFAULT_CONFIG, execution: true }
  const host = () => {
    const values = new Map<string, unknown>([['config', config]])
    return {
      keys: async () => [...values.keys()],
      get: async key => structuredClone(values.get(key) ?? null),
      set: async (key, value) => { values.set(key, structuredClone(value)) },
    } satisfies Store
  }
  const firstHost = host()
  const write = firstHost.set
  firstHost.set = async (key, value) => {
    if (key.startsWith('plan:') && (value as { state: string }).state === 'dispatch_unknown') throw new Error('synthetic write failure')
    await write(key, value)
  }
  let launches = 0
  const runtime: Runtime = {
    verify: async () => ({ verified: true, source: 'synthetic' }),
    launch: async () => { launches++; return { code: 1, stdout: '{}' } },
  }
  const engine = (store: Store) => new Engine(withDiskLedger(store, directory), runtime, async () => null)
  const workspace = { id: 'synthetic', path: '/synthetic', host: 'local' as const }, task = 'Synthetic task'
  try {
    const first = engine(firstHost), secondHost = host()
    const a = await first.plan(task, 'codex', workspace)
    const b = await engine(secondHost).plan(task, 'codex', workspace)
    await assert.rejects(first.launch(a.id, task, workspace), /synthetic write failure/)
    assert.equal((await firstHost.get('plan:' + a.id) as { state: string }).state, 'dispatch_pending')
    const restarted = engine(secondHost)
    assert.equal(launches, 1)
    const hash = a.workspaceHash
    const journal = join(directory, `dispatch-${hash}.json`)
    const barrier = join(directory, `dispatch-boundary-${hash}.json`)
    const savedBarrier = await readFile(barrier, 'utf8')
    assert.deepEqual(JSON.parse(savedBarrier), JSON.parse(await readFile(journal, 'utf8')))
    await assert.rejects(restarted.launch(b.id, task, workspace), /dispatch_blocked/)
    await writeFile(journal, 'false')
    await assert.rejects(restarted.launch(b.id, task, workspace), /dispatch_blocked/)
    await unlink(journal)
    assert.equal(await secondHost.get('plan:' + a.id), null)
    assert.equal(await restarted.dispatchBlocked(workspace), true)
    await assert.rejects(restarted.launch(b.id, task, workspace), /dispatch_blocked/)
    await assert.rejects(restarted.plan(task, 'auto', workspace), /dispatch_blocked/)
    assert.equal(await readFile(barrier, 'utf8'), savedBarrier)
    await assert.rejects(lstat(journal), { code: 'ENOENT' })
    assert.equal(launches, 1)
    const sibling = { ...workspace, path: '/another-synthetic-worktree' }
    const c = await restarted.plan(task, 'codex', sibling)
    assert.equal((await restarted.launch(c.id, task, sibling)).state, 'dispatch_unknown')
    assert.equal(launches, 2)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('two independent Node processes serialize reservations against the same file', async () => {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'fairway-process-ledger-'))
  const script = `
    import { withDiskLedger } from ${JSON.stringify(new URL('../src/core/ledger-store.ts', import.meta.url).href)}
    import { setTimeout } from 'node:timers/promises'
    const memory = new Map()
    const store = withDiskLedger({ get: async k => memory.get(k) ?? null, set: async (k, v) => { memory.set(k, v) } }, process.argv[1])
    const reserved = await store.exclusive(async () => {
      if ((await store.get('ledger'))?.calls) return false
      await setTimeout(75)
      await store.set('ledger', { calls: 1, reservedMicrousd: 13108 })
      return true
    })
    console.log(reserved ? 'reserved' : 'blocked')
  `
  try {
    const run = () => promisify(execFile)(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', script, directory], { timeout: 8000 })
    const results = await Promise.all([run(), run()])
    assert.deepEqual(results.map(result => result.stdout.trim()).sort(), ['blocked', 'reserved'])
  } finally { await rm(directory, { recursive: true, force: true }) }
})


test('two routing processes compete for one reservation before transport', async () => {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'fairway-routing-race-'))
  const script = `
    import { Engine } from ${JSON.stringify(new URL('../src/core/engine.ts', import.meta.url).href)}
    import { DEFAULT_CONFIG } from ${JSON.stringify(new URL('../src/core/config.ts', import.meta.url).href)}
    import { withDiskLedger } from ${JSON.stringify(new URL('../src/core/ledger-store.ts', import.meta.url).href)}
    import { readdir, writeFile } from 'node:fs/promises'
    import { setTimeout } from 'node:timers/promises'
    const [directory, participant] = process.argv.slice(1)
    const values = new Map([['config', { ...DEFAULT_CONFIG, live: true, maxCalls: 1 }]])
    const store = withDiskLedger({ get: async k => values.get(k) ?? null, set: async (k, v) => { values.set(k, v) } }, directory)
    let metadata = 0, decisions = 0
    const engine = new Engine(store, { verify: async () => ({ verified: true, source: 'synthetic' }) }, async () => 'synthetic', async (_url, opts) => {
      if (!opts.body) {
        metadata++
        return { data: { id: 'typesafe/jev-1.14', context_length: 262144, pricing: { prompt: '0.000000042', completion: '0' } } }
      }
      decisions++
      return { answers: { profile: { type: 'choice', choice: 'standard', confidence: 1, probabilities: { routine: 0, standard: 1, deep: 0 } } }, usage: { cost: 0 } }
    })
    await writeFile(directory + '/ready-' + participant, '')
    while ((await readdir(directory)).filter(name => name.startsWith('ready-')).length < 2) await setTimeout(5)
    const plan = await engine.plan('Synthetic task', 'codex', { id: 'synthetic', path: '/synthetic', host: 'local' })
    console.log(JSON.stringify({ reason: plan.reason, metadata, decisions }))
  `
  try {
    const run = (id: string) => promisify(execFile)(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', script, directory, id], { timeout: 8000 })
    const results = await Promise.all([run('a'), run('b')])
    assert.deepEqual(results.map(r => JSON.parse(r.stdout)).sort((a, b) => a.reason.localeCompare(b.reason)), [
      { reason: 'budget_exhausted', metadata: 0, decisions: 0 },
      { reason: 'selected', metadata: 1, decisions: 1 }
    ])
    assert.deepEqual(JSON.parse(await readFile(join(directory, 'ledger.json'), 'utf8')), { calls: 1, reservedMicrousd: RESERVATION_MICROUSD })
  } finally { await rm(directory, { recursive: true, force: true }) }
})
