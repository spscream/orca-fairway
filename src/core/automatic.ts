import { savedId } from './saved-plan.ts'
import { routingBudget, routingFailure } from './routing-budget.ts'
import { atLeastFallback } from './profile-level.ts'
import { digest, Engine, workspaceDigest } from './engine.ts'
import { record, requireThat, RouterError } from './config.ts'
import { Workflows, type AutomaticReason, type AutomaticState, type Workflow } from './workflow.ts'
import type { Runtime, Store, Workspace } from './types.ts'
interface Active { id: string; workspace: Workspace }
/** One explicitly authorized graph; one in-flight executor; no retries after uncertain dispatch. */
export class Automatic {
  private tail: Promise<unknown> = Promise.resolve()
  private stopped = false
  private pauseEpoch = 0
  private target: Active | null = null
  private controller: AbortController | null = null
  private planId: string | null = null
  constructor(private store: Store, private flows: Workflows, private engine: Engine, private runtime: Runtime, private now = Date.now) {}
  private serial<T>(fn: () => Promise<T>): Promise<T> { const p = this.tail.then(fn, fn); this.tail = p.catch(() => {}); return p }
  async active(): Promise<Active | null> {
    const active = await this.store.get('automaticActive')
    if (active == null) return null
    requireThat(record(active) && savedId(active.id) && record(active.workspace) && active.workspace.host === 'local' && typeof active.workspace.id === 'string' && typeof active.workspace.path === 'string', 'invalid_automatic_state')
    return active as unknown as Active
  }
  private async mark(w: Workflow, state: AutomaticState['state'], reason: AutomaticReason | null, failureStage?: AutomaticState['failureStage']): Promise<Workflow> {
    requireThat(w.automatic, 'invalid_automatic_state')
    const { failureStage: _, ...previous } = w.automatic
    return this.flows.automatic(w.id, w.workspace, { ...previous, state, reason, ...(failureStage ? { failureStage } : {}) })
  }
  async recover(): Promise<void> {
    // Loading a plugin never starts an executor, even with persisted authorization.
    const active = await this.active()
    if (!active) return
    this.target = active
    const w = await this.flows.get(active.id, active.workspace)
    if (!w.cancelled && w.automatic?.state === 'running') await this.mark(w, 'paused', 'interrupted')
  }
  private async ensureAvailable(workspace: Workspace, id?: string): Promise<void> {
    const previous = await this.active()
    if (previous && previous.id !== id) {
      const old = await this.flows.get(previous.id, previous.workspace)
      const sameWorkspace = workspaceDigest(old.workspace) === workspaceDigest(workspace)
      requireThat(old.cancelled || old.automatic?.state !== 'running', 'automatic_workflow_active')
      if (old.automatic?.endToEnd && !old.approvedHash) {
        requireThat(!sameWorkspace || !['dispatch_pending', 'dispatch_unknown'].includes(old.coordinator.state), 'automatic_workflow_active')
        if (old.coordinator.state === 'submitted') {
          requireThat(await this.runtime.observe?.(old.coordinator, old.workspace) === 'done', 'automatic_workflow_active')
        }
      }
      for (const run of Object.values(old.runs)) {
        requireThat(!sameWorkspace || !['dispatch_pending', 'dispatch_unknown'].includes(run.state), 'automatic_workflow_active')
        if (run.state === 'submitted') {
          const observed = run.turnEnded ? 'done' : run.plan && await this.runtime.observe?.(run.plan, old.workspace)
          requireThat(observed === 'done', 'automatic_workflow_active')
        }
      }
    }
  }
  private async activate(w: Workflow, state: AutomaticState): Promise<Workflow> {
    this.stopped = false
    const target = { id: w.id, workspace: w.workspace }
    await this.store.set('automaticActive', target)
    this.target = target
    return this.flows.automatic(w.id, w.workspace, state)
  }
  startFromTask(task: string, profileId: string | undefined, workspace: Workspace, routingBrief?: string): Promise<Workflow> {
    return this.serial(async () => {
      await this.ensureAvailable(workspace)
      const config = await this.engine.config()
      requireThat(config.execution, 'execution_disabled')
      const epoch = this.pauseEpoch
      const w = await this.flows.create(task, profileId, workspace, routingBrief, true)
      requireThat(epoch === this.pauseEpoch, 'plan_changed')
      requireThat(digest(await this.engine.config()) === digest(config), 'plan_changed')
      return this.activate(w, { state: 'running', reason: null, configHash: digest(config), approvedHash: null,
        endToEnd: true, repairs: 0, expiresAt: this.now() + 2 * 60 * 60_000, dispatches: 0, limit: 8 })
    })
  }
  start(id: string, workspace: Workspace): Promise<Workflow> {
    return this.serial(async () => {
      await this.ensureAvailable(workspace, id)
      const config = await this.engine.config(); requireThat(config.execution, 'execution_disabled')
      let w = await this.flows.get(id, workspace)
      requireThat(!w.cancelled, 'workflow_not_ready')
      if (w.automatic?.endToEnd && w.approvedHash === null) {
        requireThat(w.automatic.state === 'paused' && !['dispatch_pending', 'dispatch_unknown', 'dispatch_failed'].includes(w.coordinator.state), 'workflow_not_ready')
        requireThat(!await this.engine.dispatchBlocked(workspace), 'dispatch_blocked')
        return this.activate(w, { ...w.automatic, state: 'running', reason: null, configHash: digest(config), expiresAt: this.now() + 2 * 60 * 60_000 })
      }
      requireThat(w.analysis, 'workflow_not_ready')
      if (!Object.values(w.runs).some(run => run.state === 'submitted')) requireThat(routingBudget(config, await this.engine.ledger(), w).sufficient, 'automatic_budget_exhausted')
      requireThat(!Object.values(w.runs).some(r => ['dispatch_pending', 'dispatch_unknown', 'dispatch_failed'].includes(r.state)), 'workflow_running')
      requireThat(!await this.engine.dispatchBlocked(workspace), 'dispatch_blocked')
      if (!w.approvedHash) w = await this.flows.approve(id, workspace)
      requireThat(w.approvedHash === digest(w.analysis), 'workflow_not_ready')
      const remaining = w.analysis!.steps.filter(s => w.runs[s.id]?.state !== 'completed')
      requireThat(remaining.length > 0, 'workflow_not_ready')
      return this.activate(w, { ...(w.automatic?.endToEnd ? { endToEnd: true, repairs: w.automatic.repairs } : {}),
        state: 'running', reason: null, configHash: digest(config), approvedHash: w.approvedHash!,
        expiresAt: this.now() + 2 * 60 * 60_000, dispatches: w.automatic?.dispatches ?? 0, limit: w.analysis!.steps.length })
    })
  }
  async pauseFor(id: string, workspace: Workspace): Promise<Workflow> {
    const active = this.target ?? await this.active()
    requireThat(active?.id === id && workspaceDigest(active.workspace) === workspaceDigest(workspace), 'workflow_workspace_changed')
    const paused = await this.pause(); requireThat(paused, 'workflow_not_ready'); return paused
  }
  async pause(reason: AutomaticReason = 'paused'): Promise<Workflow | null> {
    this.pauseEpoch++
    this.stopped = true; this.controller?.abort()
    if (this.planId) await this.engine.cancel(this.planId)
    return this.serial(async () => {
      const active = await this.active(); if (!active) return null
      const w = await this.flows.get(active.id, active.workspace)
      if (w.cancelled || !w.automatic || w.automatic.state === 'completed') return w
      return this.mark(w, 'paused', reason)
    })
  }
  private async prepare(w: Workflow, authorization: AutomaticState): Promise<Workflow> {
    const plan = w.coordinator
    if (plan.state === 'shadow') {
      if (!plan.evidence.verified) return this.mark(w, 'paused', 'unverified')
      if (!['coordinator_profile', 'offline', 'selected', 'low_confidence_ranked', 'low_confidence_fallback'].includes(plan.reason)) {
        return this.mark(w, 'paused', routingFailure(plan.reason))
      }
      const launched = await this.flows.launchCoordinator(w.id, w.workspace, () => {
        requireThat(!this.stopped && this.now() < authorization.expiresAt, 'dispatch_paused')
      })
      return launched.coordinator.state === 'submitted' ? launched : this.mark(launched, 'paused', 'dispatch_unknown', 'dispatch')
    }
    if (plan.state !== 'submitted') return this.mark(w, 'paused', 'dispatch_unknown')
    const observed = await this.runtime.observe?.(plan, w.workspace)
    if (this.stopped) return w
    if (observed === 'blocked') return this.mark(w, 'paused', 'agent_blocked')
    if (observed !== 'done') {
      return this.now() - plan.createdAt >= 30 * 60_000 ? this.mark(w, 'paused', 'step_timeout') : w
    }
    try {
      await this.flows.read(w.id, w.workspace)
      if (this.stopped) return this.flows.get(w.id, w.workspace)
      return await this.flows.approve(w.id, w.workspace, true)
    } catch (error) {
      const code = error instanceof RouterError ? error.code : ''
      const reason = code === 'analysis_needs_clarification' || code === 'analysis_missing_sources' ? 'analysis_needs_input'
        : code === 'analysis_not_found' ? 'result_missing' : 'result_invalid'
      return this.mark(await this.flows.get(w.id, w.workspace), 'paused', reason, 'prepare')
    }
  }
  tick(): Promise<Workflow | null> {
    return this.serial(async () => {
      const active = await this.active(); if (!active) return null
      let w = await this.flows.get(active.id, active.workspace)
      if (this.stopped || w.cancelled || w.automatic?.state !== 'running') return w
      const a = w.automatic, config = await this.engine.config()
      requireThat(Number.isSafeInteger(a.dispatches) && a.dispatches >= 0 && Number.isSafeInteger(a.limit) && a.limit >= 1 && a.limit <= 8 && a.dispatches <= a.limit && Number.isFinite(a.expiresAt), 'invalid_automatic_state')
      if (!config.execution) return this.mark(w, 'paused', 'execution_disabled')
      if (digest(config) !== a.configHash || w.approvedHash !== a.approvedHash || (a.approvedHash !== null && digest(w.analysis) !== a.approvedHash)) return this.mark(w, 'paused', 'settings_changed')
      if (this.now() >= a.expiresAt) return this.mark(w, 'paused', 'expired')
      let stage: NonNullable<AutomaticState['failureStage']> = 'prepare'
      try {
        if (a.endToEnd && a.approvedHash === null) return await this.prepare(w, a)
        const entries = Object.entries(w.runs)
        if (entries.some(([, run]) => ['dispatch_unknown', 'dispatch_failed', 'dispatch_pending'].includes(run.state))) return this.mark(w, 'paused', 'dispatch_unknown')
        const submitted = entries.filter(([, run]) => run.state === 'submitted')
        requireThat(submitted.length <= 1, 'workflow_running')
        if (submitted.length) {
          const [stepId, run] = submitted[0]!
          // Existing manually launched work has no completion contract; allow one manual review.
          if (!run.result) return a.reason === 'legacy_review' ? w : this.mark(w, 'running', 'legacy_review')
          const elapsed = this.now() - (run.startedAt ?? 0)
          stage = 'observe'
          const observed = run.turnEnded ? 'done' : run.plan && this.runtime.observe ? await this.runtime.observe(run.plan, w.workspace) : 'unknown'
          if (this.stopped) return w
          if (observed !== 'done' && elapsed >= 30 * 60_000) return this.mark(w, 'paused', 'step_timeout')
          if (observed === 'blocked' && elapsed > 15000) return this.mark(w, 'paused', 'agent_blocked')
          if (observed === 'unknown' && elapsed > 120000) return this.mark(w, 'paused', 'monitor_unavailable')
          if (observed !== 'done') return w
          // Read only after turn end: a partially written or provisional report is not a failure yet.
          stage = 'report'
          let result
          try { result = await this.flows.result(w.id, stepId, w.workspace, true) }
          catch { return this.mark(w, 'paused', 'result_invalid') }
          if (result?.repair && a.endToEnd && !w.analysis!.steps.find(step => step.id === stepId)?.reviewRequired) {
            try { return await this.flows.repair(w.id, stepId, w.workspace) }
            catch (error) {
              if (error instanceof RouterError && error.code === 'repair_limit') return this.mark(w, 'paused', 'repair_limit')
              throw error
            }
          }
          if (result && (result.status !== 'completed' || result.questions.length || result.checks.some(c => c.status !== 'passed'))) return this.mark(w, 'paused', result.questions.length || result.status === 'blocked' ? 'agent_blocked' : 'checks_failed')
          if (!result) return elapsed <= 20000 ? w : this.mark(w, 'paused', 'result_missing')
          if (w.analysis!.steps.find(step => step.id === stepId)?.reviewRequired) return this.mark(w, 'paused', 'review_required')
          return this.flows.review(w.id, stepId, result.summary, w.workspace, true)
        }
        if (w.analysis!.steps.every(s => w.runs[s.id]?.state === 'completed')) return this.mark(w, 'completed', null)
        if (a.dispatches >= a.limit) return this.mark(w, 'paused', 'expired')
        const step = w.analysis!.steps.find(s => ['waiting', 'planned'].includes(w.runs[s.id]?.state ?? '') && s.dependsOn.every(id => w.runs[id]?.state === 'completed'))
        requireThat(step, 'workflow_not_ready')
        if (!routingBudget(config, await this.engine.ledger(), w).sufficient) return this.mark(w, 'paused', 'budget_exhausted')
        this.controller = new AbortController()
        w = await this.flows.route(w.id, step.id, w.workspace, true, this.controller.signal)
        const plan = w.runs[step.id]!.plan!
        this.planId = plan.id
        if (this.stopped || this.controller.signal.aborted) { await this.engine.cancel(plan.id); return w }
        if (!plan.evidence.verified) return this.mark(w, 'paused', 'unverified')
        // Only low confidence may use the operator's exact configured fallback.
        // An excluded fallback must never silently become the first eligible profile.
        const fallbackAllowed = config.live && plan.reason === 'low_confidence_fallback'
          && plan.profile.id === config.fallback && step.allowedAgents.includes(plan.profile.agent)
        const rankedAllowed = config.live && plan.reason === 'low_confidence_ranked'
          && step.allowedAgents.includes(plan.profile.agent)
          && atLeastFallback(plan.profile, config.profiles.find(p => p.id === config.fallback && step.allowedAgents.includes(p.agent)))
        if (plan.reason !== (config.live ? 'selected' : 'offline') && !fallbackAllowed && !rankedAllowed) return this.mark(w, 'paused', routingFailure(plan.reason))
        // Recheck authorization after routing, before the irreversible launch request.
        if (this.now() >= a.expiresAt) return this.mark(w, 'paused', 'expired')
        const latest = await this.engine.config()
        if (digest(latest) !== a.configHash || !latest.execution) return this.mark(w, 'paused', 'settings_changed')
        stage = 'dispatch'
        try {
          w = await this.flows.launch(w.id, step.id, w.workspace, true, () => {
            requireThat(!this.stopped && !this.controller?.signal.aborted, 'dispatch_paused')
            requireThat(this.now() < a.expiresAt, 'dispatch_expired')
          })
        } catch (error) {
          if (!(error instanceof RouterError)) throw error
          const current = await this.flows.get(w.id, w.workspace)
          const cancelledBeforeDispatch = this.stopped && current.runs[step.id]?.state === 'planned'
          if (!cancelledBeforeDispatch && !['dispatch_paused', 'dispatch_expired'].includes(error.code)) throw error
          return this.flows.automatic(w.id, w.workspace, {
            ...current.automatic!, state: 'paused', reason: error.code === 'dispatch_expired' ? 'expired' : 'paused'
          })
        }
        if (w.runs[step.id]!.state !== 'submitted') return this.mark(w, 'paused', 'dispatch_unknown')
        return w
      } catch (error) {
        const code = error instanceof RouterError ? error.code : ''
        return this.mark(await this.flows.get(w.id, w.workspace), 'paused',
          code === 'workflow_prompt_too_large' ? 'prompt_too_large' : code === 'dispatch_blocked' ? 'dispatch_unknown' : 'operation_failed', stage)
      }
      finally { this.controller = null; this.planId = null }
    })
  }
}
