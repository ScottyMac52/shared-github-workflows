# Proposed typed v1 workflow contracts

**Status: Phase 0 design, not deployed.** The machine-readable contract is [contracts/v1.json](../../contracts/v1.json). Names, fields and stage dependencies are proposed public interfaces for Phase 1/2, not executable endpoints. Fixture pins of forty 1s are deliberately inert. Do not copy them into a live `.github/workflows` directory.

## Design

Single responsibility: read-only release identity, stack-specific quality, non-publishing candidate packaging, release packaging, artifact publication, and service deployment are independent, composable calls. Shared actions/scripts or nested workflows implement runner/ref/identity/artifact mechanics once. Do not duplicate generic mechanics in stack adapters; do not create one mega-workflow or expose arbitrary inline shell commands. Use reviewed repository scripts with constrained relative-path inputs, fixed shell/runtime profiles and isolated execution, with no write token/production secrets during consumer code execution. Resolve paths inside the checked-out repository, reject traversal/symlinks escaping it, and pass all data via validated environment/arguments, never interpolate untrusted data into command text.

| Proposed reusable workflow | Responsibility | Direct prerequisites |
|---|---|---|
| v1-release-identity.yml | Read-only event, default-branch, source/tag/version validation; hosted only; identity outputs | None |
| v1-dotnet-ci.yml | .NET explicit projects, formatting, tests, per-assembly coverage + method CRAP, Windows tests/presentation/smoke | Identity |
| v1-python-ci.yml | Python 3.12 Linux/Windows environment, Ruff/mypy/pytest, independent coverage/CRAP, optional Chromium and wheel | Identity |
| v1-node-ci.yml | Node setup, test matrix, optional coverage/live smoke | Identity |
| v1-package-candidate.yml | Non-publishing candidate, version manifest, exact tested source, read-only packaging/acceptance | Identity, quality |
| v1-package-windows.yml | Release package plus exact acceptance, named immutable artifact id/digest | Identity, quality |
| v1-sign-artifacts.yml | Optional isolated Authenticode verification/signing; fresh immutable artifact, regenerate checksums | Identity, quality, release package |
| v1-publish-artifacts.yml | Artifact-only verification and immutable GitHub Release | Identity, quality, release package, signing when enabled |
| v1-deploy-service.yml | Gated per-target service orchestration, no GitHub Release | Identity, quality |

A valid caller establishes direct `needs` relationships. Identity always executes for any selected trigger; normal PR/main/dispatch returns a verified candidate commit and `release_eligible: 'false'`, with empty release tag/version if not applicable. An invalid release request **fails** instead of downgrading to CI-only. Version/tag identity outputs are strings; SHA-1 (40) or SHA-256 (64) is permitted for source commit. Tags must resolve via advertised refs/annotated-tag peeling and match the exact checked-out commit. The default branch is an input (e.g. master); ancestry checked against authoritative remote ref. Only new validated tag pushes may deploy; explicit opt-in may allow approved default-branch manifest release for artifact publishing (never service deployment); manual dispatch without explicit approved release policy does not publish. Protect tag immutability, require maintainer-authorized ref/runner configuration; recheck tag at each sensitive boundary. Never trust caller-provided eligibility flags alone.

Quality/candidate uses the identity SHA and normal dependency success. Candidate only when release eligibility false; release package/publication/deployment only when true, and all required stages succeed. The version manifest is parsed for candidate builds, never used to create a release. Artifacts from candidate and release packaging are distinct. No `always()` or `continue-on-error` on release/deployment stages. Diagnostics may run on failure without making a failed job succeed. Direct needs output/result checks in fixtures are structural assertions; runtime provider must independently verify run/ref/commit and fail closed. Provider publication must validate artifact run identity, id, digest, allowlist, checksums and exact source; accept no arbitrary URLs/file names or repository code execution with write permission. Deployments use explicit target labels/group and verified source; script health/rollback outcomes must be reported per target and failure must remain failure.

## Input and output conventions

`workflow_call` accepts only string, number and boolean. Composite structures use validated JSON strings, not unchecked expressions. `contracts/v1.json` defines required/optional fields, defaults, enums, format constraints, numeric bounds, stages and declared string outputs. Input sets are contract composition (not a GitHub Actions inheritance syntax). Threshold defaults are 80 line, 80 branch, 50 CRAP where required; Node coverage is opt-in pending consumer agreement. Coverage required means executable statements/branches/functions as applicable, real coverage data and independent threshold checks; missing report/test/complexity data fails. .NET scope per assembly, Python aggregate independent line/branch plus method/function ceiling, and Node gate only when explicitly configured. Do not silently substitute aggregate for layer thresholds.

