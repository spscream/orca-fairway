export const AGENT_IDS = ['codex', 'pi', 'cursor', 'opencode'] as const
export type Agent = typeof AGENT_IDS[number]
export function supportedAgent(value: unknown): value is Agent {
  return AGENT_IDS.some(agent => agent === value)
}
export type Effort = 'off' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export interface Profile {
  id: string
  agent: Agent
  model: string
  effort: Effort | null
  description: string
  operatorConfirmed: boolean
  level?: 'routine' | 'standard' | 'deep' | null
}
export interface Config {
  version: 1
  profiles: Profile[]
  fallback: string
  live: boolean
  unlimitedJev: boolean
  execution: boolean
  budgetMicrousd: number
  maxCalls: number
}
export interface Ledger { calls: number; reservedMicrousd: number }
export interface Workspace { id: string; path: string; host: 'local' }
export interface Evidence { verified: boolean; source: string }
export interface Plan {
  id: string; profile: Profile; reason: string; confidence: number | null
  createdAt: number; expiresAt: number; configHash: string; taskHash: string; workspaceHash: string
  evidence: Evidence; costUsd: number | null; reservedMicrousd: number
  state: 'shadow' | 'cancelled' | 'dispatch_pending' | 'submitted' | 'dispatch_unknown' | 'dispatch_failed'
  keyRevision?: string | null
  purpose?: 'coordinator' | 'workflow'
  dispatch?: { kind: 'structured' | 'terminal'; handle: string; sessionId?: string; operationId?: string }
  observedModel: string | null; observedEffort: string | null
}
export interface Store { exclusive?<T>(action: () => Promise<T>): Promise<T>; keys?(): Promise<string[]>; get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> }
export interface Transport { (url: string, options: { body?: string; key?: string; signal: AbortSignal }): Promise<unknown> }
export interface CommandResult { code: number; stdout: string }
export interface Runtime {
  verify(profile: Profile, workspace?: Workspace): Promise<Evidence>
  observe?(plan: Plan, workspace: Workspace): Promise<'working' | 'done' | 'blocked' | 'unknown'>
  launch(profile: Profile, task: string, workspace: Workspace): Promise<CommandResult>
}
