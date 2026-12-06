import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const cli = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const root = await mkdtemp(join(tmpdir(), "bxc-private-ca-"));
const tokenFile = join(root, "credential");
const token = "bc_live_test-only";
let server;
const upgradedSockets = new Set();
try {
  const openssl = (...args) => execFileSync("openssl", args, { cwd: root, stdio: "pipe" });
  for (const ca of ["agency", "other"]) {
    openssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "1",
      "-subj", `/CN=${ca} Test CA`, "-addext", "basicConstraints=critical,CA:TRUE", "-keyout", `${ca}.key`, "-out", `${ca}.pem`);
  }
  openssl("req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-subj", "/CN=localhost",
    "-keyout", "server.key", "-out", "server.csr");
  await writeFile(join(root, "leaf.ext"), "subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth\n");
  openssl("x509", "-req", "-in", "server.csr", "-CA", "agency.pem", "-CAkey", "agency.key", "-CAcreateserial", "-days", "1",
    "-extfile", "leaf.ext", "-out", "server.pem");
  await writeFile(tokenFile, token, { mode: 0o600 });
  let authenticatedRequests = 0;
  let upgrades = 0;
  server = createServer({ cert: await readFile(join(root, "server.pem")), key: await readFile(join(root, "server.key")) }, (req, res) => {
    if (req.method !== "GET" || req.url !== "/api/v2/sandboxes" || req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(400).end();
      return;
    }
    authenticatedRequests++;
    res.writeHead(200, { "Content-Type": "application/json" }).end('{"sandboxes":[]}');
  });
  server.on("upgrade", (req, socket) => {
    if (req.url !== "/api/runners/connect" || !req.headers["sec-websocket-key"]) return socket.destroy();
    upgradedSockets.add(socket);
    socket.on("close", () => upgradedSockets.delete(socket));
    upgrades++;
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    // The runner exits on a server close with its documented invalid-token code.
    socket.end(Buffer.from([0x88, 2, 0x11, 0x31])); // 4401
  });
  await new Promise((listen) => server.listen(0, listen));
  const port = server.address().port;
  const url = `https://localhost:${port}`;
  const agency = join(root, "agency.pem");
  const other = join(root, "other.pem");
  const run = (settings, args = ["--json", "doctor"]) => new Promise((done) => {
    execFile(process.execPath, [cli, ...args], {
      cwd: root, timeout: 10_000,
      env: { PATH: process.env.PATH, HOME: root, BOXCOMPUTE_URL: url, BOXCOMPUTE_TOKEN_FILE: tokenFile, ...settings },
    }, (error, stdout, stderr) => done({ code: error ? (error.code ?? error.signal ?? "failed") : 0, stdout, stderr }));
  });
  for (const settings of [{}, { SSL_CERT_FILE: other }, { SSL_CERT_FILE: agency, BOXCOMPUTE_URL: `https://127.0.0.1:${port}` }]) {
    assert.equal((await run(settings)).code, 1, "untrusted TLS must fail");
  }
  assert.equal(authenticatedRequests, 0, "a rejected TLS connection must not deliver the bearer token");
  for (const settings of [{ SSL_CERT_FILE: agency }, { NODE_EXTRA_CA_CERTS: agency }, { SSL_CERT_FILE: other, NODE_EXTRA_CA_CERTS: agency }]) {
    const result = await run(settings);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { connected: true, url, sandboxes: 0 });
  }
  assert.equal(authenticatedRequests, 3);
  if (typeof globalThis.WebSocket === "function") {
    const runner = await run({ SSL_CERT_FILE: agency, BOXCOMPUTE_RUNNER_TOKEN: "bxr_test-only" }, ["runner", "--dispatch", process.execPath]);
    assert.equal(runner.code, 1, runner.stderr);
    assert.match(runner.stderr, /did not accept BOXCOMPUTE_RUNNER_TOKEN/);
    assert.equal(upgrades, 1);
  }
  console.log(`Private CA CLI smoke passed on ${process.versions.bun ? `Bun ${process.versions.bun}` : process.version}`);
} finally {
  for (const socket of upgradedSockets) socket.destroy();
  if (server?.listening) await new Promise((closed) => server.close(closed));
  await rm(root, { recursive: true, force: true });
}
