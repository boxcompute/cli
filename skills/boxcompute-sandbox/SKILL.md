---
name: boxcompute-sandbox
description: Use the authenticated bxc CLI to run code, data work, builds, tests, or service experiments in an isolated BoxCompute workspace. Use when work needs remote compute or should not run directly on the user's machine; do not use for ordinary local file edits that need no execution.
---

# BoxCompute Sandbox

Use `bxc` as the only interface. Authentication belongs to the human: if
`bxc doctor` says the client is not authenticated, ask the user to run
`bxc auth`; never request, read, print, or transmit their saved credential.

## Choose or create a sandbox

Run `bxc --json workspaces` to choose the parent workspace, including when it
does not have a sandbox yet. Run `bxc --json sandboxes` to inspect existing
instances and do not assume the first result is correct. To allocate another
isolated instance under a workspace, start one with:

```sh
bxc --json sandbox start WORKSPACE_ID
```

The returned sandbox `id` is the stable instance ID used by later commands.

## VM sandboxes and files (CLI 0.4.0+)

VM is the default runtime: `bxc --json sandbox start WORKSPACE_ID` creates a VM
and waits up to 180 seconds for `state: running`, reporting the sandbox either
way. For an explicit VM create with your own retry key, add `--vm
--idempotency-key KEY`; reuse the same key, workspace, size, and optional `--name`
on retry, and save the returned ID even when pending. `--no-wait` returns the
creation receipt immediately. Every sandbox is a VM: there is no container option.
Never change keys to recover a stuck create.

With CLI 0.9.0+, use `bxc --json sandbox resume SANDBOX_ID` when the task
requires starting an existing stopped sandbox. This retains the same VM disk
and files and resumes compute billing. It waits up to 180 seconds; `--no-wait`
returns the receipt. An optional `--idempotency-key KEY` is reusable for the
same resume request. Inspect status after an uncertain response; never create
a replacement as a resume fallback. Do not wake compute for read-only status.

With CLI 0.11.0+, run `bxc --json sandbox stop SANDBOX_ID` when you are done
with a VM you will use again: it stops compute billing now and keeps the disk
and files, and `stopped: false` means it was not running. It never wakes a
stopped VM and is safe to repeat; on HTTP 409 (still starting, stopping or in
use) wait a moment and run it again. Without it, a VM stops by itself 30
minutes after its last resume, exec, upload, download or preview; status,
logs, analytics, costs and processes running inside the VM do not count.

Choose a size at creation with `--size small|large|xl|xxl` (default `small`).
XL and XXL require Starter or organization access. Report the server's
`FEATURE_ACCESS_DENIED` error if the requested size is unavailable to the
account. All sizes use a 30 GiB workspace. Larger sizes bill at higher rates.
VMs have outbound Internet access by default, no SSH, and no automatic
lifetime expiry. A running VM bills until it is stopped: stop it when finished
if you will reuse it, or delete it when its files are no longer needed.
Execution does not replace an expired VM. Probe executables; dependencies are
not guaranteed.

```sh
bxc sandbox upload SANDBOX_ID fixture.txt /workspace/fixture.txt
bxc sandbox download SANDBOX_ID /workspace/result.txt result.txt
```

Uploads send raw bytes and are limited to 8 MiB. Downloads follow cursors to
EOF, discard partial output on errors, and require a new local destination.
Remote paths stay under `/workspace`; create parent directories with exec.

To import a committed local revision, use
`bxc sandbox import-git SANDBOX_ID . HEAD /workspace/project`.
The destination must be new and its parent must exist. The command verifies
the exact commit, including an unpublished commit, and returns its full ID.

Stop writers before downloading state. For disposable VM tests, export early
and delete with `bxc sandbox delete SANDBOX_ID --yes`, including on test failure
or expiry. Ordinary Sandbox persistence guidance below does not apply to VMs.

To let the user reach a TCP service in a running VM, start the server as a
durable remote process. The user can run this foreground command on Linux or
macOS (x64 or arm64):

```sh
bxc sandbox expose SANDBOX_ID --port 3000
```

