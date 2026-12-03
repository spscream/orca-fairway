import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel.tsx'
import { DEFAULT_CONFIG, validateConfig } from './core/config.ts'
import type { Plan } from './core/types.ts'
import type { Status } from './protocol.ts'
import type { AutomaticReason, Workflow } from './core/workflow.ts'
import { locales, translate } from './core/i18n.ts'
const example: Plan = { id: 'a'.repeat(36), profile: DEFAULT_CONFIG.profiles[0]!, reason: 'offline', confidence: null, createdAt: 1, expiresAt: 9999999999999, configHash: '', taskHash: '', workspaceHash: '', evidence: { verified: true, source: 'synthetic_metadata' }, costUsd: null, reservedMicrousd: 0, state: 'shadow', observedModel: null, observedEffort: null }
function status(execution = false): Status { return { config: { ...DEFAULT_CONFIG, execution }, ledger: { calls: 0, reservedMicrousd: 0 }, keyPresent: false, workspace: { id: 'synthetic', path: '/synthetic-project', name: 'Synthetic project' }, lastPlan: null, dispatchBlocked: false, bridgePath: null, workflow: null, balance: null } }
test('the isolated panel hides Pi controls and restores a usable tab from a Pi draft', async () => {
  const host = mockHost({ requests: { 'fairway.status': () => ({ ...status(), piAvailable: false }) } })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'pi' }, workspace: { agentDraft: 'pi' } } })
  try {
    assert.equal(view.find({ label: /Pi Auto/, type: 'IconButton' }), null)
    assert.equal(view.find({ label: 'Local Pi decision service' }), null)
    const agent = view.find({ label: 'Agent', type: 'Select' })
    assert.equal(agent?.props.value, 'codex')
    assert.equal((agent?.props.options as { value: string }[]).some(option => option.value === 'pi'), false)
    await view.press({ label: 'Settings', type: 'IconButton' })
    const profile = view.find({ label: 'Profile agent', type: 'Select' })
    assert.equal((profile?.props.options as { value: string }[]).some(option => option.value === 'pi'), false)
    await view.toggle({ label: 'Profile templates', type: 'Collapsible' })
    assert.equal(view.find({ text: 'Add template · pi-tools' }), null)
    assert.ok(view.find({ label: 'Allow paid JEV requests', type: 'Switch' }))
    assert.deepEqual(view.errors, [])
  } finally { await view.unmount() }
})
test('panel defaults to shadow and picking a profile never launches', async () => {
  let launches = 0
  const host = mockHost({ requests: { 'fairway.status': () => status(), 'fairway.plan': () => example, 'fairway.cancel': () => ({ cancelled: true }), 'fairway.launch': () => { launches++; return { ...example, state: 'submitted' } } } })
  const view = await mount(panel, { host })
  await view.type({ label: 'Task description' }, 'Synthetic task')
  await view.press({ text: 'Select profile' })
  assert.equal(view.find({ text: 'Launch through Orca' })?.props.disabled, true)
  assert.equal(launches, 0)
  assert.deepEqual(view.errors, []); assert.deepEqual(view.refusals, []); await view.unmount()
})
test('editing a task cancels a previous decision', async () => {
  let cancels = 0
  const host = mockHost({ requests: { 'fairway.status': () => status(), 'fairway.plan': () => example, 'fairway.cancel': () => { cancels++; return { cancelled: true } } } })
  const view = await mount(panel, { host })
  await view.type({ label: 'Task description' }, 'Synthetic task'); await view.press({ text: 'Select profile' })
  await view.type({ label: 'Task description' }, ' changed')
  assert.equal(cancels, 1); assert.equal(view.find({ text: 'Launch through Orca' }), null)
  assert.deepEqual(view.errors, []); await view.unmount()
})
test('settings form saves modes and dollar limits without JSON editing or execution', async () => {
  let saved: any = null, launches = 0
  const host = mockHost({ requests: {
    'fairway.status': () => status(),
    'fairway.config': ({ config }) => { saved = validateConfig(JSON.parse(config)); return { ...status(), config: saved } },
    'fairway.launch': () => { launches++; return example }
  } })
  const view = await mount(panel, { host })
  await view.press({ label: 'Settings', type: 'IconButton' })
  assert.equal(view.find({ label: 'Settings JSON' }), null)
  await view.toggle({ label: 'Allow paid JEV requests' })
  await view.toggle({ label: 'Allow explicit execution through Orca' })
  await view.type({ label: 'Total JEV budget, USD' }, '0,25', { replace: true })
  await view.type({ label: 'JEV attempt limit' }, '8', { replace: true })
  assert.equal(Boolean(saved), false)
  await view.press({ text: 'Save settings' })
  assert.equal(saved.live, true); assert.equal(saved.execution, true)
  assert.equal(saved.budgetMicrousd, 250000); assert.equal(saved.maxCalls, 8)
  assert.equal(launches, 0); assert.deepEqual(view.errors, []); assert.deepEqual(view.refusals, [])
  await view.unmount()
})
test('profile editor adds an exact Cursor alias, renames fallback and removes it safely', async () => {
  let saved: any = null
  const host = mockHost({ requests: { 'fairway.status': () => status(), 'fairway.config': ({ config }) => { saved = validateConfig(JSON.parse(config)); return { ...status(), config: saved } } } })
  const view = await mount(panel, { host })
  await view.press({ label: 'Settings', type: 'IconButton' }); await view.press({ text: 'Add profile' })
  await view.select({ label: 'Profile agent' }, 'cursor')
  assert.equal(view.find({ label: 'Profile effort' }), null)
  await view.type({ label: 'Profile model' }, 'synthetic-high', { replace: true })
  await view.type({ label: 'When to choose this profile' }, 'Synthetic task class', { replace: true })
  await view.press({ text: 'Use as fallback' })
  await view.type({ label: 'Profile ID' }, 'cursor-test', { replace: true })
  await view.press({ text: 'Save settings' })
  assert.equal(saved.fallback, 'cursor-test'); assert.equal(saved.profiles[3].effort, null)
  assert.equal(saved.profiles[3].model, 'synthetic-high')
  assert.ok(JSON.stringify(view.tree()).includes('Profile to edit · cursor-test'))
  await view.press({ text: 'Delete profile' })
  await view.press({ text: 'Save settings' })
  assert.equal(saved.profiles.length, 3); assert.equal(saved.fallback, 'routine')
  assert.deepEqual(view.errors, []); await view.unmount()
})
test('form rejects excessive budgets before saving and backend rejects an injected model', async () => {
  let saves = 0
  const host = mockHost({ requests: { 'fairway.status': () => status(), 'fairway.config': ({ config }) => { saves++; validateConfig(JSON.parse(config)); return status() } } })
  const view = await mount(panel, { host }); await view.press({ label: 'Settings', type: 'IconButton' })
  for (const text of ['10000000000', '-1', 'NaN', '0.0000001']) {
    await view.type({ label: 'Total JEV budget, USD' }, text, { replace: true }); await view.press({ text: 'Save settings' })
  }
  assert.equal(saves, 0)
  await view.type({ label: 'Total JEV budget, USD' }, '0.1', { replace: true })
  await view.type({ label: 'Profile model' }, 'synthetic; touch /tmp/no', { replace: true })
  await view.press({ text: 'Save settings' })
  assert.equal(saves, 1); assert.ok(view.find({ text: 'Enter an exact model ID without spaces or commands.' }))
  assert.deepEqual(view.errors, []); await view.unmount()
})
test('changing the Pi model or effort clears operator confirmation', async () => {
  const view = await mount(panel, { host: mockHost({ requests: { 'fairway.status': () => status() } }) })
  await view.press({ label: 'Settings', type: 'IconButton' }); await view.select({ label: 'Profile agent' }, 'pi')
  await view.type({ label: 'Profile model' }, 'synthetic/model', { replace: true })
  await view.toggle({ label: 'I verified this pair in Pi' })
  assert.equal(view.valueOf({ label: 'I verified this pair in Pi' }), true)
  await view.select({ label: 'Profile effort' }, 'high')
  assert.equal(view.valueOf({ label: 'I verified this pair in Pi' }), false)
  await view.toggle({ label: 'I verified this pair in Pi' })
  await view.type({ label: 'Profile model' }, 'synthetic/other-model', { replace: true })
  assert.equal(view.valueOf({ label: 'I verified this pair in Pi' }), false)
  assert.deepEqual(view.errors, []); await view.unmount()
})
test('workflow preparation never launches a coordinator automatically', async () => {
  let prepares = 0, actions = 0, workflow: any = null
  const host = mockHost({ requests: {
    'fairway.status': () => ({ ...status(), workflow }),
    'fairway.workflow.create': () => { prepares++; workflow = { id: 'a'.repeat(36), task: 'Synthetic', workspace: { id: 'synthetic', path: '/synthetic-project', host: 'local' }, artifact: '/synthetic-private/analysis.json', coordinatorTask: 'Synthetic', coordinator: example, analysis: null, approvedHash: null, cancelled: false, runs: {} }; return workflow },
    'fairway.workflow.action': () => { actions++; throw new Error('must not run automatically') }
  } })
  const view = await mount(panel, { host }); await view.press({ label: 'Workflow', type: 'IconButton' })
  await view.type({ label: 'Coordinator task' }, 'Synthetic https://example.invalid/docs')
  await view.press({ text: 'Prepare analysis' })
  assert.equal(prepares, 1); assert.equal(actions, 0)
  assert.equal(view.find({ text: 'Launch coordinator through Orca' })?.props.disabled, true)
  assert.deepEqual(view.errors, []); assert.deepEqual(view.refusals, []); await view.unmount()
})
test('all host locales translate settings and workflow controls without changing user data or executing', async () => {
  for (const locale of locales) {
    let requests = 0
    const config = structuredClone(DEFAULT_CONFIG)
    config.profiles[0]!.description = 'USER-AUTHORED-MARKER'
    const host = mockHost({ requests: {
      'fairway.status': () => ({ ...status(), config }),
      'fairway.plan': () => { requests++; return example },
      'fairway.workflow.create': () => { requests++; throw new Error('not expected') }
    } })
    const tr = (message: Parameters<typeof translate>[1]) => translate(locale, message)
    const view = await mount(panel, { host, locale })
    await view.press({ label: tr('Settings'), type: 'IconButton' })
    assert.equal(view.valueOf({ label: tr('When to choose this profile') }), 'USER-AUTHORED-MARKER')
    assert.ok(view.find({ text: tr('Save settings') }))
    await view.type({ label: tr('Total JEV budget, USD') }, '-1', { replace: true })
    await view.press({ text: tr('Save settings') })
    assert.ok(view.find({ text: tr('Budget must be nonnegative, with up to 6 decimal places.') }))
    await view.press({ label: tr('Workflow'), type: 'IconButton' })
    assert.ok(view.find({ label: tr('Coordinator task') }))
    assert.equal(view.find({ text: tr('Prepare analysis') })?.props.disabled, true)
    assert.equal(requests, 0, locale)
    assert.deepEqual(view.errors, [], locale); assert.deepEqual(view.refusals, [], locale)
    await view.unmount()
  }
})
test('balance refresh is explicit and a restricted account never displays fabricated zero funds', async () => {
  let requests = 0
  const host = mockHost({ requests: {
    'fairway.status': () => ({ ...status(), keyPresent: true }),
    'fairway.balance': () => { requests++; return { account: { state: 'restricted', remainingUsd: null }, key: { state: 'available', remainingUsd: 4 }, checkedAt: Date.now() } }
  } })
  const view = await mount(panel, { host })
  try {
    assert.equal(requests, 0)
    assert.equal(view.find({ text: 'Refresh balance' }), null)
    await view.press({ text: 'OpenRouter balance · —' })
    assert.equal(requests, 0)
    await view.press({ text: 'Refresh balance' }); assert.equal(requests, 1)
    const tree = JSON.stringify(view.tree())
    assert.ok(tree.includes('Management key required')); assert.ok(tree.includes('$4.0000'))
    assert.ok(tree.includes('Account balance'))
    assert.ok(tree.includes('Key limit remaining'))
    await view.press({ label: 'Settings', type: 'IconButton' })
    assert.ok(view.find({ text: 'OpenRouter balance · —' }))
    assert.equal(view.find({ text: 'Refresh balance' }), null)
    assert.ok(!tree.includes('$0.0000'))
    assert.deepEqual(view.errors, []); assert.deepEqual(view.refusals, [])
  } finally { await view.unmount() }
})
test('a wrapped analysis error shows the actionable message rather than the generic failure', async () => {
  const workflow: Workflow = { id: 'a'.repeat(36), task: 'Synthetic', workspace: { id: 'synthetic', path: '/synthetic-project', host: 'local' }, artifact: '/synthetic-private/analysis.json', coordinatorTask: 'Synthetic', coordinator: example, analysis: null, approvedHash: null, cancelled: false, runs: {} }
  const host = mockHost({ requests: { 'fairway.status': () => ({ ...status(), workflow }), 'fairway.workflow.action': input => { assert.equal(Object.hasOwn(input, 'stepId'), false); throw Object.assign(new Error('Plugin request failed: analysis_not_found'), { code: 'analysis_not_found' }) } } })
  const view = await mount(panel, { host }); await view.press({ label: 'Workflow', type: 'IconButton' })
  await view.press({ text: 'Read coordinator analysis' })
  assert.ok(view.find({ text: 'The coordinator has not written the analysis file yet.' })); assert.deepEqual(view.errors, [])
  await view.unmount()
})
test('refreshing an unverified coordinator enables its launch without dispatching it', async () => {
  let actions = 0
  let workflow: Workflow = { id: 'a'.repeat(36), task: 'Synthetic', workspace: { id: 'synthetic', path: '/synthetic-project', host: 'local' }, artifact: '/synthetic-private/analysis.json', coordinatorTask: 'Synthetic', coordinator: { ...example, evidence: { verified: false, source: 'codex_catalog_version_mismatch' } }, analysis: null, approvedHash: null, cancelled: false, runs: {} }
  const host = mockHost({ requests: {
    'fairway.status': () => ({ ...status(true), workflow }),
    'fairway.workflow.action': input => { actions++; assert.equal(input.action, 'refreshCoordinator'); assert.equal(Object.hasOwn(input, 'stepId'), false); workflow = { ...workflow, coordinator: example }; return workflow }
  } })
  const view = await mount(panel, { host }); await view.press({ label: 'Workflow', type: 'IconButton' })
  assert.equal(view.find({ text: 'Launch coordinator through Orca' })?.props.disabled, true)
  await view.press({ text: 'Refresh coordinator profile' })
  assert.equal(view.find({ text: 'Launch coordinator through Orca' })?.props.disabled, false); assert.equal(actions, 1)
  assert.deepEqual(view.errors, []); assert.deepEqual(view.refusals, []); await view.unmount()
})
test('failed analysis read shows safe field diagnostics; a successful retry clears both errors', async () => {
  let reads = 0, inspections = 0
  let workflow: Workflow = { id: 'a'.repeat(36), task: 'Synthetic', workspace: { id: 'synthetic', path: '/synthetic-project', host: 'local' }, artifact: '/synthetic-private/analysis.json', coordinatorTask: 'Synthetic', coordinator: example, analysis: null, approvedHash: null, cancelled: false, runs: {} }
  const host = mockHost({ requests: {
    'fairway.status': () => ({ ...status(), workflow }),
    'fairway.workflow.action': input => {
      assert.equal(input.action, 'read'); reads++
      if (reads === 1) throw Object.assign(new Error('invalid_analysis'), { code: 'invalid_analysis' })
      workflow = { ...workflow, analysis: { version: 1, summary: 'Synthetic loaded analysis', assumptions: [], questions: [], sources: [], steps: [] } }; return workflow
    },
    'fairway.workflow.inspect': input => { assert.equal(input.id, workflow.id); inspections++; return { valid: false, issue: { path: 'sources', rule: 'items', actual: 33, limit: 32 } } }
  } })
  const view = await mount(panel, { host }); await view.press({ label: 'Workflow', type: 'IconButton' })
  await view.press({ text: 'Read coordinator analysis' }); assert.equal(inspections, 1)
  assert.ok(JSON.stringify(view.tree()).includes('Analysis validation details')); assert.ok(JSON.stringify(view.tree()).includes('sources'))
  await view.press({ text: 'Read coordinator analysis' }); assert.equal(reads, 2)
  assert.ok(!JSON.stringify(view.tree()).includes('Analysis validation details'))
  assert.ok(!JSON.stringify(view.tree()).includes('Operation stopped'))
  assert.deepEqual(view.errors, []); await view.unmount()
})