### Canonical Windows installer filename (mandatory)

Every new setup executable, including a non-publishing CI candidate, is named `<shortname>_setup_<version>.exe`. `shortname` is derived from the **configured application display name**, not necessarily the repository slug: remove punctuation and special characters, collapse whitespace runs to underscores, trim, and lowercase. Only ASCII letters, digits and generated underscores survive. Reject empty normalized names and unsafe/overlong filenames. The numeric version comes from validated release identity (or a validated candidate manifest), with no leading `v` and no truncation, padding or component conversion. For example, BIFROST VECTOR 1.1.0.0 -> `bifrost_vector_setup_1.1.0.0.exe`; HEIMDALL 1.6.0.0 -> `heimdall_setup_1.6.0.0.exe`.

The provider's pure [installer-naming.cjs](../../contracts/installer-naming.cjs) is the single reference implementation, tested in Phase 0. Phase 2 must use this function in the actual packaging/signing/publication pipeline rather than create per-consumer normalizers. Candidate and release packaging accept `project_name`, `installer_output_dir`, `non_installer_paths` and `checksum_manifest`; compute the installer basename before invoking the reviewed build hook and pass it via a validated `SETUP_FILENAME` environment/argument contract. The build must produce that exact name in the output directory, and acceptance must test that file. Each packaging stage returns `installer_name` alongside artifact identity. Signing and publication accept the project name and only a direct upstream `installer_name` output, recompute/validate it against the exact version, refuse a mismatch, and use it for the signed installer, checksums, artifact allowlist and public release. A signer produces the same canonical basename and a new artifact ID/digest. No post-signing rename or hard-coded `setup.exe` fallback. For these single-installer profiles, `non_installer_paths`/`non_installer_assets` cover only accompanying non-executable artifacts (e.g. portable ZIP); the installer and checksum manifest are validated separately. Repository-owned release profile may request future multi-binary packaging via a separate reviewed extension; non-installer service deployment does not generate an installer.

This is the sole intentionally changed installer asset name during consumer migration; existing ZIP and other artifact identities remain preserved, and historical release assets must not be renamed or overwritten. Legacy interface/runtime remains untouched until the versioned migration. Phase 0 tests the pure reference function and structural propagation, not an actual installer build.

Run policies: input override, caller variable (`LINUX_RUNNER`/`WINDOWS_RUNNER`), safe hosted defaults; persistent runner selection requires trusted event/ref/actor and authorized repository/group. `all-hosted` stricter by default; `untrusted-hosted` may allow trusted same-repo PRs only where approved. Forks, Dependabot (including maintainer reruns), non-default-branch dispatch must never hit persistent runners. Release identity always hosted. WPF/Chromium interactive smoke uses hosted desktop Windows even where trusted solution/build/package work uses self-hosted. Service deploy must use authorized self-hosted target labels (no hosted fallback). GitHub Actions job permissions default contents: read; only isolated publication job uses contents: write. Service deployment does not need GitHub content write. Explicit narrowly scoped secrets for signing only, no `secrets: inherit` on new contracts. Signing must occur and verify before publishing, gated without altering existing releases. Future implementation may require a narrowly scoped signing job with named secret mappings; document that contract and test parity before migration rather than expose a generic secret bag.

Signing is a separate release-only read-permission job. Its two explicitly named certificate/password secret mappings are optional at the workflow interface, but required signing fails if either credential is absent; optional signing may preserve the intact unsigned asset when neither is supplied, never silently publish a partially signed release or swallow a failed signing attempt. The signer validates input artifact identity/checksums, signs only the allowlisted installer using provider-owned signing logic, verifies the signature, regenerates checksums, and returns a new immutable artifact ID/digest. No arbitrary repository script receives signing credentials. Publication with signing enabled requires direct successful signing result and uses only the signer artifact, never the original unsigned artifact. Signing profile details must be confirmed with the private consumer before implementing Phase 2.

Proposed common inputs support explicit projects, version/tag policy, script paths, artifact names and allowlist, runner override and PR policy, and retention days (0 delegates to repository default; explicit retention requires caller authorization). Implementation may add optional capabilities via reviewed backward-compatible amendments (e.g. timeout and shell profiles). Do not add new required inputs without a new major contract or adapter preserving old behavior. Separate repository-specific test and acceptance logic from reusable orchestration. Artifact retention and names are preserved/configured by each caller; never claim platform defaults are identical across repos.

