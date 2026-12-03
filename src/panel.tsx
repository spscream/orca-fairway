import { TASK_BYTES } from './core/limits.ts'
import { t } from './ui-i18n.ts'
import type { Message } from './core/i18n.ts'
import { atom, Badge, Button, Callout, Card, Code, Collapsible, Heading, IconButton, Image, Input, KeyValue, files, plugin, read, RelativeTime, Row, Select, set, Spinner, Stack, Switch, Text, Textarea, settings, type PanelContext } from 'orca'
import type { Agent, Config, Effort, Plan, Profile } from './core/types.ts'
import { PROFILE_LEVELS } from './core/profile-level.ts'
import { PROFILE_PRESETS } from './core/profile-presets.ts'
import { DEFAULT_CONFIG, record, withoutPi } from './core/config.ts'
import { diagnosticExport, diagnosticHistory, type DiagnosticEvent } from './core/diagnostics.ts'
import { budgetFromText } from './core/preferences.ts'
import type { Status, WorkspaceTarget } from './protocol.ts'
import { workflowPanel, clearWorkflowDrafts, reconcileWorkflow } from './workflow-panel.tsx'
import type { BalanceItem } from './core/balance.ts'
import { bytes, displayState, newRequestId, textLimitWarning } from './ui-presentation.ts'
import { knownErrorCode } from './core/ui-errors.ts'
const state = atom<Status | null>(null)
const loadingStatus = atom(false), statusError = atom<Message | null>(null)
const launching = atom(false)
const task = atom('taskDraft', '', { persist: 'workspace' }), agent = atom<Agent | 'auto'>('agentDraft', 'codex', { persist: 'workspace' }), plan = atom<Plan | null>(null)
const diagnostics = atom<string | null>(null)
const journal = atom<DiagnosticEvent[]>([]), journalLoading = atom(false), journalError = atom(false)
const boundPlan = atom<string | null>(null), uncertain = atom<{ planId: string; target: WorkspaceTarget; attemptId?: string } | null>('uncertainDispatch', null, { persist: 'workspace' })
const keyBusy = atom(false), keySaved = atom(false), balanceError = atom(false)
const balanceLoading = atom(false), balanceEpoch = atom(0)
const draft = atom<Config>('configDraft', DEFAULT_CONFIG, { persist: 'workspace' }), budget = atom('budgetDraft', '0.1', { persist: 'workspace' }), calls = atom('callsDraft', '5', { persist: 'workspace' }), selectedProfile = atom('profileDraft', 0, { persist: 'workspace' }), dirty = atom('configDirty', false, { persist: 'workspace' }), saving = atom(false)
const apiKey = atom(''), busy = atom(false), error = atom<Message | ''>(''), activeId = atom<string | null>(null)
const templatesOpen = atom(false)
const agentOptions: { value: Agent; label: string }[] = [
  { value: 'codex', label: 'Codex' }, { value: 'pi', label: 'Pi' },
  { value: 'cursor', label: 'Cursor Agent' }, { value: 'opencode', label: 'OpenCode Go' }
]
async function saveDiagnostics(): Promise<void> {
  const data = read(diagnostics)
  if (!data) return
  try {
    await files.saveAs({ suggestedName: 'fairway-diagnostics.json', mimeType: 'application/json', data })
  } catch (error) { showError(error) }
}
const tab = atom('tab', 'task', { persist: 'plugin' })
const savedStateMessages: Record<string, Message> = {
  workflow_not_found: 'A saved workflow or plan record is missing.',
  plan_not_found: 'A saved workflow or plan record is missing.',
  invalid_plan: 'The saved workflow or plan contains inconsistent data.',
  invalid_workflow: 'The saved workflow or plan contains inconsistent data.',
  invalid_automatic_state: 'The saved workflow or plan contains inconsistent data.'
}
function showError(e: unknown): void {
  const known: Record<string, Message> = {
    ...savedStateMessages,
    workflow_prompt_too_large: 'The prepared executor prompt exceeds 65536 UTF-8 bytes.',
    automatic_budget_exhausted: 'The JEV allowance cannot cover the remaining steps. Increase the limits in Settings, then continue.',
    automatic_workflow_active: 'Finish the active plan or confirm its executor has ended before starting another plan.', automatic_running: 'Pause automatic execution before using manual controls.',
    local_workspace_required: 'A local Orca workspace is required.', execution_disabled: 'Execution is disabled in Fairway settings.',
    profile_unverified: 'The model and effort pair is unverified.', plan_changed: 'The task or settings changed. Select a profile again.',
    result_missing: 'The executor report is missing or invalid.', invalid_step_result: 'The executor report is missing or invalid.',
    plan_not_launchable: 'The decision was cancelled, expired, or already used.', plan_already_consumed: 'This decision cannot be dispatched again.',
    dispatch_blocked: 'The dispatch outcome is unknown. Further dispatch and dependent steps are blocked. Inspect Orca.',
    no_profiles_for_agent: 'Add profiles for the selected agent in Settings.', invalid_config: 'Check the profile settings.', invalid_task: 'Text is too long. Shorten it to continue.',
    invalid_budget: 'Budget must be nonnegative, with up to 6 decimal places.', invalid_call_limit: 'The attempt limit must be a nonnegative integer.',
    invalid_profile_id: 'ID: start with a lowercase ASCII letter; use letters, digits, hyphens or underscores, up to 40 characters.',
    invalid_effort: 'Select a supported effort.', invalid_model: 'Enter an exact model ID without spaces or commands.', invalid_description: 'The profile description must contain 1–400 characters.',
    invalid_profile_level: 'Assign a profile level or leave it unranked.', duplicate_profile: 'Profile IDs must be unique.', invalid_fallback: 'Select an existing fallback profile.',
    invalid_pi_pair: 'For Pi, enter provider/model and a supported effort.', invalid_codex_pair: 'For Codex, enter a model without a provider prefix and a supported effort.',
    invalid_cursor_pair: 'Cursor requires an exact model ID; auto is not allowed.',
    invalid_opencode_pair: 'OpenCode requires an exact opencode-go/model ID and uses the model’s default effort.',
    coordinator_prompt_too_large: 'The prepared coordinator prompt exceeds 65536 UTF-8 bytes.',
    workflow_active: 'Close the current workflow or complete its subtasks.', workflow_task_too_large: 'The coordinator task must fit within 8192 UTF-8 bytes.',
    workflow_workspace_changed: 'This workflow belongs to another workspace.', analysis_not_found: 'The coordinator has not written the analysis file yet.',
    workspace_target_changed: 'The workspace changed. Confirm the displayed workspace and try again.',
    invalid_analysis: 'The analysis file is invalid or exceeds the limits.', invalid_dependencies: 'The workflow contains duplicate steps, a cycle, or an unknown dependency.',
    analysis_needs_clarification: 'Resolve open questions and unavailable sources with the coordinator first.', analysis_already_approved: 'An approved workflow cannot be replaced. Create a new workflow.',
    analysis_missing_sources: 'The analysis must list every URL from the original task.',
    dependencies_not_reviewed: 'Review and accept dependency results first.', workflow_running: 'Review the currently dispatched subtask first.',
    step_not_launchable: 'Select and verify a subtask profile first.', workflow_not_ready: 'The workflow is not ready or has been closed.',
    invalid_review: 'The result review must contain 1–160 UTF-8 bytes, without code or secrets.'
  }
  const code = knownErrorCode(e, new Set(Object.keys(known)))
  set(error, (code && known[code]) || 'The operation did not complete. Check the settings and Orca availability. Secrets and process output are hidden.')
}
function pendingDispatch(target: WorkspaceTarget | null | undefined) {
  const pending = read(uncertain)
  return target && pending?.target?.id === target.id && pending.target.path === target.path ? pending : null
}
function apply(s: Status, reset = !read(dirty)): void {
  set(state, s); set(plan, s.lastPlan); reconcileWorkflow(s.workflow, s)
  const pending = pendingDispatch(s.workspace), current = s.lastPlan
  const samePlan = pending && current?.id === pending.planId
  const resolved = s.dispatchBlocked === false && samePlan && ['submitted', 'dispatch_failed', 'cancelled'].includes(current.state)
  // Rollback is verified against the canonical plan, which may no longer be lastPlan.
  const rolledBack = pending?.attemptId && s.dispatchBlocked === false && (!samePlan || current.state === 'shadow') &&
    s.dispatchRollbacks?.some(proof => proof.planId === pending.planId && proof.attemptId === pending.attemptId)
  if (resolved || rolledBack)
    set(uncertain, null)
  if (s.piAvailable === false && read(agent) === 'pi') set(agent, 'codex')
  if (reset) { set(draft, s.config); set(budget, String(s.config.budgetMicrousd / 1e6)); set(calls, String(s.config.maxCalls)); set(selectedProfile, 0); set(dirty, false) }
  else if (s.piAvailable === false && read(draft).profiles.some(profile => profile.agent === 'pi')) {
    set(draft, withoutPi(read(draft))); set(selectedProfile, 0)
  }
}
function change(update: Partial<Config>): void { set(draft, { ...read(draft), ...update }); set(dirty, true) }
function editProfile(update: Partial<Profile>): void {
  const config = read(draft), index = read(selectedProfile), previous = config.profiles[index]!
  const profiles = config.profiles.map((p, i) => i === index ? { ...p, ...update } : p)
  change({ profiles, fallback: config.fallback === previous.id && update.id !== undefined ? update.id : config.fallback })
}
function codex62Replacement(profile: Profile): Profile {
  if (profile.agent !== 'codex') return profile
  const legacyModels: Record<string, string> = { routine: 'gpt-6-luna', standard: 'gpt-6.1-sol', deep: 'gpt-6-astra' }
  const preset = DEFAULT_CONFIG.profiles.find(p => p.id === profile.id && p.effort === profile.effort)
  if (!preset || profile.model !== legacyModels[preset.id]) return profile
  return { ...profile, model: preset.model, operatorConfirmed: false }
}
function addProfile(template?: typeof PROFILE_PRESETS[number]): void {
  const config = read(draft); if (config.profiles.length >= 24) return
  if (template) {
    if (config.profiles.some(profile => profile.id === template.id)) return
    change({ profiles: [...config.profiles, { ...template, operatorConfirmed: false }] })
    set(selectedProfile, config.profiles.length)
    set(templatesOpen, false)
    return
  }
  let n = 1; while (config.profiles.some(p => p.id === `profile-${n}`)) n++
  change({ profiles: [...config.profiles, { id: `profile-${n}`, agent: 'codex', model: '', effort: 'medium', description: '', level: null, operatorConfirmed: false }] })
  set(selectedProfile, config.profiles.length)
}
function removeProfile(): void {
  const config = read(draft); if (config.profiles.length <= 1) return
  const profiles = config.profiles.filter((_, i) => i !== read(selectedProfile))
  change({ profiles, fallback: profiles.some(p => p.id === config.fallback) ? config.fallback : profiles[0]!.id }); set(selectedProfile, 0)
}
async function refresh(): Promise<void> {
  if (read(loadingStatus)) return
  set(loadingStatus, true)
  try { apply(await plugin.request('fairway.status')); set(statusError, null) }
  catch (e) {
    const code = knownErrorCode(e, new Set(Object.keys(savedStateMessages)))
    set(statusError, code ? savedStateMessages[code]! : 'Unable to load status.')
  }
  finally { set(loadingStatus, false) }
}
async function loadHistory(): Promise<void> {
  set(journalLoading, true); set(journalError, false)
  try {
    const result = await plugin.request('fairway.history')
    const entries: unknown = JSON.parse(result.json)
    const exported: unknown = result.exportJson ? JSON.parse(result.exportJson) : null
    set(journal, diagnosticHistory(entries).slice(-20))
    set(diagnostics, record(exported) && exported.version === 1 && Array.isArray(exported.events) ? diagnosticExport(exported.events) : null)
  } catch {
    set(journal, [])
    set(journalError, true)
    set(diagnostics, null)
  } finally { set(journalLoading, false) }
}
export function setup(ctx: PanelContext): void {
  const timer = setInterval(() => { if (read(state)?.workflow?.automatic?.state === 'running') void refresh() }, 2500)
  const initialBalance = setTimeout(() => { if (!read(state)?.balance) void refreshBalance() }, 5000)
  const balanceTimer = setInterval(() => { void refreshBalance() }, 5 * 60_000)
  ctx.subscriptions.push({ dispose: () => { clearTimeout(initialBalance); clearInterval(balanceTimer) } })
  ctx.subscriptions.push({ dispose: () => clearInterval(timer) })
 ctx.subscriptions.push(settings.onDidChange(() => { void refresh() })); void refresh(); if (read(tab) === 'history') void loadHistory() }
