import { PassThrough } from "node:stream";
import { describe, expect, it } from "bun:test";
import type { Operation, OperationOutputChunk } from "@boxcompute/sdk";
import { runCli } from "../src/cli.js";

const sandboxId = "sandbox-one";
const operationId = "opaque/id+1";
const operationsPath = `/api/v2/sandboxes/${sandboxId}/operations`;
const operationPath = `${operationsPath}/${encodeURIComponent(operationId)}`;
const accepted: Operation = {
  operationId, state: "accepted", exitCode: null, signal: null,
  acceptedAt: "2026-11-28T01:02:03Z", startedAt: null, finishedAt: null,
  stdoutOffset: 0, stderrOffset: 0, expiresAt: null,
};
const running: Operation = { ...accepted, state: "running", startedAt: "2026-11-28T01:02:04Z" };
const completed: Operation = { ...running, state: "completed", exitCode: 17, finishedAt: "2026-11-28T01:02:05Z" };

type TestFetch = (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;

async function run(args: string[], respond: TestFetch) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const code = await runCli(["sandbox", "operation", ...args], {
    io: { stdout, stderr },
    env: {},
    loadConnection: async () => ({ url: "https://example.test", token: "test-token", tokenFile: "/unused" }),
    fetch: Object.assign(respond, { preconnect: () => { throw new Error("unexpected preconnect"); } }),
  });
  const bytes: Buffer | null = stdout.read();
  return { code, stdout: bytes ?? Buffer.alloc(0), stderr: stderr.read()?.toString() ?? "" };
}

