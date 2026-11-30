import { record, requireThat, RouterError } from './config.ts'
import type { StepRun } from './workflow.ts'
export interface StepResult {
  version: 1 | 2 | 3; workflowId: string; stepId: string; planId: string; token: string
  status: 'completed' | 'blocked' | 'failed'; summary: string
  checks: { name: string; status: 'passed' | 'failed'; evidence: string }[]; questions: string[]
  repair?: string | null
  findings?: { severity: 'P0' | 'P1' | 'P2' | 'P3'; summary: string; evidence: string }[]
}
export const REPORT_BYTES = 8192
export const REPORT_SUMMARY_BYTES = 512
export const MANUAL_REVIEW_BYTES = 160

export type ResultIssue =
  | { path: string; rule: 'format' | 'binding' | 'missing' | 'unreadable' | 'json' | 'unexpected_fields' }
  | { path: string; rule: 'bytes'; actual: number; limit: number }
  | { path: string; rule: 'items'; actual: number; min: number; limit: number }

export class ResultValidationError extends RouterError {
  constructor(readonly issue: ResultIssue) { super('invalid_step_result') }
}
function format(condition: unknown, path: string): asserts condition {
  if (!condition) throw new ResultValidationError({ path, rule: 'format' })
}
function object(value: unknown, path: string, keys: string[]): asserts value is Record<string, unknown> {
  format(record(value), path)
  const missing = keys.find(key => !Object.hasOwn(value, key))
  if (missing) throw new ResultValidationError({ path: path === 'report' ? missing : path + '.' + missing, rule: 'missing' })
  if (Object.keys(value).length !== keys.length) throw new ResultValidationError({ path, rule: 'unexpected_fields' })
}
export function reportBytes(actual: number, limit: number, path: string): void {
  if (actual > limit) throw new ResultValidationError({ path, rule: 'bytes', actual, limit })
}
function text(value: unknown, limit: number, path: string): void {
  format(typeof value === 'string' && value.trim() && !value.includes('\0'), path)
  reportBytes(Buffer.byteLength(value), limit, path)
}
function items(value: unknown, min: number, limit: number, path: string): asserts value is unknown[] {
  format(Array.isArray(value), path)
  if (value.length < min || value.length > limit) throw new ResultValidationError({ path, rule: 'items', actual: value.length, min, limit })
}
export function validateStepResult(value: unknown, workflowId: string, stepId: string, run: StepRun): StepResult {
  format(record(value), 'report')
  const version = value.version
  format(version === 1 || version === 2 || version === 3, 'version')
  object(value, 'report', ['version', 'workflowId', 'stepId', 'planId', 'token', 'status', 'summary', 'checks', 'questions', ...(version >= 2 ? ['findings'] : []), ...(version === 3 ? ['repair'] : [])])
  requireThat(run.plan && run.result, 'result_contract_missing')
  for (const [path, expected] of Object.entries({ workflowId, stepId, planId: run.plan.id, token: run.result.token })) {
    if (value[path] !== expected) throw new ResultValidationError({ path, rule: 'binding' })
  }
  format(value.status === 'completed' || value.status === 'blocked' || value.status === 'failed', 'status')
  text(value.summary, REPORT_SUMMARY_BYTES, 'summary')
  items(value.checks, 1, 8, 'checks')
  for (const [i, check] of value.checks.entries()) {
    const path = `checks[${i}]`
    object(check, path, ['name', 'status', 'evidence'])
    text(check.name, 80, path + '.name')
    format(check.status === 'passed' || check.status === 'failed', path + '.status')
    text(check.evidence, 400, path + '.evidence')
  }
  items(value.questions, 0, 4, 'questions')
  for (const [i, question] of value.questions.entries()) text(question, 200, `questions[${i}]`)
  if (version >= 2) {
    items(value.findings, 0, 8, 'findings')
    for (const [i, finding] of value.findings.entries()) {
      const path = `findings[${i}]`
      object(finding, path, ['severity', 'summary', 'evidence'])
      format(finding.severity === 'P0' || finding.severity === 'P1' || finding.severity === 'P2' || finding.severity === 'P3', path + '.severity')
      text(finding.summary, REPORT_SUMMARY_BYTES, path + '.summary')
      text(finding.evidence, 400, path + '.evidence')
    }
  }
  if (version === 3 && value.repair !== null) {
    format(value.status !== 'blocked' && value.questions.length === 0 &&
      (value.checks.some(check => record(check) && check.status === 'failed') || (value.findings as unknown[]).length > 0), 'repair')
    text(value.repair, 400, 'repair')
  }
  return value as unknown as StepResult
}
export function resultInstructions(workflowId: string, stepId: string, run: StepRun, adaptive = false): string {
  requireThat(run.result && run.plan, 'result_contract_missing')
  const summaryLimit = run.result.summaryLimit ?? MANUAL_REVIEW_BYTES
  return `\nAutomatic workflow: no agents. Complete this step only. Last filesystem action: atomically write UTF-8 JSON (<=${REPORT_BYTES} bytes) to ${JSON.stringify(run.result.path)}. Schema (exact keys): ${JSON.stringify({ version: adaptive ? 3 : 2, workflowId, stepId, planId: run.plan.id, token: run.result.token, status: 'completed|blocked|failed', summary: `<=${summaryLimit} UTF-8 bytes`, checks: [{ name: '<=80 bytes', status: 'passed|failed', evidence: '<=400 bytes' }], findings: [{ severity: 'P0|P1|P2|P3', summary: `<=${summaryLimit} bytes`, evidence: '<=400 bytes' }], questions: [], ...(adaptive ? { repair: 'null or <=400 UTF-8 bytes' } : {}) })}. checks: 1..8; findings: 0..8; questions: 0..4 strings <=200 bytes. status/checks describe completion against THIS STEP's acceptance, not product health. A completed audit can have findings and passed audit checks. Put observed product defects in findings, with evidence; never hide failed implementation/acceptance checks there. Unperformed checks cannot pass. Use blocked for unresolved questions or permissions, failed for unmet step acceptance. Findings alone do not fail an audit or prove readiness; propagate them to dependent steps. Validate exact keys and UTF-8 limits. After writing, finish the turn, no further tools. Evidence is self-reported.${adaptive ? ' Set repair to null unless an observed defect requires a concrete correction explicitly within the original task. Set repair to a concise evidence-based correction note. Do not request new permissions, changes outside scope, or repairs for unavailable checks. Block on unresolved scope or user decisions.' : ''}`
}
