---
name: Factory build
description: "Software factory: build. Implements the spec on the job's branch and opens or updates its draft pull request."
on:
  workflow_dispatch:
    inputs:
      issue: { description: Issue number of the job, required: true, type: string }
      round: { description: Round of the job, required: true, type: string }
      ref: { description: Branch to check out, required: true, type: string }
imports:
  - uses: shared/factory-stage.md
    with:
      kind: build
engine:
  id: copilot
  agent: factory-builder
  # One run per job at a time; jobs run in parallel.
  concurrency:
    group: "gh-aw-copilot-${{ github.workflow }}-${{ inputs.issue }}"
permissions:
  contents: read
model: large
max-ai-credits: 3000
timeout-minutes: 45
skills:
  - .github/skills/factory-job-files
# INSTALL: add the package ecosystems the project needs to run (node, python, go, ...).
network:
  allowed: [defaults, node, playwright]
tools:
  github: false
  edit:
  bash: ["*"]
  # For acceptance criteria that can only be checked in a browser.
  playwright:
safe-outputs:
  create-pull-request:
    title-prefix: "[factory] "
    draft: true
    # The router finds the pull request by the job's branch name.
    preserve-branch-name: true
    recreate-ref: true
    allowed-branches: ["factory/*"]
    fallback-as-issue: false
    auto-close-issue: false
    protected-files:
      policy: request-review
      exclude: [AGENTS.md]
  push-to-pull-request-branch:
    target: "*"
    required-title-prefix: "[factory] "
    fallback-as-pull-request: false
    protected-files:
      policy: request-review
      exclude: [AGENTS.md]
---

# Build round ${{ inputs.round }} of issue #${{ inputs.issue }}

Implement the spec of this job, or fix what sent it back.

1. Read `.factory-job/job.json`: `branch` is the job's branch and `pr` its pull request
   (`null` until round 1 opens it). Read `spec.md`, `issue.md` and every `feedback-*.md`:
   a maintainer's feedback wins over the spec.
2. In round 2 and later, read what sent the job back, in the folder of the round before
   (`round-<N-1>/` for this round N): `checks.md` and `checks.log` when the gate failed,
   `review-*.md` when reviewers asked for changes. Fix every finding.
3. Work on the job's branch. When `pr` is `null`, create it from the current checkout with
   `git switch -c <branch>`. Otherwise the checkout already is that branch: commit on it.
4. Build the change as your instructions describe, run the project's checks, and commit.
5. Deliver the commits, once:
   - no pull request yet: call `create_pull_request` with `branch` set to the job's branch,
     a short title of the change (the factory adds `[factory] `), and a body that starts
     with `Closes #${{ inputs.issue }}.` and says what changed and how you tested it;
   - a pull request exists: call `push_to_pull_request_branch` with `pull_request_number`
     set to `pr`.
6. Call `factory_report` with the build report: **BUILT**, or **BLOCKED** with the reason
   (then deliver no commits).
