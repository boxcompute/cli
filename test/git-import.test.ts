import { expect, it } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { lstatSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import { runCli } from "../src/cli.js";
import { FILE_CHUNK_BYTES } from "../src/sdk.js";

const sandboxId = "sbx_git_import";
const destination = "/workspace/project name";
const gitEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const fixtureTimeout = 30_000;

async function fixture(work: (source: string, workspace: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "bxc-import-test-"));
  try {
    const source = join(root, "local checkout");
    const workspace = join(root, "guest");
    await mkdir(source);
    await mkdir(workspace);
    await work(source, workspace);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function initRepo(source: string, objectFormat = "sha1") {
  git(source, "init", "-q", "--initial-branch=main", "--template=", "--object-format=" + objectFormat);
  git(source, "config", "user.name", "Synthetic User");
  git(source, "config", "user.email", "synthetic@example.test");
  git(source, "config", "core.autocrlf", "false");
  return commitFile(source, "tracked.txt", "committed\n");
}

async function commitFile(source: string, name: string, contents: string | Buffer) {
  await writeFile(join(source, name), contents);
  git(source, "add", "--", name);
  git(source, "commit", "-qm", name);
  return git(source, "rev-parse", "HEAD");
}

function sandbox(workspace: string, options: {
  beforeWrite?: (part: number) => void;
  failWrite?: number;
  corruptWrite?: number;
  loseRestoreReply?: boolean;
  loseRenameReply?: boolean;
  failCleanup?: boolean;
} = {}) {
  const io = { stdout: new PassThrough(), stderr: new PassThrough() };
  const writes: number[] = [];
  const calls: string[] = [];
  const localPath = (path: string) => join(workspace, path.slice("/workspace/".length));
  const error = (code: string, status: number) => Response.json({ code, error: code }, { status });
  const complete = () => new Response(null, { status: 204 });
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const route = url.pathname.replace("/api/v2/sandboxes/" + sandboxId, "");
    const path = url.searchParams.get("path") ?? "";
    calls.push(init?.method + " " + route);
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-boxcompute-key");
    expect(init?.redirect).toBe("error");
    if (route === "/files/directory") {
      expect(JSON.parse(String(init?.body))).toEqual({ recursive: false });
      await mkdir(localPath(path));
      return complete();
    }
    if (route === "/files/content") {
      if (!(init?.body instanceof ArrayBuffer)) throw new Error("Expected binary body");
      const bytes = new Uint8Array(init.body);
      expect(bytes.byteLength).toBeLessThanOrEqual(FILE_CHUNK_BYTES);
      expect(new Headers(init?.headers).get("content-type")).toBe("application/octet-stream");
      writes.push(bytes.byteLength);
      options.beforeWrite?.(writes.length);
      if (options.failWrite === writes.length) return error("WRITE_FAILED", 502);
      const payload = Buffer.from(bytes);
      if (options.corruptWrite === writes.length) payload[0] ^= 0x01;
      await writeFile(localPath(path), payload);
      return complete();
    }
    if (route === "/execute") {
      const body = JSON.parse(String(init?.body));
      expect(body.cwd).toBe("/workspace");
      expect(body.env).toBeUndefined();
      expect(body.argv.slice(0, 2)).toEqual(["sh", "-c"]);
      expect(JSON.stringify(body)).not.toContain("synthetic-private-token");
      const [script, scriptName, stage, ...args] = body.argv.slice(2);
      const stagePath = localPath(stage).replaceAll("\\", "/");
      const shell = process.platform === "win32"
        ? resolve(git(workspace, "--exec-path"), "../../../bin/sh.exe")
        : "sh";
      const execution = spawnSync(shell, ["-c", script, scriptName, stagePath, ...args], {
        cwd: workspace,
        encoding: "utf8",
        timeout: 20_000,
        env: { ...gitEnv, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.bare", GIT_CONFIG_VALUE_0: "true" },
      });
      if (execution.error) throw execution.error;
      if (options.loseRestoreReply) throw new Error("Synthetic transport loss after restore");
      return Response.json({ result: {
        stdout: execution.stdout, stderr: execution.stderr, exitCode: execution.status,
        timedOut: false, stdoutTruncated: false, stderrTruncated: false,
      } });
    }
    if (route === "/files/rename") {
      const body = JSON.parse(String(init?.body));
      expect(body.overwrite).toBe(false);
      const target = localPath(body.destination);
      if (lstatSync(target, { throwIfNoEntry: false })) return error("DESTINATION_EXISTS", 409);
      await rename(localPath(path), target);
      if (options.loseRenameReply) throw new Error("Synthetic transport loss after rename");
      return complete();
    }
    if (route === "/files" && init?.method === "DELETE") {
      expect(url.searchParams.get("force")).toBe("true");
      if (options.failCleanup) return error("CLEANUP_FAILED", 503);
      if (url.searchParams.get("recursive") === "true") {
        await rm(localPath(path), { recursive: true, force: true });
      } else {
        expect(await readdir(localPath(path))).toEqual([]);
        await rm(localPath(path), { recursive: true });
      }
      return complete();
    }
    throw new Error("Unexpected sandbox request " + route);
  };
  return {
    writes,
    calls,
    output: () => JSON.parse(String(io.stdout.read())),
    warning: () => String(io.stderr.read()),
    run: (source: string, revision: string, target = destination) =>
      runCli(["--json", "sandbox", "import-git", sandboxId, source, revision, target], {
        io, env: {}, fetch: Object.assign(fetchImpl, { preconnect: fetch.preconnect }), syncManagedSkills: async () => [],
        loadConnection: async () => ({ url: "https://example.test", token: "test-boxcompute-key", tokenFile: "/unused" }),
      }),
  };
}

it("imports a tagged commit with a detached HEAD and no working-tree files or local configuration", async () => fixture(async (source, workspace) => {
  const commit = await initRepo(source);
  git(source, "tag", "-a", "release", "-m", "Synthetic tag");
  git(source, "remote", "add", "origin", "https://synthetic-private-token@example.test/private.git");
  git(source, "config", "credential.helper", "synthetic-credential-helper");
  await writeFile(join(source, "tracked.txt"), "staged changes\n");
  git(source, "add", "tracked.txt");
  await writeFile(join(source, "tracked.txt"), "unstaged changes\n");
  await writeFile(join(source, "untracked.txt"), "untracked\n");
  const api = sandbox(workspace);

  expect(await api.run(source, "release")).toBe(0);
  expect(api.output()).toEqual({ sandboxId, destination, commit, bytes: api.writes[0] });
  expect(await readdir(workspace)).toEqual(["project name"]);
  const checkout = join(workspace, "project name");
  expect(await readFile(join(checkout, "tracked.txt"), "utf8")).toBe("committed\n");
  expect((await readdir(checkout)).sort()).toEqual([".git", "tracked.txt"]);
  expect(git(checkout, "rev-parse", "HEAD")).toBe(commit);
  expect(git(checkout, "branch", "--show-current")).toBe("");
  expect(git(checkout, "remote")).toBe("");
  const config = git(checkout, "config", "--local", "--list");
  expect(config).not.toContain("synthetic-private-token");
  expect(config).not.toContain("credential.");
  expect(config).not.toContain("user.");
  expect(git(source, "show", ":tracked.txt")).toBe("staged changes");
  expect(await readFile(join(source, "tracked.txt"), "utf8")).toBe("unstaged changes\n");
}), fixtureTimeout);

it("imports a private SHA-256 commit without a remote when its branch moves during upload", async () => fixture(async (source, workspace) => {
  const initial = await initRepo(source, "sha256");
  const selected = await commitFile(source, "private.txt", "only local\n");
  await mkdir(join(workspace, "team's work"));
  const api = sandbox(workspace, {
    beforeWrite: () => { git(source, "update-ref", "refs/heads/main", initial); },
  });
  expect(git(source, "remote")).toBe("");
  expect(await api.run(source, "main", "/workspace/team's work/new checkout")).toBe(0);
  expect(git(source, "rev-parse", "HEAD")).toBe(initial);
  expect(api.output().commit).toBe(selected);
  const checkout = join(workspace, "team's work", "new checkout");
  expect(git(checkout, "rev-parse", "HEAD")).toBe(selected);
  expect(await readFile(join(checkout, "private.txt"), "utf8")).toBe("only local\n");
}), fixtureTimeout);

it("imports a local merge by its commit message without exporting unrelated refs", async () => fixture(async (source, workspace) => {
  const initial = await initRepo(source);
  git(source, "switch", "-qc", "side");
  const side = await commitFile(source, "side.txt", "side\n");
  git(source, "switch", "-q", "main");
  const main = await commitFile(source, "main.txt", "main\n");
  git(source, "merge", "--no-ff", "-qm", "unpublished merge", "side");
  const selected = git(source, "rev-parse", "HEAD");
  git(source, "switch", "-qc", "unrelated", initial);
  const unrelated = await commitFile(source, "unrelated.txt", "unrelated\n");
  git(source, "replace", selected, unrelated);
  const api = sandbox(workspace);
  expect(await api.run(source, ":/unpublished merge")).toBe(0);
  const checkout = join(workspace, "project name");
  expect(git(checkout, "rev-list", "--parents", "-n", "1", "HEAD")).toBe([selected, main, side].join(" "));
  expect(git(checkout, "show", side + ":side.txt")).toBe("side");
  expect(git(checkout, "show", main + ":main.txt")).toBe("main");
  expect(() => git(checkout, "cat-file", "-e", unrelated)).toThrow();
}), fixtureTimeout);

it("requires complete local history even when the source has a shallow boundary", async () => fixture(async (source, workspace) => {
  const parent = await initRepo(source);
  const commit = await commitFile(source, "new.txt", "latest\n");
  const shallow = join(source, "..", "shallow");
  git(source, "clone", "--quiet", "--depth=1", pathToFileURL(source).href, shallow);
  const api = sandbox(workspace);
  await expect(api.run(shallow, "HEAD")).rejects.toThrow("full history must be available locally");
  expect(api.calls).toEqual([]);

  await writeFile(join(source, ".git", "shallow"), commit + "\n");
  expect(git(source, "rev-parse", "--is-shallow-repository")).toBe("true");
  expect(await api.run(source, "HEAD")).toBe(0);
  expect(git(join(workspace, "project name"), "rev-parse", "HEAD^")).toBe(parent);
}), fixtureTimeout);

it("imports a pack larger than 8 MiB with bounded writes and intact binary content", async () => fixture(async (source, workspace) => {
  await initRepo(source);
  const binary = randomBytes(FILE_CHUNK_BYTES + 512_000);
  await commitFile(source, "large.bin", binary);
  const api = sandbox(workspace);
  expect(await api.run(source, "HEAD")).toBe(0);
  expect(api.writes.length).toBe(2);
  expect(api.writes[0]).toBe(FILE_CHUNK_BYTES);
  expect(api.output().bytes).toBe(api.writes[0] + api.writes[1]);
  const restored = await readFile(join(workspace, "project name", "large.bin"));
  expect(createHash("sha256").update(restored).digest("hex")).toBe(createHash("sha256").update(binary).digest("hex"));
  expect(await readdir(workspace)).toEqual(["project name"]);
}), fixtureTimeout);

it("cleans staging on upload and integrity failures and rejects invalid input before any mutation", async () => fixture(async (source, workspace) => {
  await initRepo(source);
  for (const [options, message] of [
    [{ failWrite: 1 }, "WRITE_FAILED"],
    [{ corruptWrite: 1 }, "failed its SHA-256 check"],
    [{ loseRestoreReply: true }, "BoxCompute request failed"],
  ] as const) {
    const api = sandbox(workspace, options);
    await expect(api.run(source, "HEAD")).rejects.toThrow(message);
    expect(api.calls).not.toContain("POST /files/rename");
    expect(await readdir(workspace)).toEqual([]);
  }
  const api = sandbox(workspace);
  await expect(api.run(source, "--not-an-option")).rejects.toThrow("Needed a single revision");
  await expect(api.run(source, "HEAD", "/workspace/../elsewhere")).rejects.toThrow("Remote file paths");
  await expect(api.run(source, "HEAD", "/workspace")).rejects.toThrow("must name a new directory");
  expect(api.calls).toEqual([]);
}), fixtureTimeout);

it("preserves an existing destination and removes sandbox staging", async () => fixture(async (source, workspace) => {
  await initRepo(source);
  const checkout = join(workspace, "project name");
  await mkdir(checkout);
  await writeFile(join(checkout, "existing"), "keep this");
  const api = sandbox(workspace);
  await expect(api.run(source, "HEAD")).rejects.toThrow("DESTINATION_EXISTS");
  expect(await readdir(workspace)).toEqual(["project name"]);
  expect(await readdir(checkout)).toEqual(["existing"]);
  expect(await readFile(join(checkout, "existing"), "utf8")).toBe("keep this");
}), fixtureTimeout);

it("returns a successful receipt and warns when empty staging cleanup fails after publication", async () => fixture(async (source, workspace) => {
  const commit = await initRepo(source);
  const api = sandbox(workspace, { failCleanup: true });
  expect(await api.run(source, "HEAD")).toBe(0);
  expect(api.output()).toEqual({ sandboxId, destination, commit, bytes: api.writes[0] });
  expect(api.warning()).toMatch(/^Warning: Could not remove empty sandbox staging directory .*\.bxc-git-import-/);
  expect(git(join(workspace, "project name"), "rev-parse", "HEAD")).toBe(commit);
}), fixtureTimeout);

it("reports an uncertain publish without retrying or deleting a possibly in-flight rename", async () => fixture(async (source, workspace) => {
  const commit = await initRepo(source);
  const api = sandbox(workspace, { loseRenameReply: true });
  await expect(api.run(source, "HEAD")).rejects.toThrow("Could not confirm publication of commit " + commit);
  expect(api.calls.filter((call) => call === "POST /files/rename")).toHaveLength(1);
  expect(api.calls).not.toContain("DELETE /files");
  expect(git(join(workspace, "project name"), "rev-parse", "HEAD")).toBe(commit);
}), fixtureTimeout);