test('F01: every locale saves the none option as the machine value', async () => {
  for (const locale of locales) {
    let effort: unknown
    const tr = (m: Parameters<typeof translate>[1]) => translate(locale, m)
    const view = await mount(panel, { locale, host: mockHost({ requests: {
      'fairway.status': () => status(),
      'fairway.config': ({ config }) => { const c = validateConfig(JSON.parse(config)); effort = c.profiles[0]!.effort; return { ...status(), config: c } }
    } }) })
    await view.press({ label: tr('Settings'), type: 'IconButton' })
    await view.select({ label: tr('Profile effort') }, 'none')
    await view.press({ text: tr('Save settings') })
    assert.equal(effort, 'none', locale); assert.deepEqual(view.errors, []); await view.unmount()
  }
})
test('F02: empty save cannot delete a key; explicit delete is separate and confirmed', async () => {
  const keys: string[] = []
  const view = await mount(panel, { host: mockHost({ requests: {
    'fairway.status': () => ({ ...status(), keyPresent: true }),
    'fairway.key': ({ key }) => { keys.push(key); return { present: !!key } }
  } }) })
  await view.press({ label: 'Settings', type: 'IconButton' })
  assert.equal(view.find({ text: 'Save key' })?.props.disabled, true)
  assert.equal(keys.length, 0)
  await view.type({ label: 'OpenRouter key' }, 'SYNTHETIC-KEY')
  await view.press({ text: 'Save key' }); assert.deepEqual(keys, ['SYNTHETIC-KEY'])
  assert.equal(view.valueOf({ label: 'OpenRouter key' }), '')
  assert.ok(view.find({ text: 'Key updated' }))
  await view.press({ text: 'Delete key' }); assert.deepEqual(keys, ['SYNTHETIC-KEY', ''])
  assert.ok(!JSON.stringify(view.persisted).includes('SYNTHETIC-KEY')); await view.unmount()
})
test('F03: workspace drafts survive remount, secrets do not, and clear removes drafts', async () => {
  const host = mockHost({ requests: { 'fairway.status': () => status() } })
  let view = await mount(panel, { host })
  await view.type({ label: 'Task description' }, 'LOCAL-DRAFT')
  await view.press({ label: 'Workflow', type: 'IconButton' }); await view.type({ label: 'Coordinator task' }, 'COORDINATOR-DRAFT')
  await view.press({ label: 'Settings', type: 'IconButton' })
  await view.type({ label: 'Total JEV budget, USD' }, '0.25', { replace: true })
  await view.type({ label: 'OpenRouter key' }, 'SECRET-DRAFT')
  const persisted = view.persisted; assert.ok(!JSON.stringify(persisted).includes('SECRET-DRAFT'))
  await view.unmount(); view = await mount(panel, { host, persisted })
  assert.equal(view.valueOf({ label: 'Total JEV budget, USD' }), '0.25')
  assert.equal(view.valueOf({ label: 'OpenRouter key' }), '')
  await view.press({ label: 'Task', type: 'IconButton' }); assert.equal(view.valueOf({ label: 'Task description' }), 'LOCAL-DRAFT')
  await view.press({ label: 'Workflow', type: 'IconButton' }); assert.equal(view.valueOf({ label: 'Coordinator task' }), 'COORDINATOR-DRAFT')
  await view.press({ label: 'Settings', type: 'IconButton' }); await view.press({ text: 'Clear drafts' })
  const cleared = view.persisted; await view.unmount()
  view = await mount(panel, { host, persisted: cleared })
  assert.equal(view.valueOf({ label: 'Total JEV budget, USD' }), '0.1')
  await view.press({ label: 'Task', type: 'IconButton' }); assert.equal(view.valueOf({ label: 'Task description' }), '')
  await view.press({ label: 'Workflow', type: 'IconButton' }); assert.equal(view.valueOf({ label: 'Coordinator task' }), '')
  await view.unmount()
})
test('F04/F05: restored plans are read only; lost launch responses stay blocked through refresh and remount', async () => {
  let launches = 0
  const host = mockHost({ requests: {
    'fairway.status': () => ({ ...status(true), lastPlan: example }), 'fairway.plan': () => example,
    'fairway.cancel': () => ({ cancelled: true }),
    'fairway.launch': () => { launches++; throw new Error('synthetic timeout') }
  } })
  let view = await mount(panel, { host })
  assert.equal(view.find({ text: 'Launch through Orca' })?.props.disabled, true)
  await view.type({ label: 'Task description' }, 'Synthetic'); await view.press({ text: 'Select profile' })
  assert.equal(view.find({ text: 'Launch through Orca' })?.props.disabled, false)
  await view.press({ text: 'Launch through Orca' })
  assert.equal(launches, 1); assert.equal(view.find({ text: 'Launch through Orca' })?.props.disabled, true)
  await view.press({ text: 'Refresh status' })
  assert.equal(view.find({ text: 'Launch through Orca' })?.props.disabled, true)
  assert.equal(view.find({ text: 'Select profile' })?.props.disabled, true)
  const persisted = view.persisted; await view.unmount(); view = await mount(panel, { host, persisted })
  assert.equal(view.find({ text: 'Launch through Orca' })?.props.disabled, true)
  assert.ok(JSON.stringify(view.tree()).includes('The dispatch outcome is unknown. Inspect Orca'))
  assert.equal(launches, 1); await view.unmount()
})
test('a returned unknown launch outcome blocks fresh routing after a remount', async () => {
  let launches = 0, routes = 0
  const unknown = { ...example, state: 'dispatch_unknown' as const }
  const host = mockHost({ requests: {
    'fairway.status': () => ({ ...status(true), lastPlan: launches ? unknown : null, dispatchBlocked: launches > 0 }),
    'fairway.plan': () => { routes++; return example },
    'fairway.cancel': () => ({ cancelled: true }),
    'fairway.launch': () => { launches++; return unknown },
  } })
  let view = await mount(panel, { host })
  await view.type({ label: 'Task description' }, 'Synthetic'); await view.press({ text: 'Select profile' })
  await view.press({ text: 'Launch through Orca' })
  assert.equal(view.find({ text: 'Select profile' })?.props.disabled, true)
  await view.unmount(); view = await mount(panel, { host })
  assert.equal(view.find({ text: 'Launch through Orca' })?.props.disabled, true)
  await view.type({ label: 'Task description' }, 'Synthetic')
  assert.equal(view.find({ text: 'Select profile' })?.props.disabled, true)
  await view.press({ label: 'Workflow', type: 'IconButton' })
  await view.type({ label: 'Coordinator task' }, 'Synthetic')
  assert.equal(view.find({ text: 'Prepare analysis' })?.props.disabled, true)
  assert.equal(view.find({ text: 'Run to result' })?.props.disabled, true)
  assert.equal(routes, 1); assert.equal(launches, 1)
  await view.unmount()
})
test('Task unlocks only after a fresh status proves rollback for the matching attempt', async () => {
  let attempt: string | undefined, launches = 0
  let rollback: NonNullable<Status['dispatchRollbacks']>[number] | undefined, blocked = false
  let lastPlan = example
  const view = await mount(panel, { host: mockHost({ requests: {
    'fairway.status': () => ({ ...status(true), lastPlan, dispatchBlocked: blocked, ...(rollback ? { dispatchRollbacks: [rollback] } : {}) }),
    'fairway.plan': () => example,
    'fairway.launch': input => {
      attempt = input.attemptId
      launches++
      throw new Error('synthetic timeout')
    },
  } }) })
  await view.type({ label: 'Task description' }, 'Synthetic')
  await view.press({ text: 'Select profile' })
  await view.press({ text: 'Launch through Orca' })
  assert.ok(attempt)
  assert.equal(view.find({ text: 'Launch through Orca' })?.props.disabled, true)
  rollback = { planId: example.id, attemptId: 'previous-attempt' }
  await view.press({ text: 'Refresh status' })
  assert.equal(view.find({ text: 'Select profile' })?.props.disabled, true)
  rollback.attemptId = attempt!
  blocked = true
  await view.press({ text: 'Refresh status' })
  assert.equal(view.find({ text: 'Launch through Orca' })?.props.disabled, true)
  blocked = false
  lastPlan = { ...example, state: 'dispatch_pending' }
  await view.press({ text: 'Refresh status' })
  assert.equal(view.find({ text: 'Select profile' })?.props.disabled, true)
  lastPlan = example
  await view.press({ text: 'Refresh status' })
  assert.equal(view.find({ text: 'Select profile' })?.props.disabled, false)
  assert.equal(view.find({ text: 'Launch through Orca' })?.props.disabled, false)
  assert.equal(launches, 1)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
test('Task can select again after another dispatch completes when status still proves its rollback', async () => {
  const newer = { ...example, id: 'b3da9d54-c9cf-4ade-8b72-16198429f742' }
  let lastPlan = example, rollback: NonNullable<Status['dispatchRollbacks']>[number] | undefined, blocked = false, routes = 0
  const attempts: { id: string; attemptId?: string }[] = []
  const view = await mount(panel, { host: mockHost({ requests: {
    'fairway.status': () => ({ ...status(true), lastPlan, dispatchBlocked: blocked, dispatchRollbacks: [
      ...(rollback ? [rollback] : []), { planId: newer.id, attemptId: 'newer-attempt' },
    ] }),
    'fairway.plan': () => ++routes === 1 ? example : newer,
    'fairway.cancel': () => ({ cancelled: true }),
    'fairway.launch': ({ id, attemptId }) => {
      attempts.push({ id, attemptId })
      if (id === example.id) throw new Error('synthetic timeout')
      return { ...newer, state: 'dispatch_failed' }
    },
  } }) })
  await view.type({ label: 'Task description' }, 'Synthetic')
  await view.press({ text: 'Select profile' })
  await view.press({ text: 'Launch through Orca' })
  const { attemptId } = attempts[0]!
  assert.ok(attemptId)
  lastPlan = { ...newer, state: 'submitted' }
  for (const proof of [undefined, { planId: example.id, attemptId: 'another-attempt' }, { planId: newer.id, attemptId }]) {
    rollback = proof
    await view.press({ text: 'Refresh status' })
    assert.equal(view.find({ text: 'Select profile' })?.props.disabled, true)
    assert.equal(view.find({ text: 'Launch through Orca' })?.props.disabled, true)
  }
  rollback = { planId: example.id, attemptId }
  blocked = true
  await view.press({ text: 'Refresh status' })
  assert.equal(view.find({ text: 'Select profile' })?.props.disabled, true)
  blocked = false
  await view.press({ text: 'Refresh status' })
  assert.equal(view.find({ text: 'Select profile' })?.props.disabled, false)
  assert.equal(view.find({ text: 'Launch through Orca' })?.props.disabled, true)
  assert.equal(attempts.length, 1)
  await view.press({ text: 'Select profile' })
  await view.press({ text: 'Launch through Orca' })
  assert.equal(attempts.length, 2)
  assert.equal(attempts[1]!.id, newer.id)
  assert.ok(attempts[1]!.attemptId)
  assert.notEqual(attempts[1]!.attemptId, attemptId)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
test('F08: balance errors are local and a successful retry clears them without erasing another error', async () => {
  let reads = 0
  const view = await mount(panel, { host: mockHost({ requests: {
    'fairway.status': () => ({ ...status(), keyPresent: true }),
    'fairway.plan': () => { throw new Error('synthetic failure') },
    'fairway.balance': () => { if (++reads === 1) throw new Error('synthetic failure'); return { account: { state: 'available', remainingUsd: 4 }, key: { state: 'unlimited', remainingUsd: null }, checkedAt: 1 } }
  } }) })
  await view.type({ label: 'Task description' }, 'Synthetic'); await view.press({ text: 'Select profile' })
  await view.press({ label: 'Statistics', type: 'IconButton' })
  await view.press({ text: 'Refresh balance' }); assert.ok(view.find({ text: 'Unable to refresh balance. Try again.' }))
  await view.press({ text: 'Refresh balance' }); assert.equal(view.find({ text: 'Unable to refresh balance. Try again.' }), null)
  assert.ok(JSON.stringify(view.tree()).includes('$4.0000')); assert.ok(JSON.stringify(view.tree()).includes('Operation stopped'))
  for (const label of ['Workflow', 'Task', 'Settings', 'Pi Auto']) {
    await view.press({ label, type: 'IconButton' })
    assert.ok(view.find({ text: 'OpenRouter balance · $4.00' }))
    assert.equal(view.find({ text: 'Refresh balance' }), null)
  }
  assert.equal(reads, 2)
  await view.unmount()
})
test('F09: multibyte task and coordinator inputs block requests before byte limits are exceeded', async () => {
  let requests = 0
  const view = await mount(panel, { host: mockHost({ requests: { 'fairway.status': () => status(), 'fairway.plan': () => { requests++; return example } } }) })
  await view.type({ label: 'Task description' }, 'я'.repeat(4097)); assert.equal(view.find({ text: 'Select profile' })?.props.disabled, true)
  await view.type({ label: 'Task description' }, '😀'.repeat(2048), { replace: true }); assert.equal(view.find({ text: 'Select profile' })?.props.disabled, false)
  await view.press({ label: 'Workflow', type: 'IconButton' }); await view.type({ label: 'Coordinator task' }, 'я'.repeat(4097))
  assert.equal(view.find({ text: 'Prepare analysis' })?.props.disabled, true)
  await view.type({ label: 'Coordinator task' }, 'я'.repeat(1693), { replace: true })
  assert.equal(view.find({ text: 'Prepare analysis' })?.props.disabled, false)
  assert.equal(JSON.stringify(view.tree()).includes('3386'), false)
  assert.equal(requests, 0); await view.unmount()
})
test('F10: a restored audit tab loads events and distinguishes failure from emptiness', async () => {
  let reads = 0
  const host = mockHost({ requests: { 'fairway.status': () => status(), 'fairway.history': () => { if (++reads === 1) throw new Error('synthetic failure'); return { json: '[]' } } } })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'history' } } })
  assert.equal(reads, 1); assert.ok(view.find({ text: 'Unable to load events. Try again.' }))
  // Two refresh buttons exist; the journal one is first in the rendered tree.
  await view.press({ text: 'Refresh status' }); assert.equal(reads, 2); assert.ok(view.find({ text: 'No events yet' }))
  await view.unmount()
})

