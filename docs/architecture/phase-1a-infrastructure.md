# Phase 1A: shared CI infrastructure

The provider owns **source provenance, routing, OS matrix, stage gates, and diagnostic artifact preparation**. Stack adapters own fixed restore/build/test invocations, stack-specific coverage evaluation, repository-specific hooks and diagnostic collection. Existing legacy workflows remain unchanged. No scheduled, push, pull_request, tag or dispatch trigger is added to the provider.

## Entrypoints

| Building block | Contract |
|---|---|
| v1-ci-plan.yml | Hosted-only read permissions, validates actual event/ref and remote source before emitting matrix, commit, advertised source object, job timeout, retention and concurrency policy. |
| ci-infrastructure action / checkout | After successful plan, fetch the advertised ref again, verify its object and peeled commit against the plan, and return a fresh detached checkout path; do not use a stale runner worktree. Automatically remove that specific checkout in a post step. |
| v1-quality-gate.yml | Hosted no-content-permissions gate. A required direct needs job must be success; missing, failed, skipped or cancelled fails. |
| upload-ci-artifact action | Validate a workspace-relative directory, reject links/hidden or ambiguous entries, produce a SHA-256 per-file manifest tied to the verified commit and run attempt, upload without overwrite, return artifact ID and upload digest. |

The [inert composition fixture](../../tests/infrastructure/fixtures/adapter-plan.yml) demonstrates jobs using the matrix, per-stage concurrency and timeouts, detached checkout and a direct needs gate. Replace sentinel workflow pins only with the reviewed provider revision. The planner and artifact wrapper pin the shared action to the implementation commit; retain that commit in main history by merging this PR (do not squash it). Future updates advance the shared action pin in both wrappers and adapter references together. The Node 24 action is dependency-free; runners require Git supporting both object formats, a current Node-24-capable Actions runner, and the documented bash / pwsh shell for the selected OS.

## Trust and source boundaries

- The GitHub event payload and default-branch metadata, not a supplied SHA or release flag, establish the candidate identity. Only pull_request, branch push, branch workflow_dispatch and newly created version-like tag push are accepted. Validate default branch against the event repository metadata; reject pull_request_target, deleted/forced/reused tags, bot tags and unexpected refs. PR merge/head refs are explicit; never substitute a branch head for a PR event SHA.
- Fetch the advertised ref into a fresh repository initialized with the expected SHA-1 or SHA-256 object format. Peel annotated tags to commits, compare the event object or commit as appropriate, and verify tag commit ancestry against the fetched default branch. Return both exact commit and ref object. Re-fetch before checkout, fail on changed identity (including an annotated tag object change even if the commit is the same). A branch or PR ref that moves after enqueue deliberately fails rather than silently testing new code. Fetch uses a caller read token via ephemeral Git configuration, not credentials stored in the checkout; no submodule or LFS setup, no repo-provided command execution in planning. Server support is github.com.
- Hosted fallback for all public PRs, all fork PRs, Dependabot including maintainer reruns, non-default branches, and bot/forced pushes. Private same-repository PR routing can be explicitly enabled with untrusted-hosted only for owner/member/collaborator PR authors targeting the default branch and no bot context; default all-hosted remains safer. Configured hosted Windows smoke never shares persistent runners.
- Explicit runner JSON overrides repository variables, then hosted defaults. Persistent label arrays must specify self-hosted and OS; group objects require a group and OS labels. Reject unknown fields or mixed OS/hosted labels. The caller's protected workflow/config and GitHub runner-group access controls are the authorization boundary, not user-supplied dispatch parameters. Do not bind runner config, release opt-in or default branch to dispatch inputs. Before rollout verify group access, permissions, runner isolation and actual branch/tag protection with the owner. A new tag is only a candidate; explicit allow_release_runners grants configured build runners only, never deploy/publish privileges. Version policy, release eligibility and authorized service targets remain Phase 2.
- Stage matrix: linux/windows/both with optional hosted Windows smoke. Explicit stage enablement determines what must run. Timeout 1–360 minutes; retention 0–90 days, zero repository default. Plan output supplies a per-ref concurrency group; append stage ID as in the fixture to avoid matrix members cancelling one another; cancel stale CI, never cancel an in-flight tag job. Cross-tag publication/deployment serialization belongs to Phase 2.
- Gate a required matrix job's aggregate result with fail-fast false and no continue-on-error; avoid conditional skips of required jobs. If an adapter separates smoke or other checks into independent jobs, include each enabled required direct needs job ID. The gate's inputs are passed from reviewed adapter code, not arbitrary user-supplied results. A diagnostic upload can use always() after successful source verification, but must not mask failed tests/builds, and no publication/deployment job may use always() to bypass successful gates.
- Stage-specific diagnostic directories and artifact prefixes must be unique per matrix member. Artifacts are immutable per run attempt; internal manifest is not a release checksum or evidence of trusted content (untrusted test code can produce diagnostics). Release artifact verification, signed provenance, retrieval, allowlists and publication remain Phase 2. Do not use diagnostic artifacts as release payloads.
- No arbitrary shell command inputs; adapters must use fixed command profiles and reviewed repo-owned scripts with safe relative-path validation and read-only permissions. Never run repo hooks in a publishing/signing credential context. A caller with write permissions cannot elevate the reusable workflows. Do not grant secrets or deploy credentials to adapter jobs.

## Validation

Run from provider root (Node 24, Git 2.43+ with SHA-256 support):

    node --test tests/infrastructure/infrastructure.test.cjs
    python -m unittest discover -s tests -p 'test_*.py'
    cd tests/contracts
    npm install --ignore-scripts --no-audit --no-fund
    npm test

Infrastructure tests exercise routing, trust, actual SHA-1/SHA-256 Git bundles (branch, advertised PR refs, lightweight/annotated tags, moved/off-main tags, detached checkout), required stages and diagnostics. They never contact production repositories or runners. Bundle transport is a local test fixture; live GitHub HTTPS, Actions runner evaluation of matrix/group outputs and hosted Linux/Windows must be verified with test-only calls before consumer migration. This phase does not modify existing consumer workflows or release pipelines.
