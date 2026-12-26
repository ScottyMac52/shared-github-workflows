# V1 Node.js quality adapter

Phase 1D implements `v1-node-ci.yml` without changing the legacy workflows or consumers. It composes the same Phase 1A planner, checked-out source identity, immutable per-stage artifact manifests and required-stage gate used by the .NET and Python adapters. The provider runtime is Python (shared policy/report helpers and existing JUnit reader) and the tested application runtime is independently selected Node.js.

## Profiles and defaults

- Node 22.13+ (default latest 22.x), Linux and Windows; no dependency install by default.
- `install_mode: npm-ci` requires a committed lockfile, uses an isolated temporary npm cache, disables lifecycle scripts by default and never caches project packages globally. Set `npm_install_scripts: true` only when needed.
- `test_profile: node-test` runs Node's built-in test runner and emits TAP. `npm-test` supports a package.json `node --test` script with the same TAP flags, or any repository-defined npm test script with explicit fresh `npm_test_report_path` (JUnit XML). No arbitrary workflow command input.
- `coverage_required: false` preserves the Dashboard's existing test contract. If enabled, declare production files/directories with `coverage_source_paths` (relative to project_directory; defaults to ["src"]). The Node built-in profile emits LCOV. Custom npm tests must also provide `npm_coverage_report_path` with actual LCOV. Line and branch thresholds default to 80 independently; stale, incomplete, missing, unmeasured or out-of-scope reports fail closed. A genuinely branchless report has N/A branch coverage. CRAP is not a Node requirement.
- `project_directory` defaults to repository root. Report paths for npm are relative to that directory; report files must not exist before the test command. Keep the report location out of source control.
- `live_smoke_script` is an optional repository-owned JS/MJS/CJS file, with `allow_live_smoke: true`. It receives EXPECTED_RUNNER_NAME from GitHub's runner.name. It runs only after successful quality on a verified trusted actual self-hosted runner for default-branch push/manual or a validated new-tag push with explicit release-runner opt-in. No PR or hosted smoke, no deployment. A configured hook on hosted fallback is explicitly skipped.
- `coverage_artifact_id` identifies the combined diagnostics even when coverage is off. Logs, raw reports, quality JSON, Markdown and HTML are uploaded on available failures; missing required stages fail the gate.

## Runner policy

Set the existing LINUX_RUNNER and WINDOWS_RUNNER repo variables or explicit JSON arrays. Default branch jobs use configured self-hosted runners only when approved by Phase 1A, otherwise GitHub-hosted. Public/fork/Dependabot PRs use hosted, as do non-default manual runs. New tag quality can use trusted configured runners only with allow_release_runners. No tags, release publication, service restart or deployments in this adapter.

## Validation

Use Actions → **Validate v1 Node.js adapter (manual only)** after review/merge. This runs provider unit/contract tests and disposable built-in and npm test integrations on hosted Linux/Windows with independent coverage gates. Check the diagnostic artifact and final gates before pilot migration. Hosted validation cannot exercise a real runner's service; Dashboard's trusted live smoke is a separate pilot acceptance step. Keep immutable action SHAs reachable by using a merge commit. No automatic workflow triggers are introduced.
