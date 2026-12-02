import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { DEFAULT_CONFIG } from '../src/core/config.ts'
import type { DispatchAttempt } from '../src/core/dispatch-journal.ts'
import { workspaceDigest } from '../src/core/engine.ts'
import type { Plan } from '../src/core/types.ts'
import type { Workflow } from '../src/core/workflow.ts'

const worker = fileURLToPath(new URL('./fixtures/dispatch-crash-worker.ts', import.meta.url))
const run = promisify(execFile)
const supported = ['darwin', 'linux'].includes(process.platform)
type Status = { lastPlan: Plan | null; workflow: Workflow | null; dispatchBlocked: boolean; dispatchRollbacks?: DispatchAttempt[] }

test('the worker entrypoint recovers a killed ledger owner without replaying a dispatch', { skip: !supported }, async t => {
  const scenarios = [
    ['task', 'pre_call'], ['task', 'on_boundary'],
    ['coordinator', 'pre_intent'], ['coordinator', 'on_boundary'],
    ['step', 'pre_intent'], ['step', 'on_boundary'],
  ] as const
  for (const [role, phase] of scenarios) await t.test(`${role} ${phase}`, async () => {
    const home = await mkdtemp(join(await realpath(tmpdir()), 'fairway-crash-'))
    const orca = join(home, 'orca-stub')
    const launches = join(home, 'launches')
    const lock = join(home, '.config', 'fairway-for-orca', 'accounting', 'ledger.lock')
    const digest = workspaceDigest({ id: 'original', path: join(home, 'original'), host: 'local' })
    const profile = DEFAULT_CONFIG.profiles.find(p => p.id === DEFAULT_CONFIG.fallback)!
    const catalog = [{ slug: profile.model, visibility: 'list', supported_reasoning_levels: [{ effort: profile.effort }] }]
    const options = { env: { ...process.env, HOME: home, PATH: home, ORCA_CLI_COMMAND: orca } }
    const args = (...params: string[]) => ['--experimental-transform-types', worker, home, ...params]
    const request = async (...params: string[]) => JSON.parse((await run(process.execPath, args(...params), { ...options, timeout: 8000 })).stdout)
    const beforeBoundary = phase !== 'on_boundary'
    const setupLaunches = role === 'step' ? 1 : 0
    const launchCount = async () => {
      const output = await readFile(launches, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return ''
        throw error
      })
      assert.match(output, /^(called\n)*$/)
      return output.length / 'called\n'.length
    }
    const planState = (workflow: Workflow) => role === 'coordinator' ? workflow.coordinator.state : workflow.runs.first!.plan!.state
    const runState = (workflow: Workflow) => role === 'coordinator' ? workflow.coordinator.state : workflow.runs.first!.state
    try {
      await Promise.all([
        mkdir(join(home, 'original')), mkdir(join(home, 'sibling')),
        writeFile(join(home, 'host-storage.json'), '{"nativeSettingsMigrated":true}'),
        writeFile(join(home, 'codex'), '#!/bin/sh\n[ "$*" = "debug models --bundled" ] || exit 1\nprintf \'%s\\n\' \''
          + JSON.stringify({ models: catalog }) + '\'\n', { mode: 0o700 }),
        writeFile(orca, '#!/bin/sh\n[ "$1 $2" = "agent launch" ] || exit 1\nprintf \'called\\n\' >> "${0%/*}/launches"\n' +
          'printf \'%s\\n\' \'{"ok":true,"result":{"outcome":{"kind":"structured","handle":"orca_session_id:synthetic"},"prompt":{"outcome":"journaled"}}}\'\n', { mode: 0o700 }),
      ])
      const child = spawn(process.execPath, args(phase, 'original', randomUUID(), randomUUID(), role), { ...options, stdio: ['ignore', 'pipe', 'inherit'] })
      const exit = once(child, 'exit')
      const lines = createInterface({ input: child.stdout })
      let id: string, attemptId: string, workflowId: string | undefined
      let statuses: Promise<Status[]> | undefined
      try {
        const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(8000) })
        const parked = JSON.parse(line)
        assert.equal(parked.parked, phase, line)
        id = parked.id
        attemptId = parked.attemptId
        workflowId = parked.workflowId
        const journal = JSON.parse(await readFile(join(dirname(lock), `dispatch-${digest}.json`), 'utf8'))
        assert.equal(journal.phase, beforeBoundary ? 'pre_call' : 'on_boundary')
        assert.equal(journal.planId, id)
        assert.equal(journal.attemptId, attemptId)
        const barrierPath = join(dirname(lock), `dispatch-boundary-${digest}.json`)
        if (beforeBoundary) await assert.rejects(stat(barrierPath), { code: 'ENOENT' })
        else assert.deepEqual(JSON.parse(await readFile(barrierPath, 'utf8')), journal)
        const saved = JSON.parse(await readFile(join(home, 'host-storage.json'), 'utf8'))
        assert.equal(saved['plan:' + id].state, 'dispatch_pending')
        if (workflowId) assert.deepEqual(saved['workflow:' + workflowId].dispatchIntent, beforeBoundary ? undefined : { planId: id })
        const held = await stat(lock)
        assert.equal(held.isFile(), true)
        if (phase === 'pre_call') {
          assert.deepEqual(await request('status', 'sibling'), { error: 'ledger_locked' })
          assert.equal((await stat(lock)).ino, held.ino)
        }
        // Spawn both contenders while the owner is still parked with the lock.
        if (beforeBoundary) statuses = Promise.all([request('status'), request('status')])
        assert.equal(child.kill('SIGKILL'), true)
        assert.deepEqual(await exit, [null, 'SIGKILL'])
        if (!beforeBoundary) assert.equal((await stat(lock)).ino, held.ino)
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
        await exit
        lines.close()
      }
      const retry = () => request('retry', 'original', workflowId ?? id, randomUUID(), role)
      if (beforeBoundary) {
        assert.equal(await launchCount(), setupLaunches)
        for (const status of await statuses!) {
          assert.equal(status.dispatchBlocked, false)
          assert.deepEqual(status.dispatchRollbacks, [{ planId: id, attemptId }])
          if (role === 'task') assert.equal(status.lastPlan?.state, 'shadow')
          else {
            assert.equal(status.workflow?.id, workflowId)
            assert.equal(status.workflow!.dispatchIntent, undefined)
            assert.equal(planState(status.workflow!), 'shadow')
            assert.equal(runState(status.workflow!), role === 'step' ? 'planned' : 'shadow')
          }
        }
        if (role === 'task') {
          const newer = await request('plan')
          const status: Status = await request('status')
          assert.equal(status.lastPlan?.id, newer.id)
          assert.notEqual(newer.id, id)
          assert.equal(status.dispatchBlocked, false)
          assert.deepEqual(status.dispatchRollbacks, [{ planId: id, attemptId }])
        }
        assert.equal(await launchCount(), setupLaunches)
        const retried = await retry()
        assert.equal(role === 'task' ? retried.state : runState(retried), 'submitted')
      } else {
        // Recover from the adjacent worktree first, before touching the orphan's journal.
        assert.equal((await request('status', 'sibling')).dispatchBlocked, false)
        const status: Status = await request('status')
        assert.equal(status.dispatchBlocked, true)
        if (role === 'task') assert.equal(status.lastPlan?.state, 'dispatch_pending')
        else {
          assert.equal(runState(status.workflow!), 'dispatch_pending')
          assert.deepEqual(status.workflow!.dispatchIntent, { planId: id })
        }
        assert.equal(status.dispatchRollbacks, undefined)
        const error = role === 'task' ? 'plan_not_launchable' : role === 'coordinator' ? 'workflow_not_ready' : 'workflow_running'
        assert.deepEqual(await retry(), { error })
        assert.equal(await launchCount(), setupLaunches + 1)
        assert.equal((await request('launch', 'sibling')).state, 'submitted')
        assert.equal((await request('status')).dispatchBlocked, true)
      }
      if (beforeBoundary) assert.deepEqual((await request('status')).dispatchRollbacks, [{ planId: id, attemptId }])
      assert.equal(await launchCount(), setupLaunches + (beforeBoundary ? 1 : 2))
      await assert.rejects(stat(lock), { code: 'ENOENT' })
    } finally { await rm(home, { recursive: true, force: true }) }
  })
})
