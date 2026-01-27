import * as core from "@actions/core";
import * as github from "@actions/github";

type Label = {
  name?: string;
};

function parseBoolean(value: string, defaultValue: boolean): boolean {
  const normalized = value.trim().toLowerCase();

  if (normalized === "true") {
    return true;
  }

  if (normalized === "false") {
    return false;
  }

  return defaultValue;
}

function parseKeywords(value: string): string[] {
  const parts = value.split(",");
  const keywords: string[] = [];

  for (const part of parts) {
    const normalized = part.trim().toLowerCase();

    if (normalized.length === 0) {
      continue;
    }

    if (keywords.includes(normalized)) {
      continue;
    }

    keywords.push(normalized);
  }

  return keywords;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractIssueNumbers(body: string, keywords: string[]): number[] {
  if (body.trim().length === 0) {
    return [];
  }

  if (keywords.length === 0) {
    return [];
  }

  const keywordPattern = keywords.map(escapeRegExp).join("|");
  const matchRegex = new RegExp(
    `\\b(?:${keywordPattern})\\b\\s*:?(?:\\s*#\\d+)(?:\\s*(?:,|and)\\s*#\\d+)*`,
    "gi",
  );
  const matches = body.match(matchRegex);

  if (!matches) {
    return [];
  }

  const issueNumbers = new Set<number>();
  const issueRegex = /(?<![\w/])#(\d+)/g;

  for (const match of matches) {
    issueRegex.lastIndex = 0;
    let issueMatch: RegExpExecArray | null = issueRegex.exec(match);

    while (issueMatch) {
      const issueNumber = Number.parseInt(issueMatch[1], 10);

      if (!Number.isNaN(issueNumber)) {
        issueNumbers.add(issueNumber);
      }

      issueMatch = issueRegex.exec(match);
    }
  }

  return Array.from(issueNumbers);
}

function hasBypassLabel(labels: Label[], bypassLabel: string): boolean {
  const normalizedBypass = bypassLabel.trim().toLowerCase();

  if (normalizedBypass.length === 0) {
    return false;
  }

  for (const label of labels) {
    const name = label.name;

    if (!name) {
      continue;
    }

    if (name.toLowerCase() === normalizedBypass) {
      return true;
    }
  }

  return false;
}

async function ensureBypassLabel(
  octokit: ReturnType<typeof github.getOctokit>,
  owner: string,
  repo: string,
  bypassLabel: string,
  autoCreate: boolean,
): Promise<void> {
  const labelName = bypassLabel.trim();

  if (!autoCreate) {
    return;
  }

  if (labelName.length === 0) {
    return;
  }

  await octokit.rest.issues
    .createLabel({
      owner,
      repo,
      name: labelName,
      color: "cfd3d7",
      description: "Bypass assigned issue enforcement",
    })
    .then(() => {
      core.info(`Created bypass label "${labelName}".`);
    })
    .catch((error: unknown) => {
      const status =
        typeof (error as { status?: unknown }).status === "number"
          ? (error as { status: number }).status
          : undefined;

      if (status === 422) {
        return;
      }

      const message = error instanceof Error ? error.message : "Unknown error";
      core.warning(
        `Failed to ensure bypass label "${labelName}": ${message}.`,
      );
    });
}

async function closeWithComment(
  octokit: ReturnType<typeof github.getOctokit>,
  owner: string,
  repo: string,
  prNumber: number,
  message: string,
): Promise<void> {
  await octokit.rest.issues.createComment({
    owner,
    repo,
    issue_number: prNumber,
    body: message,
  });
  await octokit.rest.pulls.update({
    owner,
    repo,
    pull_number: prNumber,
    state: "closed",
  });
}

async function run(): Promise<void> {
  const token = core.getInput("token", { required: true });
  const requireIssueReference = parseBoolean(
    core.getInput("require_issue_reference"),
    true,
  );
  const closingKeywords = parseKeywords(core.getInput("closing_keywords"));
  const bypassLabel = core.getInput("bypass_label");
  const autoCreateBypassLabel = parseBoolean(
    core.getInput("auto_create_bypass_label"),
    true,
  );
  const context = github.context;
  const pullRequest = context.payload.pull_request;

  if (!pullRequest) {
    core.setFailed("This action only runs on pull_request events.");
    return;
  }

  const prNumber = pullRequest.number;
  const authorLogin = pullRequest.user?.login;
  const owner = context.repo.owner;
  const repo = context.repo.repo;
  const labels = Array.isArray(pullRequest.labels)
    ? (pullRequest.labels as Label[])
    : [];
  const octokit = github.getOctokit(token);

  if (!authorLogin) {
    core.setFailed("Unable to determine pull request author.");
    return;
  }

  await ensureBypassLabel(
    octokit,
    owner,
    repo,
    bypassLabel,
    autoCreateBypassLabel,
  );

  if (hasBypassLabel(labels, bypassLabel)) {
    core.info(`Bypass label "${bypassLabel}" found. Skipping enforcement.`);
    return;
  }

  const body = pullRequest.body ?? "";
  const issueNumbers = extractIssueNumbers(body, closingKeywords);

  if (issueNumbers.length === 0 && requireIssueReference) {
    const message =
      "Link an issue using a closing keyword like Fixes, Closes, or Resolves.";
    await closeWithComment(octokit, owner, repo, prNumber, message);
    return;
  }

  if (issueNumbers.length === 0) {
    core.info("No closing issue references found. Skipping enforcement.");
    return;
  }

  const normalizedAuthor = authorLogin.toLowerCase();

  for (const issueNumber of issueNumbers) {
    const isAssigned = await octokit.rest.issues
      .get({
        owner,
        repo,
        issue_number: issueNumber,
      })
      .then((response) => {
        const assignees = response.data.assignees ?? [];

        for (const assignee of assignees) {
          const login = assignee.login;

          if (!login) {
            continue;
          }

          if (login.toLowerCase() === normalizedAuthor) {
            return true;
          }
        }

        return false;
      })
      .catch((error: unknown) => {
        const message =
          error instanceof Error ? error.message : "Unknown error";
        throw new Error(`Failed to fetch issue #${issueNumber}: ${message}`);
      });

    if (isAssigned) {
      core.info(`Author assigned to issue #${issueNumber}.`);
      return;
    }
  }

  const issueList = issueNumbers.map((issueNumber) => `#${issueNumber}`).join(", ");
  const failureMessage =
    `You must be assigned to at least one referenced issue (${issueList}). ` +
    "Ask a maintainer to assign you, then open a new PR.";

  await closeWithComment(octokit, owner, repo, prNumber, failureMessage);
}

run().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown error";
  core.setFailed(message);
});
