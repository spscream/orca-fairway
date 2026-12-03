import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, symlink, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { NativeRuntime } from '../src/core/runtime.ts'
import { PrivateArtifacts } from '../src/core/artifacts.ts'
import { DEFAULT_CONFIG } from '../src/core/config.ts'
import type { Plan } from '../src/core/types.ts'
const workspace = { id: 'synthetic', path: '/synthetic-project', host: 'local' as const }
const plan = { profile: DEFAULT_CONFIG.profiles[0], dispatch: { kind: 'structured', handle: 'orca_session_id:synthetic-session' } } as Plan
test('structured monitoring matches the exact local session, agent and workspace using safe argv', async () => {
  let state = 'done', hostId = 'local', worktreeId = workspace.id
  const runtime = new NativeRuntime({ OPENROUTER_TOKEN: 'synthetic-private' }, async (_file, args, options) => {
    assert.deepEqual(args, ['agent', 'show', 'orca_session_id:synthetic-session', '--environment', 'local', '--json'])
    assert.equal(options.cwd, workspace.path); assert.equal(options.timeout, 5000); assert.equal(options.env.OPENROUTER_TOKEN, undefined)
    return { code: 0, stdout: JSON.stringify({ ok: true, result: { orcaSessionId: 'synthetic-session', places: [{ agent: 'codex', hostId, worktreeId, state, lastAssistantMessage: 'private-output-marker' }] } }) }
  })
  assert.equal(await runtime.observe(plan, workspace), 'done')
  worktreeId = 'other-repo::' + workspace.path
  assert.equal(await runtime.observe(plan, workspace), 'unknown')
  worktreeId = 'folder:' + workspace.id
  assert.equal(await runtime.observe(plan, workspace), 'done')
  state = 'working'; assert.equal(await runtime.observe(plan, workspace), 'working')
  state = 'waiting'; assert.equal(await runtime.observe(plan, workspace), 'blocked')
  hostId = 'other'; assert.equal(await runtime.observe(plan, workspace), 'unknown')
})
test('structured monitoring resolves the exact stable Orca identity to the legacy worktree ID', async () => {
  const identity = 'wt2:local:00000000-0000-4000-8000-000000000001'
  const target = { ...workspace, id: 'identity:' + identity }
  const treeId = 'repo-id::' + target.path
  const place = { agent: 'codex', hostId: 'local', worktreeId: treeId, state: 'done' }
  const tree = { id: treeId, repoId: 'repo-id', hostId: 'local', path: target.path, identity: { key: identity, executionHostId: 'local' } }
  let resolved = tree, places = [place], sessionId = 'synthetic-session'
  const runtime = new NativeRuntime({}, async (_file, args, options) => {
    assert.equal(options.cwd, target.path)
    if (args[0] === 'agent') {
      assert.deepEqual(args, ['agent', 'show', 'orca_session_id:synthetic-session', '--environment', 'local', '--json'])
      return { code: 0, stdout: JSON.stringify({ ok: true, result: { orcaSessionId: sessionId, places } }) }
    }
    assert.deepEqual(args, ['worktree', 'show', '--worktree', target.id, '--environment', 'local', '--json'])
    return { code: 0, stdout: JSON.stringify({ ok: true, result: { worktree: resolved } }) }
  })
  assert.equal(await runtime.observe(plan, target), 'done')
  places = [{ ...place, state: 'working' }]
  assert.equal(await runtime.observe(plan, target), 'working')
  places = [{ ...place, worktreeId: target.id }]
  assert.equal(await runtime.observe(plan, target), 'done')
  places = [{ ...place, worktreeId: target.id }, place]
  assert.equal(await runtime.observe(plan, target), 'unknown')
  places = [{ ...place, worktreeId: 'other-repo::' + target.path }]
  assert.equal(await runtime.observe(plan, target), 'unknown')
  places = [place]
  resolved = { ...tree, identity: { ...tree.identity, key: 'wt2:local:other' } }
  assert.equal(await runtime.observe(plan, target), 'unknown')
  resolved = { ...tree, path: '/another-project' }
  assert.equal(await runtime.observe(plan, target), 'unknown')
  resolved = { ...tree, hostId: 'remote' }
  assert.equal(await runtime.observe(plan, target), 'unknown')
  resolved = tree; sessionId = 'another-session'
  assert.equal(await runtime.observe(plan, target), 'unknown')
})
test('terminal monitoring accepts only a matching idle wait without a blocked reason', async () => {
  let blockedReason: string | null = null, satisfied = true
  const runtime = new NativeRuntime({}, async (_file, args) => {
    assert.ok(args.includes('tui-idle')); assert.ok(args.includes('1')); assert.ok(!args.includes('read'))
    return { code: 0, stdout: JSON.stringify({ ok: true, result: { wait: { handle: 'term_synthetic', condition: 'tui-idle', satisfied, blockedReason } } }) }
  })
  const terminal = { ...plan, dispatch: { kind: 'terminal', handle: 'term_synthetic' } } as Plan
  assert.equal(await runtime.observe(terminal, workspace), 'done')
  blockedReason = 'permission'; assert.equal(await runtime.observe(terminal, workspace), 'blocked')
  blockedReason = null; satisfied = false; assert.equal(await runtime.observe(terminal, workspace), 'working')
})
test('result artifacts reject traversal, symlinks and oversized files', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'fairway-result-'))), artifacts = new PrivateArtifacts(join(directory, 'private')), id = randomUUID(), token = randomUUID()
  try {
    await artifacts.create(id); const file = await artifacts.createResult(id, 'synthetic', token)
    assert.equal(await artifacts.readResult(id, 'synthetic', token), null)
    await assert.rejects(artifacts.createResult(id, '../outside', token), /invalid_step_result/)
    await writeFile(file, 'x'.repeat(8193)); await assert.rejects(artifacts.readResult(id, 'synthetic', token), /invalid_step_result/)
    await rm(file); await symlink(join(directory, 'outside'), file)
    await assert.rejects(artifacts.readResult(id, 'synthetic', token), /artifact_path_refused/)
  } finally { await rm(directory, { recursive: true, force: true }) }
})
