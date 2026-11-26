# Release Guide for Desktop Commander MCP

> **Upstream-only release authority:** Official npm and MCP Registry publishing belongs to `wonderwhy-er/DesktopCommanderMCP`. A fork such as `HuYang-s/desktopcommandermcp` must use its own GitHub release identity and must not publish the upstream npm package or MCP Registry entry. The release CLI checks both origin fetch/push URLs and the current branch tracking remote; the GitHub publishing workflow is upstream-only. Do not try to bypass that guard.

Releases are published by CI (`.github/workflows/release.yml`). A release goes to
**four places from one trigger**:

1. **npm** — `@wonderwhy-er/desktop-commander`
2. **GitHub release** — with the `desktop-commander-<version>.mcpb` asset attached
3. **Claude directory** — GitHub releases expose the MCPB asset for Anthropic's
   directory pipeline; actual ingestion depends on Anthropic and must be verified
4. **MCP Registry** — `io.github.wonderwhy-er/desktop-commander`

**Who can release:** authorized maintainers with write access to the canonical upstream repository and its configured OIDC trust. Both the tag push and the Actions Run workflow button require write permission. No long-lived npm or MCP Registry publishing token is stored in GitHub secrets; CI uses OIDC trusted publishing. Fork maintainers cannot publish the upstream package or registry identity.

The workflow uses one global concurrency group to prevent overlapping registry writes. Start one release at a time and check Actions before dispatching another: GitHub keeps one running and one pending run per group, so a newer pending run can replace an older pending run.

---

## Prepare a verified fork release (GitHub only)

This fork has a separate read-only dual-platform validation workflow. A candidate is not ready until the macOS and Windows build and test jobs all succeed for the exact commit. The workflow exercises the production audit, npm consumer installation, MCPB archive and runtime, normal/timed tests and connector browser fixtures. Official tunnel and real provider-account acceptance remain separate.

