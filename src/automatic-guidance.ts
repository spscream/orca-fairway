import type { Message } from './core/i18n.ts'
import type { Step, Workflow } from './core/workflow.ts'

export interface AutomaticGuidance {
  message: Message
  step?: Step
}

export function automaticGuidance(w: Workflow): AutomaticGuidance | undefined {
  const a = w.automatic
  if (!a) return

  const preparing = a.endToEnd && w.approvedHash === null
  if (a.reason === 'dispatch_unknown') {
    const dispatchProblem = ['dispatch_pending', 'dispatch_unknown', 'dispatch_failed']
    const candidates = Object.entries(w.runs).filter(([, run]) => dispatchProblem.includes(run.state))
    if (dispatchProblem.includes(w.coordinator.state)) {
      if (candidates.length === 0) return { message: 'The coordinator dispatch outcome is unknown. Look for its session in Orca. Do not retry the dispatch.' }
    } else if (!preparing && candidates.length === 1) {
      const step = w.analysis?.steps.find(step => step.id === candidates[0]![0])
      if (step) return { step, message: 'The dispatch outcome is unknown. Look for this step’s session in Orca. Do not retry the dispatch.' }
    }
    return { message: 'The dispatch outcome is unknown. Check Orca for an existing session. Do not retry the dispatch.' }
  }

  if (a.reason !== 'agent_blocked' && a.reason !== 'review_required' && a.reason !== 'legacy_review') return
  const submitted = Object.entries(w.runs)
    .filter(([, run]) => run.state === 'submitted')
    .map(([id, run]) => ({ run, step: w.analysis?.steps.find(step => step.id === id) }))
  const current = !preparing && submitted.length === 1 ? submitted[0] : undefined

  if (a.reason === 'agent_blocked') {
    if (submitted.length === 0) {
      if (preparing && w.coordinator.state === 'submitted') {
        return { message: 'Open the coordinator’s chat in Orca and reply to its request.' }
      }
      return
    }
    // An ended turn needs a question in its validated report. Before turn end,
    // only an automatic submission can have triggered the executor block.
    if (!submitted.some(({ run }) => run.result && (!run.turnEnded || run.outcome?.questions.length))) return
    return current?.step
      ? { step: current.step, message: 'Open this step’s executor chat in Orca and reply to its request.' }
      : { message: 'Check Orca for a request that needs your reply.' }
  }

  const legacy = a.reason === 'legacy_review'
  const hasReviewCandidate = submitted.some(({ run, step }) => legacy ? !run.result : run.result && (!step || step.reviewRequired))
  if (preparing || !hasReviewCandidate) return
  if (current?.step) {
    return { step: current.step, message: legacy
      ? 'Read the result in the executor’s Orca chat, then use the step’s review controls.'
      : 'Open this step, read the executor report, then use the step’s review controls.' }
  }
  return { message: 'Check the workflow for a result awaiting review and use the available review controls.' }
}
