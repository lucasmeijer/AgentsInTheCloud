import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { clearGitHostingCredential, gitHostingProvider, saveGitHostingCredential } from "@agents-in-the-cloud/git-hosting";
import { listWorkspaceTemplates } from "@agents-in-the-cloud/workspace-templates";
import { createTestApp, postForm, temporaryAgentsInTheCloudDataDir } from "./support/test-web-app.ts";

const originalFetch = globalThis.fetch;
const dataDir = temporaryAgentsInTheCloudDataDir();
let previousGhToken: string | undefined;

beforeEach(async () => {
  previousGhToken = process.env.GH_TOKEN;
  delete process.env.GH_TOKEN;
  await dataDir.setUp();
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  if (previousGhToken === undefined) delete process.env.GH_TOKEN;
  else process.env.GH_TOKEN = previousGhToken;
  await dataDir.tearDown();
});

describe("Create new repository from New Workspace", () => {
  test("hides create-repo links when no git hosting provider is connected, and shows connected providers", async () => {
    const { app } = createTestApp();
    const disconnectedHome = await (await app.fetch(new Request("http://localhost/"))).text();
    expect(disconnectedHome).not.toContain("/workspace-templates/new-repo/");

    saveGitHostingCredential(gitHostingProvider("github"), { token: crypto.randomUUID() });
    saveGitHostingCredential(gitHostingProvider("gitlab"), { token: crypto.randomUUID() });
    saveGitHostingCredential(gitHostingProvider("bitbucket"), { token: crypto.randomUUID(), account: "me@example.com" });

    const connectedHome = await (await app.fetch(new Request("http://localhost/"))).text();
    expect(connectedHome).toContain("Create new GitHub repo…");
    expect(connectedHome).toContain("Create new GitLab repo…");
    expect(connectedHome).toContain("Create new Bitbucket repo…");

    const launchComposer = await (await app.fetch(new Request("http://localhost/launch-composer?autoSelect=true"))).text();
    expect(launchComposer).toContain("Create new GitHub repo…");
    expect(launchComposer).toContain("Create new GitLab repo…");
    expect(launchComposer).toContain("Create new Bitbucket repo…");

    clearGitHostingCredential(gitHostingProvider("gitlab"));
    const afterDisconnect = await (await app.fetch(new Request("http://localhost/"))).text();
    expect(afterDisconnect).toContain("Create new GitHub repo…");
    expect(afterDisconnect).not.toContain("Create new GitLab repo…");
    expect(afterDisconnect).toContain("Create new Bitbucket repo…");
  });

  test("renders the dialog defaulting to Private, creates the repo + template, and opens Launch Composer", async () => {
    const token = crypto.randomUUID();
    saveGitHostingCredential(gitHostingProvider("github"), { token });

    let createdPayload: unknown;
    globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === "/user") return Response.json({ login: "octocat" });
      if (url.pathname === "/user/orgs") return Response.json([{ login: "acme" }]);
      if (url.pathname === "/orgs/acme/repos" && init?.method === "POST") {
        createdPayload = JSON.parse(String(init.body));
        return Response.json({
          full_name: "acme/brand-new",
          clone_url: "https://github.com/acme/brand-new.git",
          private: true,
        }, { status: 201 });
      }
      throw new Error(`unexpected fetch ${url.href}`);
    }, { preconnect: originalFetch.preconnect });

    const { app } = createTestApp();
    const modalResponse = await app.fetch(new Request("http://localhost/workspace-templates/new-repo/github?autoSelect=true", {
      headers: { accept: "text/vnd.turbo-stream.html" },
    }));
    expect(modalResponse.status).toBe(200);
    const modalHtml = await modalResponse.text();
    expect(modalHtml).toContain("Create new GitHub repo");
    expect(modalHtml).toContain('<option value="octocat">octocat</option>');
    expect(modalHtml).toContain('<option value="acme">acme</option>');
    expect(modalHtml).toContain('<input type="hidden" name="visibility" value="private">');

    const submitResponse = await app.fetch(postForm("/workspace-templates/new-repo/github?autoSelect=true", new URLSearchParams({
      owner: "acme",
      name: "brand-new",
      visibility: "private",
      description: "Fresh project",
    })));
    expect(submitResponse.status).toBe(200);
    expect(createdPayload).toEqual({ name: "brand-new", private: true, description: "Fresh project" });

    const { workspaceTemplates } = await listWorkspaceTemplates();
    expect(workspaceTemplates).toHaveLength(1);
    expect(workspaceTemplates[0]!.gitUrl).toBe("https://github.com/acme/brand-new.git");
    expect(workspaceTemplates[0]!.name).toBe("brand-new");

    const streamHtml = await submitResponse.text();
    expect(streamHtml).toContain('target="workspace-template-editor-modal"');
    expect(streamHtml).toContain('target="launch_composer"');
    expect(streamHtml).toContain(`/workspace-template-agent-workspaces/${encodeURIComponent(workspaceTemplates[0]!.id)}?autoSelect=true`);
  });

  test("returns 422 inline error when provider rejects repository creation", async () => {
    const token = crypto.randomUUID();
    saveGitHostingCredential(gitHostingProvider("github"), { token });

    globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(String(input));
      if (url.pathname === "/user") return Response.json({ login: "octocat" });
      if (url.pathname === "/user/orgs") return Response.json([]);
      return Response.json({ message: "Validation Failed", errors: [{ message: "name already exists on this account" }] }, { status: 422 });
    }, { preconnect: originalFetch.preconnect });

    const { app } = createTestApp();
    const submitResponse = await app.fetch(postForm("/workspace-templates/new-repo/github", new URLSearchParams({
      owner: "octocat",
      name: "duplicate",
      visibility: "private",
    })));
    expect(submitResponse.status).toBe(422);
    const body = await submitResponse.text();
    expect(body).toContain('target="workspace_template_new_repo_error"');
    expect(body).toContain("name already exists on this account");
    expect((await listWorkspaceTemplates()).workspaceTemplates).toHaveLength(0);
  });
});
