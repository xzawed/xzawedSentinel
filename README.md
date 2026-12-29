<p align="center">
  <img src="docs/assets/banner-en.svg" width="100%" alt="sentinel-ssh. Let an AI model run commands over SSH, without letting it change what runs. The command is built once, the audit log records a hash of it, and SSH executes those same bytes.">
</p>

<div align="center">

[![CI](https://img.shields.io/github/actions/workflow/status/xzawed/xzawedSentinel/ci.yml?branch=main&style=flat-square&label=CI&labelColor=0B1424)](https://github.com/xzawed/xzawedSentinel/actions/workflows/ci.yml)
![Status: pre-alpha](https://img.shields.io/badge/status-pre--alpha-B23A2C?style=flat-square&labelColor=0B1424)
![Node.js 22.12 or later](https://img.shields.io/badge/node-%3E%3D22.12-0B7A75?style=flat-square&labelColor=0B1424)
![MCP server](https://img.shields.io/badge/MCP-server-0B7A75?style=flat-square&labelColor=0B1424)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-4A5E76?style=flat-square&labelColor=0B1424)](LICENSE)

**English** · [한국어](README.ko.md) · [日本語](README.ja.md)

[Quick start](#quick-start) · [Connect your own servers](#connect-your-own-servers) · [Tools](#tools) · [Security model](#security-model) · [Known limits](#known-limits)

</div>

sentinel-ssh is an [MCP](https://modelcontextprotocol.io) server that lets an AI model run commands on your servers over SSH. You decide in advance which commands may run on their own. Everything else waits for a person to approve it.

The whole design protects one guarantee: **the model cannot change a command after it has been checked.** Each request is copied once and frozen. The policy check, the approval prompt and the command sent over SSH all come from that one copy, and the audit log records a hash of the exact string that runs.

> [!WARNING]
> **This is pre-alpha software. Do not connect it to servers you cannot afford to lose.** One person builds it with AI-assisted review, and nobody independent has audited it. Read [Known limits](#known-limits) before you use it for real work.

## What it does for you

| When you want to | sentinel-ssh |
|:---|:---|
| Let routine checks run unattended | Runs commands that match your allowlist without a prompt. A rule covers the program and every argument, in order |
| Stay in control of everything else | Pauses and asks you. If you decline or do not answer, the command does not run |
| Know what happened | Writes an audit entry before each command runs and another when it ends. Entries are linked by hash, so `audit verify` can find damaged or missing records |
| Reach the right machine | Connects only when the host key matches the one you registered. It never trusts a new key by itself |
| Keep server output from giving orders | Returns output in an envelope marked as untrusted, so the model can tell data from instructions |
| Use a database client or a browser | Opens a tunnel for your own tools, but only to destinations you listed |
| Move a file | Uploads or downloads one file inside directories you chose, and asks every time |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-en-dark.svg">
  <img src="docs/assets/architecture-en-light.svg" width="100%" alt="The AI model works in an MCP client and names a host and a command. sentinel-ssh builds and freezes the command, checks it against your allowlist, asks you when no rule matches, logs the request, runs it over SSH and labels the output untrusted. Configuration, trusted host keys and the audit log stay on your machine.">
</picture>

## Quick start

These steps take you from an empty folder to a working setup. They use a throwaway SSH server in Docker, so none of your own machines are involved. Every block can be pasted as it is.

**You need**

| Tool | Notes |
|:---|:---|
| [Node.js](https://nodejs.org) 22.12 or later | On Windows, use 22.17 or later. Earlier 22.x releases cannot identify files reliably there, and file transfer is refused |
| [Git](https://git-scm.com) and [Docker](https://docs.docker.com/get-docker/) | Docker is only for this trial and for the integration tests |
| `ssh-keygen` | Part of OpenSSH. Included with macOS, Windows and most Linux distributions |
| An MCP client | The steps use [Claude Code](https://code.claude.com/docs). Approval needs a client that supports MCP elicitation forms |

On Linux, the audit log also needs the `flock` command from `util-linux`. Most distributions install it by default.

### 1. Install

```bash
git clone https://github.com/xzawed/xzawedSentinel.git sentinel-ssh
cd sentinel-ssh
npm ci --ignore-scripts
npm run typecheck
```

`npm run typecheck` also builds the server. Stay in this folder for the remaining steps. On Windows, use PowerShell rather than Git Bash, which rewrites paths meant for the container.

### 2. Start a throwaway SSH server

This starts the server on port 2222 of your own machine, creates a key for it, and writes a small configuration to `~/.sentinel-demo`.

<details open>
<summary><b>macOS and Linux</b></summary>

```bash
docker build -q -t sentinel-demo -f test/docker/Dockerfile.sshd test/docker
docker run -d --name sentinel-demo -p 127.0.0.1:2222:22 sentinel-demo
docker exec sentinel-demo sh -c 'until test -s /etc/ssh/ssh_host_ed25519_key.pub; do sleep 1; done'

mkdir -p ~/.sentinel-demo
ssh-keygen -q -t ed25519 -N "" -f ~/.sentinel-demo/id_ed25519
docker cp ~/.sentinel-demo/id_ed25519.pub sentinel-demo:/home/tester/.ssh/authorized_keys
docker exec sentinel-demo sh -c 'chown tester:tester /home/tester/.ssh/authorized_keys && chmod 600 /home/tester/.ssh/authorized_keys'

cat > ~/.sentinel-demo/config.json <<EOF
{
  "tenantId": "local",
  "hosts": [
    {
      "id": "demo",
      "hostname": "127.0.0.1",
      "port": 2222,
      "user": "tester",
      "auth": { "kind": "key", "identityFile": "$HOME/.sentinel-demo/id_ed25519" }
    }
  ],
  "policy": {
    "autoAllow": [
      { "argv0": "uptime", "args": [] },
      { "argv0": "df", "args": [{ "arg": "-h" }] }
    ]
  }
}
EOF
export SENTINEL_SSH_CONFIG="$HOME/.sentinel-demo/config.json"
```

</details>

<details>
<summary><b>Windows (PowerShell)</b></summary>

```powershell
docker build -q -t sentinel-demo -f test/docker/Dockerfile.sshd test/docker
docker run -d --name sentinel-demo -p 127.0.0.1:2222:22 sentinel-demo
docker exec sentinel-demo sh -c 'until test -s /etc/ssh/ssh_host_ed25519_key.pub; do sleep 1; done'

$demo = "$HOME\.sentinel-demo".Replace('\', '/')
New-Item -ItemType Directory -Force $demo | Out-Null
cmd /c 'ssh-keygen -q -t ed25519 -N "" -f "%USERPROFILE%\.sentinel-demo\id_ed25519"'
docker cp "$demo/id_ed25519.pub" sentinel-demo:/home/tester/.ssh/authorized_keys
docker exec sentinel-demo sh -c 'chown tester:tester /home/tester/.ssh/authorized_keys && chmod 600 /home/tester/.ssh/authorized_keys'

$json = @"
{
  "tenantId": "local",
  "hosts": [
    {
      "id": "demo",
      "hostname": "127.0.0.1",
      "port": 2222,
      "user": "tester",
      "auth": { "kind": "key", "identityFile": "$demo/id_ed25519" }
    }
  ],
  "policy": {
    "autoAllow": [
      { "argv0": "uptime", "args": [] },
      { "argv0": "df", "args": [{ "arg": "-h" }] }
    ]
  }
}
"@
[IO.File]::WriteAllText("$demo/config.json", $json)
$env:SENTINEL_SSH_CONFIG = "$demo/config.json"
```

</details>

### 3. Register the host key

The first command reads the real fingerprint from inside the container. The second shows the fingerprint the server presents over the network. If the two match, type `y` and press Enter.

```bash
docker exec sentinel-demo ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
node packages/mcp-server/dist/cli.js trust add demo
```

### 4. Connect your MCP client

<details open>
<summary><b>macOS and Linux</b></summary>

```bash
claude mcp add sentinel-demo -e SENTINEL_SSH_CONFIG="$SENTINEL_SSH_CONFIG" -- node "$PWD/packages/mcp-server/dist/cli.js"
claude mcp list
```

</details>

<details>
<summary><b>Windows (PowerShell)</b></summary>

```powershell
claude mcp add sentinel-demo -e SENTINEL_SSH_CONFIG="$env:SENTINEL_SSH_CONFIG" '--' node "$PWD\packages\mcp-server\dist\cli.js"
claude mcp list
```

</details>

`sentinel-demo` should be listed as connected. Start `claude` in the same folder and continue.

### 5. Try it

| Ask the model | What happens |
|:---|:---|
| `On host demo, run uptime.` | Runs at once. The rule for `uptime` is on the allowlist |
| `On host demo, run whoami.` | An approval prompt appears. Approve it with **이번 한 번만** (this once), and the answer is `tester` |
| `On host demo, delete /tmp/cache.` | An approval prompt appears. Decline it, and nothing runs. If you approved the previous command for the whole session instead, this one runs without asking |

Claude Code may first ask whether the model may use the tool at all. That prompt belongs to Claude Code and is separate from the approval described here.

**Approval prompts and server messages are in Korean for now.** The one for `whoami` begins like this:

```text
wireHash: sha256:de2af0a86a49c1fb60e51eccb2f2693d279b87388a9e42243fb42a3b53081423
호스트 "demo" 에서 실행: "whoami"
사유: "allowlist 에 매칭되는 규칙이 없다"
```

It says: *Run on host "demo": "whoami". Reason: no allowlist rule matches.* The choices are **이번 한 번만** (this once) and **5분간 세션** (allow most commands on this host for five minutes).

### 6. Check the record and clean up

Verify that the audit log is intact:

```bash
node packages/mcp-server/dist/cli.js audit verify
```

An exit code of 0 means the chain is unbroken from the first entry to the last. When you are done, remove everything the trial created:

<details open>
<summary><b>macOS and Linux</b></summary>

```bash
claude mcp remove sentinel-demo
docker rm -f sentinel-demo
docker rmi sentinel-demo
rm -rf ~/.sentinel-demo
unset SENTINEL_SSH_CONFIG
```

</details>

<details>
<summary><b>Windows (PowerShell)</b></summary>

```powershell
claude mcp remove sentinel-demo
docker rm -f sentinel-demo
docker rmi sentinel-demo
Remove-Item -Recurse -Force "$HOME\.sentinel-demo"
Remove-Item Env:SENTINEL_SSH_CONFIG
```

</details>

## Connect your own servers

> [!CAUTION]
> The account you connect with must use `sh`, `bash`, `dash`, `ash` or `zsh` as its login shell. With `csh` or `tcsh`, the command that runs can differ from the one you approved.

**1. Write the configuration.** Change the first three lines, then paste the whole block. An existing configuration is left alone.

<details open>
<summary><b>macOS and Linux</b></summary>

```bash
SSH_HOST=10.0.0.11
SSH_USER=deploy
SSH_KEY="$HOME/.ssh/id_ed25519"

mkdir -p ~/.sentinel-ssh
test -e ~/.sentinel-ssh/config.json || cat > ~/.sentinel-ssh/config.json <<EOF
{
  "tenantId": "local",
  "hosts": [
    {
      "id": "web1",
      "hostname": "$SSH_HOST",
      "port": 22,
      "user": "$SSH_USER",
      "auth": { "kind": "key", "identityFile": "$SSH_KEY" }
    }
  ],
  "policy": {
    "autoAllow": [
      { "argv0": "uptime", "args": [] },
      { "argv0": "df", "args": [{ "arg": "-h" }] },
      { "argv0": "free", "args": [{ "arg": "-m" }] }
    ]
  }
}
EOF
```

</details>

<details>
<summary><b>Windows (PowerShell)</b></summary>

```powershell
$sshHost = "10.0.0.11"
$sshUser = "deploy"
$sshKey = "$HOME\.ssh\id_ed25519".Replace('\', '/')

$dir = "$HOME\.sentinel-ssh"
New-Item -ItemType Directory -Force $dir | Out-Null
$json = @"
{
  "tenantId": "local",
  "hosts": [
    {
      "id": "web1",
      "hostname": "$sshHost",
      "port": 22,
      "user": "$sshUser",
      "auth": { "kind": "key", "identityFile": "$sshKey" }
    }
  ],
  "policy": {
    "autoAllow": [
      { "argv0": "uptime", "args": [] },
      { "argv0": "df", "args": [{ "arg": "-h" }] },
      { "argv0": "free", "args": [{ "arg": "-m" }] }
    ]
  }
}
"@
if (-not (Test-Path "$dir\config.json")) { [IO.File]::WriteAllText("$dir\config.json", $json) }
```

</details>

The key file must not have a passphrase. If yours does, load it into an SSH agent and use `"auth": { "kind": "agent" }` instead.

**2. Register the host key.** On the server's own console, run `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` to see the real fingerprint. Then run this on your machine and compare the two before you type `y`.

```bash
node packages/mcp-server/dist/cli.js trust add web1
```

**3. Add the server to your MCP client.**

<details open>
<summary><b>Claude Code on macOS and Linux</b></summary>

```bash
claude mcp add sentinel-ssh --scope user -- node "$PWD/packages/mcp-server/dist/cli.js"
```

</details>

<details>
<summary><b>Claude Code on Windows (PowerShell)</b></summary>

```powershell
claude mcp add sentinel-ssh --scope user '--' node "$PWD\packages\mcp-server\dist\cli.js"
```

</details>

<details>
<summary><b>Other MCP clients</b></summary>

Many clients read a JSON file like this one. Replace the path with the absolute path to your clone. On Windows, write it with forward slashes.

```json
{
  "mcpServers": {
    "sentinel-ssh": {
      "command": "node",
      "args": ["/absolute/path/to/sentinel-ssh/packages/mcp-server/dist/cli.js"]
    }
  }
}
```

</details>

Clients usually pass only a few environment variables to a server. If you use an SSH agent or keep the configuration somewhere else, add `SSH_AUTH_SOCK` or `SENTINEL_SSH_CONFIG` to the server entry itself. After you edit the configuration, restart the server from your client.

## Tools

| Tool | What it does | Asks for approval |
|:---|:---|:---|
| `ssh_list_hosts` | Lists the configured hosts. Opens no connection | Never |
| `ssh_exec` | Runs one program with a list of arguments | When no allowlist rule matches and no session window covers the request |
| `ssh_exec_shell` | Runs a raw shell script | Always |
| `ssh_tunnel_open` | Opens a local port to a remote service for your own tools, such as `psql` or a browser | Unless you already approved the same destination and that approval is still active |
| `ssh_tunnel_list` | Lists open tunnels | Never |
| `ssh_tunnel_close` | Closes a tunnel and records how many bytes passed through | Never |
| `ssh_upload` | Uploads one local file, replacing a remote file of the same name | Always |
| `ssh_download` | Downloads one remote file. Never overwrites a local one | Always |

Tunnels and transfers are off until you add a `tunnels` or `transfer` section to the configuration. Their limits cannot be widened by approval: a destination or directory you did not list is refused without asking.

The model is not told a tunnel's local port. The server prints it to stderr, where you can read it. It is also in the audit log, so a model that has a shell on your machine could find it there.

## How approval works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/approval-en-dark.svg">
  <img src="docs/assets/approval-en-light.svg" width="100%" alt="A command that exactly matches an allowlist rule runs without asking. Otherwise, if a session window is open for the host, it runs inside the window. Otherwise a person is asked. Approving once runs that command only, approving the session also opens a five-minute window, and declining or not answering means it does not run.">
</picture>

A command that misses the allowlist is not rejected outright. It goes to a person. A refusal, no answer within five minutes, or a client that cannot show the prompt all count as a denial.

**A session window is a real handover.** For five minutes, the model can run other `ssh_exec` commands on that host without asking. Programs known to run their arguments as commands, such as `sh`, `sudo` and `python`, still ask every time. To close the window early, decline any request for that host. Leaving a prompt unanswered does not close it, and declining does not stop commands that are already running or tunnels that are already open.

> [!IMPORTANT]
> **Claude Code shows only the first three lines of an approval prompt** and cuts long lines (measured with version 2.1.358). The end of a command, the `env` values, the server's warnings and an upload's size and SHA-256 can be hidden. Press `Ctrl+O` before you answer to see every argument the model sent. That view does not include the server's own warnings, or an upload's size and SHA-256. If you cannot check something, decline it.

## How a command runs

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pipeline-en-dark.svg">
  <img src="docs/assets/pipeline-en-light.svg" width="100%" alt="Twelve steps in three stages. Decide: resolve, assemble, policy, approve. Seal: vet, epoch, audit.begin. Nothing is sent to the server before this point. Run: execute, truncate, taint, envelope, audit.end.">
</picture>

Four properties carry the design:

| Property | How it is kept |
|:---|:---|
| **Only one place builds a command** | `assemble` quotes the arguments and freezes the result. The SSH adapter passes that string on unchanged |
| **Only one way to be approved for execution** | `vet` keeps its marks in a private `WeakMap`. Other code cannot forge one, whatever its types claim |
| **Nothing runs without a record** | The audit entry is written first. If that write fails, the command does not run |
| **An invalid configuration stops the server** | Patterns with nested repetition, duplicate hosts and paths that are not in plain form are rejected at startup, with the reason on stderr. Other slow patterns and rules for risky programs only produce a warning, so read stderr after every change |

## Configuration

The server reads `~/.sentinel-ssh/config.json` once, at startup. Set `SENTINEL_SSH_CONFIG` to use another file. Unknown keys and comments are rejected.

| Field | Meaning | Default |
|:---|:---|:---|
| `tenantId` | Names the state files. Lowercase letters, digits, `.`, `_` and `-` | `local` |
| `hosts[].id` | The name the model uses for this host | Required |
| `hosts[].hostname`, `port`, `user` | Where to connect, and as whom | Port `22` |
| `hosts[].auth` | `{ "kind": "key", "identityFile": "…" }` or `{ "kind": "agent" }`. Passwords are not supported | Required |
| `hosts[].defaultTimeoutMs` | How long to wait for a result, including the connection | `120000` |
| `hosts[].maxOutputBytes` | How much output to return. Beyond this, the middle is left out | `102400` |
| `policy.autoAllow` | Commands that run without asking | Required, may be empty |
| `tunnels.allowOpen` | Destinations a tunnel may reach | Tunnels off |
| `transfer.localRoot`, `remoteRoots` | Directories that files may move between | Transfers off |

**Allowlist rules match the exact number of arguments.** The rule for `df -h` covers neither `df` nor `df -h /`.

| Argument rule | Matches | Use it for |
|:---|:---|:---|
| `{ "arg": "-h" }` | Exactly this text | Almost everything |
| `{ "pathUnder": "/var/log" }` | A path written under this directory. Symbolic links are not checked | Reading files in a directory that only trusted accounts can write to |
| `{ "argPattern": "[0-9]{1,4}" }` | The whole argument, as a regular expression | Values that really do vary. Do not let the pattern match a leading `-`, or the model can pass options |
| `{ "anyOne": true }` | Any single argument | Rarely. It gives that position to the model |

Tested starting points: [monitoring](examples/monitoring.config.json), [tunnels](examples/tunnel.config.json) and [file transfer](examples/transfer.config.json). They use Linux paths.

Some limits are fixed and cannot be configured:

| Limit | Value |
|:---|:---|
| Commands in progress, including those waiting for approval | 10 per sentinel-ssh process |
| Open tunnels | 8 per sentinel-ssh process |
| Transfers in progress | 2 per sentinel-ssh process |
| Size of one transferred file | 64 MiB |
| Time to answer an approval prompt | 5 minutes |
| Length of a session window | 5 minutes |

## Security model

Ten invariants define the project. Changing any of them needs an explicit decision by the owner. [GOVERNANCE.md](docs/superpowers/GOVERNANCE.md) is the authoritative text (Korean).

| # | Invariant |
|:---|:---|
| 1 | Nothing runs, opens or transfers without an audit entry written first |
| 2 | An unknown, changed or unverifiable host key is a hard failure. Keys are never trusted automatically |
| 3 | If approval cannot be obtained, the answer is no |
| 4 | A command that misses the allowlist goes to a person, unless that person has opened a session window for the host. It is never allowed by default |
| 5 | Setting `cwd` or `env` always requires approval |
| 6 | There is no password authentication |
| 7 | The core package does not depend on MCP |
| 8 | SSH executes exactly what policy checked and the audit log hashed |
| 9 | An invalid configuration stops the server. There is no partial load and no fallback |
| 10 | Nothing but protocol messages is written to stdout |

**Outside the threat model:** anyone who can write to the state directory, and other accounts that can write inside the remote transfer directories. Keep both writable only by the account that needs them. [SECURITY.md](SECURITY.md) lists what counts as a vulnerability and how to report one privately.

## Known limits

- **Risky programs are recognized by name.** Inside a session window, a script that calls a shell itself, or a runner the list does not know, will not ask.
- **Tunnel traffic is not inspected.** The audit log records when a tunnel opened and closed, and how many bytes passed.
- **The audit log detects damage but is not proof.** It has no signature and no external timestamp. Someone who can write to the state directory can rewrite it.
- **Arguments and scripts are recorded as they are.** Do not put secrets in them. For `env`, only the names are recorded.
- **A timeout does not stop the remote command.** The server stops waiting, but the command may keep running.
- **Marking output as untrusted is a signal, not a barrier.** It relies on the model respecting the mark.
- **`ssh2` is still at 1.17.** This code guards against the crashes and freezes we know of.
- **Messages and most documents are in Korean.** The README, [SECURITY.md](SECURITY.md) and [CONTRIBUTING.md](CONTRIBUTING.md) are the exceptions.
- **It is not published to npm.** Do not run `npx sentinel-ssh`. It would download whatever package someone else publishes under that name.

Open work is tracked in the [backlog](docs/superpowers/backlog.md) (Korean).

## Troubleshooting

The server explains problems on stderr. In Claude Code, `claude mcp list` shows whether it started.

| What you see | Cause | What to do |
|:---|:---|:---|
| `CONFIG_INVALID` at startup | The configuration was rejected | Read the lines below it. Each one names a field and the reason |
| `HOST_KEY_UNKNOWN` | The host key is not registered | Compare the fingerprint, then run `trust add` |
| `HOST_KEY_MISMATCH` | The host key has changed | Find out why first. If it is expected, run `trust add` with `--replace` |
| `SSH_CONNECT_FAILED` | No connection, or the login was refused | Read the reason in the message. Check the address, user and key |
| `APPROVAL_UNAVAILABLE` | The prompt could not be shown, or nobody answered in time | Use a client that supports elicitation forms, and answer within five minutes |
| `TOO_MANY_IN_FLIGHT` | Too many requests at once | Answer or decline the prompts that are waiting |
| `AUDIT_WRITE_FAILED` at startup | The audit log is damaged or locked | Do not edit it. Follow section 7 of the [operator guide](docs/operator-guide.md) |

| Command | Purpose |
|:---|:---|
| `node packages/mcp-server/dist/cli.js trust add <host>` | Register a host key after you compare the fingerprint |
| `node packages/mcp-server/dist/cli.js trust list` | Show registered keys |
| `node packages/mcp-server/dist/cli.js audit verify` | Check the whole audit log. Exit code 0 is intact, 1 is broken, 3 means a file is missing or could not be read. Startup checks only the newest file |

State lives next to the configuration file, in `state/`: registered host keys in `<tenantId>.json`, and the audit log in `audit/`.

## Development

```bash
npm ci --ignore-scripts
npm run check
```

`npm run check` runs the type checker, the linter and the unit tests. `npm run test:integration` runs real round trips against `sshd` in Docker. Run it whenever you touch a security boundary, because only a real shell can prove that quoting is correct.

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to propose a change.

## Documentation

| Document | Contents | Language |
|:---|:---|:---|
| [Operator guide](docs/operator-guide.md) | Installation, configuration, tunnels, transfers and recovery in full detail | Korean |
| [SECURITY.md](SECURITY.md) | Scope, private reporting and what happens next | English, Korean |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Setup, checks and pull requests | English, Korean |
| [GOVERNANCE.md](docs/superpowers/GOVERNANCE.md) | Invariants, threat model and roadmap | Korean |
| [Design documents](docs/superpowers/specs/) | Why it is built this way | Korean |
| [Review records](docs/superpowers/reviews/) | Findings from each adversarial review | Korean |
| [WORKFLOW.md](docs/superpowers/WORKFLOW.md) | How work moves from idea to merge | Korean |
| [CLAUDE.md](CLAUDE.md) | Working rules and current progress | Korean |
| [HANDOFF.md](HANDOFF.md) | Verified toolchain and environment notes | Korean |

## License

[Apache License 2.0](LICENSE). Copyright 2026 xzawed.

The banner and diagrams use [IBM Plex](https://github.com/IBM/plex), licensed under the SIL Open Font License 1.1.

<sub>Everything up to the tag `archive/sentinel-v1`, and pull requests up to #28, belongs to a different project that used the same name. sentinel-ssh inherited no code from it.</sub>
