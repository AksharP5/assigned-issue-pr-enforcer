# assigned-issue-pr-enforcer

GitHub Action that closes PRs unless they reference a closing issue and the PR author is assigned to at least one referenced issue.

## Quick start
Create a workflow in your repo (for example `.github/workflows/assigned-issue-enforcer.yml`) and paste this:

```yml
name: Enforce assigned issue on PRs
on:
  pull_request:
    types: [opened, edited, reopened]

permissions:
  pull-requests: write
  issues: write

jobs:
  enforce:
    runs-on: ubuntu-latest
    steps:
      - uses: AksharP5/assigned-issue-pr-enforcer@v1
        with:
          token: ${{ github.token }}
          require_issue_reference: true
          closing_keywords: "close,closes,closed,fix,fixes,fixed,resolve,resolves,resolved"
          bypass_label: "maintainer-override"
```

That is the only file consumers need. Tag releases (for example `v1`) so the workflow can reference a stable version.

## Inputs
- `token`: GitHub token used for API calls. Required.
- `require_issue_reference`: Require at least one closing issue reference. Default: `true`
- `closing_keywords`: Comma-separated list of closing keywords. Default: `close,closes,closed,fix,fixes,fixed,resolve,resolves,resolved`
- `bypass_label`: Label that bypasses enforcement. Default: empty

## Behavior
- Extracts issue references from the PR body using closing keywords only (same-repo `#123`).
- Requires the PR author to be assigned to at least one referenced issue.
- If enforcement fails, the Action comments and closes the PR.

## Notes
- `pull_request` tokens are read-only on forked PRs, so commenting/closing will fail. Use `pull_request_target` if you need enforcement on forks.

## Development
- Run `bun install`.
- Run `bun run build` to regenerate `dist/`.
- Do not edit `dist/` directly.

## This repository
This repo includes `.github/workflows/assigned-issue-enforcer.yml` that runs the Action locally using `uses: ./`.
