# Sequential automatic execution

After loading an analysis, select **Run plan automatically**. This approves that analysis and authorizes the remaining steps in the selected workspace. Fairway handles profile selection, dispatch, and report acceptance for each new step. Manual controls remain available.

## Run from task to result

Enter a task on the **Workflow** tab and select **Run to result**. This button is available when Orca execution is enabled. One action authorizes the coordinator and sequential execution in the displayed workspace. Fairway waits for the coordinator to finish, validates the bound analysis file, and accepts a plan with no unresolved questions. It launches one step at a time and selects a profile as each step becomes ready. JEV settings determine whether profile selection can use paid decisions or uses the configured fallback.

A version 3 report can request a correction for an observed defect. Fairway adds a correction and a separate check against the original acceptance criteria. Unstarted steps that depended on the original step wait for the new check. Fairway preserves the original report and its checks. The coordinator is asked to include a final check and leave room for corrections where practical. A plan allows up to two correction cycles and eight steps, with the coordinator launch counted separately.

New plans write their analysis and reports under `.orca/fairway-workflows/` in the selected workspace. If a former plan stopped because the agent could not write to its home directory, close that plan and start a new one to use the workspace path.

Fairway sends only the step's `routingBrief` to JEV, verifies the selected model and effort, and dispatches the executor through Orca. Before proceeding, it requires Orca to confirm the turn ended and the executor to provide a valid report with passing checks and no open questions. Report validation checks format and run binding. Executors check whether corrections meet the original task constraints. Their reports are self-reported evidence.

## Reports and findings

Version 2 reports use `status` and `checks` for step completion and `findings` for product defects. An audit can pass its step checks and still report P0–P3 findings. Failed acceptance checks, unfinished work, and open questions pause the plan. Record those conditions in the status or checks.

The report is bound to the workflow, step, dispatch plan, and run token. Its UTF-8 size is limited to 8192 bytes. It can contain up to eight checks with evidence, four questions, and eight findings. The report summary and each finding summary can use up to 512 bytes. Each finding records a `severity` of `P0`–`P3` and up to 400 bytes of `evidence`. Dependent executors receive the original report path and must account for unresolved findings. Fairway treats reports as data and keeps their contents out of JEV requests and the audit log.

Select **Read executor report** in a step card to view completion, checks, and findings. This action only reads the report. Version 1 reports remain readable, including their original `failed` status. If you verify that an older audit did complete, you can accept it manually with an explanation. Fairway preserves the original findings and failed checks. Resume the plan explicitly after manual acceptance.

## Recover after a pause

If report validation fails, Fairway shows the step, file path, affected field, and reason. For size errors it shows the actual size and limit in UTF-8 bytes. Ask the same executor to fix the indicated fields in its Orca chat, or edit the report file yourself. Preserve the run identifiers, check results, and evidence. Once the corrected file has been saved, select **Continue automatically**. Fairway rereads the same report and reuses any earlier confirmation that the executor's turn ended.

Unresolved questions, unavailable sources, required operator review, exhausted budget, routing or verification errors, and uncertain dispatch outcomes also pause execution. Address questions in the coordinator's or executor's chat before resuming. If the correction limit is reached, review the last report manually. An unknown dispatch outcome requires inspection in Orca before any further dispatch.

A step started manually before automatic execution has no automated report contract. Accept its result once to let later steps proceed automatically. Fairway keeps the original launch.

A coordinator can set `reviewRequired: true` for a step that needs independent review. After Orca confirms completion and the report passes validation, Fairway waits for the operator to check the evidence and enter a review. Dependent work remains blocked until the operator accepts the result.

A settings or key change pauses execution. Opening, updating, or restarting the plugin requires explicit continuation of a saved automatic plan. Switching the displayed workspace leaves the original authorization bound to its workspace.

## Limits and stopping work

Fairway runs one automatic plan and one executor at a time. A plan authorizes at most eight executor launches, 30 minutes of waiting per step, and a two-hour authorization window. Pause stops dispatches before they are handed to Orca. Use Orca to stop an agent that is already running. A second automatic plan remains blocked while an earlier dispatch outcome or executor completion is unconfirmed. After a timeout, **Continue automatically** can accept an existing report once Orca confirms the previous turn ended.

The JEV allowance is shared and persists across plans. **Unlimited JEV decisions** disables the cumulative attempt and reserve caps while keeping accounting enabled. Spend can reach the available OpenRouter balance or key limit. With finite caps, Fairway checks the remaining allowance before starting, reports how many decisions are needed and available, and blocks continuation while the allowance is insufficient. With JEV disabled, Fairway uses the configured fallback. Failed paid routing pauses the plan. Agent billing for the coordinator and executors is separate from JEV accounting.

