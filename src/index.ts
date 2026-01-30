import * as core from "@actions/core";
import * as github from "@actions/github";

type Label = {
  name?: string;
};

type Assignee = {
  login?: string;
};

type EnforcementReason = "missing-issue" | "not-assigned";

type EnforcementResult = {
  passed: boolean;
  reason: EnforcementReason | null;
  issueNumbers: number[];
};

const enforcementLabels = {
  missingIssue: "enforced:missing-issue",
  notAssigned: "enforced:not-assigned",
} as const;

const enforcementLabelNames = new Set<string>([
  enforcementLabels.missingIssue.toLowerCase(),
  enforcementLabels.notAssigned.toLowerCase(),
]);

const zeroValue = 0;
const decimalRadix = 10;
const unprocessableEntityStatus = 422;
const labelsPageSize = 100;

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

    if (normalized.length === zeroValue) {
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
  if (body.trim().length === zeroValue) {
    return [];
  }

  if (keywords.length === zeroValue) {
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
    issueRegex.lastIndex = zeroValue;
    let issueMatch: RegExpExecArray | null = issueRegex.exec(match);

    while (issueMatch) {
      const issueNumber = Number.parseInt(issueMatch[1], decimalRadix);

      if (!Number.isNaN(issueNumber)) {
        issueNumbers.add(issueNumber);
      }

      issueMatch = issueRegex.exec(match);
    }
  }

  return Array.from(issueNumbers);
}

function getEnforcementReason(labels: Label[]): EnforcementReason | null {
  for (const label of labels) {
    const name = label.name?.toLowerCase();

    if (!name) {
      continue;
    }

    if (name === enforcementLabels.missingIssue) {
      return "missing-issue";
    }

    if (name === enforcementLabels.notAssigned) {
      return "not-assigned";
    }
  }

  return null;
}

function isEnforcementLabelName(labelName: string): boolean {
  return enforcementLabelNames.has(labelName.toLowerCase());
}

function getLabelNames(labels: Label[]): string[] {
  const names: string[] = [];
  const seen = new Set<string>();

  for (const label of labels) {
    const name = label.name;

    if (!name) {
      continue;
    }

    const normalized = name.toLowerCase();

    if (seen.has(normalized)) {
      continue;
    }

    seen.add(normalized);
    names.push(name);
  }

  return names;
}

function buildUpdatedLabels(
  labels: Label[],
  reason: EnforcementReason | null,
): string[] {
  const existingLabels = getLabelNames(labels);
  const updatedLabels: string[] = [];

  for (const labelName of existingLabels) {
    if (isEnforcementLabelName(labelName)) {
      continue;
    }

    updatedLabels.push(labelName);
  }

  if (reason === "missing-issue") {
    updatedLabels.push(enforcementLabels.missingIssue);
  }

  if (reason === "not-assigned") {
    updatedLabels.push(enforcementLabels.notAssigned);
  }

  return updatedLabels;
}

async function updateEnforcementLabels(
  octokit: ReturnType<typeof github.getOctokit>,
  owner: string,
  repo: string,
  prNumber: number,
  labels: Label[],
  reason: EnforcementReason | null,
): Promise<void> {
  const existingLabels = getLabelNames(labels);
  const updatedLabels = buildUpdatedLabels(labels, reason);
  const existingNormalized = existingLabels
    .map((labelName) => labelName.toLowerCase())
    .sort()
    .join(",");
  const updatedNormalized = updatedLabels
    .map((labelName) => labelName.toLowerCase())
    .sort()
    .join(",");

  if (existingNormalized === updatedNormalized) {
    return;
  }

  await octokit.rest.issues.setLabels({
    owner,
    repo,
    issue_number: prNumber,
    labels: updatedLabels,
  });
}

function hasBypassLabel(labels: Label[], bypassLabel: string): boolean {
  const normalizedBypass = bypassLabel.trim().toLowerCase();

  if (normalizedBypass.length === zeroValue) {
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

function hasAssignee(assignees: Assignee[], login: string): boolean {
  const normalizedLogin = login.toLowerCase();

  for (const assignee of assignees) {
    const assigneeLogin = assignee.login;

    if (!assigneeLogin) {
      continue;
    }

    if (assigneeLogin.toLowerCase() === normalizedLogin) {
      return true;
    }
  }

  return false;
}

function getClosedByLogin(value: unknown): string | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const closedBy = (value as { closed_by?: { login?: string } | null }).closed_by;
  const login = closedBy?.login;

  if (typeof login !== "string") {
    return null;
  }

  return login;
}

const botLoginSuffix = "[bot]";

function isBotLogin(login: string | null): boolean {
  if (!login) {
    return false;
  }

  return login.toLowerCase().endsWith(botLoginSuffix);
}

async function getClosedByLoginFromIssue(
  octokit: ReturnType<typeof github.getOctokit>,
  owner: string,
  repo: string,
  prNumber: number,
): Promise<string | null> {
  const response = await octokit.rest.issues.get({
    owner,
    repo,
    issue_number: prNumber,
  });

  return getClosedByLogin(response.data);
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

  if (labelName.length === zeroValue) {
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

      if (status === unprocessableEntityStatus) {
        return;
      }

      const message = error instanceof Error ? error.message : "Unknown error";
      core.warning(
        `Failed to ensure bypass label "${labelName}": ${message}.`,
      );
    });
}

