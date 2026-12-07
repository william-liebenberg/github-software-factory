# Installing the software factory

These are instructions for the coding agent that installs the factory into a repository:
Copilot coding agent, Copilot CLI or VS Code agent mode. People start here from the install
prompt in [README.md](README.md).

The **kit** is this repository; its `kit/` folder holds the files to install, at the paths
they take in the target. The **target** is the repository you install into. Do every step in
the target, in order. When a step fails and this file does not say what to do, stop: do not
open a pull request with uncompiled or half-tailored workflows. Report what failed and what
the person can do instead; Copilot CLI or VS Code agent mode can run every step locally.

## 1. Check the preconditions

Stop and report if one of these is not true:

- The target is a GitHub repository with Actions enabled, and you can push a branch to it
  that changes `.github/workflows/`. Copilot coding agent cannot always push workflow files;
  if your push is refused, say so and point the person to Copilot CLI or VS Code agent mode.
- The factory is not installed yet: `.github/factory/` does not exist. Upgrading an installed
  factory is not supported by these instructions.
- None of the files of `kit/` exists in the target. Name the ones that do and stop.
- `git` and Node.js 20 or newer are available. `gh` helps but is not required: the firewall
  of Copilot coding agent blocks the GitHub API (`api.github.com`), so `gh` commands fail
  there, and each step below says what to do without them.

## 2. Copy the kit

Get the kit (clone it outside the target, for example in a temporary folder) and copy the
contents of its `kit/` folder into the target root, keeping the paths: `kit/.github/factory/`
becomes `.github/factory/`, and so on. Copy every file; change none yet. Note the kit's
commit (`git rev-parse HEAD` in the kit clone) for the pull request.

## 3. Tailor it to the project

Learn how the project is built and tested first: its README, `AGENTS.md` or
`CONTRIBUTING.md`, its CI workflows, and its package files (`package.json`, `pyproject.toml`,
`go.mod`, `*.csproj`, `Makefile`, ...). Each place to tailor is marked `INSTALL:` in the
copied files; after this step no `INSTALL:` marker is left.

1. **`.github/workflows/factory-checks.yml`**: the checks every factory pull request must
   pass. Replace the template lines, from `FACTORY_CHECKS_NOT_TAILORED` to
   `check not_tailored`, with the project's install, lint, typecheck, test and build
   commands, each run through `check` (`check npm ci`, `check npm test`, ...). Use what the
   project's CI runs; leave out what needs secrets or deployments. Add setup steps (such as
   `actions/setup-node` with the project's version, pinned to a commit SHA as the other
   actions are) before "Run the checks". Remove the `INSTALL:` comment of the file. These
   checks must pass on the default branch: Factory setup runs them there.
