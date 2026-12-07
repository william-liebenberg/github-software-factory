---
name: "Factory review: security"
description: "Software factory: security review of a factory pull request."
on:
  workflow_dispatch:
    inputs:
      issue: { description: Issue number of the job, required: true, type: string }
      round: { description: Round of the job, required: true, type: string }
      ref: { description: Branch to check out, required: true, type: string }
imports:
  - uses: shared/factory-stage.md
    with:
      kind: review
      lens: security
engine:
  id: copilot
  agent: factory-reviewer-security
  # One run per job at a time; jobs run in parallel.
  concurrency:
    group: "gh-aw-copilot-${{ github.workflow }}-${{ inputs.issue }}"
permissions:
  contents: read
model: large
max-ai-credits: 1200
timeout-minutes: 25
skills:
  - .github/skills/factory-job-files
# INSTALL: add the package ecosystems the project's checks need (node, python, go, ...).
network:
  allowed: [defaults, node]
tools:
  github: false
  bash: ["*"]
---

# Security review of issue #${{ inputs.issue }}, round ${{ inputs.round }}

The workspace is the pull request's branch. Review this round of it.

1. Read `.factory-job/spec.md` (what the change must do), `issue.md`, `intake.md` and any
   `feedback-*.md`, then `round-${{ inputs.round }}/build.md` (what the builder says it changed)
   and `round-${{ inputs.round }}/checks.md` (the gate passed).
2. Read the whole change: `git diff origin/<base>...HEAD`, where `<base>` is `base_branch` in
   `.github/factory/config.json`. Read the code around it as much as you need.
3. In round 2 and later, read your own review of the round before
   (`round-<N-1>/review-<lens>.md` in `.factory-job/`): check that each finding was fixed.
   Do not raise again what was fixed, and do not ask for new things that the earlier round
   did not need, unless they are real problems.
4. Call `factory_report` with your review: **PASS** or **CHANGES**.
