import type { Config, Ledger, Plan, Agent } from './core/types.ts'
import type { Workflow, AnalysisInspection } from './core/workflow.ts'
import type { BalanceSnapshot } from './core/balance.ts'
import type { ResultIssue } from './core/results.ts'
import type { DispatchAttempt } from './core/dispatch-journal.ts'
export type WorkflowAction = 'startAutomatic' | 'pauseAutomatic' | 'refreshCoordinator' | 'launchCoordinator' | 'read' | 'approve' | 'route' | 'launch' | 'inspectResult' | 'review' | 'cancel'
export interface WorkspaceTarget { id: string; path: string }
export interface Status { config: Config; ledger: Ledger; keyPresent: boolean; workspace: (WorkspaceTarget & { name: string }) | null; lastPlan: Plan | null; dispatchBlocked: boolean; dispatchRollbacks?: DispatchAttempt[]; bridgePath: string | null; piAvailable?: false; workflow: Workflow | null; balance: BalanceSnapshot | null; reportCheck?: { stepId: string; issue: ResultIssue | null } }
export {}
declare module 'orca' {
  interface PluginRequests {
    'fairway.balance': { output: BalanceSnapshot }
    'fairway.workflow.inspect': { input: { id: string; target: WorkspaceTarget }; output: AnalysisInspection }
    'fairway.workflow.create': { input: { target: WorkspaceTarget; task: string; endToEnd?: true } & ({ profileId: string; routingBrief?: never } | { routingBrief: string; profileId?: never }); output: Workflow }
    'fairway.workflow.action': { input: { id: string; target: WorkspaceTarget; action: WorkflowAction; stepId?: string; review?: string; attemptId?: string }; output: Workflow }
    'fairway.status': { output: Status }
    'fairway.history': { output: { json: string; exportJson?: string } }
    'fairway.config': { input: { config: string }; output: Status }
    'fairway.key': { input: { key: string }; output: { present: boolean } }
    'fairway.plan': { input: { id: string; target: WorkspaceTarget; task: string; agent: Agent | 'auto' }; output: Plan }
    'fairway.cancel': { input: { id: string }; output: { cancelled: true } }
    'fairway.launch': { input: { id: string; target: WorkspaceTarget; task: string; attemptId?: string }; output: Plan }
    'fairway.bridge': { input: { enabled: boolean }; output: { path: string | null } }
  }
}
