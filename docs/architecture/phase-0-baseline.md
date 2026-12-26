# Phase 0 — compatibility and ownership baseline

Date: 2026-12-26. Parent: [epic #5](https://github.com/ScottyMac52/shared-github-workflows/issues/5). This is a point-in-time, read-only inventory and proposed contract, not a deployment or a statement that future workflows exist. Production YAML remains unchanged. The source snapshots below are default-branch GitHub API snapshots; check names are observed from definitions/check runs, not assumed required.

## Provider at `87f6b0699071b4b61e1538b0ac1678b810179328`

| Entrypoint | Current implementation and API | Known limitations to address separately |
|---|---|---|
| `reusable-build-and-release.yml` | Windows-hosted solution/project discovery; .NET SDK, tests and Cobertura/HTML report; library or single executable package, optional Inno Setup and GitHub Release. Ten typed inputs, two jobs (`test`, `release`). | Discovery can find zero tests and generate a success placeholder; absent coverage can also generate a placeholder. No independent configurable 80/80/50 or trusted/self-hosted selection. Legacy tag behavior must not be silently changed. |
| `reusable-dotnet-ci.yml` | Explicit test project, optional hosted Windows presentation build, Linux runner override/default, formatting, Coverlet independent per-assembly line/branch minimum (80/80 default), TRX + Cobertura/OpenCover `coverage` artifact. | No independent CRAP gate or generalized multi-project Windows test/smoke orchestration. Fork/Dependabot hosted fallback; no strict all-PR policy for public consumers. |
| `reusable-dotnet-release.yml` | Hosted Windows only; four-component tag push; explicit app/installer; single-file self-contained win-x64, setup.exe, ZIP and SHA256SUMS. | Does not provide verified main ancestry, immutable exact-tag publication, self-hosted packaging, caller-owned exact-payload acceptance, optional signing or safe draft recovery. |
| `setup-linux-tools` composite | System Python, non-root optional PowerShell/GitHub CLI download/cache with digest verification; input defaults are strings `'false'`. | Linux-specific, not a generic runner allocator or Windows provisioning contract. |

The executable API baseline (input names, required flags, types, defaults; existing output/secret names and job IDs; composite inputs) is in [legacy-v0.json](../../contracts/legacy-v0.json). The current provider has no workflow_call output declarations. Existing legacy job outputs stay internal to their workflow. Legacy coverage/build artifact names and retention behavior remain unchanged in Phase 0. During v1 rollout, there is one explicit naming exception to parity: all newly built setup executables must follow the canonical installer contract (e.g. bifrost_vector_setup_1.1.0.0.exe); historical release assets and non-installer artifact names are unchanged.

## Active consumer inventory

Three existing consumers (two public, one private) and two new consumers. Archived/planned-archive repos are excluded. Private inventory is summarized here without identifying paths, commit or artifact names; its issue holds the detailed baseline.

| Consumer | Source ref | Current call pattern / pipeline | Stage |
|---|---|---|---|
| [HEIMDALL #505](https://github.com/Spaz-Industries/HEIMDALL/issues/505) | [76dca73e](https://github.com/Spaz-Industries/HEIMDALL/tree/76dca73e566d7621ee70c365b10107c3b6d07b68), main | CI 317 lines / 7 jobs; release 249 lines / 6 jobs. Two pinned .NET calls; six shared setup action uses; rest local. | .NET installer pilot |
| [BIFROST VECTOR #53](https://github.com/Spaz-Industries/OVGME-Package-Builder/issues/53) | [568bb0be](https://github.com/Spaz-Industries/OVGME-Package-Builder/tree/568bb0becf7cb156b48d611619d3a2f2a51a7ebdd19a805486d81d5a922cca51), main | CI 357 lines / 4 jobs, no shared calls. | Python installer pilot |
| [Runner Dashboard #13](https://github.com/Spaz-Industries/GitHub-Runner-Dashboard/issues/13) | [8055fec0](https://github.com/Spaz-Industries/GitHub-Runner-Dashboard/tree/8055fec0ae4e4907ee7f487a35f76974a05f792f346e3919084f778477c908e7), main | CI/CD 150 lines / 3 jobs, no shared calls. | Node.js service pilot |
| [notescaler #66](https://github.com/ScottyMac52/notescaler/issues/66) | [d1f5bc9a](https://github.com/ScottyMac52/notescaler/tree/d1f5bc9aaec817ce5e5f426fef624d60f164fe88), **master** | Three legacy calls at `@main`. | Compatibility migration |
| Private .NET consumer | Snapshot verified separately | Three legacy calls plus hosted Windows independent coverage and optional signing; separate installer, browser, Razor and published smoke workflows. | Compatibility migration |

### HEIMDALL

- CI PR + main push, manual dispatch; ignores all YAML-only changes. Separate release created by four-component tag push or approved version/notes change on main, with main ancestry and existing-release safeguards. Preserve both release version modes and documented manual recovery. **Observed quality gap:** the CI reporting job enforces method CRAP <= 50, but release invokes the 80/80 provider without that explicit check. Fix in v1, not in Phase 0.
- Linux jobs use LINUX_RUNNER / self-hosted Linux X64 for trusted jobs, hosted fallback for fork/Dependabot PRs. Windows solution CI VM except unsafe PRs; WPF UI smoke and CI candidate hosted Windows; release build self-hosted Windows X64. Standalone release Windows job currently combines Windows tests and WPF smoke on hosted Windows; split generic tests onto trusted VM when migrating without weakening desktop smoke.
- Preserve check names/semantics: `dotnet / Build, test, and coverage gates`, `solution`, `windows-ui-smoke`, `csharp-layout`, `Publish test results, coverage, and CRAP scores`, `asset-authoring (ubuntu-latest)`, `asset-authoring (windows-latest)`, `release-candidate`; release `preflight`, `quality / Build, test, and coverage gates`, `windows`, `inventory`, `release`, `publish`. Optional Windows presentation checks can be skipped.
- Preserve artifacts `coverage`, `custom-mapping-preview`, `windows-test-results`, `huey-release-parity`, `wpf-smoke-diagnostics`, `code-coverage-report` (30 days), `asset-authoring-coverage-<os>`, `release-acceptance-diagnostics`, `HEIMDALL-tested-release-candidate`, and tag-specific `HEIMDALL-<tag>-tested`. Other artifact retention uses repository defaults unless explicitly configured.
- Acceptance: independent per-assembly 80/80 plus per-method CRAP <= 50 on CI and release; no untested package published; preserve exact portable/installer checksums and apply the canonical installer name before acceptance, upgrade/uninstall/profile preservation, simulator/layout/theme/inventory/authoring and WPF smoke contracts, candidate artifacts without publication; validate invalid tags and existing-release failure.

### BIFROST VECTOR

- All PRs to main, main push, manual dispatch and new `v*` tag push; YAML-only suppression. Three- or four-part numeric tag, main-ancestor exact SHA-1/SHA-256 commit (including annotated tags), no Dependabot publishing. Linux/Windows quality matrix uses trusted self-hosted configured runners only for main and validated tag, public PRs and non-main dispatch hosted. Chromium smoke hosted Windows. Publish validated release on trusted Linux.
- Python 3.12 on both OS (Windows portable 3.12.10 NuGet bootstrap, venv isolation), dev extras, Ruff lint / format, mypy, pytest non-browser, XML/JSON coverage, independent line/branch 80% and per-function CRAP <= 50, wheel build. Desktop packaging via repository PowerShell script, hosted installer test mode for PR, separate Playwright browser tests.
- Observed checks: `Validate release tag`, `Quality (ubuntu-latest)`, `Quality (windows-latest)`, `Windows Chromium smoke`, `Publish GitHub Release`. Keep `coverage-<os>`, `ovgme-windows-x64`, exact BIFROST-VECTOR-<version>-win-x64.zip, matching -Setup.exe and SHA256SUMS.txt; retention default. Existing public release is immutable; only workflow-owned same-commit draft can resume, unrelated draft fails.
- Acceptance: no PR to persistent runner; preserve browser test, Windows compiler/installer acceptance, gate publication on both OS + smoke; verify canonical installer basename, preserved ZIP basename, checksums, tag immutability, artifact allowlist, version and exact tested commit; support candidate packaging without publication. No new release to validate migration.

### GitHub-Runner-Dashboard

- PR to main, main push, dispatch, newly created `v*` tag; YAML-only suppression. All PR/non-main dispatch/Dependabot hosted; trusted main/tag tests on self-hosted Windows and Linux X64 with overrides; serialized release concurrency, no deploy on PR/main/dispatch.
- Node 22 `node --test` matrix; live detection smoke only on self-hosted; repository version/commit validation via `scripts/deployment.mjs`. No established coverage threshold in existing CI; do not silently add one. Tag gate checks exact verified commit/ancestry on both targets.
- Observed checks: `Validate release tag`, `Tests (ubuntu-latest)`, `Tests (windows-latest)`, `Deploy dashboard (ubuntu)`, `Deploy dashboard (windows)`. No GitHub-release artifact publication; deployment stages own immutable versioned local directory, service supervisor, atomic pointer switch, endpoint health, rollback to last working version and version stamp. No GitHub credentials in runtime.
- Acceptance: validate both OS and preserve live runner smoke; deploy only exact tested new tag after both quality jobs; each authorized target independently confirms health or reports failure/rollback. Test deployment orchestration with disposable fixtures, not production VMs. Preserve one-time setup and existing deploy implementation.

### notescaler

- `master` is default, PR and master push, four-part tag, workflow dispatch currently exists but job conditions select PR/main-equivalent push/tag; ignores Markdown and workflow directory changes, not all YAML files. Three legacy calls on mutable `@main`, hosted Windows. Preserve CI/build/installer tag-only semantics, project discovery behavior, artifact naming/checksum and stable release history.
- Check runs observed on snapshot: `Build on Master / Build & Release`, `Build on Master / Run Unit Tests & Coverage`, `CI (Tests + Coverage)` and `Full Build + Release (Tag only)` (skipped). Verify PR and release child check names before rollout. Existing gates are legacy collection, not established 80/80/50. Do not remove tests or silently impose unagreed thresholds.
- Acceptance: exact master ancestry, no main assumption; explicit project selection before switch; equivalent PR/main/tag results, installer and archive parity except for the required new canonical installer filename; enforce YAML-only suppression as an approved migration change.

### Private .NET consumer

- Five workflows, existing hosted Windows .NET build/independent 80/80 collection and optional Authenticode, hosted Linux browser/Razor and Windows installer/published smoke. Preserve independent Razor CRAP requirements, explicit signing behavior and existing package identity; private details tracked only in its migration issue. Artifact publication before optional signing is a gap to resolve with a sign-before-final-publication contract.
- Acceptance: independent multi-project coverage plus existing Razor risk gate and application-specific inventory/installer/smoke tests; preserve required checks, package contents, canonical installer filename and optional signing semantics without modifying existing public releases. Several triggers currently include YAML-only changes; suppress them in rollout without skipping installer validation for real installer/migration/code changes.

## Verification gaps and rollout blockers

- Branch-protection endpoints returned 403 for all five; listed repository rulesets were accessible. HEIMDALL default branch ruleset includes PR and required-status-check rule with **empty** listed checks; notescaler and private consumer listed deletion/non-fast-forward rules without status-check requirements. No repository rulesets were returned for BIFROST VECTOR or Dashboard. These observations do **not** prove no branch/organization-level rules or required checks. Before each consumer PR merge, an authorized maintainer must record required checks (including skipped-check behavior), branch/tag restrictions, bypasses and runner group/variable visibility and approve any check-name change. Phase 0 does not change settings.
- Effective default artifact retention, runner group access/labels and secrets are configuration, not fully observable from YAML. Do not read/copy secret values; record permitted runner labels/groups, signing mode and artifact retention with maintainers during rollout. Preserve explicitly configured 30-day retention; verify other values rather than guessing.
- Baseline current known shortcomings are findings, not permissions to weaken a gate or alter historical releases. No live workflow was dispatched for this inventory.

## Capability and ownership matrix

| Capability | Provider common | .NET adapter | Python adapter | Node adapter | Consumer-specific |
|---|---|---|---|---|---|
| Trigger, permissions, branch/ref and runner policy | Validate and gate; reusable checkout, identity and scheduling | Use | Use | Use | Thin caller event filters, authorized runner config |
| Build/test and coverage | Inputs, status/report/diagnostics conventions, fail-closed policies | dotnet/Coverlet/TRX/OpenCover/CRAP | venv/Ruff/mypy/pytest coverage and function CRAP | node setup/test, optional coverage, live smoke | Tests, targets, scope and thresholds |
| Package and candidate | Read-only exact source, stage artifact identity, integrity | Inno / single-file or library | Wheel/desktop / Inno | Optional future build | App-specific build and acceptance scripts |
| Release | Typed version identity, exact source, artifact verification, safe immutable publication, concurrency | Four-part policy | Three/four-part policy | Optional service version | Names/assets, notes, signing policy |
| Service deployment | Separate gated workflow, target orchestration, reporting | Optional future | Optional future | Node adapter prepares quality | Deploy/restart, application health and rollback scripts |
| Application validation | Safe extension protocol only | Stack test invocation | Stack test invocation | Stack test invocation | Actual simulator, inventory, browser, installer, runner/service behavior |

## Exit and migration gates

Phase 0 is ready for review when the API baseline, proposed versioned contracts, inert fixture callers, compatibility/syntax checks and negative tests pass. Phase 1 and 2 must implement runtime enforcement, not equate fixture checks with security. Phase 3 starts only after provider merge and tested immutable pin, authorized config audit, branch/trigger and check-name parity, stronger/equal quality gates, packaging/acceptance evidence and non-publishing test runs. Each consumer PR has its own rollback pin and preserves old release/tag assets; no production deployment to validate a workflow edit.