Orca must remain running. The panel refreshes automatically. If the plugin worker stops or restarts, resume explicitly. Fairway monitors structured chats by session, agent, and workspace. Terminal agents use `terminal wait --for tui-idle`. Fairway pauses when completion cannot be confirmed. A live end-to-end run of every adapter remains unverified.

Changing or removing the key revokes prepared routing decisions, including saved decisions. Local ledger updates preserve accumulated attempts and reserves across migration.

Executor sessions remain in the Orca project after the plan finishes. Fairway retains each result and its session association. Use the controls in the Orca project list to manage the visibility of completed sessions.

## Recover a legacy ledger lock

The ledger and dispatch journals share a lock across local worktrees. New workers use `/usr/bin/lockf` on macOS and `/usr/bin/flock` or `/bin/flock` on Linux. If the helper is unavailable, operations requiring the lock fail with `ledger_lock_unavailable`. Install or restore the system helper before retrying. The operating system releases the lock when the worker dies. Leave `ledger.lock.guard` in place, along with any regular `ledger.lock` file linked to it. The next worker can recover that link under the kernel lock.

Older workers created an empty directory named `ledger.lock`. It contains no owner metadata, and its age cannot establish whether a process still holds it. New workers honor this directory and may return `ledger_locked` in any worktree sharing the ledger. If it remains after an unexpected shutdown, recover it as follows.

1. Quit every Orca instance and stop all Fairway workers and standalone processes using this account's accounting directory. Keep them stopped during recovery. If you cannot establish that they are stopped, leave the lock in place.
2. Preserve `ledger.json`, `ledger.initialized`, `ledger.lock.guard`, and all `dispatch-*.json` files. Check that `ledger.lock` is an empty legacy directory. Remove only that directory with `rmdir "$HOME/.config/fairway-for-orca/accounting/ledger.lock"`. If `rmdir` fails, leave the path in place and investigate.
3. Restart Orca and refresh Fairway status. If a dispatch outcome remains unknown, inspect the existing session in Orca before taking further action. Any missing initialized ledger needs separate recovery from a known-good copy.

For temporary contention, refresh Fairway status after the owner releases the lock. The worker retries startup recovery on that request and keeps saved automatic execution paused.

## Profile levels

In **Settings**, set and save **Profile level** for each profile. The level records your assessment of suitability. Unset levels preserve the configured fallback behavior, and Fairway leaves them unset for existing and new custom profiles. New installations include example profiles with `routine`, `standard`, and `deep` levels. Editing a level pauses active automatic execution and invalidates earlier decisions.

For a valid JEV response below 0.6 confidence, Fairway compares the leading profile and configured fallback using `routine < standard < deep`. It keeps the leader when both levels are known and the leader meets or exceeds the fallback (`low_confidence_ranked`). Otherwise it uses the configured fallback (`low_confidence_fallback`). The selected agent must be allowed for the step, and its model and effort must be verified. If the configured fallback is unavailable, the plan pauses. Fairway makes no extra paid request. At confidence 0.6 or higher, a valid JEV choice is accepted independently of profile levels. Errors in the response, key, connection, or request timing still require intervention.

## Prompt limits and coordinator selection

The full local executor prompt can use up to 65536 UTF-8 bytes, including its report contract and links to dependency reports. Fairway checks this limit during preparation, routing, and launch. The expanded prompt is available to workflow steps with a separate brief and an agent allowlist. JEV sees only the step's `routingBrief`, limited to 800 bytes by the analysis schema. The **Task** tab accepts up to 8192 bytes. The coordinator's separate routing brief accepts up to 4096 bytes. If the full executor prompt exceeds its limit, Fairway shows the reason before requesting a decision or launching an executor.

Select a coordinator profile manually, or choose **Let JEV choose** and supply a separate brief without source code or secrets. With paid selection enabled, preparation can consume one JEV attempt. The full task stays local. After preparation, check the selected pair and launch the coordinator. Refreshing a prepared coordinator profile rechecks the same pair without a JEV request.

New coordinator reports include a `coordinatorPlanId` that must match the selected launch. Refreshing a prepared profile creates a new identifier. Older plans keep their original report format. The identifier binds the report to the launch. Processes running under the same local user account remain within the trust boundary.

## Diagnostics export

Select **Export diagnostics** in **Audit log** to save JSON through the Orca dialog. The export contains up to 200 saved events with timestamps, fixed statuses and reasons, and random identifiers. It excludes arbitrary fields, paths, model names, task text, and keys.