## Compatibility / version migration

- Freeze the existing three reusable workflows and setup action in Phase 0. [legacy-v0.json](../../contracts/legacy-v0.json) records their public call interfaces. No existing inputs/defaults/job identifiers/output/secret names disappear; adding required legacy inputs is prohibited. No changes to legacy runtime semantics until an explicit migration/versioned fix.
- Phase 1A implements shared primitives with tests of SHA formats, invalid/moved tag refs, authorized runner selection and error paths. Phase 1B/C/D add separate stack adapters. Phase 2 implements release/candidate packaging, publish and service deployment with negative runtime tests: failed/missing gates, artifact mismatch, unrelated draft, publication forbidden refs, deploy target failure/rollback. No production tag or deployment for test.
- Fixtures under `tests/contracts/fixtures` are inert design examples. Proposed refs use an intentionally non-production sentinel and do not call existing paths. Three language callers plus a signed .NET variant demonstrate the identity → quality → candidate/package/sign/publication or service deployment pattern; the legacy fixture pins the actual audited provider SHA. Once endpoints exist, tests and fixtures must be updated to pin reviewed real provider commits for actual non-publishing test runs.
- Provider-first reviewed PRs, immutable tested commit SHA pins in consumer workflows (Dependabot can propose updates), caller-owned event/path filters, stable job/check names or explicitly approved branch protection migration, repository-specific acceptance. Do not remove legacy endpoint while any in-scope consumer still calls it; archived consumers retain access to pinned historical versions. Major versions are breaking changes; minor versions additive; patch versions bug fixes. Tags are for human discovery, SHA pins for execution.
- Workflow-only edits must not auto-run CI/CD; ignore both YAML extensions on PR and branch pushes, preserve mixed-code validation. Tag handling is separately gated. Concurrency prevents parallel/reordered release/deployment; don't cancel an already-running publication/deployment. Document workflow-only required-check handling so no protection is silently removed. Do not rely on path filters alone for authorization.

## Contract tests (local)

Run from repository root:

```sh
python -m unittest discover -s tests -p 'test_*.py'
cd tests/contracts
npm install --ignore-scripts --no-audit --no-fund
npm test
```

Node tests use Node's built-in test runner and exact YAML parser version pinned in the test-only package (no production dependency). They parse provider YAML using YAML 1.2 with duplicate-key detection (including correct `on` handling), compare existing call declarations to the legacy baseline, validate v1 input defaults/dependencies, validate each inert caller, and reject missing/malformed inputs, invalid runner/target/pin, unsafe script paths, wrong dependencies, literal/synthetic result injection, bypassed release eligibility, elevated permissions and inherited secrets. These are syntax and interface tests, not a GitHub Actions runtime/actionlint integration, branch-protection test, coverage test of consumer projects, or proof of security. Runtime tests in Phases 1 and 2 are required before consumer migration. No workflow in this PR triggers tests or deployment automatically.

## Phase 1A infrastructure implementation

See [shared CI infrastructure](phase-1a-infrastructure.md) for the implemented preflight, checkout, runner matrix, gate and diagnostic artifact primitives. Stack adapters and live release identity remain subsequent phases.

## Phase 1B .NET adapter

See [shared .NET quality adapter](phase-1b-dotnet.md) for the implemented v1 .NET workflow and additive optional inputs. Existing legacy declarations are unchanged. See [Python quality](phase-1c-python.md) and [Node.js quality](phase-1d-node.md) for their implemented v1 adapters. Release identity remains a subsequent phase.

## Phase 1C Python adapter

See [shared Python quality adapter](phase-1c-python.md) for service-account-safe portable Python, independent quality gates, optional hosted Chromium/desktop acceptance, shared diagnostics, and additive optional inputs. Phase 2 remains responsible for release identity and actual release packaging/publishing.

## Phase 2A release platform

See [common release identity, packaging, signing and publication](phase-2a-release.md) for the implemented v1 release contracts and additive optional inputs. Service deployment remains Phase 2B. Legacy interfaces are unchanged.

## Phase 2B service deployment

See [shared service deployment](phase-2b-deployment.md) for the implemented v1 deployment endpoint, required quality artifact ID and explicit authorization, integrated/managed transaction contracts, and per-target reports. Publication remains a separate workflow. Consumer migration and actual VM acceptance are Phase 3.