function auditedWorkflow(state: 'planned' | 'submitted' | 'dispatch_unknown' | 'completed' = 'planned'): Workflow {
  return { id: 'b'.repeat(36), workspace: { id: 'synthetic', path: '/synthetic-project', host: 'local' }, task: 'Synthetic', artifact: '/synthetic/analysis.json', coordinatorTask: 'Synthetic', coordinator: { ...example, state: 'submitted' }, approvedHash: 'approved', cancelled: false,
    analysis: { version: 1, summary: 'Synthetic analysis', assumptions: [], questions: [], sources: [], steps: [
      { id: 'one', title: 'First step', instructions: 'Long synthetic instructions', context: '', acceptance: 'Checks passed', routingBrief: 'Synthetic brief', allowedAgents: ['codex'], dependsOn: [] },
      { id: 'two', title: 'Dependent step', instructions: 'Synthetic', context: '', acceptance: 'Checked', routingBrief: 'Synthetic brief', allowedAgents: ['codex'], dependsOn: ['one'] }
    ] }, runs: { one: { state, plan: { ...example, state: state === 'submitted' ? 'submitted' : state === 'dispatch_unknown' ? 'dispatch_unknown' : 'shadow' }, review: state === 'completed' ? 'Checked' : null }, two: { state: 'waiting', plan: null, review: null } } }
}

