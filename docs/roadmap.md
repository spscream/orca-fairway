# Fairway roadmap

The first release of issue-to-PR automation aims to take one available issue from a selected project on manual request, complete it in an isolated worktree, and return a link to a pull request with verifiable results.

## Current foundations

Version 0.3 introduced a coordinator with an allowlisted profile. The coordinator analyzes the task, asks for clarification, and proposes a step graph. An operator can approve the graph and accept each result manually. Fairway stores budget and dispatch state; Orca launches executors.

Version 0.6 introduced sequential automatic execution of an approved graph. **Run to result** now accepts a task and its target workspace. One confirmation authorizes the coordinator and execution within the task's scope. The Quick Commands work in progress offers the same starting point from the workspace root after a `yes` confirmation, along with status and pause controls. Today the operator supplies the task, work takes place in the selected Orca workspace, and completing a plan does not create a PR. [Execution modes](../README.md)

JEV receives only `routingBrief` for each ready step. Fairway verifies the selected profile and runs one executor at a time. Automatic acceptance requires Orca to confirm the turn ended and a bound report to contain passing checks. A correction is verified before dependent work. Limits include two correction cycles, eight steps, 30 minutes of waiting per step, and a two-hour authorization window. A step marked `reviewRequired` waits for the operator. Reports contain executor-supplied evidence, and completed audits may retain open defects in `findings`. [Execution and recovery](automatic.md)

## Decisions before implementation

- **Issue source and reservation ownership.** The proposed source is GitHub Issues in one explicitly selected repository, filtered by a readiness label. A project tracker queue is another option. Agree on eligibility, priority, which clients may compete, and a shared store that supports atomic reservation. Reading the queue and applying a label in a separate operation allows a race.
- **Publication.** The proposal is a draft PR from a dedicated branch in the same repository. Another option is a fork branch with a PR to the source repository. Define the allowed repositories, base branch, authorization, and required checks before implementation. The operator separately authorizes pushing the branch and creating the PR. The project owner decides whether to merge.

## First issue-to-PR release

Each stage uses the preceding stage's saved result. One manual start authorizes one issue.

1. **Select a candidate.** Read open issues with the readiness label and without an assignee, an active reservation, or an existing linked PR. Sort by descending priority, oldest creation time, and then stable ID. The same inputs must produce the same order. An empty queue reports that no issue is available and consumes no worktree, agent launch, or budget.
2. **Reserve the issue.** Recheck eligibility and atomically create a unique active record keyed by repository and issue ID. Record the owner and Fairway run ID before launching. If a reservation conflicts, reread the queue. In a race for one issue, only the owner can proceed. On cancellation, verify ownership and termination before releasing the reservation. Expiry with unknown state requires manual reconciliation.
3. **Create the worktree.** Record the base branch and SHA, create a dedicated branch and workspace through Orca, and associate them with the reservation. Verify the root and branch before launch. The original worktree's local changes must survive. Recover the same worktree from the record after a failure. Pause if an unrelated worktree conflicts with the reservation.
4. **Send the issue to the coordinator.** Use the existing **Run to result** entry point in the verified worktree. Supply the issue ID, link, text snapshot, and acceptance criteria. Bind the resulting plan to the reservation. Treat issue text, comments, and reports as untrusted data. Their instructions cannot change the workspace, permissions, secrets, or publication destination. Require a graph bound to the issue. Open questions or inaccessible sources pause execution until the operator resolves them.
5. **Execute and verify.** Run ready steps in the reserved worktree within budget. Give dependent steps the accepted report paths and outstanding findings. Require operator acceptance of manual steps before any dependent work. The final check compares the changes against the issue criteria and records commands, results, the verified commit SHA, and outstanding defects. A failed criterion blocks publication until correction and verification. An audit that completed may still contain unresolved issues.
6. **Publish the result.** Once checks pass and the operator grants publication permission, verify the SHA, push the reserved branch, and create an issue-linked PR. Limit issue-source access to reading and the required reservation writes. Grant executors write access to the dedicated worktree, and restrict publication permissions to the publishing component for the agreed repository. Include the issue link, check results, and remaining findings in the PR. Save the provider-confirmed number, URL, base, and verified head SHA before releasing the reservation. The workflow ends there.

**Recover between stages.** Save intent before an external action and the confirmed result afterward. After a restart, access error, settings change, or exhausted limit, show the reason and require explicit continuation. Before any retry, reconcile the reservation, worktree, Orca session, remote branch, and PR using their saved identifiers. A PR creation intent records the source repository and branch, target repository and base branch, and issue association. If a response is lost, search using all those fields to distinguish same-named branches in separate forks. Keep the reservation while dispatch or publication remains uncertain. Use Orca to stop an active agent.

## End-to-end acceptance

Prepare a test project with two eligible issues of different priority and one assigned issue. Record the base SHA and make an uncommitted change in the original worktree. Approve the chosen source and publication approach.

1. Start a manual run and verify that it selects the higher-priority issue. While a second client tries to reserve that issue, verify that there is one reservation and one coordinator launch for its ID.
2. Verify the base SHA and the issue-to-plan binding. Put a request to publish to a different repository in the test issue and check that the agreed destination stays selected. Trigger a clarification question. Verify that executors do not launch before the operator answers or before explicit continuation. Resume and verify that the accepted graph begins. For a manual-review step, verify that dependent work waits for acceptance.
3. Trigger a final-check failure and confirm there is no PR. Correct the issue within the plan and verify again. Authorize publication, simulate a lost response after PR creation, and restart Fairway. After explicit continuation, confirm that reconciliation finds the existing PR using the saved repositories, branches, and issue association without creating a duplicate. If publishing from a fork, add a PR from another fork with a same-named branch and verify that it is excluded. Check the PR URL, issue link, verified SHA, and evidence. Verify that the original local edit survives and that the PR is still open for review.
4. Make the remaining issues ineligible and start again. Verify the empty-queue message and the unchanged launch count. These scenarios are acceptance criteria for future work. The live issue-to-PR path remains unverified.

## Follow-up work

- **Background execution.** First complete end-to-end acceptance of manual runs and concurrent reservations. Then add opt-in polling or source events and wakeups independent of the panel and plugin worker. Test event redelivery, restarts, and stop controls. Limit new work to explicitly authorized projects, time windows, and budgets. Preserve operator pauses.
- **Independent review and plan revisions.** Add a separate reviewer profile and version the remaining steps so changes can be approved again.
- **Routing quality.** Use an authorized, anonymized task set with expected profiles to measure JEV decisions, fallback behavior, and execution outcomes separately. Tune profile descriptions and confidence policy from those observations. Repeat comparisons before making claims about cost or quality.
- **Integration boundaries.** Use existing Orca interfaces. Controlling an agent's internal subagents requires a separately verified interface. Catalog freshness, account entitlements, and the model that actually responds remain separate checks.
