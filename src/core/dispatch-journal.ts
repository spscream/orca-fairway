import { record, requireThat } from './config.ts'
import { savedHash, savedId } from './saved-plan.ts'

export interface DispatchAttempt {
  planId: string
  attemptId: string
}

export const DISPATCH_ROLLBACK_LIMIT = 16

export function dispatchRollbacks(value: unknown): DispatchAttempt[] {
  if (value == null) return []
  requireThat(Array.isArray(value) && value.length <= DISPATCH_ROLLBACK_LIMIT, 'invalid_dispatch_state')
  return value.map(proof => {
    requireThat(record(proof) && Object.keys(proof).length === 2 &&
      savedId(proof.planId) && savedId(proof.attemptId), 'invalid_dispatch_state')
    return { planId: proof.planId, attemptId: proof.attemptId }
  })
}

export type DispatchJournal = {
  planId: string
  planHash: string
} & ({ phase: 'pre_call' | 'on_boundary'; attemptId?: string } | { phase: 'rolled_back'; attemptId: string })

export function dispatchJournal(value: unknown): DispatchJournal | boolean | null {
  if (value == null) return null
  if (typeof value === 'boolean') return value
  requireThat(record(value) && Object.keys(value).length === (Object.hasOwn(value, 'attemptId') ? 4 : 3) &&
    savedId(value.planId) && savedHash(value.planHash), 'invalid_dispatch_state')
  const { planId, planHash, phase, attemptId } = value
  if (phase === 'rolled_back') {
    requireThat(savedId(attemptId), 'invalid_dispatch_state')
    return { planId, planHash, phase, attemptId }
  }
  requireThat((phase === 'pre_call' || phase === 'on_boundary') &&
    (!Object.hasOwn(value, 'attemptId') || savedId(attemptId)), 'invalid_dispatch_state')
  return { planId, planHash, phase, ...(savedId(attemptId) ? { attemptId } : {}) }
}