function withAutomaticReason(workflow: Workflow, reason: AutomaticReason): Workflow {
  return { ...workflow, automatic: { state: reason === 'legacy_review' ? 'running' : 'paused',
    reason, approvedHash: workflow.approvedHash, configHash: 'synthetic', expiresAt: Date.now() + 100000, dispatches: 1, limit: 2 } }
}

test('a blocked executor after an accepted report shows the current step and reply instruction in Russian', async () => {
  const workflow = withAutomaticReason(auditedWorkflow('completed'), 'agent_blocked')
  workflow.runs.one!.result = { path: '/synthetic/old-result.json', token: 'old' }
  workflow.runs.one!.outcome = { status: 'blocked', summary: 'Synthetic old report', checks: [], questions: ['Synthetic old request'] }
  workflow.runs.two = { state: 'submitted', plan: { ...example, state: 'submitted' }, review: null,
    result: { path: '/synthetic/result.json', token: 'synthetic' } }
  const host = mockHost({ requests: { 'fairway.status': () => ({ ...status(true), workflow }) } })
  const view = await mount(panel, { host, locale: 'ru-RU', persisted: { plugin: { tab: 'workflow' } } })
  try {
    assert.ok(view.find({ type: 'Text', text: 'Шаг, на котором остановилось выполнение: Dependent step (two)' }))
    assert.equal(view.find({ type: 'Text', text: 'Шаг, на котором остановилось выполнение: First step (one)' }), null)
    assert.ok(view.find({ type: 'Text', text: 'Откройте в Orca чат исполнителя этого шага и ответьте на его запрос.' }))
    assert.deepEqual(view.errors, [])
  } finally { await view.unmount() }
})

test('executor reply guidance is neutral after acceptance and generic with competing active candidates', async () => {
  for (const state of ['completed', 'submitted'] as const) {
    const workflow = withAutomaticReason(auditedWorkflow(state), 'agent_blocked')
    workflow.runs.one!.result = { path: '/synthetic/result.json', token: 'synthetic' }
    if (state === 'submitted') workflow.runs.two = { ...workflow.runs.one! }
    const host = mockHost({ requests: { 'fairway.status': () => ({ ...status(true), workflow }) } })
    const view = await mount(panel, { host, persisted: { plugin: { tab: 'workflow' } } })
    try {
      assert.equal(view.find({ type: 'Text', text: /^Blocking step:/ }), null)
      assert.equal(view.find({ type: 'Text', text: 'The executor needs your input. Open its Orca chat.' }), null)
      assert.equal(!!view.find({ type: 'Text', text: 'Check Orca for a request that needs your reply.' }), state === 'submitted')
      if (state === 'completed') {
        assert.ok(view.find({ type: 'Text', text: 'Automatic execution is paused.' }))
        assert.ok(view.find({ type: 'Text', text: 'Continue automatically' }))
        assert.equal(view.find({ type: 'Button', text: 'Continue automatically' })?.props.disabled, false)
      }
      assert.deepEqual(view.errors, [])
    } finally { await view.unmount() }
  }
})

