# assigned-issue-pr-enforcer

GitHub Action that closes PRs unless they reference a closing issue and the PR author is assigned to at least one referenced issue.

## Quick start
Create a workflow in your repo (for example `.github/workflows/assigned-issue-enforcer.yml`) and paste this:

```yml
name: Enforce assigned issue on PRs
on:
  pull_request_target:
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

## Inputs
- `token`: GitHub token used for API calls. Required.
- `require_issue_reference`: Require at least one closing issue reference. Default: `true`
- `closing_keywords`: Comma-separated list of closing keywords. Default: `close,closes,closed,fix,fixes,fixed,resolve,resolves,resolved`
- `bypass_label`: Label name that bypasses enforcement. If the PR has this label, the Action exits without commenting or closing. Default: empty
- `auto_create_bypass_label`: Create the bypass label if it does not exist. Default: `true`
- `auto_create_enforcement_labels`: Create enforcement labels if they do not exist. Default: `true`

## Behavior
- Extracts issue references from the PR body using closing keywords only (same-repo `#123`).
- Requires the PR author to be assigned to at least one referenced issue.
- If enforcement fails, the Action comments and closes the PR.
- If a PR was closed by the Action, it can be reopened once the requirements are fixed.

## Notes
- `pull_request_target` runs with base-repo permissions. Avoid checking out or executing PR code in this workflow.
- If you use `pull_request` instead, tokens are read-only on forked PRs, so commenting/closing will fail.

## Setup details
- `github.token` is a built-in GitHub Actions token that is automatically provided to workflows. You do not need to create a secret for it. You simply reference it as shown: `${{ github.token }}`.
- `bypass_label` is just the label name. If set, the Action will create the label when `auto_create_bypass_label` is `true`, then maintainers can apply it to bypass enforcement.
- The Action uses enforcement labels (`enforced:missing-issue` and `enforced:not-assigned`) to track PRs it closed and will only reopen PRs it closed itself.

## Assignment-based reopen
To reopen PRs automatically when an issue assignment changes, add this workflow:

```yml
name: Recheck PRs on issue assignment
on:
  issues:
    types: [assigned, unassigned]

permissions:
  pull-requests: write
  issues: write

jobs:
  recheck:
    runs-on: ubuntu-latest
    steps:
      - uses: AksharP5/assigned-issue-pr-enforcer@v1
        with:
          token: ${{ github.token }}
          require_issue_reference: true
          closing_keywords: "close,closes,closed,fix,fixes,fixed,resolve,resolves,resolved"
          bypass_label: "maintainer-override"
```

## Development
- Run `bun install`.
- Run `bun run build` to regenerate `dist/`.
- Do not edit `dist/` directly.
