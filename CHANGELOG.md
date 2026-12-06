# Changelog

This file records user-visible changes to the BoxCompute CLI. GitHub Releases
use the same notes and bind them to the exact source commit.

## [0.17.1] - 2026-12-06

- Set `SSL_CERT_FILE` to a PEM CA bundle to connect `bxc` to a BoxCompute
  server using private PKI. TLS certificate and hostname verification stay enabled.

## [0.17.0] - 2026-11-30

Run committed local code in an existing sandbox, including commits you have
never pushed.

### CLI users

- Run `bxc sandbox import-git SANDBOX_ID . HEAD /workspace/project` from a
  local checkout. The command verifies the commit and creates a detached
  checkout at a new path. Large Git packs transfer in 8 MiB chunks.

### Security

- The import sends Git objects reachable from the selected commit. Working-tree
  changes, Git configuration, credential helpers, and remotes stay local.

## [0.16.0] - 2026-11-30

Reconnect to sandbox commands after the CLI exits.

### CLI users

- Use `bxc sandbox operation start` with a saved idempotency key. Keep the
  returned operation ID to inspect or wait for the command, page through its
  stdout and stderr, or request cancellation.
- Update with `bxc update` or `npm install --global @boxcompute/cli@latest`.

### Security

- Operation commands use the saved BoxCompute connection and the API's
  existing sandbox execution scope.

## [0.15.0] - 2026-11-30

Create XL and XXL VM sandboxes from the CLI.

### CLI users

- Run `bxc sandbox start WORKSPACE_ID --size xl` or `--size xxl` to select
  a larger VM. `small` remains the default.
- Update with `bxc update` or `npm install --global @boxcompute/cli@latest`.

### Security

- The BoxCompute API enforces Starter or organization eligibility for XL and XXL.

## [0.14.4] - 2026-11-30

`bxc sandbox expose` reports unsupported platforms before loading credentials.

### CLI users

- The help and error message list the supported platforms. Run `bxc sandbox
  expose` on Linux or macOS with an x64 or arm64 runtime.
- Update with `bxc update` or `npm install --global @boxcompute/cli@latest`.

### Security

- Unsupported clients exit before loading credentials or requesting a service grant.

## [0.14.3] - 2026-11-29

The CLI can use saved credentials on native Windows.

### CLI users

- Update with `bxc update` or `npm install --global @boxcompute/cli@latest`.
  Windows users can keep using their saved credential if its permissions are restricted.

### Security

- Windows checks the access control lists of the credential file and saved
  server configuration. Login requires a private configuration directory and
  creates files with private access control lists.

## [0.14.2] - 2026-11-28

The CLI is open source under the MIT license.

### CLI users

- `@boxcompute/cli` is now MIT-licensed, from this version on. Earlier
  versions on npm keep their original terms.