test('an unobserved manual step or a blocked report without questions keeps the workflow summary', async () => {
  for (const blockedReport of [false, true]) {
    const workflow = withAutomaticReason(auditedWorkflow('completed'), 'agent_blocked')
    workflow.runs.two = { state: 'submitted', plan: { ...example, state: 'submitted' }, review: null }
    if (blockedReport) Object.assign(workflow.runs.two, {
      result: { path: '/synthetic/result.json', token: 'synthetic' }, turnEnded: true,
      outcome: { status: 'blocked', summary: 'Synthetic resource is unavailable.', checks: [], questions: [] },
    })
    const host = mockHost({ requests: { 'fairway.status': () => ({ ...status(true), workflow }) } })
    const view = await mount(panel, { host, persisted: { plugin: { tab: 'workflow' } } })
    try {
      assert.ok(view.findAll({ type: 'Callout' }).some(callout => callout.props.title === 'Dependent step'))
      assert.ok(view.find({ type: 'Text', text: 'Automatic execution is paused.' }))
      assert.equal(view.find({ type: 'Text', text: /reply to its request|needs your reply/ }), null)
      assert.deepEqual(view.errors, [])
    } finally { await view.unmount() }
  }
})

test('a report awaiting review identifies its step and uses the existing inspection and acceptance controls', async () => {
  const workflow = withAutomaticReason(auditedWorkflow('submitted'), 'review_required')
  workflow.analysis!.steps[0]!.reviewRequired = true
  workflow.runs.one!.result = { path: '/synthetic/result.json', token: 'synthetic' }
  const actions: string[] = []
  const host = mockHost({ requests: {
    'fairway.status': () => ({ ...status(true), workflow }),
    'fairway.workflow.action': input => {
      assert.equal(input.stepId, 'one')
      if (input.action === 'review') assert.equal(input.review, 'Synthetic review')
      actions.push(input.action)
      return workflow
    }
  } })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'workflow' } } })
  try {
    assert.ok(view.find({ type: 'Text', text: 'Blocking step: First step (one)' }))
    assert.ok(view.find({ type: 'Text', text: 'Open this step, read the executor report, then use the step’s review controls.' }))
    assert.equal(view.find({ type: 'Button', text: 'Continue automatically' })?.props.disabled, true)
    assert.deepEqual(actions, [])
    await view.press({ text: 'Read executor report' })
    await view.type({ label: 'Reviewed result: one' }, 'Synthetic review')
    await view.press({ text: 'Accept result: one' })
    assert.deepEqual(actions, ['inspectResult', 'review'])
    assert.deepEqual(view.errors, [])
  } finally { await view.unmount() }
})

test('legacy review points to the Orca result only until acceptance and then shows the next automatic step', async () => {
  let workflow = withAutomaticReason(auditedWorkflow('submitted'), 'legacy_review')
  const host = mockHost({ requests: {
    'fairway.status': () => ({ ...status(true), workflow }),
    'fairway.workflow.action': input => {
      assert.equal(input.action, 'review')
      assert.equal(input.stepId, 'one')
      workflow = { ...workflow, runs: { ...workflow.runs, one: { ...workflow.runs.one!, state: 'completed', review: input.review! } } }
      return workflow
    },
  } })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'workflow' } } })
  try {
    assert.ok(view.find({ type: 'Text', text: 'Blocking step: First step (one)' }))
    assert.ok(view.find({ type: 'Text', text: 'Read the result in the executor’s Orca chat, then use the step’s review controls.' }))
    assert.equal(view.find({ text: 'Read executor report' }), null)
    await view.type({ label: 'Reviewed result: one' }, 'Synthetic review')
    assert.equal(view.find({ text: 'Accept result: one' })?.props.disabled, false)
    await view.press({ text: 'Accept result: one' })
    assert.ok(view.find({ type: 'Text', text: 'Preparing the next step.' }))
    assert.equal(view.find({ type: 'Text', text: /^Blocking step:/ }), null)
    assert.equal(view.find({ type: 'Text', text: 'Check the workflow for a result awaiting review and use the available review controls.' }), null)
    assert.equal(view.find({ type: 'Text', text: 'This step started manually. Accept its result once; the following steps will run automatically.' }), null)
    assert.equal(view.find({ type: 'Text', text: 'Select agent:' }), null)
    assert.equal(view.find({ type: 'Button', text: 'Accept result: one' }), null)

    workflow.runs.two = { state: 'submitted', plan: { ...example, state: 'submitted' }, review: null,
      result: { path: '/synthetic/result.json', token: 'synthetic' } }
    await view.press({ text: 'Refresh status' })
    assert.ok(view.find({ type: 'Text', text: 'Waiting for the executor to finish and report checks.' }))
    assert.equal(view.find({ type: 'Text', text: 'Reviewed result:' }), null)
    assert.equal(view.find({ type: 'Text', text: 'Check the workflow for a result awaiting review and use the available review controls.' }), null)
    assert.equal(view.find({ type: 'Button', text: 'Accept result: two' }), null)
    assert.deepEqual(view.errors, [])
  } finally { await view.unmount() }
})

test('unknown dispatch keeps existing locks and only names a step when the target is unique', async () => {
  for (const count of [1, 2, 0]) {
    const workflow = withAutomaticReason(auditedWorkflow(count ? 'dispatch_unknown' : 'planned'), 'dispatch_unknown')
    if (count === 2) workflow.runs.two = { ...workflow.runs.one! }
    const host = mockHost({ requests: { 'fairway.status': () => ({ ...status(true), workflow, dispatchBlocked: count === 0 }) } })
    const view = await mount(panel, { host, locale: 'it-IT', persisted: { plugin: { tab: 'workflow' } } })
    try {
      assert.equal(!!view.find({ type: 'Text', text: /^Blocking step:/ }), count === 1)
      assert.ok(view.find({ type: 'Text', text: count === 1
        ? 'The dispatch outcome is unknown. Look for this step’s session in Orca. Do not retry the dispatch.'
        : 'The dispatch outcome is unknown. Check Orca for an existing session. Do not retry the dispatch.' }))
      assert.equal(view.find({ type: 'Text', text: 'Continue automatically' }), null)
      assert.equal(view.find({ type: 'Button', text: 'Continue automatically' })?.props.disabled, true)
      assert.equal(view.find({ type: 'Button', text: 'Launch subtask: one' })?.props.disabled, true)
      assert.deepEqual(view.errors, [])
    } finally { await view.unmount() }
  }
})

test('automatic preparation only gives coordinator reply guidance with a submitted coordinator', async () => {
  for (const state of ['submitted', 'shadow', 'dispatch_unknown'] as const) {
    const reason = state === 'dispatch_unknown' ? 'dispatch_unknown' : 'agent_blocked'
    const workflow = withAutomaticReason({ ...auditedWorkflow(), analysis: null, approvedHash: null, runs: {} }, reason)
    workflow.automatic = { ...workflow.automatic!, endToEnd: true, repairs: 0, dispatches: 0, limit: 8 }
    workflow.coordinator.state = state
    const host = mockHost({ requests: { 'fairway.status': () => ({ ...status(true), workflow }) } })
    const view = await mount(panel, { host, persisted: { plugin: { tab: 'workflow' } } })
    try {
      assert.equal(!!view.find({ type: 'Text', text: 'Open the coordinator’s chat in Orca and reply to its request.' }), state === 'submitted')
      assert.equal(view.find({ type: 'Text', text: 'The executor needs your input. Open its Orca chat.' }), null)
      assert.equal(view.find({ type: 'Text', text: /^Blocking step:/ }), null)
      if (reason === 'dispatch_unknown') {
        assert.ok(view.find({ type: 'Text', text: 'The coordinator dispatch outcome is unknown. Look for its session in Orca. Do not retry the dispatch.' }))
        assert.equal(view.find({ type: 'Button', text: 'Continue automatically' })?.props.disabled, true)
      }
      assert.deepEqual(view.errors, [])
    } finally { await view.unmount() }
  }
})