async function route(): Promise<void> {
  const s = read(state), target = s?.workspace
  if (!target || s.dispatchBlocked || pendingDispatch(target) || bytes(read(task)) > TASK_BYTES) return
  const id = newRequestId()
  set(activeId, id); set(busy, true); set(error, ''); set(plan, null)
  try {
    const p = await plugin.request('fairway.plan', { id, target, task: read(task), agent: read(agent) }, { timeoutMs: 30_000 })
    const next = await plugin.request('fairway.status')
    if (read(activeId) === id) {
      set(state, next)
      if (next.workspace?.id === target.id && next.workspace.path === target.path) { set(plan, p); set(boundPlan, p.id) }
    }
  } catch (e) {
    if (knownErrorCode(e, new Set(['workspace_target_changed']))) await refresh()
    showError(e)
  } finally { set(busy, false) }
}
async function cancel(): Promise<void> {
  const id = read(activeId) ?? read(plan)?.id
  set(activeId, null); set(plan, null); set(boundPlan, null)
  if (id) try { await plugin.request('fairway.cancel', { id }) } catch (e) { showError(e) }
}
async function launch(): Promise<void> {
  const p = read(plan), s = read(state), target = s?.workspace
  if (!target || !p || s.dispatchBlocked || pendingDispatch(target) || read(boundPlan) !== p.id || !read(task).trim() || bytes(read(task)) > TASK_BYTES) return
  set(busy, true); set(launching, true); set(activeId, null); set(error, '')
  const attemptId = newRequestId()
  set(uncertain, { planId: p.id, target, attemptId })
  try {
    const result = await plugin.request('fairway.launch', { id: p.id, target, task: read(task), attemptId }, { timeoutMs: 45_000 })
    set(plan, result)
    if (result.state === 'submitted' || result.state === 'dispatch_failed') set(uncertain, null)
    const current = read(state)
    if (result.state === 'dispatch_unknown' && current?.workspace?.id === target.id && current.workspace.path === target.path)
      set(state, { ...current, dispatchBlocked: true })
  } catch (e) {
    if (knownErrorCode(e, new Set(['workspace_target_changed', 'dispatch_blocked']))) set(uncertain, null)
    else set(plan, { ...p, state: 'dispatch_unknown' })
    await refresh(); showError(e)
  } finally { set(busy, false); set(launching, false) }
}
async function save(): Promise<void> {
  set(error, ''); set(saving, true)
  try {
    if (!read(draft).unlimitedJev && (!/^\d+$/.test(read(calls).trim()) || !Number.isSafeInteger(Number(read(calls))))) throw new Error('invalid_call_limit')
    const config = { ...read(draft), budgetMicrousd: read(draft).unlimitedJev ? read(draft).budgetMicrousd : budgetFromText(read(budget)), maxCalls: read(draft).unlimitedJev ? read(draft).maxCalls : Number(read(calls)) }
    const profileId = config.profiles[read(selectedProfile)]?.id
    const result = await plugin.request('fairway.config', { config: JSON.stringify(config) })
    set(activeId, null); apply(result, true); set(plan, null)
    set(selectedProfile, Math.max(0, result.config.profiles.findIndex(profile => profile.id === profileId)))
  } catch (e) { showError(e) } finally { set(saving, false) }
}
async function keySave(remove = false): Promise<void> {
  if (read(keyBusy) || (!remove && !read(apiKey).trim())) return
  set(keyBusy, true); set(keySaved, false); set(error, '')
  set(balanceEpoch, read(balanceEpoch) + 1); set(balanceLoading, false)
  const current = read(state); if (current) set(state, { ...current, balance: null })
  try { await plugin.request('fairway.key', { key: remove ? '' : read(apiKey) }); set(apiKey, ''); await refresh(); set(keySaved, true) } catch (e) { set(apiKey, ''); showError(e) } finally { set(keyBusy, false) }
}
async function refreshBalance(): Promise<void> {
  if (!read(state)?.keyPresent || read(keyBusy) || read(balanceLoading)) return
  const epoch = read(balanceEpoch) + 1; set(balanceEpoch, epoch); set(balanceLoading, true); set(balanceError, false)
  try {
    const balance = await plugin.request('fairway.balance', undefined, { timeoutMs: 12_000 })
    const current = read(state); if (current && read(balanceEpoch) === epoch) set(state, { ...current, balance })
  } catch (e) { if (read(balanceEpoch) === epoch) set(balanceError, true) }
  finally { if (read(balanceEpoch) === epoch) set(balanceLoading, false) }
}
function balanceText(value?: BalanceItem): string {
  if (!value) return t('Not checked')
  if (value.state === 'available' && value.remainingUsd !== null) return '$' + value.remainingUsd.toFixed(4)
  const messages: Record<Exclude<BalanceItem['state'], 'available'>, Message> = {
    unlimited: 'No key limit', restricted: 'Management key required', unavailable: 'Unavailable',
    missing_key: 'Not set', invalid_key: 'Invalid key', timeout: 'Request timed out'
  }
  return value.state === 'available' ? t('Unavailable') : t(messages[value.state])
}
async function bridge(enabled: boolean): Promise<void> {
  try { await plugin.request('fairway.bridge', { enabled }); await refresh() } catch (e) { showError(e) }
}
function settingsForm(ready: boolean, options: typeof agentOptions) {
  const config = read(draft), profile = config.profiles[read(selectedProfile)] ?? config.profiles[0]!
  const efforts = profile.agent === 'pi' ? ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] : ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  const templates = PROFILE_PRESETS.filter(template => options.some(option => option.value === template.agent) && !config.profiles.some(p => p.id === template.id))
  return <Stack gap="md">
    <Card title={t("Allowed profiles")} description={t("Up to 24 profiles. Pair availability is verified separately before dispatch.")}>
      <Stack gap="sm">
        {config.profiles.some(p => codex62Replacement(p) !== p) ? <Button onPress={() => change({ profiles: read(draft).profiles.map(codex62Replacement) })}>{t('Update built-in profiles to Codex 6.2')}</Button> : null}
        {config.profiles.map((p, i) => <Stack key={i} gap="xs">
          <Row gap="xs" align="center" wrap>
            <Button size="sm" variant={i === read(selectedProfile) ? 'solid' : 'ghost'}
              onPress={() => set(selectedProfile, i)}>{p.id || t('No ID')}</Button>
            {p.id === config.fallback ? <Badge>{t('Fallback profile')}</Badge> : null}
          </Row>
          <Text size="sm" muted>{[agentOptions.find(option => option.value === p.agent)?.label, p.model || t('model not set'), p.effort].filter(Boolean).join(' · ')}</Text>
        </Stack>)}
        <Text size="sm" muted>{t('Fallback is the default when JEV is off and can be used when confidence is low.')}</Text>
        <Button variant="ghost" icon="add" disabled={config.profiles.length >= 24} onPress={() => addProfile()}>{t('Add profile')}</Button>
        {templates.length > 0 && config.profiles.length < 24 ? <Collapsible title={t('Profile templates')} open={read(templatesOpen)} onChange={v => set(templatesOpen, v)}>
          <Stack gap="sm">
            {templates.map(p => <Stack key={p.id} gap="xs">
              <Text weight="semibold">{p.id} · {p.model || 'provider/model'}{p.effort ? ' · ' + p.effort : ''}</Text>
              <Text muted size="sm">{p.description}</Text>
              <Button size="sm" variant="ghost" icon="add" onPress={() => addProfile(p)}>{t('Add template')} · {p.id}</Button>
            </Stack>)}
          </Stack>
        </Collapsible> : null}
      </Stack>
    </Card>
    <Card title={t('Profile to edit') + ' · ' + (profile.id || t('No ID'))}>
      <Stack gap="sm">
        <Input label={t("Profile ID")} value={profile.id} maxLength={40} onChange={id => editProfile({ id })} />
        <Select label={t("Profile agent")} value={profile.agent} options={options} onChange={v => editProfile({ agent: v as Agent, model: '', effort: v === 'cursor' || v === 'opencode' ? null : 'medium', operatorConfirmed: false })} />
        <Input label={t("Profile model")} value={profile.model} maxLength={120} placeholder={profile.agent === 'opencode' ? 'opencode-go/model' : profile.agent === 'pi' ? 'provider/model' : t("Exact ID from the agent catalog")} onChange={model => editProfile({ model, operatorConfirmed: false })} />
        {profile.agent === 'opencode' ? <Text muted>{t('OpenCode requires an exact opencode-go/model ID and uses the model’s default effort.')}</Text> : profile.agent === 'cursor' ? <Text muted>{t("Cursor effort is encoded in its native model ID. No separate effort flag is sent; auto is not allowed.")}</Text> : <Select label={t("Profile effort")} value={profile.effort ?? 'medium'} options={efforts.map(value => ({ value, label: value === 'none' ? t("none") : value }))} onChange={v => editProfile({ effort: v as Effort, operatorConfirmed: false })} />}
        <Select label={t("Profile level")} value={profile.level ?? 'unranked'} options={[{ value: 'unranked', label: t("Unranked") }, ...PROFILE_LEVELS.map(value => ({ value, label: value }))]} onChange={v => editProfile({ level: v === 'unranked' ? null : v as Profile['level'] })} />
        <Text muted>{t("Levels apply only below the confidence threshold: routine < standard < deep. Unknown levels use the fallback.")}</Text>
        <Textarea label={t("When to choose this profile")} value={profile.description} maxLength={400} rows={3} placeholder={t("Task class, complexity, and selection criteria; no secrets.")} onChange={description => editProfile({ description })} />
        {profile.agent === 'pi' ? <Switch label={t("I verified this pair in Pi")} checked={profile.operatorConfirmed} onChange={operatorConfirmed => editProfile({ operatorConfirmed })} /> : <Text muted>{t("Agent metadata verification is required. Manual confirmation cannot bypass it.")}</Text>}
        <Row gap="sm" wrap>
          {profile.id !== config.fallback ? <Button variant="ghost" disabled={!profile.id} onPress={() => change({ fallback: profile.id })}>{t('Use as fallback')}</Button> : null}
          <Button icon="delete" variant="ghost" disabled={config.profiles.length <= 1} onPress={removeProfile}>{t('Delete profile')}</Button>
        </Row>
        {read(dirty) ? <Text tone="warning">{t('You have unsaved settings.')}</Text> : null}
        <Text muted size="sm">{t('Changes apply only to Fairway. Saving cancels pending decisions.')}</Text>
        <Row gap="sm" wrap>
          <Button disabled={read(saving) || !ready || !read(dirty)} onPress={save}>{t('Save settings')}</Button>
          <Button variant="ghost" disabled={read(saving) || !read(dirty)} onPress={async () => {
            try { apply(await plugin.request('fairway.status'), true); set(error, '') } catch (e) { showError(e) }
          }}>{t('Discard changes')}</Button>
        </Row>
      </Stack>
    </Card>
    <Card title={t("Mode and limits")} description={t("These settings are also available in Settings → Plugins → Fairway.")}>
      <Stack gap="sm">
        <Switch label={t("Allow paid JEV requests")} checked={config.live} onChange={live => change({ live })} />
        <Switch label={t("Allow explicit execution through Orca")} checked={config.execution} onChange={execution => change({ execution })} />
        <Switch label={t("Unlimited JEV decisions")} checked={config.unlimitedJev} onChange={unlimitedJev => change({ unlimitedJev })} />
        {config.unlimitedJev ? <Text tone="warning">{t('No JEV attempt or reserve cap. Usage accounting continues; charges can exhaust the OpenRouter balance or key limit.')}</Text> : null}
        <Input label={t("Total JEV budget, USD")} disabled={config.unlimitedJev} value={read(budget)} onChange={v => { set(budget, v); set(dirty, true) }} />
        <Input label={t("JEV attempt limit")} disabled={config.unlimitedJev} value={read(calls)} onChange={v => { set(calls, v); set(dirty, true) }} />
        <Text muted>{t("Selecting a profile never starts an agent. Limits are cumulative; saving does not reset accounting.")}</Text>
      </Stack>
    </Card>
  </Stack>
}
export default function Panel() {
  const s = read(state), p = read(plan), waiting = read(busy), errorMessage = read(error)
  const taskWarning = textLimitWarning(read(task), TASK_BYTES)
  const piAvailable = !!s && s.piAvailable !== false
  const options = piAvailable ? agentOptions : agentOptions.filter(option => option.value !== 'pi')
  const currentTab = read(tab), section = currentTab === 'pi' && !piAvailable ? 'task' : currentTab
  const account = s?.balance?.account
  const compactBalance = account?.state === 'available' && account.remainingUsd !== null
    ? '$' + account.remainingUsd.toFixed(2) : '—'
  return <Stack gap="md">
    <Row justify="between" align="center" wrap><Row gap="sm" align="center"><Image src="assets/fairway-icon.png" alt="Fairway" size="xs" rounded /><Heading>Fairway</Heading></Row><Badge tone={s?.config.execution ? 'warning' : 'neutral'}>{!s ? (read(statusError) ? '—' : t("Working")) : s.config.execution ? t("Explicit execution") : t("Shadow mode")}</Badge></Row>
    <Text muted>{t("Task → model and effort → native Orca dispatch.")}</Text>
    {errorMessage ? <Callout tone="danger" title={t("Operation stopped")}><Text>{t(errorMessage)}</Text></Callout> : null}
    {read(statusError) ? <Callout tone="warning" title={t(read(statusError)!)}><Button disabled={read(loadingStatus)} onPress={refresh}>{t('Refresh status')}</Button></Callout> : null}
    {!s && read(loadingStatus) ? <Spinner label={t("Working")} /> : null}
    {read(uncertain) && !waiting ? <Callout tone="warning" title={t("The dispatch outcome is unknown. Inspect Orca before starting anything again.")}><Button variant="ghost" onPress={refresh}>{t("Refresh status")}</Button></Callout> : null}
    <Row gap="xs" align="center" wrap>
      {([
        { value: 'workflow', label: t('Workflow'), icon: 'layers' },
        { value: 'task', label: t('Task'), icon: 'file-text' },
        { value: 'settings', label: t('Settings'), icon: 'settings' },
        { value: 'pi', label: 'Pi Auto', icon: 'bot' },
        { value: 'statistics', label: t('Statistics'), icon: 'bar-chart-3' },
        { value: 'history', label: t('Audit log'), icon: 'book' },
      ] as const).filter(({ value }) => piAvailable || value !== 'pi').map(({ value, label, icon }) => <IconButton
        key={value} icon={icon}
        label={section === value ? label + ' · ' + t('Current section') : label} tooltip={label} size="sm" variant={section === value ? 'solid' : 'ghost'}
        onPress={() => { if (section === value) return; set(tab, value); if (value === 'history') void loadHistory() }}
      />)}
    </Row>
      {section === 'workflow' ? workflowPanel(s, w => {
        set(error, ''); reconcileWorkflow(w)
        const current = read(state)
        if (current?.workspace?.id === w.workspace.id && current.workspace.path === w.workspace.path) set(state, { ...current, workflow: w })
        void refresh()
      }, e => {
        showError(e)
        if (knownErrorCode(e, new Set(['workspace_target_changed', 'dispatch_blocked']))) void refresh()
      }, refresh, () => set(tab, 'settings')) : null}
      {section === 'task' ?
        <Stack gap="md">
          {s ? <Callout tone="neutral" title={s?.config.live ? t("JEV enabled") : t("JEV disabled")}><Text>{s?.config.live ? t("JEV receives only the entered description and allowed profile cards.") : t("Uses the fallback profile. No paid requests.")}</Text></Callout> : null}
          {s && !s.workspace ? <Text tone="warning">{t("Open a local Orca workspace.")}</Text> : null}
          {s?.workspace ? <Text>{t('Target workspace')} · {s.workspace.name} · {s.workspace.path}</Text> : null}
          {s?.dispatchBlocked && p?.state !== 'dispatch_unknown' ? <Callout tone="warning" title={t("The dispatch outcome is unknown. Inspect Orca before starting anything again.")} /> : null}
          <Text muted size="xs">{t("Drafts are saved locally for this workspace. The key field is never saved.")}</Text>
          <Select label={t("Agent")} disabled={read(launching)} value={read(agent)} options={[{ value: 'auto', label: t('Let JEV choose') }, ...options]} onChange={v => { void cancel(); set(agent, v as Agent | 'auto') }} />
          <Textarea label={t("Task description")} disabled={read(launching)} value={read(task)} rows={6} maxLength={TASK_BYTES} placeholder={t("A short task description without secrets or source code")} onChange={v => { void cancel(); set(task, v) }} />
          {taskWarning ? <Text tone="warning" size="sm">{t(taskWarning)}</Text> : null}
          <Row gap="sm" wrap><Button icon="branch" disabled={waiting || !!s?.dispatchBlocked || !!pendingDispatch(s?.workspace) || !read(task).trim() || bytes(read(task)) > TASK_BYTES || !s?.workspace} onPress={route}>{t("Select profile")}</Button><Button variant="ghost" disabled={read(launching) || (!waiting && (!p || p.state !== 'shadow'))} onPress={cancel}>{t("Cancel selection")}</Button></Row>
          {waiting ? <Spinner label={t("Working")} /> : null}
          {p ? <Card title={p.profile.model} description={[p.profile.agent, p.profile.effort ?? (p.profile.agent === 'cursor' ? t("effort encoded in the Cursor ID") : null)].filter(Boolean).join(' · ')}>
            <Stack gap="sm">
              <KeyValue items={[{ label: t("Reason"), value: p.reason === 'offline' ? t('Uses the fallback profile. No paid requests.') : p.reason === 'selected' ? t('Profile selected') : displayState(p.reason) }, { label: t("Verification"), value: p.evidence.verified ? t("Pair verified") : t("The model and effort pair is unverified.") }, { label: t("Confidence"), value: p.confidence === null ? '—' : p.confidence.toFixed(2) }, { label: t("State"), value: displayState(p.state) }]} />
              <Collapsible title={t("Details")}><Code block>{JSON.stringify({ reason: p.reason, source: p.evidence.source, state: p.state }, null, 2)}</Code></Collapsible>
              {read(boundPlan) !== p.id && p.state === 'shadow' ? <Text tone="warning">{t("Select a profile again for the current task.")}</Text> : null}
              {!s?.config.execution ? <Button variant="ghost" onPress={() => set(tab, 'settings')}>{t("Enable execution in Settings.")}</Button> : null}
              {!p.evidence.verified ? <Text tone="warning">{t("Dispatch blocked: verify the exact pair using agent metadata.")}</Text> : null}
              <Button icon="play" disabled={!!s?.dispatchBlocked || !!pendingDispatch(s?.workspace) || read(boundPlan) !== p.id || !read(task).trim() || waiting || !s?.config.execution || !p.evidence.verified || p.state !== 'shadow'} onPress={launch}>{t("Launch through Orca")}</Button>
              {p.state === 'submitted' ? <Text tone="success">{t("Orca accepted the dispatch. The model that actually responds is not yet verified.")}</Text> : null}
              {p.state === 'dispatch_unknown' ? <Text tone="warning">{t("The dispatch outcome is unknown. Inspect Orca before starting anything again.")}</Text> : null}
            </Stack>
          </Card> : null}
        </Stack>
       : null}
      {section === 'settings' ?
        <Stack gap="md">
          {settingsForm(!!s, options)}
          <Input label={t("OpenRouter key")} type="password" value={read(apiKey)} onChange={v => set(apiKey, v)} placeholder={s?.keyPresent ? t("Key saved in Orca") : t("Not set")} />
          <Row gap="sm" wrap><Button disabled={read(keyBusy) || !read(apiKey).trim()} onPress={() => keySave()}>{t("Save key")}</Button><Button variant="ghost" disabled={read(keyBusy) || !s?.keyPresent} onPress={() => keySave(true)}>{t("Delete key")}</Button></Row>
          {read(keyBusy) ? <Spinner label={t("Working")} /> : null}
          {read(keySaved) ? <Text tone="success">{t("Key updated")}</Text> : null}
          <Text muted>{t("The key stays in Orca secret storage. No .env files or agent credentials are read.")}</Text>
          <Button variant="ghost" disabled={waiting || read(saving)} onPress={() => { void cancel(); set(task, ''); set(apiKey, ''); clearWorkflowDrafts(); if (s) apply(s, true) }}>{t("Clear drafts")}</Button>
        </Stack>
       : null}
      {section === 'pi' ?
        <Stack gap="md">
          <Text>{t("The optional Pi extension requests decisions only. Pi retains model execution and authentication.")}</Text>
          <Switch label={t("Local Pi decision service")} checked={!!s?.bridgePath} onChange={v => { void bridge(v) }} />
          {s?.bridgePath ? <Code block>{s.bridgePath}</Code> : null}
          <Text muted>{t("See docs/pi.md for setup and pair verification. This is not a generation proxy or a switch for the native Orca model list.")}</Text>
        </Stack>
       : null}
      {section === 'history' ? <Stack gap="sm">
        <Text muted>{t("Last 20 events. Task text, keys, and API responses are never recorded here.")}</Text>
        {read(journalLoading) ? <Spinner label={t("Working")} /> :
          read(journalError) ? <Text tone="warning">{t("Unable to load events. Try again.")}</Text> :
          read(journal).length === 0 ? <Text muted>{t("No events yet")}</Text> : <Stack gap="sm">
            {read(journal).map((event, i) => <Text key={String(i)}>
              {new Date(event.at).toLocaleString()} · {displayState(event.state)}{event.reason ? ' · ' + event.reason : ''}
            </Text>)}
            <Collapsible title={t("Details")}><Code block>{JSON.stringify(read(journal), null, 2)}</Code></Collapsible>
          </Stack>}
        <Button variant="ghost" disabled={read(journalLoading)} onPress={loadHistory}>{t("Refresh status")}</Button>
        <Button variant="ghost" disabled={read(journalLoading) || !read(diagnostics)} onPress={saveDiagnostics}>{t('Export diagnostics')}</Button>
      </Stack> : null}

    {section === 'statistics' ? <Stack gap="md">
      <Card title={t('OpenRouter balance')}>
        <Stack gap="sm">
          {read(balanceLoading) ? <Spinner label={t('Refresh balance')} /> : null}
          {read(balanceError) || s?.balance?.stale ? <Text tone="warning">{t('Unable to refresh balance. Try again.')}</Text> : null}
          <KeyValue items={[
            { label: t('Account balance'), value: balanceText(account) },
            { label: t('Key limit remaining'), value: balanceText(s?.balance?.key) },
          ]} />
          <Text muted size="xs">{t('Read-only request; separate from the Fairway budget.')}</Text>
          {s && !s.keyPresent ? <Text muted>{t('Save an OpenRouter key in Settings.')}</Text> : null}
          {s?.balance ? <Text muted size="xs">{t('Last checked:')} <RelativeTime at={s.balance.checkedAt} /></Text> : null}
          <Button variant="ghost" size="sm" icon="refresh" disabled={!s?.keyPresent || read(balanceLoading)} onPress={refreshBalance}>{t('Refresh balance')}</Button>
        </Stack>
      </Card>
      <Card title={t('JEV usage')}>
        <Stack gap="xs">
          <Text>{t('JEV attempts:')} {s?.ledger.calls ?? '—'}{s ? ' / ' + (s.config.unlimitedJev ? t('Unlimited') : s.config.maxCalls) : ''}</Text>
          <Text>{t('Reserved:')} {s ? <>${(s.ledger.reservedMicrousd / 1e6).toFixed(6)} / {s.config.unlimitedJev ? t('Unlimited') : '$' + (s.config.budgetMicrousd / 1e6).toFixed(6)}</> : '—'}</Text>
        </Stack>
      </Card>
    </Stack> : null}
    <Row align="center" justify="between" gap="xs" wrap>
      {section !== 'statistics' ? <Button variant="ghost" size="sm" onPress={() => set(tab, 'statistics')}>{t('OpenRouter balance')} · {compactBalance}</Button> : null}
      <Button variant="ghost" size="sm" icon="refresh" onPress={refresh}>{t("Refresh status")}</Button>
    </Row>
  </Stack>
}