async function ensureEnforcementLabels(
  octokit: ReturnType<typeof github.getOctokit>,
  owner: string,
  repo: string,
  autoCreate: boolean,
): Promise<void> {
  if (!autoCreate) {
    return;
  }

  const definitions = [
    {
      name: enforcementLabels.missingIssue,
      color: "f2c744",
      description: "Closed by enforcement: missing issue reference",
    },
    {
      name: enforcementLabels.notAssigned,
      color: "f28b82",
      description: "Closed by enforcement: author not assigned",
    },
  ];

  for (const definition of definitions) {
    await octokit.rest.issues
      .createLabel({
        owner,
        repo,
        name: definition.name,
        color: definition.color,
        description: definition.description,
      })
      .then(() => {
        core.info(`Created enforcement label "${definition.name}".`);
      })
      .catch((error: unknown) => {
        const status =
          typeof (error as { status?: unknown }).status === "number"
            ? (error as { status: number }).status
            : undefined;

        if (status === unprocessableEntityStatus) {
          return;
        }

        const message = error instanceof Error ? error.message : "Unknown error";
        core.warning(
          `Failed to ensure enforcement label "${definition.name}": ${message}.`,
        );
      });
  }
}

async function addComment(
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
}

async function closePullRequest(
  octokit: ReturnType<typeof github.getOctokit>,
  owner: string,
  repo: string,
  prNumber: number,
): Promise<void> {
  await octokit.rest.pulls.update({
    owner,
    repo,
    pull_number: prNumber,
    state: "closed",
  });
}

async function reopenPullRequest(
  octokit: ReturnType<typeof github.getOctokit>,
  owner: string,
  repo: string,
  prNumber: number,
): Promise<void> {
  await octokit.rest.pulls.update({
    owner,
    repo,
    pull_number: prNumber,
    state: "open",
  });
}

function getMissingIssueMessage(): string {
  return "Link an issue using a closing keyword like Fixes, Closes, or Resolves.";
}

function getNotAssignedMessage(issueNumbers: number[]): string {
  const issueList = issueNumbers.map((issueNumber) => `#${issueNumber}`).join(", ");

  return (
    `You must be assigned to at least one referenced issue (${issueList}). ` +
    "Ask a maintainer to assign you, then open a new PR."
  );
}

async function evaluatePullRequest(
  octokit: ReturnType<typeof github.getOctokit>,
  owner: string,
  repo: string,
  authorLogin: string,
  body: string,
  closingKeywords: string[],
  requireIssueReference: boolean,
): Promise<EnforcementResult> {
  const issueNumbers = extractIssueNumbers(body, closingKeywords);

  if (issueNumbers.length === zeroValue) {
    if (!requireIssueReference) {
      return { passed: true, reason: null, issueNumbers };
    }

    return { passed: false, reason: "missing-issue", issueNumbers };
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

        if (hasAssignee(assignees, normalizedAuthor)) {
          return true;
        }

        return false;
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "Unknown error";
        throw new Error(`Failed to fetch issue #${issueNumber}: ${message}`);
      });

    if (isAssigned) {
      core.info(`Author assigned to issue #${issueNumber}.`);
      return { passed: true, reason: null, issueNumbers };
    }
  }

  return { passed: false, reason: "not-assigned", issueNumbers };
}