test('F06/F09/F11: review stays above instructions, persists by step, and accepting reveals the next step', async () => {
  let workflow = auditedWorkflow('submitted'), reviews = 0
  const host = mockHost({ requests: {
    'fairway.status': () => ({ ...status(true), workflow }),
    'fairway.workflow.action': input => { assert.equal(input.action, 'review'); reviews++; workflow = auditedWorkflow('completed'); return workflow }
  } })
  let view = await mount(panel, { host, persisted: { plugin: { tab: 'workflow' } } })
  assert.equal(view.find({ text: 'Select agent: two' }), null)
  await view.toggle({ label: 'Dependent step', type: 'Collapsible' })
  assert.equal(view.find({ text: 'Select agent: two' })?.props.disabled, true)
  assert.ok(JSON.stringify(view.tree()).includes('Review and accept dependency results first.'))
  await view.type({ label: 'Reviewed result: one' }, 'я'.repeat(81)); assert.equal(view.find({ text: 'Accept result: one' })?.props.disabled, true)
  await view.type({ label: 'Reviewed result: one' }, 'Verified', { replace: true })
  const persisted = view.persisted; await view.unmount(); view = await mount(panel, { host, persisted })
  assert.equal(view.valueOf({ label: 'Reviewed result: one' }), 'Verified')
  const tree = JSON.stringify(view.tree()); assert.ok(tree.indexOf('Reviewed result: one') < tree.indexOf('Long synthetic instructions'))
  await view.press({ text: 'Accept result: one' }); assert.equal(reviews, 1)
  assert.equal(view.find({ text: 'Select agent: two' })?.props.disabled, false)
  assert.equal(view.find({ text: 'Accept result: one' }), null)
  assert.deepEqual(view.errors, []); assert.deepEqual(view.refusals, []); await view.unmount()
})
test('F04/F06: lost workflow launch reply locks dispatches and survives remount without retry', async () => {
  let actions = 0
  const workflow = auditedWorkflow()
  const host = mockHost({ requests: { 'fairway.status': () => ({ ...status(true), workflow }), 'fairway.workflow.action': () => { actions++; throw new Error('synthetic timeout') } } })
  let view = await mount(panel, { host, persisted: { plugin: { tab: 'workflow' } } })
  await view.press({ text: 'Launch subtask: one' }); assert.equal(actions, 1)
  assert.equal(view.find({ text: 'Launch subtask: one' })?.props.disabled, true)
  assert.equal(view.find({ text: 'Select agent: one' })?.props.disabled, true)
  const persisted = view.persisted; await view.unmount(); view = await mount(panel, { host, persisted })
  assert.equal(view.find({ text: 'Launch subtask: one' })?.props.disabled, true)
  assert.ok(JSON.stringify(view.tree()).includes('The dispatch outcome is unknown. Further dispatch'))
  assert.equal(actions, 1); assert.deepEqual(view.errors, []); await view.unmount()
})
test('Workflow unlocks a rolled-back coordinator or subtask using the matching status', async () => {
  for (const action of ['launchCoordinator', 'launch'] as const) {
    const coordinator = action === 'launchCoordinator'
    const workflow = coordinator ? { ...auditedWorkflow(), coordinator: example, analysis: null, approvedHash: null, runs: {} } : auditedWorkflow()
    const button = coordinator ? 'Launch coordinator through Orca' : 'Launch subtask: one'
    let attempt: string | undefined, launches = 0, blocked = true
    let rollback: NonNullable<Status['dispatchRollbacks']>[number] | undefined
    const view = await mount(panel, { host: mockHost({ requests: {
      'fairway.status': () => ({ ...status(true), workflow, dispatchBlocked: !!attempt && blocked, ...(rollback ? { dispatchRollbacks: [rollback] } : {}) }),
      'fairway.workflow.action': input => {
        assert.equal(input.action, action)
        attempt = input.attemptId
        launches++
        throw new Error('synthetic timeout')
      },
    } }), persisted: { plugin: { tab: 'workflow' } } })
    assert.equal(view.find({ text: button })?.props.disabled, false)
    await view.press({ text: button })
    assert.ok(attempt)
    assert.equal(view.find({ text: button })?.props.disabled, true)
    blocked = false
    rollback = { planId: 'other-plan', attemptId: attempt! }
    await view.press({ text: 'Refresh status' })
    assert.equal(view.find({ text: button })?.props.disabled, true)
    rollback.planId = example.id
    await view.press({ text: 'Refresh status' })
    assert.equal(view.find({ text: button })?.props.disabled, false)
    assert.equal(launches, 1)
    assert.deepEqual(view.errors, [])
    await view.unmount()
  }
})
test('F07: workflow waiting identifies the operation and prevents duplicate preparation', async () => {
  let resolve!: (value: Workflow) => void
  const request = new Promise<Workflow>(r => { resolve = r })
  const view = await mount(panel, { host: mockHost({ requests: { 'fairway.status': () => status(), 'fairway.workflow.create': () => request } }), persisted: { plugin: { tab: 'workflow' } } })
  await view.type({ label: 'Coordinator task' }, 'Synthetic')
  const press = view.press({ text: 'Prepare analysis' })
  await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r))
  assert.equal(view.find({ type: 'Spinner' })?.props.label, 'Prepare analysis')
  assert.equal(view.find({ text: 'Prepare analysis' })?.props.disabled, true)
  resolve(auditedWorkflow()); await press; assert.equal(view.find({ type: 'Spinner' }), null)
  assert.deepEqual(view.errors, []); await view.unmount()
})
test('F02: both key actions stay disabled while a key update is pending', async () => {
  let resolve!: (value: { present: boolean }) => void
  const update = new Promise<{ present: boolean }>(r => { resolve = r })
  const view = await mount(panel, { host: mockHost({ requests: { 'fairway.status': () => ({ ...status(), keyPresent: true }), 'fairway.key': () => update } }) })
  await view.press({ label: 'Settings', type: 'IconButton' }); await view.type({ label: 'OpenRouter key' }, 'SYNTHETIC-KEY')
  const press = view.press({ text: 'Save key' }); await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r))
  assert.equal(view.find({ text: 'Save key' })?.props.disabled, true)
  assert.equal(view.find({ text: 'Delete key' })?.props.disabled, true)
  resolve({ present: true }); await press; assert.ok(view.find({ text: 'Key updated' })); await view.unmount()
})
test('F04: a confirmed workflow dispatch unlocks review after reconciliation without another dispatch', async () => {
  let workflow = auditedWorkflow(), actions = 0
  const host = mockHost({ requests: { 'fairway.status': () => ({ ...status(true), workflow }), 'fairway.workflow.action': () => { actions++; workflow = auditedWorkflow('submitted'); throw new Error('synthetic lost reply') } } })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'workflow' } } })
  await view.press({ text: 'Launch subtask: one' })
  await view.type({ label: 'Reviewed result: one' }, 'Checked')
  assert.equal(view.find({ text: 'Accept result: one' })?.props.disabled, false)
  assert.equal(view.find({ text: 'Launch subtask: one' })?.props.disabled, true)
  assert.equal(actions, 1); await view.unmount()
})
test('one automatic-plan action authorizes the graph and hides manual review for contracted steps', async () => {
  const automaticWorkspace = { id: 'synthetic', path: '/synthetic-project', host: 'local' as const }
  const analysis = { version: 1 as const, summary: 'Synthetic automatic plan', assumptions: [], questions: [], sources: [], steps: [{ id: 'first', title: 'Synthetic first step', instructions: 'Synthetic work', acceptance: 'Synthetic check', context: '', routingBrief: 'Synthetic routine work', allowedAgents: ['codex' as const], dependsOn: [] }] }
  let workflow: Workflow = { id: 'a'.repeat(36), task: 'Synthetic', workspace: automaticWorkspace, artifact: '/synthetic-private/analysis.json', coordinatorTask: 'Synthetic', coordinator: example, analysis, approvedHash: null, cancelled: false, runs: {} }, calls = 0
  const host = mockHost({ requests: {
    'fairway.status': () => ({ ...status(true), workflow }),
    'fairway.workflow.action': input => {
      assert.equal(input.action, 'startAutomatic'); calls++
      workflow = { ...workflow, approvedHash: 'synthetic', automatic: { state: 'running', reason: null, approvedHash: 'synthetic', configHash: 'synthetic', expiresAt: Date.now() + 100000, dispatches: 1, limit: 1 }, runs: { first: { state: 'submitted', plan: { ...example, state: 'submitted' }, review: null, result: { path: '/synthetic-private/result.json', token: 'synthetic' } } } }
      return workflow
    }
  } })
  const view = await mount(panel, { host });
  try {
    await view.press({ label: 'Workflow', type: 'IconButton' })
    assert.equal(calls, 0); await view.press({ text: 'Run plan automatically', type: 'Button' }); assert.equal(calls, 1)
    assert.ok(view.find({ text: 'Pause automatic execution' }))
    assert.equal(view.find({ label: 'Reviewed result: first' }), null)
    assert.ok(JSON.stringify(view.tree()).includes('Waiting for the executor to finish and report checks.'))
    assert.deepEqual(view.errors, [])
  } finally { await view.unmount() }
})
test('ledger contention does not turn a failed pause into success from an already-paused status', async () => {
  const workflow = auditedWorkflow('submitted')
  workflow.automatic = { state: 'running', reason: null, approvedHash: 'approved', configHash: 'synthetic',
    expiresAt: Date.now() + 100000, dispatches: 1, limit: 2 }
  let reads = 0
  const view = await mount(panel, { host: mockHost({ requests: {
    'fairway.status': () => {
      reads++
      return { ...status(true), workflow }
    },
    'fairway.workflow.action': input => {
      assert.equal(input.action, 'pauseAutomatic')
      workflow.automatic = { ...workflow.automatic!, state: 'paused', reason: 'interrupted' }
      throw Object.assign(new Error('ledger_locked'), { code: 'ledger_locked' })
    },
  } }), persisted: { plugin: { tab: 'workflow' } } })
  try {
    const before = reads
    await view.press({ text: 'Pause automatic execution', type: 'Button' })
    assert.equal(reads, before)
    assert.ok(JSON.stringify(view.tree()).includes('The operation did not complete.'))
    await view.press({ text: 'Refresh status', type: 'Button' })
    assert.ok(view.find({ text: 'Continue automatically' }))
    assert.deepEqual(view.errors, [])
  } finally { await view.unmount() }
})
test('unlimited JEV is an explicit saved switch, disables cap fields and preserves the existing counters', async () => {
  let config = { ...DEFAULT_CONFIG, live: true }, saves = 0, actions = 0
  const workflow = auditedWorkflow('completed'); workflow.runs.two = { state: 'planned', plan: { ...example, reason: 'budget_exhausted' }, review: null }
  workflow.automatic = { state: 'paused', reason: 'routing_failed', configHash: 'synthetic', approvedHash: workflow.approvedHash!, expiresAt: Date.now() + 100000, dispatches: 1, limit: 2 }
  const host = mockHost({ requests: {
    'fairway.status': () => ({ ...status(true), config: { ...config, execution: true }, keyPresent: true, workflow, ledger: { calls: 5, reservedMicrousd: 65540 } }),
    'fairway.config': input => { config = validateConfig(JSON.parse(input.config)); saves++; return { ...status(true), config: { ...config, execution: true }, keyPresent: true, workflow, ledger: { calls: 5, reservedMicrousd: 65540 } } },
    'fairway.workflow.action': () => { actions++; throw new Error('must not continue automatically') }
  } })
  const view = await mount(panel, { host })
  try {
  await view.press({ label: 'Workflow', type: 'IconButton' })
  assert.equal(view.find({ type: 'Button', text: 'Continue automatically' })?.props.disabled, true)
  assert.ok(JSON.stringify(view.tree()).includes('The JEV allowance cannot cover the remaining steps.'))
  await view.press({ type: 'Button', text: 'Settings' })
  await view.toggle({ label: 'Unlimited JEV decisions' })
  assert.equal(saves, 0); assert.equal(view.find({ label: 'Total JEV budget, USD' })?.props.disabled, true)
  await view.press({ text: 'Save settings' }); assert.equal(saves, 1); assert.equal(config.unlimitedJev, true)
  await view.press({ label: 'Workflow', type: 'IconButton' })
  assert.equal(view.find({ type: 'Button', text: 'Continue automatically' })?.props.disabled, false)
  assert.ok(JSON.stringify(view.tree()).includes('Unlimited')); assert.ok(JSON.stringify(view.tree()).includes('0.065540'))
  assert.equal(actions, 0); assert.deepEqual(view.errors, [])
  } finally { await view.unmount() }
})

