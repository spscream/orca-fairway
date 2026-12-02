import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_CONFIG } from '../../src/core/config.ts'
import type { Plan } from '../../src/core/types.ts'
import type { Workflow } from '../../src/core/workflow.ts'

const [directory, mode, workspaceId = 'original', id = randomUUID(), attemptId = randomUUID(), role = 'task'] = process.argv.slice(2)
const targets = ['original', 'sibling'].map(id => ({ id, path: join(directory, id), host: 'local' as const }))
const workspace = targets.find(row => row.id === workspaceId)!
const task = 'Synthetic task'
const storage = join(directory, 'host-storage.json')
const read = () => JSON.parse(readFileSync(storage, 'utf8'))
const handlers = new Map<string, (params?: unknown) => Promise<unknown>>()
let planId = id, workflowId: string | undefined
function park() {
  writeSync(1, JSON.stringify({ parked: mode, id: planId, workflowId, attemptId }) + '\n')
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
}

// Load the manifest entrypoint with an isolated HOME, native CLI stubs and a host stub.
const url = new URL('../../src/worker.ts', import.meta.url).href
const { default: activate, deactivate } = await import(url)
await activate({
  storage: {
    keys: async () => Object.keys(read()),
    get: async (key: string) => read()[key] ?? null,
    set: async (key: string, value: unknown) => {
      if (mode === 'pre_call' && key === 'audit' && (value as { state: string }[]).at(-1)?.state === 'dispatch_pending') park()
      if (mode === 'pre_intent' && key === 'workflow:' + workflowId && (value as Workflow).dispatchIntent?.planId === planId) park()
      if (mode === 'on_boundary' && key === 'plan:' + planId && (value as Plan).state === 'submitted') park()
      const next = storage + '.' + process.pid
      writeFileSync(next, JSON.stringify({ ...read(), [key]: value }))
      renameSync(next, storage)
    },
  },
  settings: {
    get: async () => ({ execution: true }),
    onDidChange: () => ({ dispose() {} }),
  },
  secrets: { get: async () => null },
  host: { call: async (name: string) => name === 'workspace.readContext' ? { workspaceId } : {
    truncated: false, workspaces: targets.map(t => ({ ...t, kind: 'worktree', hostId: 'local', name: t.id })),
  } },
  panels: { handle: (name: string, handler: (params?: unknown) => Promise<unknown>) => handlers.set(name, handler) },
  commands: { register() {} },
})

const request = (name: string, params?: unknown) => handlers.get('fairway.' + name)!(params)
const action = (action: string, id: string, stepId?: string) => request('workflow.action', { target: workspace, id, action, stepId, attemptId }) as Promise<Workflow>
const launch = (id: string) => role === 'task' ? request('launch', { id, target: workspace, task, attemptId })
  : role === 'coordinator' ? action('launchCoordinator', id) : action('launch', id, 'first')
try {
  let result: unknown
  if (mode === 'status') result = await request('status')
  else if (mode === 'retry') result = await launch(id)
  else if (role === 'task') {
    result = await request('plan', { id, target: workspace, task, agent: 'codex' })
    if (mode !== 'plan') result = await launch(id)
  } else {
    const w = await request('workflow.create', { target: workspace, task, profileId: DEFAULT_CONFIG.fallback }) as Workflow
    workflowId = w.id
    if (role === 'step') {
      const coordinator = await action('launchCoordinator', w.id)
      if (coordinator.coordinator.state !== 'submitted') throw new Error('synthetic coordinator did not submit')
      writeFileSync(w.artifact, JSON.stringify({
        version: 1, coordinatorPlanId: w.coordinator.id, summary: 'Synthetic analysis', assumptions: [], questions: [], sources: [],
        steps: [{ id: 'first', title: 'First', instructions: 'Perform a synthetic check.', acceptance: 'Check passes.', context: '',
          routingBrief: 'Synthetic check.', allowedAgents: ['codex'], dependsOn: [] }],
      }))
      await action('read', w.id)
      await action('approve', w.id)
      planId = (await action('route', w.id, 'first')).runs.first!.plan!.id
    } else planId = w.coordinator.id
    result = await launch(w.id)
  }
  console.log(JSON.stringify(result))
} catch (error) {
  console.log(JSON.stringify({ error: (error as Error).message }))
} finally { await deactivate() }
