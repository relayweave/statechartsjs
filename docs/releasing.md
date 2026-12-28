# Releasing

All five packages share one version. release-please opens a single release pull request from conventional commits; merging it tags each package and stages every package on npm. Nothing is installable until a maintainer approves the staged versions with two-factor authentication.

## One-time setup

### 1. Configure the repository

The repository is `relayweave/statechartsjs`. If it moves, update `repository`, `homepage` and `bugs` in every package manifest, the links in `.github/ISSUE_TEMPLATE/`, `SUPPORT.md`, `NOTICE` (and its copies in `packages/*`), `apps/docs/src/lib/shared.ts` and the `github.repository` guard in `.github/workflows/release.yml`.

The rulesets in [`.github/rulesets/`](../.github/rulesets) protect `main` (pull requests only, squash merges, linear history, resolved threads, and the `Validate`, `Validate commit messages`, `Tests on Node 22`, `Packed artifacts / Current toolchain (Node 24)` and `Packed artifacts / Minimum toolchain (Node 22)` checks) and every tag. Change the check list whenever a CI job is renamed.

```sh
repo=relayweave/statechartsjs
gh api -X POST "repos/$repo/rulesets" --input .github/rulesets/main.json
gh api -X POST "repos/$repo/rulesets" --input .github/rulesets/tags.json
gh api -X PATCH "repos/$repo" -F allow_squash_merge=true -F allow_merge_commit=false \
  -F allow_rebase_merge=false -F delete_branch_on_merge=true -F has_discussions=true \
  -f squash_merge_commit_title=PR_TITLE -f squash_merge_commit_message=PR_BODY
# release-please opens its pull request with GITHUB_TOKEN.
gh api -X PUT "repos/$repo/actions/permissions/workflow" \
  -f default_workflow_permissions=read -F can_approve_pull_request_reviews=true
gh api -X PUT "repos/$repo/private-vulnerability-reporting"  # used by SECURITY.md
gh api -X PUT "repos/$repo/vulnerability-alerts"             # Dependabot alerts
```

Squash merges use the pull request title as the commit subject, so conventional titles drive release notes. `has_discussions=true` enables the Discussions that [`SUPPORT.md`](../SUPPORT.md) and the issue-template contact link point to.

### 2. Reserve the package names and trust the workflow

npm can only trust a workflow for a package that already exists. From an npm account with two-factor authentication and access to the `relayweave` organization, publish a `0.0.0-stage` placeholder of each package, then allow `release.yml` to stage (never publish) new versions. Use npm 11.15 or later.

```sh
npm login
for p in statecharts statecharts-react statecharts-query statecharts-explorer statecharts-cli; do
  dir=$(mktemp -d)
  printf '{"name":"@relayweave/%s","version":"0.0.0-stage","description":"Placeholder; install 0.1.0 or later.","license":"Apache-2.0","repository":{"type":"git","url":"git+https://github.com/relayweave/statechartsjs.git"}}\n' "$p" > "$dir/package.json"
  (cd "$dir" && npm publish --access public --tag stage)
  npm trust github "@relayweave/$p" --repo relayweave/statechartsjs --file release.yml --allow-stage-publish --yes
done
```

## Each release

1. Merge conventional pull requests to `main`. release-please keeps one `chore(release): release main` pull request up to date with the next version and changelogs. Until `1.0.0`, a breaking change releases a minor version (`bump-minor-pre-major`).
2. Merge the release pull request. The `verify` job runs the packed-artifact proof ([`verify-artifacts.yml`](../.github/workflows/verify-artifacts.yml), the same workflow pull requests run) on the current and the minimum supported toolchain; nothing is staged unless it passes. The `stage` job then builds, runs the package checks and stages every package with provenance.
3. Approve the staged versions:

   ```sh
   npm stage list @relayweave/statecharts
   npm stage approve <stage-id> --otp <code>   # once per package
   ```

   Reject a bad stage with `npm stage reject <stage-id>`, fix it and release again.

Never edit versions or `CHANGELOG.md` files by hand.

## After the first release

Remove the statements that the packages are unpublished. Search the repository for `UNRELEASED`; every block is delimited by a start and an end marker:

- the `{/* UNRELEASED ... */}` to `{/* END UNRELEASED */}` blocks in `apps/docs/content/docs/getting-started/index.mdx` and `installation.mdx`;
- the "Not published yet" notes in the root `README.md` and each `packages/*/README.md` install section (`<!-- UNRELEASED -->` to `<!-- END UNRELEASED -->`);
- the "pack from a clone" paragraph on the first-app page ("The packages are not on npm yet");
- the release-status line at the end of the root `README.md`.
