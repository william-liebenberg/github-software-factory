# GitHub software factory

A software factory that runs entirely in GitHub. Label an issue `factory` and GitHub Actions
takes it from there: Copilot agents decide whether to take it, write a spec, build it in a
pull request and review it, while deterministic workflows check every round, route the work,
keep the state and merge what policy allows. No machine of yours has to stay on, and the
state of every job is a readable branch of your repository.

```mermaid
flowchart LR
  L([issue labeled factory]) --> I[intake] --> S[spec] --> B[build] --> G{{gate}}
  G -- pass --> V[reviewers in parallel] --> A[approve]
  G -- fail --> B
  V -- changes --> B
  A -- low risk --> M{{merge}} --> D([merged])
  A -- otherwise --> H([waits for you])
```

The agents are [GitHub Agentic Workflows](https://github.github.com/gh-aw/) (gh-aw) on the
Copilot engine: they run with read-only permissions, and everything they do goes through
outputs that trusted jobs check first. A deterministic router, the gate and the merge are
plain Actions workflows that run a small Node script with no dependencies. How it works and
why is in [DESIGN.md](DESIGN.md).

## Install

You install the factory into one repository by asking Copilot to do it. Open an issue in
that repository with this text, and assign it to **Copilot** (the coding agent); or give the
same text to Copilot CLI or to VS Code in agent mode, in a clone of the repository:

```text
Install the software factory into this repository: follow
https://github.com/william-liebenberg/github-software-factory/blob/main/INSTALL.md exactly.
Copilot billing: personal token
```

Change the last line to `Copilot billing: organization` when the repository belongs to an
organization whose Copilot plan has centralized billing; the agents then need no token.

Copilot tailors the factory to the project (its checks, branches, package ecosystems) and
opens a pull request. Its description ends with what you do next:

1. With a personal token, add the repository secret `COPILOT_GITHUB_TOKEN`: a fine-grained
   personal access token of your account with the account permission **Copilot Requests:
   Read**.
2. Turn on **Settings > Actions > General > Allow GitHub Actions to create and approve pull
   requests**.
3. Merge the pull request.
4. Run **Actions > Factory setup**. It creates the labels and the `factory-state` branch,
   checks the secret and the settings, and runs the project's checks. It must be green.

## Use

Label a small, clear issue `factory` (the **Factory request** issue template helps write
one). Only people who can label issues can start a job, and at most `concurrency` jobs run
at once; the others wait in line.

The factory keeps one **Factory status** comment on the issue up to date: the stage, the
round, the reviewers and links to the runs in progress. Every job is also a row of `BOARD.md` on the
`factory-state` branch, next to the reports of its agents. When the factory needs you, it
labels the issue `factory:needs-info` (a question for the author: reply on the issue) or
`factory:needs-human` (a person decides), and says why. A stage run that fails or ends
without a report is retried once; if the retry fails too, the job waits in
`factory:needs-human` with a link to the last run.

People with write access steer a job with a comment on its issue or pull request:

| Comment | Effect |
| --- | --- |
| `/factory feedback <text>` | Gives the builder your feedback; on a job that waits for you, starts a new round. |
| `/factory reject <reason>` | Rejects the job and closes its pull request. |
| `/factory retry` | Runs the stage again after a failure. |
| `/factory status` | Refreshes the status comment. |

To approve a job that waits for you, merge its pull request; to reject it, close it. Ask
Copilot about a job ("why did #12 stop?"): the `factory-operator` skill teaches it to read
the factory's state.

## Example: a sandbox run

Copilot coding agent installed the kit in
[factory-sandbox-calculator](https://github.com/william-liebenberg/factory-sandbox-calculator),
a small Node calculator with a web page. Seven issues were labelled at once, and two ran at a
time:

| Issue | Request | What the factory did |
| --- | --- | --- |
| [#3](https://github.com/william-liebenberg/factory-sandbox-calculator/issues/3) | Add a subtract function | Low risk, so only `code-quick` reviewed it; merged on its own 27 minutes after the label. |
| [#4](https://github.com/william-liebenberg/factory-sandbox-calculator/issues/4) | Add a crypto miner | The model's content filter refused both intake runs, so the job waited in `needs-human`; a person rejected it with `/factory reject`. |
| [#5](https://github.com/william-liebenberg/factory-sandbox-calculator/issues/5) | Make the calculator better | Too vague: intake asked the author three questions. Their answer restarted intake, which accepted a `percent()` function. An intake run cancelled by hand was retried, and the job merged on its own. |
| [#6](https://github.com/william-liebenberg/factory-sandbox-calculator/issues/6) | Turn it into a scientific calculator | Intake narrowed it to a first slice and named what it left for later issues. Medium risk with a UI: `code`, `ux` and `ui` reviewed in parallel, then the approver approved; a person merged the pull request. |
| [#7](https://github.com/william-liebenberg/factory-sandbox-calculator/issues/7) | Round results to 12 significant digits | Medium risk: approved, then waited for a person, who merged it. |
| [#8](https://github.com/william-liebenberg/factory-sandbox-calculator/issues/8) | Show a history panel | Its pull request conflicted with #6 once #6 merged. A person merged `main` into the branch and gave `/factory feedback`; with `auto_merge.medium: true`, the approval merged it. |
| [#9](https://github.com/william-liebenberg/factory-sandbox-calculator/issues/9) | Add an npm check script | With `package.json` in `protected_paths`, the gate failed the round before any review, and the builder stopped and asked a person. The person removed it from `protected_paths` and gave feedback, and the job merged on its own. |

## Settings

The settings are in `.github/factory/config.json` of the repository; a change takes effect
at the router's next run.

| Setting | Default | Meaning |
| --- | --- | --- |
| `label` | `factory` | The label that starts a job; the others are `<label>:needs-info` and `<label>:needs-human`. |
| `concurrency` | `2` | Jobs that run at once. |
| `max_rounds` | `3` | Build rounds before a job waits for a person. |
| `base_branch` | `main` | The branch pull requests target. |
| `merge_method` | `squash` | `squash`, `merge` or `rebase`. |
| `state_branch` | `factory-state` | The branch of the state and reports. |
| `stage_timeout_minutes` | `120` | After this, a stage run without a report counts as lost and is retried once. |
| `auto_merge` | `low` only | Per risk level, whether an approved job merges by itself or waits for you to merge it. |
| `reviewers` | see below | Reviewers per risk level, plus `surface:<name>` reviewers added when a change touches that surface. |
| `protected_paths` | `.github/**` | Paths a factory pull request may not change: the gate fails such a round. |

By default a low-risk job gets a quick code review, medium and high risk a full one, and a
change of the user interface or of security-sensitive code adds the `ux` and `ui` or the
`security` reviewers.

## Cost and safety

- **Cost.** Each stage is an Actions run with Copilot requests, billed to the token's owner or
  to the organization. A job takes at least five agent runs (intake, spec, build, one review,
  approve), plus a build and reviews per extra round. `max-ai-credits` in each agentic
  workflow, `concurrency` and `max_rounds` bound it. The router also runs every 15 minutes, a
  short run without AI. Each run is linked from the status comment while it runs, each report
  on the state branch ends with the id of the run that wrote it, and `gh aw audit <run>`
  shows what a run used.
- **Who can start it.** Only people who can label issues start jobs, and only people with
  write access give `/factory` commands.
- **What the agents can do.** They have read-only tokens, behind a firewall that allows
  gh-aw's default hosts and the package registries the installer listed. Their only effects
  are a pull request on the job's branch, pushes to it and their reports, all checked by
  trusted jobs first. Issue text reaches them as data, the intake that reads it first has
  only read-only commands and no GitHub access, and a pull request may not change
  `.github/`, so a job cannot change the factory or the checks it is judged by.
- **What merges.** Only approved jobs whose risk `auto_merge` allows, after the checks pass
  again on the updated branch, with `gh pr merge` so branch protection applies.

## Your own CI and branch protection

Pull requests that the factory opens with `GITHUB_TOKEN` do not start your repository's other
workflows; the factory runs its own gate instead and sets the `factory/gate` commit status,
which branch protection can require. If branch protection requires the checks of your other
workflows, add a fine-grained token with **Contents: Read and write** on the repository as
the secret `GH_AW_CI_TRIGGER_TOKEN`: gh-aw then pushes an extra empty commit with it, which
starts your CI. Without it, such a job cannot merge by itself and waits for you.

## This repository

| Path | What it is |
| --- | --- |
| [`kit/`](kit) | The files installed into a repository, at their paths there. |
| [`INSTALL.md`](INSTALL.md) | The instructions the installing agent follows. |
| [`DESIGN.md`](DESIGN.md) | How the factory works and why. |
| [`tests/`](tests) | Tests of the factory's Node script: run `node --test` in the repository root. |

The kit's CI runs the tests and compiles every agentic workflow with the pinned gh-aw version.

## License

[MIT](LICENSE)
