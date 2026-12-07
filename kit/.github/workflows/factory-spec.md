---
name: Factory spec
description: "Software factory: spec. Turns an accepted issue into a short, testable specification."
on:
  workflow_dispatch:
    inputs:
      issue: { description: Issue number of the job, required: true, type: string }
      round: { description: Round of the job, required: true, type: string }
      ref: { description: Branch to check out, required: true, type: string }
imports:
  - uses: shared/factory-stage.md
    with:
      kind: spec
engine:
  id: copilot
  agent: factory-spec-writer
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

# Specification of issue #${{ inputs.issue }}

Write the specification of this job.

1. Read `.factory-job/issue.md`, `intake.md` (what the intake accepted, and its scope) and any
   `feedback-*.md` (a maintainer's feedback wins over the issue text).
2. Read the code the change touches, `AGENTS.md` and the README, and find how the project
   tests similar code.
3. Write the spec as your instructions describe: what to build, testable acceptance
   criteria, out of scope, the approach and the tests.
4. Call `factory_report` with the spec report: **READY** and the spec, or **ESCALATE** and
   the decision a person must make.
