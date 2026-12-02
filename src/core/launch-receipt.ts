import { record } from './config.ts'
import { parseJson } from './json.ts'
import type { CommandResult, Plan } from './types.ts'
const handlePattern = /^[a-zA-Z0-9_:./-]{1,256}$/
const sessionPattern = /^[a-zA-Z0-9_-]{1,128}$/
const operationPattern = /^[a-zA-Z0-9_:.-]{1,160}$/
export function validDispatch(value: unknown): boolean {
  return record(value) && Object.keys(value).every(k => ['kind', 'handle', 'sessionId', 'operationId'].includes(k)) &&
    (value.kind === 'terminal' || value.kind === 'structured') && typeof value.handle === 'string' && handlePattern.test(value.handle) &&
    (value.sessionId === undefined || typeof value.sessionId === 'string' && sessionPattern.test(value.sessionId)) &&
    (value.operationId === undefined || typeof value.operationId === 'string' && operationPattern.test(value.operationId))
}
/** agent launch returns the launch directly; worktree create wraps it in result.launch. */
export function launchReceipt(value: unknown): NonNullable<Plan['dispatch']> | null {
  if (!record(value) || value.ok !== true || Object.hasOwn(value, 'error') || !record(value.result)) return null
  const result = value.result
  let launch = result
  if (Object.hasOwn(result, 'launch')) {
    if (!record(result.launch) || Object.hasOwn(result, 'outcome') || Object.hasOwn(result, 'prompt')) return null
    launch = result.launch
  }
  if (!record(launch.outcome) || !record(launch.prompt)) return null
  const { kind, handle } = launch.outcome
  if (!['structured', 'terminal'].includes(kind as string) || typeof handle !== 'string' || !handlePattern.test(handle)) return null
  if (launch.prompt.outcome !== (kind === 'structured' ? 'journaled' : 'handed-to-terminal')) return null
  // Retain identifiers only; never store prompt text, warnings or the full CLI response.
  const operationId = result.operationId ?? launch.operationId
  return { kind: kind as 'structured' | 'terminal', handle,
    ...(typeof launch.outcome.sessionId === 'string' && sessionPattern.test(launch.outcome.sessionId) ? { sessionId: launch.outcome.sessionId } : {}),
    ...(typeof operationId === 'string' && operationPattern.test(operationId) ? { operationId } : {}) }
}

export function classifyLaunchResult({ code, stdout }: CommandResult):
  | { state: 'submitted'; dispatch: NonNullable<Plan['dispatch']> }
  | { state: 'dispatch_failed'; reason: 'launch_refused' }
  | { state: 'dispatch_unknown'; reason: 'launch_invalid_receipt' | 'launch_unconfirmed' } {
  let receipt: unknown
  try { receipt = parseJson(stdout) } catch { return { state: 'dispatch_unknown', reason: 'launch_invalid_receipt' } }
  if (code === 0) {
    const dispatch = launchReceipt(receipt)
    if (dispatch) return { state: 'submitted', dispatch }
  }
  // Orca emits this local CLI envelope for argument and capability checks
  // before agent.launch. RPC errors and recovery data can follow a launch.
  if (code > 0 && record(receipt) && receipt.ok === false && receipt.id === 'local' &&
      Object.keys(receipt).every(key => ['id', 'ok', 'error', '_meta'].includes(key)) &&
      record(receipt._meta) && receipt._meta.runtimeId === null && Object.keys(receipt._meta).length === 1 &&
      record(receipt.error) && typeof receipt.error.message === 'string' && Object.keys(receipt.error).length === 2 &&
      (receipt.error.code === 'invalid_argument' || receipt.error.code === 'incompatible_runtime')) {
    return { state: 'dispatch_failed', reason: 'launch_refused' }
  }
  return { state: 'dispatch_unknown', reason: 'launch_unconfirmed' }
}