async function runPullRequest(
  octokit: ReturnType<typeof github.getOctokit>,
  pullRequest: NonNullable<typeof github.context.payload.pull_request>,
  owner: string,
  repo: string,
  closingKeywords: string[],
  requireIssueReference: boolean,
  bypassLabel: string,
): Promise<void> {
  const prNumber = pullRequest.number;
  const authorLogin = pullRequest.user?.login;
  const labels = Array.isArray(pullRequest.labels)
    ? (pullRequest.labels as Label[])
    : [];
  const currentReason = getEnforcementReason(labels);
  const body = pullRequest.body ?? "";
  const state = pullRequest.state;
  let closedByLogin = getClosedByLogin(pullRequest);
  const isClosed = state === "closed";
  const bypassed = hasBypassLabel(labels, bypassLabel);

  if (!authorLogin) {
    core.setFailed("Unable to determine pull request author.");
    return;
  }

  const result = await evaluatePullRequest(
    octokit,
    owner,
    repo,
    authorLogin,
    body,
    closingKeywords,
    requireIssueReference,
  );

  if (isClosed) {
    if (bypassed && currentReason) {
      if (!closedByLogin) {
        closedByLogin = await getClosedByLoginFromIssue(
          octokit,
          owner,
          repo,
          prNumber,
        );
      }

      if (isBotLogin(closedByLogin)) {
        await updateEnforcementLabels(
          octokit,
          owner,
          repo,
          prNumber,
          labels,
          null,
        );
        await reopenPullRequest(octokit, owner, repo, prNumber);
      }

      return;
    }

    if (!currentReason) {
      return;
    }

    if (!closedByLogin) {
      closedByLogin = await getClosedByLoginFromIssue(
        octokit,
        owner,
        repo,
        prNumber,
      );
    }

    if (!isBotLogin(closedByLogin)) {
      return;
    }

    if (result.passed) {
      await updateEnforcementLabels(octokit, owner, repo, prNumber, labels, null);
      await reopenPullRequest(octokit, owner, repo, prNumber);
      return;
    }

    const nextReason = result.reason;

    if (!nextReason) {
      return;
    }

    await updateEnforcementLabels(
      octokit,
      owner,
      repo,
      prNumber,
      labels,
      nextReason,
    );

    if (currentReason === nextReason) {
      return;
    }

    const message =
      nextReason === "missing-issue"
        ? getMissingIssueMessage()
        : getNotAssignedMessage(result.issueNumbers);

    await addComment(octokit, owner, repo, prNumber, message);
    return;
  }

  if (bypassed) {
    core.info(`Bypass label "${bypassLabel}" found. Skipping enforcement.`);
    return;
  }

  if (result.passed) {
    if (currentReason) {
      await updateEnforcementLabels(octokit, owner, repo, prNumber, labels, null);
    }

    return;
  }

  const nextReason = result.reason;

  if (!nextReason) {
    return;
  }

  await updateEnforcementLabels(
    octokit,
    owner,
    repo,
    prNumber,
    labels,
    nextReason,
  );

  if (currentReason !== nextReason) {
    const message =
      nextReason === "missing-issue"
        ? getMissingIssueMessage()
        : getNotAssignedMessage(result.issueNumbers);

    await addComment(octokit, owner, repo, prNumber, message);
  }

  await closePullRequest(octokit, owner, repo, prNumber);
}

async function runIssueAssignment(
  octokit: ReturnType<typeof github.getOctokit>,
  issue: NonNullable<typeof github.context.payload.issue>,
  owner: string,
  repo: string,
  closingKeywords: string[],
): Promise<void> {
  if (issue.pull_request) {
    return;
  }

  const issueNumber = issue.number;
  const assignees = Array.isArray(issue.assignees)
    ? (issue.assignees as Assignee[])
    : [];
  const query = `repo:${owner}/${repo} type:pr "#${issueNumber}"`;
  const results = await octokit.paginate(
    octokit.rest.search.issuesAndPullRequests,
    {
      q: query,
      per_page: labelsPageSize,
    },
  );

  for (const result of results) {
    if (!result.pull_request) {
      continue;
    }

    const prNumber = result.number;
    const pullResponse = await octokit.rest.pulls
      .get({
        owner,
        repo,
        pull_number: prNumber,
      })
      .then((response) => response.data)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "Unknown error";
        core.warning(`Failed to fetch PR #${prNumber}: ${message}.`);
        return null;
      });

    if (!pullResponse) {
      continue;
    }

    if (pullResponse.state !== "closed") {
      continue;
    }

    const labels = Array.isArray(pullResponse.labels)
      ? (pullResponse.labels as Label[])
      : [];
    const reason = getEnforcementReason(labels);

    if (reason !== "not-assigned") {
      continue;
    }

    let closedByLogin = getClosedByLogin(pullResponse);

    if (!closedByLogin) {
      closedByLogin = await getClosedByLoginFromIssue(
        octokit,
        owner,
        repo,
        prNumber,
      );
    }

    if (!isBotLogin(closedByLogin)) {
      continue;
    }

    const body = pullResponse.body ?? "";
    const issueNumbers = extractIssueNumbers(body, closingKeywords);

    if (!issueNumbers.includes(issueNumber)) {
      continue;
    }

    const authorLogin = pullResponse.user?.login;

    if (!authorLogin) {
      continue;
    }

    if (!hasAssignee(assignees, authorLogin)) {
      continue;
    }

    await updateEnforcementLabels(
      octokit,
      owner,
      repo,
      prNumber,
      labels,
      null,
    );
    await reopenPullRequest(octokit, owner, repo, prNumber);
  }
}