- Outside contributions are welcome: see `CONTRIBUTING.md` in
  [boxcompute/cli](https://github.com/boxcompute/cli).
- No change to commands or behaviour. Update with `bxc update` or
  `npm install --global @boxcompute/cli@latest`.

### Security

- No change to authentication or credential storage.

## [0.14.1] - 2026-11-23

Waking an Orca workspace whose VM kept running works.

### CLI users

- `bxc orca resume` on a VM that is still running (Orca lost contact because
  its link changed, not because the VM stopped) failed without a message:
  re-pairing a server that listens only on the VM's loopback is refused. It
  now restarts Orca's server with the new link; its terminals and agents keep
  running.
- Includes 0.14.0, which was never published to npm: `bxc orca` for the
  BoxCompute plugin for Orca.
- Update with `bxc update` or `npm install --global @boxcompute/cli@latest`.

### Security

- No change to authentication or credential storage.

## [0.14.0] - 2026-11-23

Orca (orca.dev) can run each workspace on its own BoxCompute VM.

### CLI users

- New `bxc orca create|suspend|resume|destroy|keep-open`: the lifecycle steps
  of the BoxCompute plugin's Orca VM recipe. Orca runs them in your
  repository. `create` starts a Large VM (`--size` or `BOXCOMPUTE_ORCA_SIZE`
  picks another), installs Orca's server build after checking it against its
  release checksums, clones the repository's remote and starts
  `orca-ide serve` on the VM's loopback, reached through a BoxCompute preview.
  Claude Code and Codex install in the background from their vendors'
  installers. `keep-open`, which the plugin runs every 20 minutes while Orca
  is open, keeps each awake workspace's link and VM up; it needs BoxCompute
  0.272.0.
- A running VM bills your credit by the minute. After Orca quits, its VMs
  stop as idle within about half an hour and keep their files.
- Update with `bxc update` or `npm install --global @boxcompute/cli@latest`.
  The Orca plugin pins this version through `npx`.

### Security

- A private GitHub repository is cloned with `GH_TOKEN`, `GITHUB_TOKEN` or
  `gh auth token`. The token reaches the VM as a file, never in a command's
  arguments or environment (which the VM's logs keep), and is deleted after
  the clone or fetch. Orca's pairing code is read back as a file and deleted,
  never printed by a command on the VM.
- Each workspace's VM and preview IDs are kept in `orca/` beside the CLI's
  credential, mode 0600; no credential is stored there.

## [0.13.0] - 2026-11-16

The retired gVisor options are gone, and the CLI's own guide says where it
keeps its credential.

### CLI users

- `bxc sandbox start` no longer offers `--gvisor` or `--cpu`. BoxCompute
  retired gVisor container sandboxes in October and refuses `vmSandbox:
  false`, so both options already failed at the server. They now fail before
  any request, naming the change; choose a VM size with `--size small|large`.
  Help, the README and the bundled `boxcompute-sandbox` skill no longer show
  them, so coding agents stop trying them.
- The README said the credential lives under `~/.config/boxcompute`. The CLI
  uses `~/boxcompute`, or `$XDG_CONFIG_HOME/boxcompute` when that is set; no
  files move.
- Includes 0.12.1, which was never published to npm: help says a VM can have
  up to three previews.
- Update with `bxc update` or `npm install --global @boxcompute/cli@latest`.
  Scripts that pass `--gvisor` or `--cpu` must drop them.

### Security

- No change to authentication or credential storage.

## [0.12.1] - 2026-11-06

Not published to npm; its change ships in 0.13.0.

### CLI users

- `bxc sandbox preview` help and the README no longer say a VM has at most one
  preview. BoxCompute 0.168.0 lets a VM have up to three at once, one per
  port; the command itself is unchanged and already works with them.

## [0.12.0] - 2026-10-22

Run BoxCompute chats on your own machine with `bxc runner`.

### CLI users

- `bxc runner` connects this machine to BoxCompute over an outbound WebSocket
  and runs the agent's shell and file commands for chats that use the runner,
  in one Docker container per chat (`node:22-bookworm` unless `--image` says
  otherwise). Each chat's `/workspace` is a Docker volume that stays until
  BoxCompute deletes the chat's sandbox.
- Containers stop after 30 minutes without commands (`--idle-stop`, `0` to
  keep them running); the next command starts them again with their files.
- `--dispatch PROGRAM` hands each ensure, exec and delete to your own program
  instead of Docker. The README documents the contract and has a complete
  Docker example.
- The runner reconnects by itself after network failures and server restarts,
  and exits when BoxCompute rejects its token. Ctrl-C stops running commands
  but keeps containers and files.
- Requires Node.js 22 or newer, Docker unless `--dispatch` is used, and a
  BoxCompute server with self-hosted runners (Settings → Runners). Every other
  command still runs on Node.js 20.

### Security

- The runner token is read only from `BOXCOMPUTE_RUNNER_TOKEN`, sent in the
  first WebSocket message rather than a URL or header, never printed, and
  removed from the environment of Docker, containers and dispatch programs.
  Plain `ws://` is refused except to loopback.
- The agent's commands run on this machine with its network access, inside
  containers; BoxCompute approvals still apply. Delete the runner in Settings →
  Runners to revoke its token.

## [0.11.0] - 2026-10-18

Stop a running VM with `bxc sandbox stop SANDBOX_ID`.

### CLI users

- `bxc sandbox stop SANDBOX_ID` stops a running VM's compute billing now and
  keeps its disk and files; `bxc sandbox resume` starts it again. It reports
  whether the VM was running (`stopped` in `--json`), never wakes a stopped VM
  and is safe to repeat. HTTP 409 means it is still starting, stopping or in
  use: run it again in a moment.
- Help, the README, the VM guide and the bundled skill now say that a VM also
  stops by itself 30 minutes after its last resume, exec, file transfer or
  preview, and that status, logs, analytics, costs and work inside the VM do
  not count. They previously said an idle VM billed until deleted.
- Requires BoxCompute server 0.62.0 (`POST /api/v2/sandboxes/{id}/stop`). An
  older server reports that stopping is not supported. Update with
  `bxc update` or `npm install --global @boxcompute/cli@latest` after rollout.

### Security

- Uses the saved credential with the same HTTPS/loopback origin check, refused
  redirects and bounded response reading as `sandbox resume`. The endpoint
  needs the API key's `sandbox:create` scope, like resume.

## [0.10.0] - 2026-10-10

Read remaining credits and wallet history without opening the web app.

### CLI users

- `bxc credits` (or `bxc billing`) shows remaining credit, settled AI/compute
  spending, reservations and running estimates. Unknown estimates stay unknown.
- `bxc billing transactions` pages verified wallet entries with time, kind,
  bucket and cursor filters. Signed amounts distinguish additions from deductions.
- `bxc usage --days 30` reports account activity counts. All commands support
  `--json`, retaining exact integer micro-USD amounts.
- Requires the public billing API and `@boxcompute/sdk` 0.4.0. Update with
  `bxc update` or `npm install --global @boxcompute/cli@latest` after rollout.

### Security

- New commands are read-only, require `usage:read`, never wake compute, and
  preserve the existing credential storage and redirect protections.

## [0.9.0] - 2026-10-09

Resume a stopped sandbox with `bxc sandbox resume SANDBOX_ID`. The existing
VM disk and files stay in place; running compute resumes billing. The command
waits up to 180 seconds for readiness, or returns the receipt with `--no-wait`.
An optional `--idempotency-key` binds retries to the same request. Uncertain
responses never trigger an automatic retry or replacement VM.

The command uses the existing owner-checked public start endpoint and saved
CLI credential. Redirects are refused and credentials stay out of output.

## [0.8.0] - 2026-10-07

Bring the CLI up to date with the public BoxCompute API: browser previews,
identity, costs, analytics, deleted-sandbox history, and the API audit log.

### CLI users

- `bxc sandbox expose` now works from npm installs. Every release since
  `0.7.0` shipped without the native service helper that expose needs, because
  the connection-proxy build deleted it while packaging. `0.7.2` fixed the
  one-hour lease but still had this problem. CI now fails if any native helper
  is missing from the package.
- `bxc sandbox preview SANDBOX_ID --port 3000` opens a one-hour HTTP/WebSocket
  preview URL for a running, network-enabled VM; `--close PREVIEW_ID` closes it
  sooner.
- `bxc whoami` shows the account and API key behind the saved credential.
- `bxc costs` reports settled and in-progress compute cost per sandbox, with
  `--from`, `--to`, and `--api-key` filters. `bxc sandbox costs SANDBOX_ID`
  lists every charged run of one sandbox.
- `bxc sandbox analytics SANDBOX_ID` summarizes lifecycle and operation
  analytics; add `--json` for the full resource time series.
- `bxc deleted list`, `bxc deleted logs DELETED_ID`, and
  `bxc deleted costs DELETED_ID` read the retained history of deleted
  sandboxes.
- `bxc audit` pages the account's API audit log with type, outcome, method,
  API key, resource, and time filters.
- VM documentation now states the 30 GiB thin-provisioned workspace for both
  sizes.
- The CLI now requires `@boxcompute/sdk` 0.3.0. Update with `bxc update` or
  `npm install --global @boxcompute/cli@latest`.

### Security

- Preview URLs are bearer links: anyone holding one can reach the selected VM
  port until it expires after one hour or is closed. The bundled skill tells
  agents to open a preview only when the user asks for a shareable link.
- All new commands are read-only except `sandbox preview`, and every request
  still rejects HTTP redirects so the saved credential is never forwarded to
  another origin.

## [0.7.2] - 2026-10-07

Restore `bxc sandbox expose` against the current BoxCompute service.

### CLI users

- `bxc sandbox expose` works again. Since 2026-09-22 the service has issued
  one-hour service grants, and `0.7.0`–`0.7.1` rejected them with
  "Service access unavailable" before opening any local listener.
- A tunnel now stays open for up to one hour instead of five minutes. It still
  never renews; press Ctrl+C to close it sooner and revoke the grant.
- Update with `bxc update` or `npm install --global @boxcompute/cli@latest`.

### Security

- The local listener still binds only IPv4 loopback, and each grant remains
  tied to the caller, the owned VM, one native client key, and the selected
  ports. The client now accepts only the exact one-hour expiry the service
  issues and refuses any longer deadline.

## [0.7.1] - 2026-09-29

Restore direct execution of npm-installed CLI commands on Unix-like systems.

### CLI users

- `bxc` and `bcompute` installed through npm are executable directly again;
  users no longer need to invoke the generated entry point through `node`.
- Existing affected `0.7.0` installations can be repaired temporarily with
  `chmod u+x "$(npm root -g)/@boxcompute/cli/dist/cli.js"` before updating.

### Security

No security-relevant changes.

## [0.7.0] - 2026-09-21

Forward owned VM services to local loopback and open experimental cooperative SSH.

### CLI users

- Run `bxc sandbox expose SANDBOX_ID --port 3000` to make the VM's port 3000
  available at `127.0.0.1:3000`. Use `--port 8080:80` to map a different local
  port, and repeat `--port` for up to eight services.
- The expose command stays in the foreground for the fixed five-minute lease.
  Press Ctrl+C to close it sooner; run the command again when a fresh lease is
  needed.
- Set `BOXCOMPUTE_ENABLE_SSH=1`, then run `bxc sandbox ssh SANDBOX_ID` on Linux
  or macOS (x64 or arm64) for a short-lived, non-PTY SSH session.
- `--reconnect` exercises one same-envelope reconnect. `--revoke ENDPOINT_ID`
  requests best-effort cleanup after an uncertain client exit.

### Security

- Local listeners bind only IPv4 loopback. Each service grant is tied to the
  caller, the exact owned VM boot, one native client key, and the explicitly
  selected ports. Creation is never retried or renewed.
- Cooperative SSH mutations are never retried, redirects are rejected, response
  bodies are bounded, and local private material is kept in owner-only
  temporary files and removed after the session.
- The npm package includes client-only native binaries for Linux and macOS on
  x64 and arm64.

## [0.6.0] - 2026-09-21

The CLI now drives the public API through the official `@boxcompute/sdk`
instead of its own hand-written HTTP client. Command and flag behavior is
unchanged.

### CLI users

- No configuration or upgrade action beyond `bxc update` (or
  `npm install --global @boxcompute/cli@latest`).
- `sandbox logs` now prints the sandbox ID returned by the v2 contract in its
  summary line; log entries show only the four fields the contract returns
  (timestamp, stream, source, message).
- `sandbox exec` now sends the documented `cwd`, `timeoutSeconds`, and
  `maxOutputBytes` defaults explicitly when the matching flags are omitted;
  results are identical to relying on the server defaults.

### Security

- The CLI still rejects HTTP redirects on every request, so the saved bearer
  credential is never forwarded to a different origin, and request timeouts
  remain bounded by the SDK.

## [0.5.0] - 2026-09-17

Choose a larger VM profile with `bxc sandbox start --size small|large`.

### CLI users

- `bxc sandbox start WORKSPACE_ID` now sends `size` in the create request. The
  default is `--size small` (0.5 CPU, 1024 MiB memory), which matches the
  profile every earlier release created.
- `--size large` requests the 3x profile (1.5 CPU, 3072 MiB memory). It is VM
  only: the gVisor container runtime ignores `small` and rejects `large`
  before contacting the server. VM sizing and `--cpu` remain mutually
  exclusive because `--cpu` selects gVisor.
- Servers that do not know `size` discard it, so an older deployment keeps
  working with the default profile; upgrade the server to use `large`.

### Security

No security-relevant changes.

## [0.4.0] - 2026-09-13

Create VM sandboxes (now the default runtime) and transfer files with the
authenticated CLI.

### CLI users

- Upgrade with `bxc update`. `sandbox start WORKSPACE_ID` uses the server's
  default runtime (VM) and waits up to 180 seconds for a pending sandbox to
  reach running, reporting the sandbox and its state either way.
- `--gvisor` explicitly selects a container sandbox; `--cpu` implies it, since
  only container sandboxes support CPU selection. `--vm` explicitly selects a
  VM and still requires `--idempotency-key`, reused with the same options on
  retry. `--no-wait` returns the creation receipt immediately.
- `sandbox upload SANDBOX_ID LOCAL REMOTE` uploads up to 8 MiB of raw bytes.
  `sandbox download SANDBOX_ID REMOTE LOCAL` follows file cursors to EOF and
  creates a new local file only after the complete download succeeds.
- Creation accepts optional `--name` and `--idempotency-key` for ordinary
  sandboxes too. Status supports `pending`, `expired`, and `vmSandbox`.
- The bundled VM guide and agent skill cover offline tests, recovery, cleanup,
  and Hermes limitations. VM access no longer requires approval.

### Security

- New create/file requests reject redirects and have bounded timeouts. The CLI
  does not automatically retry mutations or replace unavailable VMs.
- Downloads validate range metadata and byte counts, discard partial files on
  failure, and refuse to overwrite existing destinations. Local output has
  owner-only permissions. Uploads are bounded even if the source file grows.

## [0.2.5] - 2026-09-12

Sandbox creation can now request a per-sandbox scheduler CPU allocation.

### CLI users

- Pass `--cpu CPU` to `bxc sandbox start WORKSPACE_ID` to request any value
  from 0.1 through 4 CPUs.
- Omitting `--cpu` preserves the server's default scheduler CPU allocation.

### Security

No security-relevant changes.

## [0.2.4] - 2026-09-09

`bxc sandbox exec` now leaves arguments after `--` entirely to the program
running inside the sandbox.

### CLI users

- Commands such as `bxc sandbox exec SANDBOX_ID -- python --version --json`
  now pass `--version` and `--json` to Python instead of treating them as
  global `bxc` options.
- No configuration changes are required. Upgrade normally with `bxc update`.

### Security

No security-relevant changes.

## [0.2.3] - 2026-09-06

- Added access to retained sandbox logs after runtime deletion.

## [0.2.2] - 2026-09-05

- Added `bxc update` and its `bxc up` alias.

## [0.2.1] - 2026-09-05

- Improved release validation and managed skill updates.

## [0.2.0] - 2026-09-04

- Added the multi-instance Sandbox API v2 commands.

## [0.1.1] - 2026-09-04

- Initial public npm release with browser login and managed agent skills.