Use `--port LOCAL:REMOTE` when the local port differs, and repeat it for up to
eight services. The listener is local IPv4 loopback only, expires after one
hour, never renews, and attempts revocation on exit. It is not a public URL.

Only when the user asks for a shareable browser link, open a one-hour preview
instead and give them the printed URL:

```sh
bxc sandbox preview SANDBOX_ID --port 3000
```

The URL is a bearer link that anyone can use until it expires, so close it with
`bxc sandbox preview SANDBOX_ID --close PREVIEW_ID` when the user is done.

## Execute work

Prefer argument-vector execution, which avoids a local shell:

```sh
bxc sandbox exec SANDBOX_ID -- python -m pytest
bxc sandbox exec SANDBOX_ID --cwd /workspace/project -- npm test
```

Use `bash -lc` only when the remote operation genuinely needs shell syntax such
as pipes or redirection. Paths must stay at `/workspace` or below it. Separate
executions do not share shell variables or a changed working directory, so pass
`--cwd` and `--env KEY=VALUE` explicitly when needed.

Use `--json` when inspecting results programmatically. A non-zero command exit
is task evidence, not a reason to repeat blindly: read stdout/stderr, correct
the cause, and then run the revised command. Never send local secrets into the
sandbox unless the user explicitly places those secrets in scope.

For a command you need to check after disconnecting, start a durable operation:

```sh
bxc --json sandbox operation start SANDBOX_ID --idempotency-key SAVED_UNIQUE_KEY -- python -m pytest
```

Save the sandbox ID, `operationId`, and key. If the start response is lost,
retry the same request with that key. Use `sandbox operation inspect` or
`sandbox operation wait` with both IDs. Each wait lasts up to 30 seconds.
Read `operation.state` from the JSON before interpreting the wait exit status.
Use `sandbox operation output` to page stdout or stderr at `nextOffset`, and
`sandbox operation cancel` to request remote cancellation.

## Experimental SSH transport

Use `bxc sandbox exec` for normal agent work. Only use the experimental SSH
transport when the user explicitly asks for SSH or for testing the Tailcat
connection path, and only with an already running operator-enabled sandbox:

```sh
BOXCOMPUTE_ENABLE_SSH=1 bxc sandbox ssh SANDBOX_ID
```

The non-PTY lease lasts at most 30 seconds and cleanup is best-effort. Do not
present it as a persistent shell, arbitrary tunnel, or proof of immediate
server-side revocation. If the CLI reports an uncertain revoke, preserve its
endpoint ID and use the printed `--revoke` command only after inspecting owner
state. Never retry activation automatically.

## Lifecycle and safety

- Inspect uncertain state with `bxc --json sandbox status SANDBOX_ID`.
- Read runtime output with `bxc sandbox logs SANDBOX_ID`. Add `--json` for
  structured entries or narrow results with `--since`, `--until`, `--stream`,
  `--source`, and `--limit`. Log reads do not start stopped compute, and remain
  available for the provider's nominal 30-day retention period after deletion;
  storage pressure may shorten that period, so logs are not an archive.
- Sandboxes persist across commands; do not destroy one merely because the
  current task is finished.
- `bxc sandbox delete SANDBOX_ID --yes` destroys the remote runtime and is
  intentionally explicit. Use it only when the user asks to remove the runtime
  or clearly designated it as disposable. The BoxCompute workspace remains.
- The CLI does not retry mutating requests. If a connection drops during a
  start or delete, inspect state before deciding what to do next.

Summarize which workspace was used, the meaningful command results, and whether
the sandbox was left running.

## Credit, usage and audit reads

Use `bxc credits` to check remaining credit, settled spending and reservations.
Use `bxc billing transactions` for wallet history, `bxc usage --days 30` for
activity counts, `bxc costs` for per-sandbox compute costs, and `bxc audit` for
API request history. Add `--json` for exact integer micro-USD amounts and cursors.
These reads require `usage:read` and never start or resume a VM. An unavailable
compute estimate means spendable credit is unknown; do not treat it as zero.
