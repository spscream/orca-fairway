import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import { workspaceDigest } from '../src/core/engine.ts'
import { DISPATCH_ROLLBACK_LIMIT, type DispatchAttempt } from '../src/core/dispatch-journal.ts'
import { planFingerprint } from '../src/core/saved-plan.ts'
import type { Plan, Runtime } from '../src/core/types.ts'
import type { Artifacts, Workflow } from '../src/core/workflow.ts'

// The core test command also runs in checkouts without the generated Orca type declarations.
const workerUrl = new URL('../src/worker.ts', import.meta.url).href
const { createWorker, deactivate } = await import(workerUrl) as {
  createWorker(runtime: Runtime, transport: undefined, artifacts: Artifacts, balance: undefined,
    ledgerDirectory?: string): (host: unknown) => Promise<void>
  deactivate(): Promise<void>
}
type Status = { lastPlan: Plan | null; workflow: Workflow | null; dispatchBlocked: boolean; dispatchRollbacks?: DispatchAttempt[] }

const target = { id: 'synthetic', path: '/synthetic/project' }
const sibling = { id: 'synthetic-sibling', path: '/synthetic/sibling' }
const task = 'Synthetic task'
const accepted = { code: 0, stdout: '{"ok":true,"result":{"outcome":{"kind":"structured","handle":"orca_session_id:synthetic"},"prompt":{"outcome":"journaled"}}}' }
const refused = { code: 1, stdout: '{"id":"local","ok":false,"error":{"code":"invalid_argument","message":"Synthetic refusal"},"_meta":{"runtimeId":null}}' }
const lost = { code: 1, stdout: '{}' }

function fixture(ledgerDirectory?: string) {
  const data = new Map<string, unknown>([['nativeSettingsMigrated', true]])
  const reports = new Map<string, string>()
  const handlers = new Map<string, (params: unknown) => Promise<unknown>>()
  let workspace = target, calls = 0, reply = accepted
  let fault: (key: string, value: any) => void = () => {}
  const runtime: Runtime = {
    verify: async () => ({ verified: true, source: 'synthetic' }),
    launch: async () => { calls++; return reply },
    observe: async () => 'done',
  }
  const api = {
    storage: {
      keys: async () => [...data.keys()],
      get: async (key: string) => structuredClone(data.get(key) ?? null),
      set: async (key: string, value: unknown) => { fault(key, value); data.set(key, structuredClone(value)) },
    },
    settings: { get: async () => ({ execution: true }), onDidChange: () => ({ dispose() {} }) },
    secrets: { get: async () => null },
    host: { call: async (name: string) => name === 'workspace.readContext' ? { workspaceId: workspace.id } : {
      truncated: false, workspaces: [target, sibling].map(row => ({ ...row, kind: 'worktree', hostId: 'local', name: row.id })),
    } },
    panels: { handle: (name: string, handler: (params: unknown) => Promise<unknown>) => handlers.set(name, handler) },
    commands: { register() {} },
  }
  const mount = () => createWorker(runtime, undefined, {
    create: async () => '/synthetic/analysis.json',
    read: async id => JSON.stringify({
      version: 1, coordinatorPlanId: (data.get('workflow:' + id) as Workflow).coordinator.id,
      summary: 'Synthetic analysis', assumptions: [], questions: [], sources: [],
      steps: ['first', 'second'].map((id, i) => ({
        id, title: id, instructions: 'Perform a synthetic check.', acceptance: 'Check passes.', context: '',
        routingBrief: 'Synthetic check.', allowedAgents: ['codex'], dependsOn: i ? ['first'] : [],
      })),
    }),
    createResult: async (_id, step, token) => `/synthetic/result-${step}-${token}.json`,
    readResult: async (_id, _step, token) => reports.get(token) ?? null,
  }, undefined, ledgerDirectory)(api)
  const request = <T>(name: string, params = {}) => handlers.get('fairway.' + name)!(params) as Promise<T>
  return {
    data, mount, get calls() { return calls },
    set reply(value: typeof accepted) { reply = value },
    set fault(value: typeof fault) { fault = value },
    useSibling: () => { workspace = sibling },
    status: () => request<Status>('status'),
    plan: () => request<Plan>('plan', { target: workspace, task, id: randomUUID(), agent: 'codex' }),
    launch: (id: string, attemptId?: string) => request<Plan>('launch', { target: workspace, task, id, attemptId }),
    prepare: () => request<Workflow>('workflow.create', { target: workspace, task, profileId: 'standard' }),
    create: () => request<Workflow>('workflow.create', { target: workspace, task, profileId: 'standard', endToEnd: true }),
    launchCoordinator: (id: string, attemptId: string) => request<Workflow>('workflow.action', { target: workspace, id, action: 'launchCoordinator', attemptId }),
    resume: (id: string) => request<Workflow>('workflow.action', { target: workspace, id, action: 'startAutomatic' }),
    report(w: Workflow, stepId: string) {
      const run = w.runs[stepId]!
      reports.set(run.result!.token, JSON.stringify({
        version: 1, workflowId: w.id, stepId, planId: run.plan!.id, token: run.result!.token,
        status: 'completed', summary: 'Passed.', checks: [{ name: 'Test', status: 'passed', evidence: 'Synthetic' }], questions: [],
      }))
    },
  }
}