describe("sandbox operation", () => {
  it("shows operation help without loading credentials", async () => {
    const stdout = new PassThrough();
    expect(await runCli(["sandbox", "operation"], {
      io: { stdout, stderr: new PassThrough() },
      env: {},
      loadConnection: async () => { throw new Error("unexpected credential lookup"); },
    })).toBe(0);
    const help = stdout.read()?.toString();
    expect(help).toContain("operation start SANDBOX_ID");
    expect(help?.match(/--cwd PATH/g)).toHaveLength(1);
  });

  it("recovers the same receipt after a lost start response and reconnects by opaque ID", async () => {
    const start = ["start", sandboxId, "--idempotency-key", "saved-key", "--cwd", "/workspace/tests",
      "--timeout", "900", "--max-output-bytes", "1048576", "--env", "MODE=test", "--env", "EMPTY=",
      "--", "program", "--json", "--help", "--version", "--", "--idempotency-key"];
    let starts = 0;
    const receipt = { operation: accepted };
    const fetchStart: TestFetch = async (input, init) => {
      expect(new URL(String(input)).pathname).toBe(operationsPath);
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).get("idempotency-key")).toBe("saved-key");
      expect(JSON.parse(String(init?.body))).toEqual({
        argv: ["program", "--json", "--help", "--version", "--", "--idempotency-key"],
        cwd: "/workspace/tests", env: { MODE: "test", EMPTY: "" }, timeoutSeconds: 900, maxOutputBytes: 1_048_576,
      });
      if (++starts === 1) throw new Error("connection closed after accepting the command");
      return Response.json(receipt, { status: 202 });
    };
    await expect(run(start, fetchStart)).rejects.toThrow("BoxCompute request failed");
    expect(starts).toBe(1);
    const replay = await run(["--json", ...start], fetchStart);
    expect(replay.code).toBe(0);
    expect(JSON.parse(replay.stdout.toString())).toEqual(receipt);
    expect(replay.stderr).toBe("");
    expect(starts).toBe(2);

    const savedId = JSON.parse(replay.stdout.toString()).operation.operationId;
    const inspected = await run(["inspect", sandboxId, savedId, "--json"], async (input, init) => {
      expect(new URL(String(input)).pathname).toBe(operationPath);
      expect(init?.method).toBe("GET");
      return Response.json({ operation: running });
    });
    expect(inspected.code).toBe(0);
    expect(JSON.parse(inspected.stdout.toString())).toEqual({ operation: running });
  });

  it("sends retry keys that look like CLI switches and prints the operation ID", async () => {
    for (const [key, keyArgs] of [
      ["-V", ["--idempotency-key", "-V"]],
      ["-h", ["--idempotency-key", "-h"]],
      ["--json", ["--idempotency-key=--json"]],
      ["--", ["--idempotency-key=--"]],
    ] as const) {
      const result = await run(["start", sandboxId, ...keyArgs, "--", "program"], async (input, init) => {
        expect(new URL(String(input)).pathname).toBe(operationsPath);
        expect(new Headers(init?.headers).get("idempotency-key")).toBe(key);
        return Response.json({ operation: accepted }, { status: 202 });
      });
      expect(result.code).toBe(0);
      expect(result.stdout.toString()).toStartWith(`${operationId}\taccepted\t`);
    }
  });

  it("waits once and reports pending, command exit, execution timeout, and terminal failures", async () => {
    const outcomes = [
      { operation: accepted, code: 75 },
      { operation: running, code: 75, timeout: "0" },
      { operation: completed, code: 17, timeout: "30" },
      { operation: { ...completed, exitCode: 0 }, code: 0 },
      { operation: { ...completed, exitCode: null, signal: "SIGTERM" }, code: 1 },
      { operation: { ...completed, state: "timedOut", exitCode: null }, code: 124, timeout: "5" },
      { operation: { ...completed, state: "failed", exitCode: null }, code: 1 },
      { operation: { ...completed, state: "cancelled", exitCode: null }, code: 1 },
    ];
    for (const { operation, code, timeout } of outcomes) {
      let requests = 0;
      const result = await run(["wait", sandboxId, operationId, "--json", ...(timeout ? ["--timeout", timeout] : [])],
        async (input, init) => {
          requests += 1;
          expect(new URL(String(input)).pathname).toBe(`${operationPath}/wait`);
          expect(init?.method).toBe("POST");
          expect(JSON.parse(String(init?.body))).toEqual({ timeoutSeconds: Number(timeout ?? 30) });
          return Response.json({ operation });
        });
      expect(requests).toBe(1);
      expect(result.code).toBe(code);
      expect(JSON.parse(result.stdout.toString())).toEqual({ operation });
      expect(result.stderr).toBe("");
    }
  });

  it("passes switch-shaped operation IDs verbatim after the option separator", async () => {
    for (const id of ["-V", "--help", "--json", "--"]) {
      let requested = false;
      const result = await run(["wait", sandboxId, "--json", "--timeout", "0", "--", id], async (input, init) => {
        requested = true;
        expect(new URL(String(input)).pathname).toBe(`${operationsPath}/${encodeURIComponent(id)}/wait`);
        expect(JSON.parse(String(init?.body))).toEqual({ timeoutSeconds: 0 });
        return Response.json({ operation: { ...completed, operationId: id } });
      });
      expect(requested).toBe(true);
      expect(result.code).toBe(17);
      expect(JSON.parse(result.stdout.toString()).operation.operationId).toBe(id);
    }
  });

  it("fails when wait returns an unrecognized state", async () => {
    await expect(run(["wait", sandboxId, operationId, "--json"], async () =>
      Response.json({ operation: { ...running, state: "unknown" } }),
    )).rejects.toThrow("Unexpected operation state: unknown");
  });

  it("reads one bounded binary page at a time and preserves server offsets and truncation", async () => {
    const first: OperationOutputChunk = {
      stream: "stdout", offset: 20, nextOffset: 22, earliestOffset: 20,
      truncated: true, dataBase64: Buffer.from([0, 255]).toString("base64"),
    };
    const next: OperationOutputChunk = {
      ...first, offset: 22, nextOffset: 23, truncated: false, dataBase64: "4g==",
    };
    const empty: OperationOutputChunk = { ...next, offset: 23, dataBase64: "" };
    const error: OperationOutputChunk = {
      stream: "stderr", offset: 0, nextOffset: 2, earliestOffset: 0,
      truncated: false, dataBase64: "gqw=",
    };
    let requests = 0;
    const page = async (offset: number, chunk: OperationOutputChunk, json = false) =>
      run(["output", sandboxId, operationId, "--offset", String(offset), "--limit", "2",
        ...(chunk.stream === "stderr" ? ["--stream", "stderr"] : []), ...(json ? ["--json"] : [])],
      async (input, init) => {
        requests += 1;
        const url = new URL(String(input));
        expect(url.pathname).toBe(`${operationPath}/output`);
        expect(Object.fromEntries(url.searchParams)).toEqual({ stream: chunk.stream, offset: String(offset), limit: "2" });
        expect(init?.method).toBe("GET");
        return Response.json(chunk);
      });

    const raw = await page(0, first);
    expect(raw.code).toBe(0);
    expect(raw.stdout).toEqual(Buffer.from([0, 255]));
    expect(raw.stderr).toContain("offset=20 nextOffset=22 earliestOffset=20 truncated=true");
    const machine = await page(0, first, true);
    expect(JSON.parse(machine.stdout.toString())).toEqual(first);
    expect(machine.stderr).toBe("");
    const second = await page(first.nextOffset, next);
    expect(second.stdout).toEqual(Buffer.from([226]));
    expect(second.stderr).toContain("offset=22 nextOffset=23 earliestOffset=20 truncated=false");
    const end = await page(next.nextOffset, empty);
    expect(end.stdout).toHaveLength(0);
    expect(end.stderr).toContain("offset=23 nextOffset=23");
    const stderr = await page(0, error);
    expect(stderr.stdout).toEqual(Buffer.from([130, 172]));
    expect(stderr.stderr).toContain("stream=stderr");
    expect(requests).toBe(5);

    await run(["output", sandboxId, operationId], async (input) => {
      expect(Object.fromEntries(new URL(String(input)).searchParams)).toEqual({
        stream: "stdout", offset: "0", limit: "65536",
      });
      return Response.json(first);
    });
  });

  it("distinguishes confirmed cancellation from completion winning the race", async () => {
    const cancelled: Operation = { ...completed, state: "cancelled", exitCode: null };
    for (const [operation, code] of [[cancelled, 0], [completed, 1]] as const) {
      const result = await run(["cancel", sandboxId, operationId, "--json"], async (input, init) => {
        expect(new URL(String(input)).pathname).toBe(`${operationPath}/cancel`);
        expect(init?.method).toBe("POST");
        return Response.json({ operation });
      });
      expect(result.code).toBe(code);
      expect(JSON.parse(result.stdout.toString())).toEqual({ operation });
    }
  });

  it("rejects missing IDs, invalid flags and out-of-range wait and page values before any request", async () => {
    const noRequest: TestFetch = async () => { throw new Error("unexpected request"); };
    await expect(run(["start", sandboxId, "--", "program", "--idempotency-key", "remote"], noRequest))
      .rejects.toThrow("--idempotency-key");
    await expect(run(["start", sandboxId, "--idempotency-key", "contains spaces", "--", "program"], noRequest))
      .rejects.toThrow("visible ASCII");
    for (const key of ["--version", "--help", "--json"]) {
      await expect(run(["--json", "start", sandboxId, "--idempotency-key", key, "--", "program"], noRequest))
        .rejects.toThrow("--idempotency-key requires a value");
    }
    await expect(run(["start", sandboxId, "--idempotency-key", "saved-key", "--"], noRequest))
      .rejects.toThrow("requires a program after --");
    await expect(run(["inspect", sandboxId], noRequest)).rejects.toThrow("OPERATION_ID");
    await expect(run(["cancel", sandboxId, operationId, "extra"], noRequest)).rejects.toThrow("extra");
    await expect(run(["wait", sandboxId, "--", operationId, "extra"], noRequest)).rejects.toThrow("OPERATION_ID");
    for (const timeout of ["-1", "31", "0.5", " "]) {
      await expect(run(["wait", sandboxId, operationId, "--timeout", timeout], noRequest)).rejects.toThrow("--timeout");
    }
    for (const [option, value] of [
      ["--offset", "-1"], ["--offset", "1.5"], ["--offset", "9007199254740992"], ["--limit", "0"],
      ["--limit", "262145"], ["--limit", "0x10"], ["--stream", "both"],
    ]) {
      await expect(run(["output", sandboxId, operationId, option, value], noRequest)).rejects.toThrow(option);
    }
  });
});
