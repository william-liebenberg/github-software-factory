---
name: Factory approve
description: "Software factory: final decision on a factory pull request after the gate and every reviewer passed."
on:
  workflow_dispatch:
    inputs:
      issue: { description: Issue number of the job, required: true, type: string }
      round: { description: Round of the job, required: true, type: string }
      ref: { description: Branch to check out, required: true, type: string }
imports:
  - uses: shared/factory-stage.md
    with:
      kind: decision
engine:
  id: copilot
  agent: factory-approver
  # One run per job at a time; jobs run in parallel.
  concurrency:
    group: "gh-aw-copilot-${{ github.workflow }}-${{ inputs.issue }}"
permissions:
  contents: read
model: large
max-ai-credits: 800
timeout-minutes: 20
skills:
  - .github/skills/factory-job-files
network: defaults
tools:
  github: false
  bash: [cat, ls, find, grep, head, tail, wc, "git diff *", "git log *", "git show *", "git status"]
---

# Decision on issue #${{ inputs.issue }}

The workspace is the pull request's branch; the gate and every reviewer of the last round
passed it. Decide whether it is ready.

1. Read `.factory-job/job.json` (`risk`, `round`, `reviewers`), `issue.md`, `intake.md`,
   `spec.md`, any `feedback-*.md`, and the folder of the last round: `build.md`,
   `checks.md` and every `review-*.md`, notes included.
2. Read the whole change: `git diff origin/<base>...HEAD`, where `<base>` is `base_branch` in
   `.github/factory/config.json`.
3. Decide as your instructions describe, then call `factory_report` with the decision:
   **APPROVE** or **ESCALATE**. A maintainer reads its summary on the pull request.