async function cycle(t: TestContext, f: ReturnType<typeof fixture>, done: (w: Workflow) => boolean) {
  t.mock.timers.tick(5000)
  for (let i = 0; i < 100; i++) {
    await setImmediate()
    const { workflow } = await f.status()
    if (workflow && done(workflow)) { await setImmediate(); return workflow }
  }
  assert.fail('The worker interval did not reach the expected workflow state')
}

test('worker resumes a confirmed coordinator and worker after lost E2E summaries', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const f = fixture()
  t.after(deactivate)
  await f.mount()
  const { id } = await f.create()
  for (const role of ['coordinator', 'worker']) {
    let lostWrite = false
    f.fault = (key, value: Workflow) => {
      if (key === 'workflow:' + id && !lostWrite && (role === 'coordinator'
        ? value.coordinator.state === 'submitted' : value.runs.first?.state === 'submitted')) {
        lostWrite = true
        throw new Error('synthetic summary failure')
      }
    }
    const before = f.calls
    const paused = await cycle(t, f, w => w.automatic?.state === 'paused')
    assert.equal(lostWrite, true)
    assert.equal(f.calls, before + 1)
    assert.equal(role === 'coordinator' ? paused.coordinator.state : paused.runs.first?.state, 'submitted')
    await deactivate()
    await f.mount()
    assert.equal(f.calls, before + 1)
    await f.resume(id)
    if (role === 'coordinator') await cycle(t, f, w => w.approvedHash !== null)
    else {
      f.report(paused, 'first')
      await cycle(t, f, w => w.runs.first?.state === 'completed')
      assert.equal(f.calls, before + 1)
    }
  }
})

test('worker recovers the guard after canonical writes and isolates the adjacent worktree', async t => {
  for (const mode of ['submitted', 'dispatch_failed', 'rollback', 'pending_write', 'boundary_write', 'unknown'] as const) await t.test(mode, async t => {
    const f = fixture()
    t.after(deactivate)
    await f.mount()
    const plan = await f.plan(), next = await f.plan()
    f.reply = mode === 'dispatch_failed' ? refused : mode === 'unknown' ? lost : accepted
    let triggered = false
    f.fault = (key, value) => {
      if ((key.startsWith('dispatchBlocked:') && value === false && mode !== 'pending_write') ||
        (key === 'plan:' + plan.id && value.state === 'dispatch_pending' && mode === 'pending_write') ||
        (key === 'audit' && value.at(-1)?.state === 'dispatch_pending' && mode === 'rollback') ||
        (key.startsWith('dispatchBlocked:') && value?.phase === 'on_boundary' && mode === 'boundary_write')) {
        triggered = true
        throw new Error('synthetic write failure')
      }
    }
    await f.launch(plan.id).catch(error => assert.match(error.message, /operation_unavailable/))
    assert.equal(triggered, mode !== 'unknown')
    assert.equal(f.calls, ['rollback', 'pending_write', 'boundary_write'].includes(mode) ? 0 : 1)
    const calls = f.calls
    await deactivate()
    f.fault = () => {}
    await f.mount()
    assert.equal((await f.status()).dispatchBlocked, mode === 'unknown')
    if (mode === 'unknown') await assert.rejects(f.launch(next.id), /dispatch_blocked/)
    else if (calls) await assert.rejects(f.launch(plan.id), /plan_not_launchable/)
    f.useSibling()
    assert.equal((await f.status()).dispatchBlocked, false)
    await f.plan()
    assert.equal(f.calls, calls)
  })
})

test('worker status carries proof for the specific coordinator attempt rolled back before the call', async t => {
  const f = fixture()
  t.after(deactivate)
  await f.mount()
  const w = await f.prepare(), attemptId = randomUUID()
  f.fault = (key, value) => {
    if (key === 'audit' && value.at(-1)?.state === 'dispatch_pending') throw new Error('synthetic audit failure')
  }
  await assert.rejects(f.launchCoordinator(w.id, attemptId), /operation_unavailable/)
  assert.equal(f.calls, 0)
  const status = await f.status()
  assert.equal(status.dispatchBlocked, false)
  assert.equal(status.workflow?.coordinator.state, 'shadow')
  assert.deepEqual(status.dispatchRollbacks, [{ planId: w.coordinator.id, attemptId }])
  f.fault = () => {}
  assert.equal((await f.launchCoordinator(w.id, randomUUID())).coordinator.state, 'submitted')
  assert.deepEqual((await f.status()).dispatchRollbacks, [{ planId: w.coordinator.id, attemptId }])
  assert.equal(f.calls, 1)
})