async function runIssueUnassignment(
  octokit: ReturnType<typeof github.getOctokit>,
  issue: NonNullable<typeof github.context.payload.issue>,
  owner: string,
  repo: string,
  closingKeywords: string[],
  requireIssueReference: boolean,
  bypassLabel: string,
): Promise<void> {
  if (issue.pull_request) {
    return;
  }

  const issueNumber = issue.number;
  const query = `repo:${owner}/${repo} type:pr "#${issueNumber}"`;
  const results = await octokit.paginate(
    octokit.rest.search.issuesAndPullRequests,
    {
      q: query,
      per_page: labelsPageSize,
    },
  );

  for (const result of results) {
    if (!result.pull_request) {
      continue;
    }

    const prNumber = result.number;
    const pullResponse = await octokit.rest.pulls
      .get({
        owner,
        repo,
        pull_number: prNumber,
      })
      .then((response) => response.data)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "Unknown error";
        core.warning(`Failed to fetch PR #${prNumber}: ${message}.`);
        return null;
      });

    if (!pullResponse) {
      continue;
    }

    if (pullResponse.state !== "open") {
      continue;
    }

    const labels = Array.isArray(pullResponse.labels)
      ? (pullResponse.labels as Label[])
      : [];
    const currentReason = getEnforcementReason(labels);

    if (hasBypassLabel(labels, bypassLabel)) {
      continue;
    }

    const body = pullResponse.body ?? "";
    const issueNumbers = extractIssueNumbers(body, closingKeywords);

    if (!issueNumbers.includes(issueNumber)) {
      continue;
    }

    const authorLogin = pullResponse.user?.login;

    if (!authorLogin) {
      continue;
    }

    const evaluation = await evaluatePullRequest(
      octokit,
      owner,
      repo,
      authorLogin,
      body,
      closingKeywords,
      requireIssueReference,
    );

    if (evaluation.passed) {
      if (currentReason) {
        await updateEnforcementLabels(
          octokit,
          owner,
          repo,
          prNumber,
          labels,
          null,
        );
      }

      continue;
    }

    const nextReason = evaluation.reason;

    if (!nextReason) {
      continue;
    }

    await updateEnforcementLabels(
      octokit,
      owner,
      repo,
      prNumber,
      labels,
      nextReason,
    );

    if (currentReason !== nextReason) {
      const message =
        nextReason === "missing-issue"
          ? getMissingIssueMessage()
          : getNotAssignedMessage(evaluation.issueNumbers);

      await addComment(octokit, owner, repo, prNumber, message);
    }

    await closePullRequest(octokit, owner, repo, prNumber);
  }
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
  const autoCreateEnforcementLabels = parseBoolean(
    core.getInput("auto_create_enforcement_labels"),
    true,
  );
  const context = github.context;
  const owner = context.repo.owner;
  const repo = context.repo.repo;
  const octokit = github.getOctokit(token);

  if (context.payload.pull_request) {
    await ensureBypassLabel(
      octokit,
      owner,
      repo,
      bypassLabel,
      autoCreateBypassLabel,
    );
    await ensureEnforcementLabels(
      octokit,
      owner,
      repo,
      autoCreateEnforcementLabels,
    );
    await runPullRequest(
      octokit,
      context.payload.pull_request,
      owner,
      repo,
      closingKeywords,
      requireIssueReference,
      bypassLabel,
    );
    return;
  }

  if (context.payload.issue) {
    const action = context.payload.action;

    if (action !== "assigned" && action !== "unassigned") {
      core.info(`Ignoring issues event action: ${action ?? "unknown"}.`);
      return;
    }

    if (action === "unassigned") {
      await ensureBypassLabel(
        octokit,
        owner,
        repo,
        bypassLabel,
        autoCreateBypassLabel,
      );
      await ensureEnforcementLabels(
        octokit,
        owner,
        repo,
        autoCreateEnforcementLabels,
      );
      await runIssueUnassignment(
        octokit,
        context.payload.issue,
        owner,
        repo,
        closingKeywords,
        requireIssueReference,
        bypassLabel,
      );
      return;
    }

    await runIssueAssignment(
      octokit,
      context.payload.issue,
      owner,
      repo,
      closingKeywords,
    );
    return;
  }

  core.setFailed("This action supports pull_request_target and issues events.");
}

run().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown error";
  core.setFailed(message);
});