test('automatic low-confidence fallback is disclosed without dispatching on panel load', async () => {
  const workflow = auditedWorkflow('completed')
  workflow.runs.two = { state: 'submitted', plan: { ...example, profile: DEFAULT_CONFIG.profiles[1]!, state: 'submitted', reason: 'low_confidence_fallback', confidence: .4 }, review: null, result: { path: '/synthetic-private/result.json', token: 'synthetic' } }
  workflow.automatic = { state: 'running', reason: null, configHash: 'synthetic', approvedHash: workflow.approvedHash!, expiresAt: Date.now() + 100000, dispatches: 2, limit: 2 }
  let actions = 0
  const host = mockHost({ requests: {
    'fairway.status': () => ({ ...status(true), workflow }),
    'fairway.workflow.action': () => { actions++; throw new Error('must not launch from render') }
  } })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'workflow' } } })
  try {
    assert.ok(JSON.stringify(view.tree()).includes('Low JEV confidence. Using the configured fallback profile.'))
    assert.equal(actions, 0); assert.deepEqual(view.errors, [])
  } finally { await view.unmount() }
})

test('profile levels require an explicit save, preserve unrelated settings and support unranked legacy profiles', async () => {
  let config = structuredClone(DEFAULT_CONFIG), actions = 0, saves = 0
  delete config.profiles[0]!.level
  const host = mockHost({ requests: {
    'fairway.status': () => ({ ...status(), config }),
    'fairway.config': input => { config = validateConfig(JSON.parse(input.config)); saves++; return { ...status(), config } },
    'fairway.workflow.action': () => { actions++; throw new Error('must not execute') }
  } })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'settings' } } })
  try {
    assert.equal(view.find({ label: 'Profile level' })?.props.value, 'unranked')
    await view.select({ label: 'Profile level' }, 'routine'); assert.equal(saves, 0)
    await view.press({ text: 'Save settings' }); assert.equal(config.profiles[0]!.level, 'routine')
    assert.equal(config.fallback, DEFAULT_CONFIG.fallback); assert.equal(config.live, false); assert.equal(config.execution, false)
    await view.select({ label: 'Profile level' }, 'unranked'); await view.press({ text: 'Save settings' })
    assert.equal(config.profiles[0]!.level, null); assert.equal(saves, 2); assert.equal(actions, 0); assert.deepEqual(view.errors, [])
  } finally { await view.unmount() }
})
test('automatic ranked low-confidence selection is disclosed without any launch on panel load', async () => {
  const workflow = auditedWorkflow('completed')
  workflow.runs.two = { state: 'submitted', plan: { ...example, profile: DEFAULT_CONFIG.profiles[2]!, state: 'submitted', reason: 'low_confidence_ranked', confidence: .4 }, review: null, result: { path: '/synthetic-private/result.json', token: 'synthetic' } }
  workflow.automatic = { state: 'running', reason: null, configHash: 'synthetic', approvedHash: workflow.approvedHash!, expiresAt: Date.now() + 100000, dispatches: 2, limit: 2 }
  let actions = 0
  const host = mockHost({ requests: { 'fairway.status': () => ({ ...status(true), workflow }), 'fairway.workflow.action': () => { actions++; throw new Error('must not execute') } } })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'workflow' } } })
  try {
    assert.ok(JSON.stringify(view.tree()).includes('Low JEV confidence. The leading choice meets the fallback level.'))
    assert.equal(actions, 0); assert.deepEqual(view.errors, [])
  } finally { await view.unmount() }
})

test('executor completion and findings are displayed separately; reading a report neither accepts nor launches', async () => {
  const workflow = auditedWorkflow('completed')
  workflow.runs.two = { state: 'submitted', plan: { ...example, state: 'submitted' }, review: null, result: { path: '/synthetic-private/result.json', token: 'synthetic' } }
  workflow.automatic = { state: 'paused', reason: 'checks_failed', configHash: 'synthetic', approvedHash: workflow.approvedHash!, expiresAt: Date.now() + 100000, dispatches: 2, limit: 2 }
  const actions: string[] = []
  const host = mockHost({ requests: {
    'fairway.status': () => ({ ...status(true), workflow }),
    'fairway.workflow.action': input => {
      actions.push(input.action)
      assert.equal(input.action, 'inspectResult'); assert.equal(input.stepId, 'two')
      workflow.runs.two!.outcome = { status: 'completed', summary: 'Synthetic audit completed', checks: [{ name: 'Audit delivered', status: 'passed', evidence: 'Synthetic report' }], findings: [{ severity: 'P1', summary: 'Synthetic product defect remains', evidence: 'Synthetic evidence' }], questions: [] }
      return workflow
    }
  } })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'workflow' } } })
  try {
    assert.equal(actions.length, 0)
    await view.press({ text: 'Read executor report' }); assert.deepEqual(actions, ['inspectResult'])
    let tree = JSON.stringify(view.tree()); assert.ok(tree.includes('Executor report'))
    await view.toggle({ label: 'Executor report', type: 'Collapsible' })
    tree = JSON.stringify(view.tree()); assert.ok(tree.includes('Step completion:')); assert.ok(tree.includes('Audit findings:'))
    assert.ok(tree.includes('Synthetic product defect remains')); assert.ok(tree.includes('Audit delivered'))
    assert.equal(workflow.runs.two!.state, 'submitted'); assert.deepEqual(view.errors, [])
  } finally { await view.unmount() }
})

test('an accepted legacy audit no longer displays a stale failed-check warning or continues automatically', async () => {
  const workflow = auditedWorkflow('completed'); workflow.runs.two = { state: 'waiting', plan: null, review: null }
  workflow.automatic = { state: 'paused', reason: 'checks_failed', configHash: 'synthetic', approvedHash: workflow.approvedHash!, expiresAt: Date.now() + 100000, dispatches: 1, limit: 2 }
  let actions = 0
  const host = mockHost({ requests: { 'fairway.status': () => ({ ...status(true), workflow }), 'fairway.workflow.action': () => { actions++; throw new Error('must not continue') } } })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'workflow' } } })
  try {
    const tree = JSON.stringify(view.tree()); assert.equal(tree.includes('The executor reported failed checks.'), false)
    assert.ok(tree.includes('Automatic execution is paused.')); assert.equal(actions, 0); assert.deepEqual(view.errors, [])
  } finally { await view.unmount() }
})