test('paused workflow registers handlers under ledger contention and recovers on status without dispatching', async t => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'fairway-activation-lock-'))
  const lock = join(directory, 'ledger.lock')
  const guard = lock + '.guard'
  const f = fixture(directory)
  t.after(async () => {
    await rm(lock, { force: true, recursive: true })
    await deactivate()
    await rm(directory, { recursive: true, force: true })
  })
  t.mock.timers.enable({ apis: ['setInterval'] })
  await f.mount()
  const w = await f.create()
  await deactivate()
  assert.equal((f.data.get('workflow:' + w.id) as Workflow).automatic?.state, 'paused')
  await f.mount()
  const a = await f.plan(), b = await f.plan()
  f.reply = lost
  assert.equal((await f.launch(a.id)).state, 'dispatch_unknown')
  await deactivate()

  const journal = join(directory, `dispatch-${a.workspaceHash}.json`)
  const saved = await readFile(journal, 'utf8')
  const guardOwner = await lstat(guard)
  await mkdir(lock, { mode: 0o700 })
  const lockOwner = await lstat(lock)
  await f.mount()
  await assert.rejects(f.status(), { code: 'ledger_locked' })
  assert.equal((await lstat(lock)).ino, lockOwner.ino)
  await rmdir(lock)

  const status = await f.status()
  assert.equal(status.workflow?.id, w.id)
  assert.equal(status.workflow?.automatic?.state, 'paused')
  assert.equal(status.dispatchBlocked, true)
  await assert.rejects(f.launch(b.id), { code: 'dispatch_blocked' })
  t.mock.timers.tick(5000)
  await setImmediate()
  assert.equal((await f.status()).workflow?.automatic?.state, 'paused')
  assert.equal(await readFile(journal, 'utf8'), saved)
  assert.equal((await lstat(guard)).ino, guardOwner.ino)
  assert.equal(f.calls, 1)
})

test('a bounded rollbacks file retains exact attempt proof after a later dispatch and restart', async t => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'fairway-rollback-history-'))
  const f = fixture(directory)
  t.after(async () => {
    await deactivate()
    await rm(directory, { recursive: true, force: true })
  })
  await f.mount()
  const a = await f.plan(), b = await f.plan(), c = await f.plan()
  const attempts = Array.from({ length: DISPATCH_ROLLBACK_LIMIT + 1 }, () => randomUUID())
  f.fault = (key, value) => {
    if (key === 'audit' && value.at(-1)?.state === 'dispatch_pending') throw new Error('synthetic pre-call failure')
  }
  for (const attempt of attempts) await assert.rejects(f.launch(a.id, attempt), { code: 'operation_unavailable' })
  assert.equal(f.calls, 0)
  assert.equal((await f.status()).dispatchBlocked, false)
  f.fault = () => {}
  assert.equal((await f.launch(b.id, randomUUID())).state, 'submitted')
  await deactivate()
  await f.mount()
  const status = await f.status()
  const proofs = attempts.slice(1).map(attemptId => ({ planId: a.id, attemptId }))
  assert.equal(status.lastPlan?.id, b.id)
  assert.equal(status.dispatchBlocked, false)
  assert.deepEqual(status.dispatchRollbacks, proofs)
  assert.deepEqual(JSON.parse(await readFile(join(directory, `dispatch-rollbacks-${a.workspaceHash}.json`), 'utf8')), proofs)
  assert.equal(f.calls, 1)

  f.reply = lost
  assert.equal((await f.launch(c.id)).state, 'dispatch_unknown')
  const blocked = await f.status()
  assert.equal(blocked.dispatchBlocked, true)
  assert.equal(blocked.dispatchRollbacks, undefined)
  assert.equal(f.calls, 2)
})

test('legacy pending coordinator with matching proof does not latch the workspace guard', async t => {
  const f = fixture()
  t.after(deactivate)
  await f.mount()
  const w = await f.create()
  await deactivate()
  f.data.delete('automaticActive')
  f.data.set('workflow:' + w.id, { ...w, coordinator: { ...w.coordinator, state: 'dispatch_pending' } })
  f.data.set('plan:' + w.coordinator.id, { ...w.coordinator, state: 'dispatch_failed' })
  for (const key of f.data.keys()) if (key.startsWith('dispatchBlocked:')) f.data.delete(key)
  await f.mount()
  assert.equal((await f.status()).dispatchBlocked, false)
  await f.plan()
  assert.equal(f.calls, 0)
})

