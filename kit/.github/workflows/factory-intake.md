---
name: Factory intake
description: "Software factory: intake. Decides whether the factory takes an issue, with which risk, surfaces and scope."
on:
  workflow_dispatch:
    inputs:
      issue: { description: Issue number of the job, required: true, type: string }
      round: { description: Round of the job, required: true, type: string }
      ref: { description: Branch to check out, required: true, type: string }
imports:
  - uses: shared/factory-stage.md
    with:
      kind: intake
engine:
  id: copilot
  agent: factory-intake
  # One run per job at a time; jobs run in parallel.
  concurrency:
    group: "gh-aw-copilot-${{ github.workflow }}-${{ inputs.issue }}"
permissions:
  contents: read
# The intake's risk decides how a job is reviewed and whether it merges by itself.
model: large
max-ai-credits: 500
timeout-minutes: 20
skills:
  - .github/skills/factory-job-files
network: defaults
tools:
  # The intake reads untrusted text: read-only commands only, and no GitHub access.
  github: false
  bash: [cat, ls, find, grep, head, tail, wc]
---

# Intake of issue #${{ inputs.issue }}

Decide whether the software factory takes this request.

1. Read `.factory-job/issue.md`: the request and the comments of its author and maintainers.
   Read `.factory-job/feedback-*.md` too when there are any: a maintainer's answers win
   over the issue text.
2. Look at the repository enough to judge the request: what the project is, where the change
   would go, and how large it is. Read `AGENTS.md` and the README when they exist.
3. Decide **ACCEPT**, **NEEDS-INFO** or **REJECT**, and for ACCEPT the risk, the surfaces and
   the slug, as your instructions describe.
4. Call `factory_report` with the intake report (format in the `factory-job-files` skill).
   For ACCEPT, the summary is what the factory will build, in a few lines a maintainer can
   check: what is in, and what is left out when you narrowed the request.
