import { PassThrough } from "node:stream";
import { describe, expect, it } from "bun:test";
import { browserLaunch, openBrowser, runCli, serviceMappings } from "../src/cli.js";

function streams() {
  return { stdout: new PassThrough(), stderr: new PassThrough() };
}

function output(stream: PassThrough): string {
  let value = "";
  let chunk: Buffer | null;
  while ((chunk = stream.read() as Buffer | null) !== null) value += chunk.toString();
  return value;
}

describe("bxc CLI", () => {
  it("documents the expose platforms in CLI and sandbox help", async () => {
    for (const args of [["--help"], ["sandbox", "expose", "--help"]]) {
      const io = streams();
      expect(await runCli(args, { io, env: {} })).toBe(0);
      const exposeHelp = /^ +expose\b[^\n]*(?:\n {10,}[^\n]+)*/m.exec(output(io.stdout))?.[0];
      expect(exposeHelp).toContain("Linux or macOS (x64 or arm64)");
    }
  });

  it.each([
    ["win32", "x64", "native Windows (x64)"],
    ["win32", "arm64", "native Windows (arm64)"],
    ["linux", "ia32", "linux/ia32"],
    ["freebsd", "x64", "freebsd/x64"],
  ] as const)("rejects expose on %s/%s before loading credentials or making requests",
    async (platform, arch, target) => {
      await expect(runCli(["sandbox", "expose", "sbx_one", "--port", "3000"], {
        io: streams(),
        env: {},
        serviceHost: { platform, arch },
        loadConnection: async () => { throw new Error("should not load credentials"); },
        fetch: Object.assign(async () => { throw new Error("should not make a request"); }, { preconnect: fetch.preconnect }),
        openServices: async () => { throw new Error("should not start forwarding"); },
      })).rejects.toThrow(`bxc sandbox expose is unsupported on ${target}. Run it on Linux or macOS (x64 or arm64).`);
    },
  );

  it("parses selected service ports without permitting duplicate listeners or targets", () => {
    const values = ["--port", "3000", "--port", "8080:80"];
    expect(serviceMappings(values)).toEqual([{ local: 3000, remote: 3000 }, { local: 8080, remote: 80 }]);
    expect(values).toEqual([]);
    expect(() => serviceMappings(["--port", "3000", "--port", "3000:80"])).toThrow("Local ports must be unique");
    expect(() => serviceMappings(["--port", "3000:80", "--port", "8080:80"])).toThrow("Remote ports must be unique");
    expect(() => serviceMappings(["--port", "0"])).toThrow("1 to 65535");
  });

  it.each([
    ["linux", "x64"],
    ["linux", "arm64"],
    ["darwin", "x64"],
    ["darwin", "arm64"],
  ] as const)("keeps expose in the foreground and reports loopback mappings on %s/%s", async (platform, arch) => {
    const io = streams();
    const observed: unknown[] = [];
    expect(await runCli(["sandbox", "expose", "sbx_one", "--port", "3000", "--port", "8080:80"], {
      io,
      env: {},
      serviceHost: { platform, arch },
      loadConnection: async () => ({ url: "https://app.boxcompute.ai", token: "bc_live_test", tokenFile: "/credential" }),
      syncManagedSkills: async () => [],
      openServices: async (_client, id, mappings, signal) => {
        observed.push(id, mappings, signal?.aborted);
        return {
          generationId: "12345678-1234-4123-8123-123456789abc",
          expiresAt: 1_800_000_300,
          closed: Promise.resolve("untrusted-guest-report" as const),
          close: async () => "untrusted-guest-report" as const,
        };
      },
    })).toBe(0);
    expect(observed).toEqual(["sbx_one", [{ local: 3000, remote: 3000 }, { local: 8080, remote: 80 }], false]);
    expect(output(io.stdout)).toBe("127.0.0.1:3000 -> sbx_one:3000\n127.0.0.1:8080 -> sbx_one:80\n");
    expect(output(io.stderr)).toContain("fixed lease will still expire");
  });

  it("updates to a newer npm release without requiring authentication", async () => {
    const io = streams();
    const installed: string[] = [];
    expect(await runCli(["up"], {
      io,
      env: {},
      fetch: (async (input: string | URL | Request) => {
        expect(String(input)).toBe("https://registry.npmjs.org/%40boxcompute%2Fcli/latest");
        return new Response(JSON.stringify({ version: "99.0.0" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof globalThis.fetch,
      installUpdate: async (version) => { installed.push(version); },
      loadConnection: async () => { throw new Error("should not authenticate"); },
    })).toBe(0);

    expect(installed).toEqual(["99.0.0"]);
    expect(output(io.stderr)).toContain("Updating BoxCompute CLI");
    expect(output(io.stdout)).toContain("Updated BoxCompute CLI to 99.0.0");
  });

  it("does not reinstall or downgrade an up-to-date CLI", async () => {
    const io = streams();
    expect(await runCli(["update"], {
      io,
      env: {},
      fetch: (async () => new Response(JSON.stringify({ version: "0.0.1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof globalThis.fetch,
      installUpdate: async () => { throw new Error("should not install"); },
    })).toBe(0);
    expect(output(io.stdout)).toContain("already up to date");
  });

  it("opens browser authentication through Windows from WSL", () => {
    expect(browserLaunch("https://app.boxcompute.ai/cli-auth?code=ABCD-EFGH", {
      system: "linux",
      env: { WSL_DISTRO_NAME: "Ubuntu" },
      kernelRelease: "5.15.153.1-microsoft-standard-WSL2",
    })).toEqual({
      command: "explorer.exe",
      args: ["https://app.boxcompute.ai/cli-auth?code=ABCD-EFGH"],
      detached: false,
    });
  });

  it("keeps the native browser launchers outside WSL", () => {
    const url = "https://app.boxcompute.ai/cli-auth?code=ABCD-EFGH";
    expect(browserLaunch(url, {
      system: "linux",
      env: {},
      kernelRelease: "6.12.0-generic",
    })).toEqual({ command: "xdg-open", args: [url], detached: true });
    expect(browserLaunch(url, {
      system: "darwin",
      env: {},
      kernelRelease: "24.6.0",
    })).toEqual({ command: "open", args: [url], detached: true });
  });

  it("keeps login usable when the browser process cannot be spawned", () => {
    const spawnError = Object.assign(new Error("spawn EIO"), { code: "EIO" });
    expect(() => openBrowser("https://app.boxcompute.ai/cli-auth?code=ABCD-EFGH", {
      system: "linux",
      env: { WSL_DISTRO_NAME: "Ubuntu" },
      kernelRelease: "5.15.153.1-microsoft-standard-WSL2",
      spawn: (() => { throw spawnError; }) as unknown as typeof import("node:child_process").spawn,
    })).not.toThrow();
  });

  it("authenticates through browser device approval without printing the credential", async () => {
    const io = streams();
    const opened: string[] = [];
    const saved: Array<{ url: string; token: string }> = [];
    let polls = 0;
    let clock = 0;
    const fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/cli-auth/device")) return new Response(JSON.stringify({
        deviceCode: `bcd_${"a".repeat(43)}`,
        userCode: "ABCD-EFGH",
        verificationUri: "https://app.boxcompute.ai/cli-auth",
        verificationUriComplete: "https://app.boxcompute.ai/cli-auth?code=ABCD-EFGH",
        expiresIn: 600,
        interval: 2,
      }), { status: 201, headers: { "content-type": "application/json" } });
      polls += 1;
      if (polls === 1) return new Response(JSON.stringify({ error: "authorization_pending" }), { status: 428, headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ token: "bc_live_browser_issued" }), { status: 201, headers: { "content-type": "application/json" } });
    }) as typeof globalThis.fetch;

    expect(await runCli(["login", "--url", "https://app.boxcompute.ai"], {
      io,
      env: {},
      fetch,
      now: () => clock,
      sleep: async (milliseconds) => { clock += milliseconds; },
      openBrowser: (url) => opened.push(url),
      loadSavedUrl: async () => null,
      saveConnection: async (url, token) => { saved.push({ url, token }); },
    })).toBe(0);

    expect(opened).toEqual(["https://app.boxcompute.ai/cli-auth?code=ABCD-EFGH"]);
    expect(saved).toEqual([{ url: "https://app.boxcompute.ai", token: "bc_live_browser_issued" }]);
    expect(`${output(io.stdout)}${output(io.stderr)}`).not.toContain("bc_live_browser_issued");
    expect(polls).toBe(2);
  });

  it("explains when the selected server has not deployed browser login", async () => {
    await expect(runCli(["login"], {
      io: streams(),
      env: {},
      fetch: (async () => new Response(JSON.stringify({ error: "unauthenticated" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof globalThis.fetch,
      loadSavedUrl: async () => null,
    })).rejects.toThrow(
      "Browser login is not available at https://app.boxcompute.ai (HTTP 401)",
    );
  });

  it("requires explicit confirmation before destroying a runtime", async () => {
    const connection = { url: "https://app.boxcompute.ai", token: "bc_live_test", tokenFile: "/credential" };
    await expect(runCli(["sandbox", "delete", "workspace-one"], {
      io: streams(),
      env: {},
      loadConnection: async () => connection,
    })).rejects.toThrow("--yes");
  });

  it("lists parent workspaces before the first sandbox is created", async () => {
    const io = streams();
    const connection = { url: "https://app.boxcompute.ai", token: "bc_live_test", tokenFile: "/credential" };
    expect(await runCli(["workspaces"], {
      io,
      env: {},
      loadConnection: async () => connection,
      fetch: (async () => new Response(JSON.stringify({
        workspaces: [{ id: "workspace-one", name: "Demo", createdAt: 1 }],
      }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof globalThis.fetch,
    })).toBe(0);
    expect(output(io.stdout)).toBe("workspace-one\tDemo\n");
  });

  it("refuses the retired gVisor options before calling the server", async () => {
    const dependencies = {
      io: streams(),
      env: {},
      loadConnection: async () => ({ url: "https://app.boxcompute.ai", token: "bc_live_test", tokenFile: "/credential" }),
      fetch: (async () => { throw new Error("should not fetch"); }) as unknown as typeof globalThis.fetch,
    };
    for (const args of [["--cpu", "2"], ["--gvisor"], ["--gvisor", "--cpu", "0.5"], ["--vm", "--gvisor", "--idempotency-key", "k"]]) {
      await expect(runCli(["sandbox", "start", "workspace-one", ...args], dependencies))
        .rejects.toThrow("gVisor sandboxes are retired");
    }
  });

  it("sends the VM size, defaulting to small", async () => {
    const connection = { url: "https://app.boxcompute.ai", token: "bc_live_test", tokenFile: "/credential" };
    const bodies: unknown[] = [];
    const dependencies = {
      io: streams(),
      env: {},
      loadConnection: async () => connection,
      fetch: (async (_input: string | URL | Request, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ sandbox: {
          id: "sandbox-one",
          workspaceId: "workspace-one",
          name: "Demo",
          state: "running",
          vmSandbox: true,
          runtimeId: "runtime-one",
          retainedRuntimeId: null,
          image: null,
          createdAt: 1,
          lastUsedAt: 1,
        } }), { status: 201, headers: { "content-type": "application/json" } });
      }) as typeof globalThis.fetch,
    };

    expect(await runCli(["sandbox", "start", "workspace-one"], dependencies)).toBe(0);
    expect(await runCli(["sandbox", "start", "workspace-one", "--size", "small"], dependencies)).toBe(0);
    expect(await runCli([
      "sandbox", "start", "workspace-one", "--vm", "--idempotency-key", "key-one", "--size", "large",
    ], dependencies)).toBe(0);

    expect(bodies).toEqual([
      { workspaceId: "workspace-one", size: "small" },
      { workspaceId: "workspace-one", size: "small" },
      { workspaceId: "workspace-one", vmSandbox: true, size: "large" },
    ]);

    const rejected = {
      io: streams(),
      env: {},
      loadConnection: async () => connection,
      fetch: (async () => { throw new Error("should not fetch"); }) as unknown as typeof globalThis.fetch,
    };
    await expect(runCli(["sandbox", "start", "workspace-one", "--size", "medium"], rejected))
      .rejects.toThrow("--size must be one of: small, large, xl, xxl");
  });

  it.each(["xl", "xxl"])("sends size %s and the same key on create retry", async (size) => {
    const io = streams();
    const requests: unknown[] = [];
    const dependencies = {
      io,
      env: {},
      loadConnection: async () => ({ url: "https://app.boxcompute.ai", token: "bc_live_test", tokenFile: "/credential" }),
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        requests.push({
          url: String(input),
          method: init?.method,
          key: new Headers(init?.headers).get("idempotency-key"),
          body: JSON.parse(String(init?.body)),
        });
        const pending = requests.length === 1;
        return Response.json({ sandbox: {
          id: "sbx_one", vmSandbox: true, size, state: pending ? "pending" : "running",
        } }, { status: pending ? 202 : 201 });
      }) as typeof globalThis.fetch,
    };
    const args = [
      "--json", "sandbox", "start", "workspace-one", "--vm", "--no-wait",
      "--size", size, "--idempotency-key", "saved-key", "--name", "Build",
    ];

    expect(await runCli(args, dependencies)).toBe(0);
    expect(JSON.parse(output(io.stdout))).toEqual({ sandbox: { id: "sbx_one", vmSandbox: true, size, state: "pending" } });
    expect(await runCli(args, dependencies)).toBe(0);
    expect(JSON.parse(output(io.stdout))).toEqual({ sandbox: { id: "sbx_one", vmSandbox: true, size, state: "running" } });

    const create = {
      url: "https://app.boxcompute.ai/api/v2/sandboxes",
      method: "POST",
      key: "saved-key",
      body: { workspaceId: "workspace-one", vmSandbox: true, size, name: "Build" },
    };
    expect(requests).toEqual([create, create]);
  });

  it("reports XL eligibility denial after one create request", async () => {
    const io = streams();
    const bodies: unknown[] = [];
    const message = "XL VMs require Starter or organization access";
    await expect(runCli(["--json", "sandbox", "start", "workspace-one", "--size", "xl"], {
      io,
      env: {},
      loadConnection: async () => ({ url: "https://app.boxcompute.ai", token: "bc_live_test", tokenFile: "/credential" }),
      fetch: (async (_input: string | URL | Request, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({ code: "FEATURE_ACCESS_DENIED", error: message }, { status: 403 });
      }) as typeof globalThis.fetch,
    })).rejects.toMatchObject({ status: 403, code: "FEATURE_ACCESS_DENIED", message });
    expect(bodies).toEqual([{ workspaceId: "workspace-one", size: "xl" }]);
    expect(output(io.stdout)).toBe("");
  });

  it("reads retained sandbox logs with filters without starting compute", async () => {
    const io = streams();
    const connection = { url: "https://app.boxcompute.ai", token: "bc_live_test", tokenFile: "/credential" };
    let requested = "";
    let method: string | undefined;
    expect(await runCli([
      "sandbox", "logs", "sandbox-one",
      "--since", "2026-09-01T00:00:00Z",
      "--until", "2026-09-07T00:00:00Z",
      "--stream", "stderr",
      "--source", "process",
      "--limit", "25",
    ], {
      io,
      env: {},
      loadConnection: async () => connection,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        requested = String(input);
        method = init?.method;
        return new Response(JSON.stringify({ logs: {
          sandboxId: "runtime-one",
          entries: [{
            timestamp: "2026-09-06T01:02:03.000Z",
            stream: "stderr",
            source: "process",
            message: "database ready",
          }],
          truncated: false,
          retention_seconds: 2_592_000,
        } }), { status: 200, headers: { "content-type": "application/json" } });
      }) as typeof globalThis.fetch,
    })).toBe(0);

    expect(method).toBe("GET");
    expect(requested).toContain("/api/v2/sandboxes/sandbox-one/logs?");
    expect(requested).toContain("since=2026-09-01T00%3A00%3A00.000Z");
    expect(requested).toContain("until=2026-09-07T00%3A00%3A00.000Z");
    expect(requested).toContain("stream=stderr");
    expect(requested).toContain("source=process");
    expect(requested).toContain("limit=25");
    expect(output(io.stdout)).toContain("database ready");
    expect(output(io.stderr)).toContain("retentionSeconds=2592000");
  });

  it("passes CLI-looking program arguments through the exec boundary", async () => {
    const io = streams();
    const connection = { url: "https://app.boxcompute.ai", token: "bc_live_test", tokenFile: "/credential" };
    let body: unknown;
    expect(await runCli([
      "--json", "sandbox", "exec", "sandbox-one", "--", "python", "--version", "--json",
    ], {
      io,
      env: {},
      loadConnection: async () => connection,
      fetch: (async (_input: string | URL | Request, init?: RequestInit) => {
        body = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ result: {
          stdout: "Python 3.14.4\n",
          stderr: "",
          exitCode: 0,
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
        } }), { status: 200, headers: { "content-type": "application/json" } });
      }) as typeof globalThis.fetch,
    })).toBe(0);

    expect(body).toEqual({ argv: ["python", "--version", "--json"], cwd: "/workspace", timeoutSeconds: 120, maxOutputBytes: 262_144 });
    expect(JSON.parse(output(io.stdout))).toMatchObject({
      sandboxId: "sandbox-one",
      stdout: "Python 3.14.4\n",
    });
  });

  it("dispatches experimental SSH only after explicit opt-in", async () => {
    const connection = { url: "https://app.boxcompute.ai", token: "bc_live_test", tokenFile: "/credential" };
    const invoked: Array<{ id: string; action: unknown }> = [];
    expect(await runCli(["sandbox", "ssh", "sbx_demo", "--reconnect"], {
      io: streams(),
      env: { BOXCOMPUTE_ENABLE_SSH: "1" },
      loadConnection: async () => connection,
      ssh: async (id, action) => {
        invoked.push({ id, action });
        return 0;
      },
    })).toBe(0);
    expect(invoked).toEqual([{ id: "sbx_demo", action: { reconnect: true, revoke: undefined } }]);

    await expect(runCli(["sandbox", "ssh", "sbx_demo"], {
      io: streams(),
      env: {},
      loadConnection: async () => connection,
      ssh: async () => 0,
    })).rejects.toThrow("BOXCOMPUTE_ENABLE_SSH=1");
  });

  it("runs the private proxy helper without loading API credentials", async () => {
    const invoked: string[] = [];
    expect(await runCli(["proxy", "/private/config.json"], {
      io: streams(),
      env: {},
      loadConnection: async () => { throw new Error("should not authenticate"); },
      proxy: async (path) => {
        invoked.push(path);
        return 0;
      },
    })).toBe(0);
    expect(invoked).toEqual(["/private/config.json"]);
  });

  it("rejects invalid sandbox log filters before calling the server", async () => {
    await expect(runCli(["sandbox", "logs", "sandbox-one", "--stream", "both"], {
      io: streams(),
      env: {},
      loadConnection: async () => ({
        url: "https://app.boxcompute.ai",
        token: "bc_live_test",
        tokenFile: "/credential",
      }),
      fetch: (async () => { throw new Error("should not fetch"); }) as unknown as typeof globalThis.fetch,
    })).rejects.toThrow("--stream must be one of: stdout, stderr");
  });

  it("refreshes managed skills on normal commands without requiring a second command", async () => {
    const io = streams();
    expect(await runCli(["sandbox"], {
      io,
      env: {},
      syncManagedSkills: async () => [{
        agents: ["Codex"],
        path: "/test/.codex/skills/boxcompute-sandbox",
        status: "updated",
      }],
    })).toBe(0);
    expect(output(io.stderr)).toContain("Updated the BoxCompute skill for Codex");
    expect(output(io.stdout)).toContain("Usage: bxc sandbox");
  });

  it("shows detected coding harnesses without requiring authentication", async () => {
    const io = streams();
    expect(await runCli(["skill", "detect"], {
      io,
      env: {},
      detectHarnesses: async () => [{
        id: "opencode",
        label: "OpenCode",
        detected: true,
        signals: ["command:opencode"],
        path: "/home/test/.config/opencode/skills/boxcompute-sandbox",
        installed: false,
      }],
      loadConnection: async () => { throw new Error("should not authenticate"); },
    })).toBe(0);
    expect(output(io.stdout)).toContain("OpenCode");
  });

  it("requires confirmation before removing skills", async () => {
    const io = streams();
    await expect(runCli(["skill", "remove", "opencode"], {
      io,
      env: {},
      removeSkill: async () => { throw new Error("should not remove"); },
    })).rejects.toThrow("--yes");

    expect(await runCli(["skill", "uninstall", "opencode", "--yes"], {
      io,
      env: {},
      removeSkill: async () => [{
        agents: ["OpenCode"],
        path: "/home/test/.config/opencode/skills/boxcompute-sandbox",
        status: "removed",
      }],
    })).toBe(0);
    expect(output(io.stdout)).toContain("Removed for OpenCode");
  });

  it("prints hierarchical help and version without authenticating", async () => {
    const io = streams();
    expect(await runCli(["skill", "--help"], { io, env: {} })).toBe(0);
    expect(output(io.stdout)).toContain("Usage: bxc skill <command> [options]");

    const sandboxIo = streams();
    expect(await runCli(["sandbox", "--help"], { io: sandboxIo, env: {} })).toBe(0);
    const sandboxHelp = output(sandboxIo.stdout);
    expect(sandboxHelp).not.toContain("--cpu");
    expect(sandboxHelp).not.toContain("--gvisor");
    expect(sandboxHelp).toContain("--size small|large|xl|xxl");
    expect(sandboxHelp).toContain("stop SANDBOX_ID");

    const versionIo = streams();
    expect(await runCli(["--version"], { io: versionIo, env: {} })).toBe(0);
    expect(output(versionIo.stdout)).toMatch(/^\d+\.\d+\.\d+\n$/);
  });
});