test('pre-call faults consume no dispatch allowance in a two-step E2E workflow', async t => {
  for (const fault of ['guard', 'audit', 'boundary'] as const) await t.test(fault, async t => {
    t.mock.timers.enable({ apis: ['setInterval'] })
    const f = fixture()
    t.after(deactivate)
    await f.mount()
    const w = await f.create()
    await cycle(t, f, w => w.coordinator.state === 'submitted')
    await cycle(t, f, w => w.approvedHash !== null)
    let failed = false
    f.fault = (key, value) => {
      if (failed) return
      const hit = fault === 'audit' ? key === 'audit' && value.at(-1)?.state === 'step_dispatch_pending'
        : key.startsWith('dispatchBlocked:') && value?.phase === (fault === 'guard' ? 'pre_call' : 'on_boundary')
      if (hit) {
        failed = true
        throw new Error('synthetic dispatch write failure')
      }
    }
    const paused = await cycle(t, f, w => w.automatic?.state === 'paused')
    assert.equal(failed, true)
    assert.equal(f.calls, 1)
    assert.equal(paused.automatic?.dispatches, 0)
    await deactivate()
    await f.mount()
    await f.resume(w.id)
    for (const id of ['first', 'second']) {
      f.report(await cycle(t, f, w => w.runs[id]?.state === 'submitted'), id)
      await cycle(t, f, w => w.runs[id]?.state === 'completed')
    }
    const complete = await cycle(t, f, w => w.automatic?.state === 'completed')
    assert.equal(complete.automatic?.dispatches, 2)
    assert.equal(f.calls, 3)
  })
})

test('a lost worker outcome retains the charge and blocks continuation after restart', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const f = fixture()
  t.after(deactivate)
  await f.mount()
  const w = await f.create()
  await cycle(t, f, w => w.coordinator.state === 'submitted')
  await cycle(t, f, w => w.approvedHash !== null)
  f.reply = lost
  f.fault = (key, value) => {
    if (key.startsWith('plan:') && value.state === 'dispatch_unknown') throw new Error('synthetic outcome write failure')
  }
  const paused = await cycle(t, f, w => w.automatic?.state === 'paused')
  assert.equal(paused.automatic?.dispatches, 1)
  assert.equal(paused.runs.first?.state, 'dispatch_unknown')
  await deactivate()
  await f.mount()
  assert.equal((await f.status()).dispatchBlocked, true)
  await assert.rejects(f.resume(w.id), /workflow_running/)
  await assert.rejects(f.plan(), /dispatch_blocked/)
  assert.equal(f.calls, 2)
})

test('restart resolves only a matching plan in the appropriate journal phase', async t => {
  for (const scenario of ['pre_call', 'on_boundary', 'shadow_at_boundary', 'wrong_plan', 'no_receipt', 'legacy_true'] as const) await t.test(scenario, async t => {
    const directory = await mkdtemp(join(await realpath(tmpdir()), 'fairway-journal-'))
    const f = fixture(directory)
    t.after(async () => {
      await deactivate()
      await rm(directory, { recursive: true, force: true })
    })
    await f.mount()
    const p = await f.plan(), next = await f.plan()
    await deactivate()
    const key = 'dispatch-' + workspaceDigest({ ...target, host: 'local' }) + '.json'
    const phase = scenario === 'pre_call' ? 'pre_call' : 'on_boundary'
    await writeFile(join(directory, key), JSON.stringify(scenario === 'legacy_true' ? true : { planId: p.id, planHash: planFingerprint(p), phase }))
    const states: Partial<Record<typeof scenario, Plan['state']>> = {
      no_receipt: 'submitted', wrong_plan: 'dispatch_failed', shadow_at_boundary: 'shadow',
    }
    f.data.set('plan:' + p.id, { ...p, state: states[scenario] ?? 'dispatch_pending',
      ...(scenario === 'wrong_plan' ? { taskHash: next.workspaceHash } : {}),
    })
    await f.mount()
    const ready = scenario === 'pre_call'
    assert.equal((await f.status()).dispatchBlocked, !ready)
    assert.equal((f.data.get('plan:' + p.id) as Plan).state === 'shadow', ready || scenario === 'shadow_at_boundary')
    if (ready) await f.plan()
    else await assert.rejects(f.launch(next.id), /dispatch_blocked/)
    f.useSibling()
    await f.plan()
    assert.equal(f.calls, 0)
  })
})
