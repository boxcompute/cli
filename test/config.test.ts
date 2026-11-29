import { afterEach, describe, expect, it } from "bun:test";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { clearConnection, connectionPaths, loadConnection, loadSavedUrl, saveConnection } from "../src/config.js";

const exec = promisify(execFile);
const windows = process.platform === "win32";
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function configDirectory() {
  const directory = await mkdtemp(path.join(tmpdir(), "bcompute-config-[test]-"));
  directories.push(directory);
  if (windows) {
    const { stdout } = await exec("whoami.exe", ["/user", "/fo", "csv", "/nh"]);
    const sid = stdout.match(/S-1-[\d-]+/)?.[0];
    if (!sid) throw new Error("Could not find the Windows test user's SID");
    await exec("icacls.exe", [directory, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`]);
  }
  return directory;
}

describe("local connection storage", () => {
  it("stores the credential separately with restrictive permissions", async () => {
    const directory = await configDirectory();
    const env = { BOXCOMPUTE_CONFIG_DIR: directory };
    await saveConnection("https://app.boxcompute.ai/", "bc_live_test", env);
    const paths = connectionPaths(env);

    if (!windows) {
      expect((await stat(paths.directory)).mode & 0o777).toBe(0o700);
      expect((await stat(paths.tokenFile)).mode & 0o777).toBe(0o600);
      expect((await stat(paths.configFile)).mode & 0o777).toBe(0o600);
    }
    expect(await readFile(paths.configFile, "utf8")).not.toContain("bc_live_test");
    if (windows) {
      await exec("icacls.exe", [directory, "/grant", "*S-1-5-32-545:(OI)(CI)RX"]);
    }
    expect(await loadConnection(env)).toEqual({
      url: "https://app.boxcompute.ai",
      token: "bc_live_test",
      tokenFile: paths.tokenFile,
    });

    if (windows) {
      await exec("icacls.exe", [paths.tokenFile, "/grant", "*S-1-5-32-545:R"]);
      await expect(loadConnection(env)).rejects.toThrow("unsafe Windows ACL");
    } else {
      await chmod(paths.tokenFile, 0o640);
      await expect(loadConnection(env)).rejects.toThrow("run chmod 600");
    }

    await clearConnection(env);
    await expect(loadConnection(env)).rejects.toThrow("bxc auth");
    await expect(loadSavedUrl(env)).resolves.toBeNull();
  }, 15_000);

  it.skipIf(!windows)("refuses to write credentials into a shared Windows directory", async () => {
    const directory = await configDirectory();
    await exec("icacls.exe", [directory, "/grant", "*S-1-5-32-545:(OI)(CI)RX"]);

    await expect(saveConnection("https://app.boxcompute.ai", "bc_live_test", { BOXCOMPUTE_CONFIG_DIR: directory }))
      .rejects.toThrow("unsafe Windows ACL");
    expect(await readdir(directory)).toEqual([]);
  }, 15_000);

  it.skipIf(!windows)("refuses to use a server URL from a shared Windows config file", async () => {
    const directory = await configDirectory();
    const env = { BOXCOMPUTE_CONFIG_DIR: directory };
    await saveConnection("https://app.boxcompute.ai", "bc_live_test", env);
    const { configFile, tokenFile } = connectionPaths(env);
    await exec("icacls.exe", [configFile, "/grant", "*S-1-5-32-545:M"]);

    await expect(loadConnection(env)).rejects.toThrow("unsafe Windows ACL");
    await expect(loadSavedUrl(env)).rejects.toThrow(/unsafe Windows ACL.*bxc auth --url/);
    await expect(loadConnection({ ...env, BOXCOMPUTE_URL: "https://app.boxcompute.ai", BOXCOMPUTE_TOKEN_FILE: tokenFile }))
      .resolves.toMatchObject({ url: "https://app.boxcompute.ai" });
  }, 15_000);

  it.skipIf(!windows)("includes the helper error when a Windows credential cannot be opened", async () => {
    const directory = await configDirectory();
    await expect(loadConnection({ BOXCOMPUTE_URL: "https://app.boxcompute.ai", BOXCOMPUTE_TOKEN_FILE: directory }))
      .rejects.toThrow(/Could not check the Windows ACL for .+ \(.+\)/);
  }, 15_000);

  it.skipIf(!windows)("saves and loads credentials under a long Windows path", async () => {
    const root = await configDirectory();
    const directory = path.join(root, "nested", "a".repeat(220), "nested");
    expect(directory.length).toBeGreaterThan(260);
    const env = { BOXCOMPUTE_CONFIG_DIR: directory };

    await saveConnection("https://app.boxcompute.ai", "bc_live_test", env);
    await expect(loadConnection(env)).resolves.toMatchObject({ url: "https://app.boxcompute.ai" });
  }, 15_000);
});