test('Codex 6.2 upgrade changes only the exact legacy built-in profiles after Save', async () => {
  const config = structuredClone(DEFAULT_CONFIG)
  config.profiles[0]!.model = 'gpt-6-luna'
  config.profiles[1]!.model = 'gpt-6.1-sol'
  config.profiles[2]!.model = 'gpt-6-astra'
  config.profiles.push({ ...config.profiles[1]!, id: 'custom' })
  let saves = 0, launches = 0
  const host = mockHost({ requests: {
    'fairway.status': () => ({ ...status(), config }),
    'fairway.config': input => {
      const saved = validateConfig(JSON.parse(input.config))
      assert.deepEqual(saved.profiles, [{ ...config.profiles[0], model: 'gpt-6.2-sol' }, { ...config.profiles[1], model: 'gpt-6.2-sol' }, { ...config.profiles[2], model: 'gpt-6.2-astra' }, config.profiles[3]])
      assert.equal(saved.fallback, config.fallback)
      saves++
      return { ...status(), config: saved }
    },
    'fairway.launch': () => { launches++; throw new Error('unexpected launch') },
  } })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'settings' } } })
  try {
    await view.press({ text: 'Update built-in profiles to Codex 6.2' })
    assert.equal(saves, 0)
    await view.press({ text: 'Save settings' })
    assert.equal(saves, 1)
    assert.equal(view.find({ text: 'Update built-in profiles to Codex 6.2' }), null)
    assert.equal(launches, 0)
    assert.deepEqual(view.errors, [])
  } finally { await view.unmount() }
})

test('initial status failure ends loading and a successful retry clears its warning', async () => {
  let reads = 0
  const host = mockHost({ requests: {
    'fairway.status': () => {
      if (++reads === 1) throw new Error('synthetic failure')
      return status()
    },
  } })
  const view = await mount(panel, { host })
  try {
    let page = JSON.stringify(view.tree())
    assert.ok(page.includes('Unable to load status.'))
    assert.equal(page.includes('"type":"Spinner"'), false)
    assert.equal(page.includes('Open a local Orca workspace.'), false)
    await view.press({ text: 'Refresh status' })
    page = JSON.stringify(view.tree())
    assert.equal(page.includes('Unable to load status.'), false)
    assert.ok(page.includes('Shadow mode'))
  } finally { await view.unmount() }
})

test('automatic approval follows acceptance criteria and separate billing disclosure', async () => {
  const workflow = auditedWorkflow('completed')
  const host = mockHost({ requests: { 'fairway.status': () => ({ ...status(true), workflow }) } })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'workflow' } } })
  try {
    const page = JSON.stringify(view.tree())
    const approval = page.lastIndexOf('Run plan automatically')
    const criteria = page.indexOf('Acceptance:')
    const billing = page.indexOf('executor usage is billed separately')
    assert.ok(criteria >= 0 && billing > criteria && approval > billing)
  } finally { await view.unmount() }
})

test('coordinator routing requires a separate brief and prepare never dispatches', async () => {
  const workflow = auditedWorkflow('planned')
  let prepares = 0
  const host = mockHost({ requests: {
    'fairway.status': () => ({ ...status(), config: { ...DEFAULT_CONFIG, live: true }, keyPresent: true }),
    'fairway.workflow.create': input => {
      prepares++
      assert.deepEqual(input, { target: status().workspace, task: 'Synthetic full task', routingBrief: 'Synthetic brief' })
      return workflow
    },
    'fairway.workflow.action': () => { throw new Error('unexpected dispatch') },
  } })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'workflow' } } })
  try {
    await view.type({ label: 'Coordinator task' }, 'Synthetic full task')
    assert.equal(view.find({ label: 'JEV routing brief:' }), null)
    await view.select({ label: 'Coordinator profile' }, '@jev')
    assert.equal(view.find({ text: 'Prepare analysis' })?.props.disabled, true)
    await view.type({ label: 'JEV routing brief:' }, 'Synthetic brief')
    await view.press({ text: 'Prepare analysis' })
    assert.equal(prepares, 1)
    assert.deepEqual(view.errors, [])
  } finally { await view.unmount() }
})

test('running to result sends explicit authorization only on button press', async () => {
  const workflow = auditedWorkflow('planned'), creations: unknown[] = []
  const host = mockHost({ requests: {
    'fairway.status': () => status(true),
    'fairway.workflow.create': input => { creations.push(input); return workflow },
    'fairway.workflow.action': () => { throw new Error('unexpected dispatch') },
  } })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'workflow' } } })
  try {
    const page = JSON.stringify(view.tree())
    assert.ok(page.includes('Target workspace') && page.includes('Synthetic project') && page.includes('/synthetic-project'))
    assert.equal(view.find({ text: 'Run to result' })?.props.disabled, true)
    await view.type({ label: 'Coordinator task' }, 'Synthetic full task')
    assert.deepEqual(creations, [])
    await view.press({ text: 'Run to result' })
    assert.deepEqual(creations, [{ target: status().workspace, task: 'Synthetic full task', profileId: DEFAULT_CONFIG.fallback, endToEnd: true }])
    assert.deepEqual(view.errors, [])
  } finally { await view.unmount() }
})

test('the active section has an accessible name and diagnostics save only through a button press', async () => {
  const event = { at: 1, state: 'automatic_paused', reason: 'checks_failed', stage: 'report' }
  const unsafe = { ...event, task: 'private task marker', key: 'private credential marker', response: 'raw service marker' }
  const host = mockHost({
    results: { 'files.saveAs': { status: 'saved' } },
    requests: { 'fairway.status': () => status(), 'fairway.history': () => ({
      json: JSON.stringify([unsafe]), exportJson: JSON.stringify({ version: 1, events: [unsafe] }),
    }) },
  })
  const view = await mount(panel, { host })
  try {
    assert.ok(view.find({ label: 'Task · Current section', type: 'IconButton' }))
    assert.equal(host.callsOf('files.saveAs').length, 0)
    await view.press({ label: 'Audit log', type: 'IconButton' })
    assert.ok(view.find({ label: 'Audit log · Current section', type: 'IconButton' }))
    const tree = JSON.stringify(view.tree())
    assert.ok(tree.includes('checks_failed'))
    for (const marker of ['private task marker', 'private credential marker', 'raw service marker']) assert.ok(!tree.includes(marker))
    await view.press({ text: 'Export diagnostics' })
    assert.deepEqual(host.callsOf('files.saveAs'), [
      { suggestedName: 'fairway-diagnostics.json', mimeType: 'application/json', data: JSON.stringify({ version: 1, events: [event] }, null, 2) + '\n' },
    ])
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.refusals, [])
  } finally { await view.unmount() }
})

test('a rejected executor report explains the field, byte limit, file and recovery action', async () => {
  const workflow = auditedWorkflow('completed')
  workflow.runs.two = { state: 'submitted', plan: { ...example, state: 'submitted' }, review: null, result: { path: '/synthetic-private/result.json', token: 'synthetic' } }
  workflow.automatic = { state: 'paused', reason: 'result_invalid', configHash: 'synthetic', approvedHash: workflow.approvedHash!, expiresAt: Date.now() + 100000, dispatches: 2, limit: 2 }
  const host = mockHost({ requests: { 'fairway.status': () => ({ ...status(true), workflow,
    reportCheck: { stepId: 'two', issue: { path: 'findings[0].summary', rule: 'bytes', actual: 514, limit: 512 } }
  }) } })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'workflow' } } })
  try {
    const page = JSON.stringify(view.tree())
    assert.ok(page.includes('findings[0].summary'))
    assert.ok(page.includes('514 / 512 UTF-8'))
    assert.ok(page.includes('/synthetic-private/result.json'))
    assert.ok(page.includes('Ask the same executor to fix the report'))
    assert.ok(view.find({ text: 'Continue automatically' }))
  } finally { await view.unmount() }
})

test('profile templates become editable routing candidates only after saving', async () => {
  let saves = 0
  const host = mockHost({ requests: {
    'fairway.status': () => status(),
    'fairway.config': input => {
      const config = validateConfig(JSON.parse(input.config))
      assert.deepEqual(config.profiles.slice(0, 3), DEFAULT_CONFIG.profiles)
      const added = config.profiles.at(-1)!
      assert.deepEqual([added.id, added.agent, added.model, added.effort], ['go-routine', 'opencode', 'opencode-go/glm-5.3-flash', null])
      saves++
      return { ...status(), config }
    },
  } })
  const view = await mount(panel, { host, persisted: { plugin: { tab: 'settings' } } })
  try {
    assert.ok(view.find({ text: 'standard', type: 'Button' }))
    assert.ok(view.find({ text: 'Fallback profile', type: 'Badge' }))
    await view.press({ text: 'standard', type: 'Button' })
    assert.ok(JSON.stringify(view.tree()).includes('Profile to edit · standard'))
    await view.toggle({ label: 'Profile templates', type: 'Collapsible' })
    await view.press({ text: 'Add template · go-routine' })
    assert.equal(saves, 0)
    assert.equal(view.find({ label: 'Profile effort' }), null)
    assert.ok(JSON.stringify(view.tree()).includes('Profile to edit · go-routine'))
    assert.ok(view.find({ text: 'You have unsaved settings.' }))
    await view.press({ text: 'Save settings' })
    assert.equal(saves, 1)
    assert.ok(JSON.stringify(view.tree()).includes('Profile to edit · go-routine'))
    assert.deepEqual(view.errors, [])
  } finally { await view.unmount() }
})