2. **`.github/factory/config.json`**: set `base_branch` to the default branch, which
   `git ls-remote --symref origin HEAD` names (`ref: refs/heads/main`). Set `merge_method`
   to a method the repository allows, which `gh api repos/{owner}/{repo} --jq
   '{squash: .allow_squash_merge, merge: .allow_merge_commit, rebase: .allow_rebase_merge}'`
   shows; when `gh` cannot reach the API, keep `squash` and say so in the pull request:
   Factory setup checks it. Keep the other settings unless the person asked otherwise; they
   are described in [README.md](README.md#settings).
3. **Network access of the agents.** In `factory-build.md`, `factory-review-code.md`,
   `factory-review-code-quick.md`, `factory-review-security.md` and `factory-review-ui.md`,
   set `network.allowed` to `defaults`, the project's package ecosystems, and `playwright`
   where it is already listed. Ecosystems are gh-aw identifiers such as `node`, `python`,
   `go`, `dotnet`, `java`, `ruby` and `rust`; `npm` or `pypi` are not valid and fail the
   compile. Remove the `INSTALL:` comment above each.
4. **Tools of the agents.** The agents run on `ubuntu-latest` and use the tools installed
   there. If the project needs another version of a runtime, add the same setup step as in
   `factory-checks.yml` under a `steps:` key in the frontmatter of the five workflows of
   item 3 (they run after the factory's own step).
5. **`.github/agents/factory-intake.agent.md`**: replace the `INSTALL:` text after
   `**This project:**` with one sentence on what the project is and for whom. The intake
   uses it to reject requests that do not fit.
6. **`.github/agents/factory-reviewer-ui.agent.md`**: replace the `INSTALL:` text after
   `**Run the application:**` with the commands that start the app locally and its address.
   If the project has no user interface, instead remove the `"surface:ui"` entry from
   `reviewers` in `config.json`, and delete `factory-review-ui.md`, `factory-review-ux.md`,
   `factory-reviewer-ui.agent.md` and `factory-reviewer-ux.agent.md`.
7. **Reviewer checklists** (optional): when the project documents rules of its own (style,
   architecture, security), add the few that matter most to the checklist of
   `factory-reviewer-code.agent.md` and `factory-reviewer-security.agent.md`, in a line each.
8. **`AGENTS.md`**: add this section (create the file if there is none), with the label of
   `config.json` if it was changed:

   ```markdown
   ## Software factory

   Issues labeled `factory` are built by the software factory, a GitHub Actions pipeline of
   Copilot agents (intake, spec, build, review, approve) and deterministic workflows (router,
   gate, merge). Its settings are in `.github/factory/config.json`, its state and reports on
   the `factory-state` branch. The `factory-operator` skill explains how to read a job and
   steer it with `/factory` commands. Factory pull requests must not change `.github/`.
   ```

## 4. Compile the agentic workflows

The agentic workflows (`factory-*.md`) run from the `.lock.yml` files that gh-aw compiles from
them. The kit is tested with gh-aw **v1.2.2**.

```bash
gh extension install github/gh-aw --pin v1.2.2
gh aw version
gh aw init
```

If `gh extension install` fails (for example when `gh` is not logged in or cannot reach the
GitHub API), install the same version with the gh-aw install script, which puts the binary
where `gh aw` finds it:

```bash
curl -fsSL https://raw.githubusercontent.com/github/gh-aw/v1.2.2/install-gh-aw.sh | bash -s v1.2.2
```

`gh aw init` marks the lock files as generated in `.gitattributes` and adds gh-aw's own
Copilot skill; keep what it creates.

**Copilot billing.** The agents' Copilot requests are paid in one of two ways; use the one the
person named in the install prompt, and the token when they named none:

- **A personal token** (any repository): the workflows read the `COPILOT_GITHUB_TOKEN`
  secret, which the person adds after the install. Change nothing.
- **The organization's Copilot billing** (organization repositories whose Copilot plan has
  centralized billing): add `copilot-requests: write` to the `permissions:` of each
  `factory-*.md` workflow (next to `contents: read`). It must be in each workflow; the
  shared import cannot grant it. No secret is needed then.

Then compile, twice:

```bash
gh aw compile --strict
gh aw compile --strict
git status --short .github/workflows
```

The compile pins gh-aw's own actions to the commit SHAs in `.github/aw/actions-lock.json`,
which the kit ships for v1.2.2, so it needs no GitHub API; keep the file. The compile must end
with no error. Each agentic workflow gives one expected warning that
`checkout.ref "${{ inputs.ref }}"` is an untrusted expression: the stages check out the job's
branch on purpose, and the factory's host step only reads data from it. After the second
compile, `git status` shows the same files as after the first: the lock files are up to date.
Never edit a `.lock.yml` by hand; change its `.md` and compile again. If the target already
has agentic workflows of its own, compile only the factory's, by name (`gh aw compile
--strict factory-intake factory-spec ...`), and leave the others' lock files as they are.

## 5. Verify

```bash
node .github/factory/bin/factory.mjs doctor
```

It must report no `FAIL`. Then run the commands you put in `factory-checks.yml` locally when
you can; they must pass on the default branch.

## 6. Open the pull request

Commit everything on a new branch named `install-software-factory` and open a pull request to
the default branch, titled "Install the software factory". Its body says:

- the kit and its commit, and that gh-aw v1.2.2 compiled the workflows;
- how you tailored it: the checks, `base_branch` and `merge_method`, the ecosystems, the
  billing choice, and whether the UI reviewers were kept;
- what a person must do, as a checklist, in this order:
  1. **Copilot billing**: with the token, create a fine-grained personal access token on
     their own account with the account permission **Copilot Requests: Read**, and add it as
     the repository secret `COPILOT_GITHUB_TOKEN` (`gh aw secrets set COPILOT_GITHUB_TOKEN`).
     With organization billing, nothing.
  2. **Settings > Actions > General**: turn on "Allow GitHub Actions to create and approve
     pull requests"; the builder opens pull requests.
  3. **Merge this pull request.**
  4. **Actions > Factory setup > Run workflow** on the default branch. It creates the labels
     and the `factory-state` branch, checks the secret and the settings, and runs the
     project's checks. It must be green.
  5. **Label a small, clear issue `factory`** and follow it on its status comment.

End your work by telling the person the same checklist.