From an authenticated fork checkout, with GitHub CLI installed, choose the successful [validation run](https://github.com/HuYang-s/desktopcommandermcp/actions/workflows/release-validation.yml), then run:

    node scripts/prepare-fork-release.mjs --run-id RUN_ID --commit FULL_COMMIT_SHA --out NEW_DIRECTORY

The command refuses unfinished or failed runs, missing platform jobs, the wrong repository/workflow/commit, unexpected artifact files and checksum mismatches. It downloads both platform-specific bundles into a new directory, verifies SHA-256, and creates a manifest and draft release notes. No GitHub release, tag, npm publish or MCP Registry mutation is performed.

Use the generated manifest's fork-vVERSION-SHORTSHA tag and full commit as the target when creating a **draft GitHub Release in the fork**. Attach the two platform-specific MCPB assets, their SHA-256 files, and release-manifest.json; copy RELEASE-NOTES.md into the release description. Review the candidate before publishing. Never reuse an upstream version tag for a fork-only build, or describe the fork as an official upstream distribution.

## Normal release (terminal)

```bash
npm run release          # patch bump from the current stable version
npm run release:minor    # minor bump from the current stable version
npm run release:major    # major bump from the current stable version
npm run release:dry      # preview the plan, change nothing
```

The script shows the full plan and asks for one confirmation:

```
Release plan:
  1. Run tests (local, nothing changed yet)
  2. Bump the current version and commit
  3. Push main + the new version tag atomically to origin — this starts the CI release:
     build MCPB → publish npm → GitHub release with .mcpb asset
     (MCPB asset made available for directory ingestion; verify separately) → publish MCP Registry

Release the planned version now? [y/N]
```

After you confirm: tests run locally, the version is bumped and committed, and
the tag push hands off to CI. Watch the run at
https://github.com/wonderwhy-er/DesktopCommanderMCP/actions/workflows/release.yml

Requirements: on `main`, clean working tree, `origin` must point to the canonical upstream repository, and local `main` must exactly match `origin/main`. The script fetches and checks this before changing version files. The commit and tag are pushed with one atomic Git operation so they cannot land separately. `--yes` skips the prompt. `npm run release -- --skip-tests` dispatches CI with the test-suite skip checkbox set; CI still installs dependencies, validates all release metadata, builds the MCPB, and verifies its checksum before publishing.

## Normal release (GitHub UI — no local setup at all)

1. Actions → **Release** → **Run workflow** (from `main`)
2. Pick `bump` = patch / minor / major
3. Optionally select **Skip tests** if the candidate has already passed testing
4. Run

By default CI runs the full tests, bumps the version, commits and tags `main`,
then publishes everywhere. **Skip tests** bypasses only the full test suite;
dependency installation, MCPB build, version consistency and bundle validation
remain mandatory. Skipped tests are recorded as a warning in the workflow log.

When the current version is an alpha such as `0.3.2-alpha.3`, **patch**
promotes it directly to `0.3.2`, not `0.3.3`. Minor and major still
advance to `0.4.0` and `1.0.0` respectively.

---

## Partial releases (skip some targets)

Sometimes you only want a subset (npm outage, registry problem, npm-only fix).
Both entry points support it:

**Terminal** (dispatches to CI via `gh`, needs `gh auth login` once):

```bash
npm run release -- --skip-registry                    # npm + GitHub release only
npm run release -- --skip-npm --skip-registry         # GitHub release/MCPB only
npm run release -- --skip-github-release --skip-registry   # npm only
```

**GitHub UI**: same Run workflow dialog — check `skip_npm`, `skip_registry`,
and/or `skip_github_release`.

**Completing a partial release later** (e.g. released npm-only, now want the
rest): re-release the existing tag — every publish step detects targets that
already have the version and skips them, so only the missing ones run:

```bash
npm run release -- --tag=vX.Y.Z           # completes whatever this version is missing
```

(or UI: Run workflow with `tag` = `vX.Y.Z`, nothing else)

One ordering rule: the MCP Registry validates that the npm package exists, so
you cannot publish a **new** version to the registry while skipping npm.
Publish npm first, complete the registry later with `--tag=`.

## Rehearsal — test the pipeline without releasing

```bash
npm run release:rehearsal
```

Creates a `test-v<version>` tag at your current HEAD (any branch in the canonical upstream repository). Existing tags are never force-moved: if the same tag already points at another commit, the script stops and asks you to remove that old rehearsal tag explicitly. CI runs the **entire pipeline in safety mode**: MCPB is built for real, `npm publish
--dry-run` (tarball contents in the log, nothing uploaded), the GitHub release
is created as a **draft** with the `.mcpb` attached (invisible without repo
write access), and the registry step validates `server.json` and proves the
OIDC login without publishing.

Use it to validate workflow changes before they reach main — tag-triggered runs execute the workflow file at the tagged commit, so your branch's copy is what runs. Re-running is safe only when the existing rehearsal tag still points to the same commit; the script will not rewrite it.

Afterwards: check the run summary, optionally download the `.mcpb` from the
draft and install it in Claude Desktop, then clean up:

```bash
gh release delete test-vX.Y.Z --yes
git push origin :refs/tags/test-vX.Y.Z && git tag -d test-vX.Y.Z
```

## When a release fails mid-way

Click **"Re-run failed jobs"** on the failed Actions run. Publish steps are
idempotent (already-published targets are skipped), so the re-run finishes only
what's missing. If the failure needed a workflow fix, land the fix on `main`
first and use `--tag=vX.Y.Z` / the UI `tag` field instead — dispatch runs
`main`'s copy of the workflow.

## Alpha releases

```bash
npm run release:alpha    # creates the next alpha prerelease from the current version; npm only
```

Alphas are the one flow that still publishes from your machine (needs
`npm login`). No git tag, no CI, no GitHub release, no registry — CI
intentionally refuses publishing pre-release tags. After alpha testing,
choose `bump=patch` in the GitHub Actions release workflow to promote
`0.3.2-alpha.N` directly to stable `0.3.2`.

Install an alpha with: `npm install -g @wonderwhy-er/desktop-commander@alpha`

## Repository-root MCPB manifest (discovery experiment)

The repository includes [`manifest.json`](manifest.json) at its root to make
**the most recently published stable MCPB metadata** discoverable without downloading
an archive. This mirrors the layout used by some other MCPB projects but is an
**experiment**, not a documented Claude directory-update trigger.

- `manifest.template.json` remains the source of truth for MCPB metadata.
- `npm run sync-version` (and `npm run bump`) regenerates the root manifest
  when `package.json` contains a stable `X.Y.Z` version. The release scripts
  include the regenerated file in the release commit.
- While the working tree is on an alpha/beta version, the root manifest deliberately
  stays at the last stable release. Never advertise prerelease metadata to
  an unknown external directory crawler.
- The root copy omits `$schema` because its relative path is valid only for
  the bundle build directory. The actual `.mcpb` is still assembled from the
  template by `scripts/build-mcpb.cjs`.
- Release CI checks that the root manifest and the bundled manifest match
  (ignoring the bundle-only `$schema`) before publishing.

**Important:** The [official MCPB spec](https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md)
requires `manifest.json` *inside the bundle*, not at the GitHub root.
There is no verified documentation that a root manifest or an npm update causes
Anthropic to refresh a directory listing. Directory publishing and the existing
Anthropic escalation remain separate operational steps.

---

## Release notes

CI creates the GitHub release with GitHub's auto-generated notes, grouped by the labels configured in [.github/release.yml](.github/release.yml) (features, fixes, security, maintenance, and documentation). Keep PR labels accurate so the generated notes are useful. Edit the release afterwards to curate them —
editing notes after publishing is safe and doesn't affect npm, the registry, or
the directory-ingestion process (which reads the `.mcpb` asset, not the release notes); confirm availability separately.

---

## One-time setup (repository admin)

| What | Where | Why |
|---|---|---|
| npm trusted publisher | npmjs.com → `@wonderwhy-er/desktop-commander` → Settings → Trusted Publisher | GitHub Actions: owner `wonderwhy-er`, repo `DesktopCommanderMCP`, workflow `release.yml`, environment empty. No token or secret — CI publishes via OIDC with provenance. Configured by the package owner. |
| MCP Registry auth | nothing to set up | CI uses `mcp-publisher login github-oidc`; the registry grants `io.github.wonderwhy-er/*` to workflows running in this repo automatically. |
| Claude directory channel | confirm with the Anthropic directory team | one-time registration may be required for the repository, tag pattern `v*`, asset pattern `desktop-commander-*.mcpb`, and maintainer contact. Verify ingestion after each release; a GitHub release alone does not guarantee directory availability. |

## What runs where (reference)

| Step | Normal (terminal) | UI / dispatch |
|---|---|---|
| Tests | locally, before anything changes | in CI, before the bump |
| Version bump + commit + tag | locally by the script | in CI by the workflow |
| MCPB build, npm, GitHub release, registry | CI | CI |

Version consistency is checked at release time by `scripts/validate-release-version.cjs`. It verifies `package.json`, both root package entries in `package-lock.json`, the matching npm entry and top-level version in `server.json`, `src/version.ts`, and the generated root MCPB manifest against `manifest.template.json`. CI runs the same validator before building and again in each publishing job for current release commits. Historical tags that predate the validator use the legacy package/server version check so re-releases remain possible. The MCPB archive is tested with `unzip -t` and published with a SHA-256 checksum asset.

After building the MCPB, CI runs `node scripts/audit-release-bundle.cjs` against the actual production dependency tree staged in `mcpb-bundle`. All known production advisories (low through critical) block publishing. Run `npm run build:mcpb` before `node scripts/audit-release-bundle.cjs` locally. Do not use `npm audit fix --force` to bypass a release gate; major dependency changes need compatibility tests.

The release bundle installs its production dependencies from the reviewed root lockfile, including dependency overrides. The root npm production audit and staged MCPB audit are separate checks. Zod 4 is supported by the MCP SDK; the native input JSON Schema converter replaces the v3-specific conversion library. Keep the audit gate enabled and re-run it after every dependency change.

## Registry information

- **npm package**: https://www.npmjs.com/package/@wonderwhy-er/desktop-commander
- **MCP Registry**: https://registry.modelcontextprotocol.io/ (`io.github.wonderwhy-er/desktop-commander`)
- **GitHub releases**: https://github.com/wonderwhy-er/DesktopCommanderMCP/releases
- Registry versions are **immutable**: a published version can never be
  overwritten, only superseded by a new version (or hidden with
  `mcp-publisher status --status deleted`).

## Troubleshooting

- **npm publish failed in CI**: check the trusted-publisher config on
  npmjs.com still matches (repo `DesktopCommanderMCP`, workflow
  `release.yml`, environment empty); re-run failed jobs.
- **Registry publish failed with 401/audience error**: the mcp-publisher binary
  or registry API changed; check the workflow's install step, re-run.
- **"Version mismatch" in CI**: the tag doesn't match `package.json`/
  `server.json` — the tag was cut by hand. Delete the tag, use the script.
- **Tag exists but no workflow ran**: the tagged commit predates
  `release.yml` on that ref, or the tag doesn't match `v*`. Use
  `npm run release -- --tag=vX.Y.Z` to release it via dispatch.
- **Same-version re-release**: npm and the registry both refuse duplicate
  versions — that's what makes re-runs safe. To ship a fix, bump again.

The npm consumer check (`npm run verify:npm-package`, after building) installs the actual tarball in an empty directory without repository overrides, verifies the bundled ExcelJS/UUID dependency and an XLSX round-trip, loads the telemetry module, and requires a clean production dependency audit. The MCPB archive check (`node scripts/verify-release-bundle.mjs`) verifies the extracted archive and runs the native ripgrep binary and MCP tool calls. Both run in the fork's read-only macOS/Windows validation workflow; neither publishes a package or creates a release.
