import type { OrcaWorkerApi } from 'orca/worker'
import type { JsonValue } from 'orca/host'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseJson } from './core/json.ts'
import { withDiskLedger } from './core/ledger-store.ts'
import { diagnosticExport } from './core/diagnostics.ts'
import { Engine, workspaceDigest } from './core/engine.ts'
import { NativeRuntime } from './core/runtime.ts'
import { DEFAULT_CONFIG, record, requireThat, RouterError, validateConfig, withoutPi } from './core/config.ts'
import { preferences, withPreferences } from './core/preferences.ts'
import { startBridge } from './core/bridge.ts'
import { Workflows, type Artifacts } from './core/workflow.ts'
import { PrivateArtifacts } from './core/artifacts.ts'
import { Automatic } from './core/automatic.ts'
import { Balances, type BalanceTransport } from './core/balance.ts'
import { savedPlan } from './core/saved-plan.ts'
import type { Runtime, Store, Workspace, Transport } from './core/types.ts'
import type { Status, WorkspaceTarget } from './protocol.ts'
let stop: (() => Promise<void>) | null = null
export async function deactivate(): Promise<void> { await stop?.(); stop = null }

export function createWorker(runtime: Runtime = new NativeRuntime(), transport?: Transport, artifacts: Artifacts = new PrivateArtifacts(join(homedir(), '.config', 'fairway-for-orca', 'workflows')), balanceRequest?: BalanceTransport, ledgerDirectory?: string, { isolated = false, openBridge = startBridge } = {}) {
  const availableRuntime: Runtime = isolated ? {
    async verify(profile, workspace) {
      requireThat(profile.agent !== 'pi', 'invalid_agent')
      return runtime.verify(profile, workspace)
    },
    async launch(profile, task, workspace) {
      requireThat(profile.agent !== 'pi', 'invalid_agent')
      return runtime.launch(profile, task, workspace)
    },
    async observe(plan, workspace) {
      return plan.profile.agent === 'pi' ? 'unknown' : (await runtime.observe?.(plan, workspace)) ?? 'unknown'
    },
  } : runtime
  return async function activate(orca: OrcaWorkerApi): Promise<void> {
    // Preserve 0.1.0 configuration when adopting Orca's native settings.
    if (!await orca.storage.get('nativeSettingsMigrated')) {
      const legacy = await orca.storage.get('config')
      if (legacy) for (const [key, value] of Object.entries(preferences(validateConfig(legacy)))) await orca.settings.set(key, value)
      await orca.storage.set('nativeSettingsMigrated', true)
    }
    const hostStore: Store = {
      keys: () => orca.storage.keys(),
      get: async key => {
        if (key !== 'config') return orca.storage.get(key)
        const config = withPreferences(validateConfig((await orca.storage.get(key)) ?? DEFAULT_CONFIG), await orca.settings.get())
        return isolated ? withoutPi(config) : config
      },
      set: async (key, value) => {
        if (key === 'config') for (const [name, setting] of Object.entries(preferences(validateConfig(value)))) await orca.settings.set(name, setting)
        await orca.storage.set(key, value as JsonValue)
      }
    }
    const store = ledgerDirectory ? withDiskLedger(hostStore, ledgerDirectory, { isolated }) : hostStore
    const engine = new Engine(store, availableRuntime, () => orca.secrets.get('openrouter'), transport)
    const workflows = new Workflows(store, engine, artifacts)
    const automatic = new Automatic(store, workflows, engine, availableRuntime)
    let recovered = false, recovery: Promise<void> | undefined
    const recoverAutomatic = async () => {
      if (recovered) return
      await (recovery ??= automatic.recover().then(() => { recovered = true }).finally(() => { recovery = undefined }))
    }
    await recoverAutomatic().catch(error => {
      if (!(error instanceof RouterError && error.code === 'ledger_locked')) throw error
    })
    const balances = new Balances(() => orca.secrets.get('openrouter'), balanceRequest)
    let bridge: Awaited<ReturnType<typeof startBridge>> | null = null
    let bridgeChange: Promise<unknown> = Promise.resolve()
    const settingsChanged = orca.settings.onDidChange(() => { engine.cancelAll(); void automatic.pause('settings_changed').catch(() => {}) })
    let ticking = false, disposed = false
    const timer = setInterval(() => {
      if (ticking || disposed || !recovered) return
      ticking = true
      void (async () => {
        const target = await automatic.active(); if (!target) return
        const list = await orca.host.call('workspace.list')
        if (list.truncated || !list.workspaces.some(w => w.id === target.workspace.id && w.path === target.workspace.path && (w.hostId === 'local' || (w.kind === 'folder' && w.hostId === null)))) { await automatic.pause('operation_failed'); return }
        await automatic.tick()
      })().catch(() => automatic.pause('operation_failed').catch(() => {})).finally(() => { ticking = false })
    }, 5000)
    timer.unref()
    stop = async () => { disposed = true; clearInterval(timer); await automatic.pause('interrupted').catch(() => {}); settingsChanged.dispose(); engine.cancelAll(); balances.invalidate(); await bridgeChange; await bridge?.close(); bridge = null }
    const workspace = async () => {
      const context = await orca.host.call('workspace.readContext')
      if (!context?.workspaceId) return null
      const list = await orca.host.call('workspace.list')
      requireThat(!list.truncated, 'workspace_list_truncated')
      const matches = list.workspaces.filter(w => w.id === context.workspaceId)
      requireThat(matches.length <= 1, 'workspace_ambiguous')
      const row = matches[0]
      // Host API 1.10 documents null for local project-group folders.
      if (!row || !(row.hostId === 'local' || (row.kind === 'folder' && row.hostId === null))) return null
      return { id: row.id, path: row.path, name: row.name || context.displayName || row.id }
    }
    const confirmWorkspace = async (target: WorkspaceTarget): Promise<Workspace> => {
      const current = await workspace()
      requireThat(record(target) && current && target.id === current.id && target.path === current.path, 'workspace_target_changed')
      requireThat((await orca.host.call('workspace.readContext'))?.workspaceId === current.id, 'workspace_target_changed')
      return { id: current.id, path: current.path, host: 'local' }
    }
    const status = async (): Promise<Status> => {
      await recoverAutomatic()
      const w = await workspace()
      const target = w ? { id: w.id, path: w.path, host: 'local' as const } : null
      const config = await engine.config()
      const workflow = target ? await workflows.current(target) : null
      const taskStatus = target ? await engine.readDispatch(target, async dispatch => {
        const stored = await store.get('lastPlan')
        const snapshot = stored == null ? null : savedPlan(stored)
        const workspaceHash = workspaceDigest(target)
        const latestPlan = snapshot?.workspaceHash === workspaceHash ? await store.get('plan:' + snapshot.id) : null
        const plan = latestPlan == null ? null : savedPlan(latestPlan, snapshot?.id)
        const lastPlan = plan?.workspaceHash === workspaceHash && await engine.isCurrent(plan, config) ? plan : null
        return { lastPlan, ...dispatch }
      }) : { lastPlan: null, dispatchBlocked: false }
      const auto = workflow?.automatic
      const reportStep = workflow && !workflow.cancelled && auto?.state === 'paused' && ['result_invalid', 'result_missing'].includes(auto.reason ?? '')
        ? Object.keys(workflow.runs).find(id => workflow.runs[id]?.state === 'submitted' && workflow.runs[id]?.result) : undefined
      const reportCheck = workflow && reportStep ? { stepId: reportStep, issue: await workflows.reportIssue(workflow, reportStep) } : undefined
      return { config, ledger: await engine.ledger(), keyPresent: !!await orca.secrets.get('openrouter'), workspace: w, ...taskStatus, bridgePath: bridge?.path ?? null, ...(isolated ? { piAvailable: false } : {}), workflow, balance: balances.cached(), ...(reportCheck ? { reportCheck } : {}) }
    }
    // Errors expose only fixed codes, never exception strings, task text or child output.
    const safe = <T, R>(action: (input: T) => Promise<R>) => async (input: T): Promise<R> => {
      try { return await action(input) } catch (e) {
        const code = e instanceof RouterError ? e.code : 'operation_unavailable'
        throw Object.assign(new Error(code), { code })
      }
    }
    orca.panels.handle('fairway.status', safe(status))
    orca.panels.handle('fairway.balance', safe(() => balances.refresh()))
    orca.panels.handle('fairway.workflow.inspect', safe(async ({ id, target }) => {
      const w = await confirmWorkspace(target)
      return workflows.inspect(id, w)
    }))
    orca.panels.handle('fairway.workflow.create', safe(async ({ target, task, profileId, routingBrief, endToEnd }) => {
      const w = await confirmWorkspace(target)
      requireThat(endToEnd === undefined || endToEnd === true, 'invalid_request')
      if (isolated && profileId !== undefined) requireThat((await engine.config()).profiles.some(profile => profile.id === profileId), 'invalid_profile')
      if (endToEnd) await recoverAutomatic()
      return endToEnd ? automatic.startFromTask(task, profileId, w, routingBrief) : workflows.create(task, profileId, w, routingBrief)
    }))
    orca.panels.handle('fairway.workflow.action', safe(async ({ target, id, action, stepId, review, attemptId }) => {
      const w = await confirmWorkspace(target)
      if (action === 'launchCoordinator') return workflows.launchCoordinator(id, w, undefined, attemptId)
      if (action === 'refreshCoordinator') return workflows.refreshCoordinator(id, w)
      if (action === 'read') return workflows.read(id, w)
      if (action === 'approve') return workflows.approve(id, w)
      if (action === 'startAutomatic') { await recoverAutomatic(); return automatic.start(id, w) }
      if (action === 'pauseAutomatic') return automatic.pauseFor(id, w)
      if (action === 'cancel') { const flow = await workflows.get(id, w); if (flow.automatic?.state === 'running') await automatic.pauseFor(id, w); return workflows.cancel(id, w) }
      requireThat(typeof stepId === 'string', 'invalid_workflow')
      if (action === 'route') return workflows.route(id, stepId, w)
      if (action === 'launch') return workflows.launch(id, stepId, w, false, undefined, attemptId)
      if (action === 'inspectResult') { requireThat(await workflows.result(id, stepId, w), 'result_missing'); return workflows.get(id, w) }
      if (action === 'review') return workflows.review(id, stepId, review ?? '', w)
      throw new RouterError('invalid_workflow')
    }))
    orca.panels.handle('fairway.history', safe(async () => {
      const history = await engine.history()
      return { json: JSON.stringify(history.slice(-20), null, 2), exportJson: diagnosticExport(history) }
    }))
    orca.panels.handle('fairway.config', safe(async ({ config }) => {
      requireThat(typeof config === 'string' && Buffer.byteLength(config) <= 16_384, 'invalid_config')
      const next = parseJson(config)
      requireThat(!isolated || validateConfig(next).profiles.every(profile => profile.agent !== 'pi'), 'invalid_config')
      await engine.saveConfig(next); await store.set('lastPlan', null); return status()
    }))
    orca.panels.handle('fairway.key', safe(async ({ key }) => {
      requireThat(typeof key === 'string' && (key === '' || /^[\x21-\x7e]{16,4096}$/.test(key)), 'invalid_key')
      const pause = automatic.pause('settings_changed')
      balances.invalidate()
      await Promise.all([pause, engine.changeKey(() => key ? orca.secrets.set('openrouter', key) : orca.secrets.delete('openrouter'))])
      await store.set('lastPlan', null)
      return { present: !!key }
    }))
    orca.panels.handle('fairway.plan', safe(async ({ target, id, task, agent }) => {
      requireThat(!isolated || agent !== 'pi', 'invalid_agent')
      const w = await confirmWorkspace(target)
      const plan = await engine.plan(task, agent, w, id); await store.set('lastPlan', plan); return plan
    }))
    orca.panels.handle('fairway.cancel', safe(async ({ id }) => { await engine.cancel(id); return { cancelled: true as const } }))
    orca.panels.handle('fairway.launch', safe(async ({ target, id, task, attemptId }) => {
      const w = await confirmWorkspace(target)
      const plan = await engine.launch(id, task, w, undefined, undefined, undefined, attemptId); await store.set('lastPlan', plan); return plan
    }))
    orca.panels.handle('fairway.bridge', safe(({ enabled }) => {
      requireThat(!isolated, 'bridge_unavailable')
      requireThat(typeof enabled === 'boolean', 'invalid_request')
      const change = bridgeChange.then(async () => {
        requireThat(!disposed, 'bridge_unavailable')
        if (!enabled) { await bridge?.close(); bridge = null; return { path: null } }
        if (!bridge) bridge = await openBridge(join(homedir(), '.config', 'fairway-for-orca'), async (task, session, signal) => {
          const plan = await engine.plan(task, 'pi', { id: 'pi:' + session, path: '/', host: 'local' }, undefined, signal)
          requireThat(plan.evidence.verified && plan.state === 'shadow', 'profile_unverified')
          return { profile: { model: plan.profile.model, effort: plan.profile.effort }, reason: plan.reason }
        })
        return { path: bridge.path }
      })
      bridgeChange = change.catch(() => {})
      return change
    }))
    orca.commands.register('fairway.status', async () => {
      const c = await engine.config(), l = await engine.ledger()
      return `Fairway: ${c.live ? 'JEV enabled' : 'offline'}, ${c.execution ? 'explicit execution allowed' : 'shadow mode'}, attempts ${l.calls}/${c.maxCalls}. Open the Fairway panel.`
    })
  }
}
export function createPackageWorker(mode: 'standard' | 'isolated', runtime?: Runtime, home = homedir()) {
  const isolated = mode === 'isolated'
  const directory = join(home, '.config', 'fairway-for-orca', isolated ? 'accounting-local.fairway' : 'accounting')
  return createWorker(runtime, undefined, undefined, undefined, directory, { isolated })
}

export default createPackageWorker('standard')
