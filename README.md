# Shared Workflows for all repos

## Polyglot CI/CD platform — Phase 0 (epic #5)

The production workflows below remain unchanged. The proposed next-generation
contracts are documented in the [compatibility baseline](docs/architecture/phase-0-baseline.md)
and [typed v1 workflow design](docs/architecture/workflow-contract-v1.md).
The [legacy API snapshot](contracts/legacy-v0.json) protects existing callers and
the [v1 specification](contracts/v1.json) defines future .NET, Python, Node.js,
packaging, signing, publication and deployment contracts.

Phase 0 fixtures live under `tests/contracts/fixtures/` and are intentionally
not executable workflows. See the [local contract tests](docs/architecture/workflow-contract-v1.md#contract-tests-local).
Do not switch a consumer until its provider implementation has merged and been validated.

## Reusable Workflow Flowchart

```mermaid
%%{init: {'theme': 'dark'}}%%
flowchart TD
    A[Trigger: Push Tag / PR / Dispatch] --> B{ci_mode?}
    B -->|Yes| C[Run Tests + Coverage Only]
    B -->|No| D{run_tests?}
    D -->|No| E[Skip Tests]
    D -->|Yes| F[Discover Solution/Projects]
    F --> G[Restore + Build Solution]
    G --> H{run_tests?}
    H -->|Yes| I[Run All Tests]
    I --> J{run_coverage?}
    J -->|Yes| K[Generate Coverage Report]
    J -->|No| L[Skip Coverage]
    H -->|No| L
    C --> M[End - Quality Gate]
    K --> N{run_build_release?}
    L --> N
    E --> N
    N -->|Yes| O[Determine Version]
    N -->|No| Y[End]
    O --> P{build_mode?}
    P -->|Executable| Q[dotnet publish Single EXE]
    P -->|Library| R[Build + Copy All Non-Test Projects]
    Q --> S{enable_installer?}
    S -->|Yes| T[Build Inno Setup Installer\n+ Auto-generate .iss if missing]
    S -->|No| U[Prepare ZIP Artifact]
    R --> U
    T --> U
    U --> V[Upload Artifacts]
    V --> W{Should Create Release?}
    W -->|Yes| X[Create GitHub Release\n+ Attach ZIP + Setup.exe]
    W -->|No| Y[End]
    X --> Y
    style C fill:#ffcc00,color:#000
    style M fill:#ffcc00,color:#000
    style Y fill:#90EE90,color:#000
```

## Stub 

```yaml
name: CI / Build / Release

on:
  # Branch pushes and four-part tag pushes share one push mapping.
  push:
    branches:
      - '**'
    tags:
      - 'v*.*.*.*'
    paths-ignore:
      - '**/*.yml'
      - '**/*.yaml'

  # 2. Pull requests into main → full build but no release
  pull_request:
    branches:
      - main
    paths-ignore:
      - '**/*.yml'
      - '**/*.yaml'

  workflow_dispatch:

jobs:
  ci:
    name: CI (Tests + Coverage)
    uses: ScottyMac52/shared-github-workflows/.github/workflows/reusable-build-and-release.yml@main
    if: github.event_name == 'push' && github.ref_type == 'branch' && github.ref != 'refs/heads/main'
    with:
      dotnet_version: '10.0.x'
      run_tests: true
      run_coverage: true
      run_build_release: false
      ci_mode: true
      create_release: false
    secrets: inherit

  build-on-main:
    name: Build on PR / Merge to Main
    uses: ScottyMac52/shared-github-workflows/.github/workflows/reusable-build-and-release.yml@main
    if: github.event_name == 'pull_request' || (github.event_name == 'push' && github.ref == 'refs/heads/main')
    with:
      dotnet_version: '10.0.x'
      run_tests: true
      run_coverage: true
      run_build_release: true
      ci_mode: false
      create_release: false          # ← No release on main merges
      enable_installer: false
    secrets: inherit

  release:
    name: Full Build + Release (Tag only)
    uses: ScottyMac52/shared-github-workflows/.github/workflows/reusable-build-and-release.yml@main
    if: startsWith(github.ref, 'refs/tags/')
    with:
      dotnet_version: '10.0.x'
      run_tests: true
      run_coverage: true
      run_build_release: true
      ci_mode: false
      create_release: true
      enable_installer: false        # Change to true if you want Setup.exe
    secrets: inherit
```

## Samples


## Reusable .NET CI

### Linux runner policy

`reusable-dotnet-ci.yml` accepts `linux_runner` as a JSON `runs-on` value. Selection precedence is:

1. Fork and Dependabot pull requests always use `ubuntu-latest`, including maintainer reruns.
2. Explicit `with.linux_runner` input.
3. The caller's `LINUX_RUNNER` Actions configuration variable (repository overrides organization).
4. `["ubuntu-latest"]` when no override is configured.

Organization owners can set **Settings > Secrets and variables > Actions > Variables > New organization variable**:

```text
Name: LINUX_RUNNER
Value: ["self-hosted","Linux","X64"]
```

Allow the desired repositories in both the variable's visibility settings and the runner group. A repository can override the same variable in its own Actions settings, for example with `["ubuntu-latest"]` to opt out. Personal repositories use repository variables; GitHub does not provide personal-account-wide Actions variables or a personal-account runner pool.

For an explicit caller override:

```yaml
with:
  linux_runner: '["self-hosted","Linux","X64"]'
```

Groups can be supplied as a JSON object, e.g. `{"group":"linux-builds","labels":["self-hosted","Linux","X64"]}`. The selected labels/group must be accessible to the caller. Importing a workflow from this personal shared repository does not grant access to its owner's runners. An organization runner cannot serve a personal repository; register a repository-level runner for that caller, or move the repository into the organization. If using the same physical VM for several registrations, use separate runner directories/services and account for simultaneous resource usage.

### Linux tools for standalone caller jobs

Use `.github/actions/setup-linux-tools` at the same pinned provider commit after checkout. It needs Ubuntu x64 with Python 3.12+, Git, curl, tar, and the native .NET/Skia font dependencies. It adds `python`/`python3` aliases and a writable .NET install directory to the job, without sudo. Optional `powershell: 'true'` and `github_cli: 'true'` inputs install missing tools in the runner tool cache from official GitHub releases, requiring SHA256 verification and safe archive extraction. Existing system tools are reused. It avoids non-relocatable `setup-python` tool-cache installations on self-hosted Linux; keep `setup-python` for hosted or Windows jobs.

For standalone jobs, use the same `LINUX_RUNNER` variable and fork/Dependabot fallback in `runs-on`. Reusable workflow inputs do not change unrelated jobs in the caller; every Linux job must opt in explicitly. HEIMDALL's caller workflows do this for CI layout, reporting, asset tests, release preflight, inventory, and publication, plus both reusable .NET calls.

The workflow must be updated to a provider commit containing this input before passing it. Merge the provider PR before its consumer PR; pin the consumer to the tested provider commit. YAML-only edits do not need automatic CI. Local provider verification:

```bash
python3 -m unittest discover -s tests -p 'test_*.py'
```

Use `.github/workflows/reusable-dotnet-ci.yml` when a repository needs explicit project selection instead of solution discovery. The workflow supports .NET 10, formatting verification, a Linux test build, an optional Windows presentation build, and independent per-assembly coverage gates.

Coverage is evaluated with Coverlet's `minimum` statistic. `line_threshold` and `branch_threshold` are separate inputs, so an assembly must satisfy both gates independently; aggregate coverage cannot hide an under-tested layer.

Every test run collects both Cobertura and OpenCover XML plus TRX test results.
The `coverage` Actions artifact contains `dotnet-coverage/coverage.cobertura.xml`,
`dotnet-coverage/coverage.opencover.xml`, and `dotnet-test-results/**/*.trx`.
Upload runs even when tests or coverage gates fail, preserving available diagnostics.
OpenCover includes method complexity and coverage for CRAP analysis; TRX supplies
test outcomes, durations, and failure details. Callers can download this artifact in
a dependent job with `if: always()` to publish HTML reports and a run summary.
Failures before the test runner starts cannot produce coverage or test results.

```yaml
jobs:
  dotnet:
    uses: ScottyMac52/shared-github-workflows/.github/workflows/reusable-dotnet-ci.yml@main
    with:
      dotnet_version: 10.0.x
      test_project: tests/Example.Tests/Example.Tests.csproj
      presentation_project: src/Example.App/Example.App.csproj
      coverage_include: '[Example.Domain]*%2c[Example.Application]*'
      line_threshold: 80
      branch_threshold: 80
```

### V1 shared CI infrastructure

See [Phase 1A infrastructure](docs/architecture/phase-1a-infrastructure.md) for the hosted preflight, verified checkout, quality gate and diagnostic artifact action. Existing reusable workflows retain their legacy contract.

### V1 shared .NET quality adapter

See [Phase 1B .NET quality](docs/architecture/phase-1b-dotnet.md) for explicit project/solution builds, independent assembly coverage and CRAP quality gates, hosted smoke and failure diagnostic reports. Validate with the manual-only hosted test workflow before migrating consumers.

### V1 shared Python quality adapter

See [Phase 1C Python quality](docs/architecture/phase-1c-python.md) for isolated Linux/Windows Python, verified portable CPython, Ruff/mypy/pytest/coverage/CRAP, wheel outputs, hosted Chromium and optional desktop acceptance. Use the manual hosted validation before migrating a consumer.

### V1 shared Node.js quality adapter

See [Phase 1D Node.js quality](docs/architecture/phase-1d-node.md) for dependency-free defaults, optional npm CI, TAP/JUnit and opt-in LCOV thresholds, shared runner routing and trusted self-hosted live smoke. Validate manually on GitHub-hosted Linux and Windows before migrating consumers.

### V1 shared release platform

See [Phase 2A common release](docs/architecture/phase-2a-release.md) for typed release identity, canonical installer packaging, hosted acceptance, optional Authenticode signing and immutable draft publication. Run the hosted manual-only validation before migrating consumers.

### V1 shared service deployment

See [Phase 2B service deployment](docs/architecture/phase-2b-deployment.md) for tag-only authorization, complete quality evidence, explicit self-hosted Windows/Linux targets, repo-owned transaction/health/rollback hooks and immutable deployment diagnostics. The manual fixture never deploys a real service.
