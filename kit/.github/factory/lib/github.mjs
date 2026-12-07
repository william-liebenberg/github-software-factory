// A small GitHub REST client on top of fetch, with only what the factory needs.

export class GitHubError extends Error {
  constructor(method, path, status, body) {
    super(`${method} ${path} -> ${status}: ${String(body).slice(0, 300)}`);
    this.name = "GitHubError";
    this.status = status;
  }
}

const normalizeIssue = (issue) => ({
  number: issue.number,
  title: issue.title ?? "",
  body: issue.body ?? "",
  user: issue.user?.login ?? "",
  state: issue.state,
  labels: (issue.labels ?? []).map((label) => (typeof label === "string" ? label : label.name)),
  pull_request: Boolean(issue.pull_request),
  updated_at: issue.updated_at,
});

const normalizePull = (pr) => ({
  number: pr.number,
  node_id: pr.node_id,
  state: pr.state,
  merged: Boolean(pr.merged_at),
  draft: Boolean(pr.draft),
  head_sha: pr.head?.sha,
  head_ref: pr.head?.ref,
  title: pr.title,
});

export function createGitHub({ token, repo, apiUrl = "https://api.github.com", fetchImpl = globalThis.fetch }) {
  if (!token) throw new Error("GITHUB_TOKEN (or GH_TOKEN) is not set");
  if (!/^[^/]+\/[^/]+$/.test(repo ?? "")) throw new Error("GITHUB_REPOSITORY must be owner/name");
  const owner = repo.split("/")[0];

  async function call(method, path, body, { ok404 = false } = {}) {
    const response = await fetchImpl(path.startsWith("http") ? path : `${apiUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (ok404 && response.status === 404) return { data: null, response };
    if (!response.ok) throw new GitHubError(method, path, response.status, await response.text());
    const text = await response.text();
    return { data: text ? JSON.parse(text) : null, response };
  }

  async function all(path) {
    const results = [];
    let next = `${path}${path.includes("?") ? "&" : "?"}per_page=100`;
    while (next) {
      const { data, response } = await call("GET", next);
      results.push(...data);
      const link = response.headers.get("link") ?? "";
      next = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1] ?? null;
    }
    return results;
  }

  const r = `/repos/${repo}`;
  return {
    repo,

    async listOpenIssues(label) {
      return (await all(`${r}/issues?state=open&labels=${encodeURIComponent(label)}`)).map(normalizeIssue);
    },

    async getIssue(number) {
      const { data } = await call("GET", `${r}/issues/${number}`, null, { ok404: true });
      return data && normalizeIssue(data);
    },

    async listComments(number) {
      return (await all(`${r}/issues/${number}/comments`)).map((comment) => ({
        id: comment.id,
        number,
        user: comment.user?.login ?? "",
        is_bot: comment.user?.type === "Bot",
        body: comment.body ?? "",
        created_at: comment.created_at,
      }));
    },

    async permission(user) {
      const { data } = await call("GET", `${r}/collaborators/${encodeURIComponent(user)}/permission`, null, { ok404: true });
      return data?.permission ?? "none";
    },

    async getPullRequest(number) {
      const { data } = await call("GET", `${r}/pulls/${number}`, null, { ok404: true });
      return data && normalizePull(data);
    },

    async findPullRequest(branch) {
      const pulls = await all(`${r}/pulls?state=all&head=${encodeURIComponent(`${owner}:${branch}`)}`);
      pulls.sort((a, b) => b.number - a.number);
      return pulls[0] ? normalizePull(pulls[0]) : null;
    },

    async createComment(number, body) {
      return (await call("POST", `${r}/issues/${number}/comments`, { body })).data.id;
    },

    async updateComment(id, body) {
      const { data } = await call("PATCH", `${r}/issues/comments/${id}`, { body }, { ok404: true });
      return Boolean(data);
    },

    async addLabels(number, labels) {
      if (labels.length) await call("POST", `${r}/issues/${number}/labels`, { labels });
    },

    async removeLabel(number, label) {
      await call("DELETE", `${r}/issues/${number}/labels/${encodeURIComponent(label)}`, null, { ok404: true });
    },

    async closeIssue(number) {
      await call("PATCH", `${r}/issues/${number}`, { state: "closed", state_reason: "completed" });
    },

    async closePullRequest(number) {
      await call("PATCH", `${r}/pulls/${number}`, { state: "closed" });
    },

    async markReady(number) {
      const pr = await this.getPullRequest(number);
      if (!pr?.draft) return;
      // GitHub Enterprise Server serves GraphQL at /api/graphql next to /api/v3.
      const { data } = await call("POST", `${apiUrl.replace(/\/v3\/?$/, "")}/graphql`, {
        query: "mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { clientMutationId } }",
        variables: { id: pr.node_id },
      });
      if (data?.errors?.length) throw new Error(`markPullRequestReadyForReview: ${data.errors[0].message}`);
    },

    // Starts a workflow run. Returns its id when the API gives it back, else null.
    async dispatch(workflow, ref, inputs) {
      const { data } = await call("POST", `${r}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`, {
        ref, inputs, return_run_details: true,
      });
      return data?.workflow_run_id ?? null;
    },

    async getRun(id) {
      const { data } = await call("GET", `${r}/actions/runs/${id}`, null, { ok404: true });
      return data && { status: data.status, conclusion: data.conclusion, updated_at: data.updated_at, html_url: data.html_url };
    },

    async labelNames() {
      return (await all(`${r}/labels`)).map((label) => label.name);
    },

    async branchExists(branch) {
      const { data } = await call("GET", `${r}/branches/${encodeURIComponent(branch)}`, null, { ok404: true });
      return Boolean(data);
    },

    async getRepository() {
      const { data } = await call("GET", r);
      return {
        default_branch: data.default_branch,
        merge_methods: { merge: data.allow_merge_commit, squash: data.allow_squash_merge, rebase: data.allow_rebase_merge },
      };
    },
  };
}
