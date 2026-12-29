<p align="center">
  <img src="docs/assets/banner-ko.svg" width="100%" alt="sentinel-ssh. AI에게 SSH 명령 실행을 맡기되, 실행되는 내용은 바꿀 수 없게. 명령은 한 번만 만들고, 감사에는 그 해시를 기록하고, SSH는 바로 그 바이트를 실행합니다.">
</p>

<div align="center">

[![CI](https://img.shields.io/github/actions/workflow/status/xzawed/xzawedSentinel/ci.yml?branch=main&style=flat-square&label=CI&labelColor=0B1424)](https://github.com/xzawed/xzawedSentinel/actions/workflows/ci.yml)
![상태: 프리알파](https://img.shields.io/badge/status-pre--alpha-B23A2C?style=flat-square&labelColor=0B1424)
![Node.js 22.12 이상](https://img.shields.io/badge/node-%3E%3D22.12-0B7A75?style=flat-square&labelColor=0B1424)
![MCP 서버](https://img.shields.io/badge/MCP-server-0B7A75?style=flat-square&labelColor=0B1424)
[![라이선스: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-4A5E76?style=flat-square&labelColor=0B1424)](LICENSE)

[English](README.md) · **한국어** · [日本語](README.ja.md)

[빠른 시작](#빠른-시작) · [내 서버 연결하기](#내-서버-연결하기) · [도구](#도구) · [보안 모델](#보안-모델) · [알려진 한계](#알려진-한계)

</div>

sentinel-ssh는 AI 모델이 SSH로 서버에 명령을 실행하게 해 주는 [MCP](https://modelcontextprotocol.io) 서버입니다. 묻지 않고 실행해도 되는 명령은 미리 정해 둡니다. 그 밖의 명령은 사람이 승인해야 실행됩니다.

설계 전체가 지키는 약속은 하나입니다. **검사가 끝난 명령은 모델이 바꿀 수 없습니다.** 요청은 한 번만 복사해 고정합니다. 정책 검사와 승인 화면, SSH로 보내는 명령은 모두 그 복사본에서 나옵니다. 감사에는 실제로 실행되는 문자열의 해시를 기록합니다.

> [!WARNING]
> **아직 프리알파 단계입니다. 잃으면 안 되는 서버에는 연결하지 마세요.** 한 사람이 AI의 검토를 받아 가며 만들고 있고, 독립된 보안 감사를 받은 적이 없습니다. 실제 업무에 쓰기 전에 [알려진 한계](#알려진-한계)를 읽어 주세요.

## 무엇을 해 주나요

| 하고 싶은 일 | sentinel-ssh가 하는 일 |
|:---|:---|
| 일상적인 점검은 맡겨 두고 싶다 | 허용 목록에 맞는 명령은 묻지 않고 실행합니다. 규칙은 프로그램 이름과 모든 인자를 순서까지 봅니다 |
| 나머지는 직접 판단하고 싶다 | 실행을 멈추고 물어봅니다. 거부하거나 답하지 않으면 실행하지 않습니다 |
| 무슨 일이 있었는지 알고 싶다 | 명령을 실행하기 전과 끝난 뒤에 감사 기록을 남깁니다. 기록은 해시로 이어져 있어 `audit verify`로 손상되거나 빠진 곳을 찾을 수 있습니다 |
| 엉뚱한 서버에 붙는 일을 막고 싶다 | 호스트 키가 등록해 둔 것과 같을 때만 연결합니다. 처음 보는 키를 스스로 믿는 일은 없습니다 |
| 서버의 출력이 모델에게 지시하지 못하게 하고 싶다 | 출력을 신뢰할 수 없다고 표시한 봉투에 담아 돌려줍니다. 모델이 데이터와 지시를 구분하도록 돕습니다 |
| DB 클라이언트나 브라우저를 쓰고 싶다 | 직접 쓰는 도구를 위한 터널을 엽니다. 미리 적어 둔 목적지로만 열립니다 |
| 파일을 옮기고 싶다 | 정해 둔 디렉터리 안에서 파일을 하나씩 올리거나 내려받습니다. 매번 물어봅니다 |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-ko-dark.svg">
  <img src="docs/assets/architecture-ko-light.svg" width="100%" alt="AI 모델은 MCP 클라이언트에서 동작하며 호스트와 명령을 지정합니다. sentinel-ssh는 명령을 만들어 고정하고, 허용 목록과 대조하고, 규칙에 없으면 사용자에게 확인하고, 감사 기록을 남긴 뒤 SSH로 실행하고, 출력을 신뢰 불가로 표시해 돌려줍니다. 설정, 신뢰하는 호스트 키, 감사 기록은 내 PC에 저장됩니다.">
</picture>

## 빠른 시작

빈 폴더에서 시작해 실제로 동작하는 상태까지 갑니다. Docker로 띄우는 연습용 SSH 서버를 쓰므로 가지고 있는 서버는 건드리지 않습니다. 모든 블록은 그대로 붙여 넣으면 됩니다.

**준비물**

| 도구 | 참고 |
|:---|:---|
| [Node.js](https://nodejs.org) 22.12 이상 | Windows에서는 22.17 이상을 쓰세요. 그보다 낮은 22.x는 Windows에서 파일을 정확히 구별하지 못해 파일 전송이 거부됩니다 |
| [Git](https://git-scm.com), [Docker](https://docs.docker.com/get-docker/) | Docker는 이 체험과 통합 테스트에만 필요합니다 |
| `ssh-keygen` | OpenSSH에 들어 있습니다. macOS, Windows, 대부분의 리눅스 배포판에 기본으로 있습니다 |
| MCP 클라이언트 | 아래 예시는 [Claude Code](https://code.claude.com/docs)를 씁니다. 승인하려면 MCP elicitation 양식을 지원하는 클라이언트가 필요합니다 |

리눅스에서는 감사 기록에 `util-linux`의 `flock` 명령도 필요합니다. 대부분의 배포판에 기본으로 설치되어 있습니다.

### 1. 설치

```bash
git clone https://github.com/xzawed/xzawedSentinel.git sentinel-ssh
cd sentinel-ssh
npm ci --ignore-scripts
npm run typecheck
```

`npm run typecheck`가 서버 빌드까지 합니다. 남은 단계도 이 폴더에서 진행하세요. Windows에서는 Git Bash 대신 PowerShell을 쓰세요. Git Bash는 컨테이너에 넘길 경로를 바꿔 버립니다.

### 2. 연습용 SSH 서버 띄우기

내 PC의 2222번 포트에 서버를 띄우고, 접속용 키를 만들고, `~/.sentinel-demo`에 작은 설정 파일을 씁니다.

<details open>
<summary><b>macOS, 리눅스</b></summary>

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

### 3. 호스트 키 등록하기

첫 번째 명령은 컨테이너 안에서 진짜 지문을 읽습니다. 두 번째 명령은 서버가 네트워크로 내놓는 지문을 보여 줍니다. 둘이 같으면 `y`를 입력하고 Enter를 누르세요.

```bash
docker exec sentinel-demo ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
node packages/mcp-server/dist/cli.js trust add demo
```

### 4. MCP 클라이언트에 연결하기

<details open>
<summary><b>macOS, 리눅스</b></summary>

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

목록에 `sentinel-demo`가 연결된 상태로 나오면 됩니다. 같은 폴더에서 `claude`를 실행하고 계속하세요.

### 5. 써 보기

| 모델에게 할 말 | 일어나는 일 |
|:---|:---|
| `demo 호스트에서 uptime을 실행해 줘.` | 바로 실행됩니다. `uptime` 규칙이 허용 목록에 있습니다 |
| `demo 호스트에서 whoami를 실행해 줘.` | 승인 화면이 뜹니다. **이번 한 번만**으로 승인하면 `tester`라는 답이 돌아옵니다 |
| `demo 호스트에서 /tmp/cache를 지워 줘.` | 승인 화면이 뜹니다. 거부하면 아무것도 실행되지 않습니다. 앞에서 세션으로 승인했다면 이 명령은 묻지 않고 실행됩니다 |

Claude Code가 이 도구를 써도 되는지 먼저 물을 수 있습니다. 그것은 Claude Code의 확인 절차이고, 여기서 말하는 승인과는 별개입니다.

**승인 화면과 서버 메시지는 아직 한국어로만 나옵니다.** `whoami`의 승인 화면은 이렇게 시작합니다.

```text
wireHash: sha256:de2af0a86a49c1fb60e51eccb2f2693d279b87388a9e42243fb42a3b53081423
호스트 "demo" 에서 실행: "whoami"
사유: "allowlist 에 매칭되는 규칙이 없다"
```

선택지는 **이번 한 번만**과 **5분간 세션** 두 가지입니다. 세션을 고르면 5분 동안 이 호스트의 명령을 대부분 묻지 않고 실행합니다.

### 6. 기록 확인하고 정리하기

감사 기록이 온전한지 확인합니다.

```bash
node packages/mcp-server/dist/cli.js audit verify
```

종료 코드가 0이면 첫 기록부터 마지막 기록까지 끊긴 곳이 없다는 뜻입니다. 다 써 봤다면 체험하면서 만든 것을 모두 지웁니다.

<details open>
<summary><b>macOS, 리눅스</b></summary>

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

## 내 서버 연결하기

> [!CAUTION]
> 접속 계정의 로그인 셸은 `sh`, `bash`, `dash`, `ash`, `zsh` 가운데 하나여야 합니다. `csh`나 `tcsh`에서는 승인한 것과 다른 명령이 실행될 수 있습니다.

**1. 설정 파일을 만듭니다.** 처음 세 줄을 내 값으로 바꾼 뒤 블록 전체를 붙여 넣으세요. 설정 파일이 이미 있으면 건드리지 않습니다.

<details open>
<summary><b>macOS, 리눅스</b></summary>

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

암호가 걸린 키 파일은 쓸 수 없습니다. 키에 암호가 있다면 SSH 에이전트에 등록하고 설정에는 `"auth": { "kind": "agent" }`를 쓰세요.

**2. 호스트 키를 등록합니다.** 서버 자체의 콘솔에서 `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`를 실행하면 진짜 지문이 나옵니다. 그다음 내 PC에서 아래 명령을 실행하고, 두 지문을 비교한 뒤에 `y`를 입력하세요.

```bash
node packages/mcp-server/dist/cli.js trust add web1
```

**3. MCP 클라이언트에 서버를 추가합니다.**

<details open>
<summary><b>macOS, 리눅스의 Claude Code</b></summary>

```bash
claude mcp add sentinel-ssh --scope user -- node "$PWD/packages/mcp-server/dist/cli.js"
```

</details>

<details>
<summary><b>Windows의 Claude Code (PowerShell)</b></summary>

```powershell
claude mcp add sentinel-ssh --scope user '--' node "$PWD\packages\mcp-server\dist\cli.js"
```

</details>

<details>
<summary><b>다른 MCP 클라이언트</b></summary>

많은 클라이언트가 아래와 같은 JSON 파일을 읽습니다. 경로는 내려받은 폴더의 절대 경로로 바꾸세요. Windows에서도 슬래시(`/`)로 적습니다.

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

클라이언트는 대개 환경 변수를 몇 개만 서버에 넘깁니다. SSH 에이전트를 쓰거나 설정 파일을 다른 곳에 두었다면 `SSH_AUTH_SOCK`이나 `SENTINEL_SSH_CONFIG`를 서버 항목에 직접 적어야 합니다. 설정을 고친 뒤에는 클라이언트에서 서버를 다시 시작하세요.

## 도구

| 도구 | 하는 일 | 승인을 묻는 때 |
|:---|:---|:---|
| `ssh_list_hosts` | 설정된 호스트를 보여 줍니다. 서버에 연결하지 않습니다 | 묻지 않음 |
| `ssh_exec` | 프로그램 하나를 인자 목록과 함께 실행합니다 | 맞는 허용 규칙이 없고, 세션 창으로도 실행할 수 없을 때 |
| `ssh_exec_shell` | 셸 스크립트를 그대로 실행합니다 | 항상 |
| `ssh_tunnel_open` | `psql`이나 브라우저처럼 직접 쓰는 도구를 위해 원격 서비스로 가는 로컬 포트를 엽니다 | 항상. 단, 같은 목적지에 대한 이전 승인이 아직 유효하면 묻지 않음 |
| `ssh_tunnel_list` | 열린 터널을 보여 줍니다 | 묻지 않음 |
| `ssh_tunnel_close` | 터널을 닫고 오간 바이트 수를 기록합니다 | 묻지 않음 |
| `ssh_upload` | 로컬 파일 하나를 올립니다. 원격에 같은 이름이 있으면 바꿉니다 | 항상 |
| `ssh_download` | 원격 파일 하나를 내려받습니다. 로컬 파일을 덮어쓰지 않습니다 | 항상 |

터널과 파일 전송은 설정에 `tunnels`나 `transfer` 절을 넣어야 켜집니다. 그 범위는 승인으로도 넓힐 수 없습니다. 적어 두지 않은 목적지나 디렉터리는 묻지 않고 거부합니다.

터널의 로컬 포트 번호는 모델에게 알려 주지 않습니다. 서버가 stderr에 적으므로 사용자가 거기서 확인합니다. 감사 기록에도 남기 때문에, 내 PC의 셸을 쓸 수 있는 모델이라면 거기서 찾을 수 있습니다.

## 승인은 이렇게 동작합니다

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/approval-ko-dark.svg">
  <img src="docs/assets/approval-ko-light.svg" width="100%" alt="허용 목록의 규칙과 정확히 맞는 명령은 묻지 않고 실행합니다. 아니면 그 호스트에 열린 세션 창이 있을 때 창 안에서 실행합니다. 그것도 아니면 사람에게 묻습니다. 이번 한 번만 승인하면 이 명령만 실행하고, 세션을 승인하면 5분간 창도 열며, 거부하거나 답하지 않으면 실행하지 않습니다.">
</picture>

허용 목록에 없는 명령이라고 바로 거절하지는 않습니다. 사람에게 물어봅니다. 거부했거나, 5분 안에 답이 없거나, 클라이언트가 승인 화면을 띄우지 못하면 모두 거부로 처리합니다.

**세션 창을 열면 모델에게 실제로 권한을 넘기게 됩니다.** 5분 동안 모델은 그 호스트에서 다른 `ssh_exec` 명령도 묻지 않고 실행할 수 있습니다. `sh`, `sudo`, `python`처럼 인자를 다시 명령으로 실행하는 것으로 알려진 프로그램은 창 안에서도 매번 묻습니다. 창을 일찍 닫으려면 그 호스트의 요청을 아무거나 하나 거부하세요. 답하지 않는 것으로는 닫히지 않습니다. 거부해도 이미 실행 중인 명령과 이미 열린 터널은 멈추지 않습니다.

> [!IMPORTANT]
> **Claude Code는 승인 화면의 처음 세 줄만 보여 주고** 긴 줄은 자릅니다(2.1.358에서 확인). 명령의 끝부분, `env`의 값, 서버의 경고, 올릴 파일의 크기와 SHA-256이 가려질 수 있습니다. 답하기 전에 `Ctrl+O`를 누르면 모델이 보낸 인자를 모두 볼 수 있습니다. 다만 서버가 붙인 경고와 올릴 파일의 크기, SHA-256은 거기에도 나오지 않습니다. 확인하지 못한 것이 있으면 거부하세요.

## 명령 하나가 실행되기까지

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pipeline-ko-dark.svg">
  <img src="docs/assets/pipeline-ko-light.svg" width="100%" alt="세 구간의 열두 단계입니다. 판정은 resolve, assemble, policy, approve. 봉인은 vet, epoch, audit.begin. 여기까지는 서버로 아무것도 보내지 않습니다. 실행은 execute, truncate, taint, envelope, audit.end입니다.">
</picture>

설계를 떠받치는 성질은 네 가지입니다.

| 성질 | 지키는 방법 |
|:---|:---|
| **명령을 만드는 곳은 한 곳뿐이다** | `assemble`이 인자를 따옴표로 묶고 결과를 고정합니다. SSH 어댑터는 그 문자열을 그대로 넘깁니다 |
| **실행 자격을 얻는 길은 하나뿐이다** | `vet`은 표시를 모듈 안의 `WeakMap`에 보관합니다. 다른 코드는 타입을 어떻게 속여도 그 표시를 만들 수 없습니다 |
| **기록 없이 실행되는 것은 없다** | 감사 기록을 먼저 씁니다. 쓰지 못하면 명령도 실행하지 않습니다 |
| **잘못된 설정으로는 서버가 뜨지 않는다** | 반복이 중첩된 패턴, 중복된 호스트, 정규형이 아닌 경로는 시작할 때 거부하고 이유를 stderr에 적습니다. 그 밖의 느린 패턴이나 위험한 프로그램을 허용하는 규칙은 경고만 하므로, 설정을 고칠 때마다 stderr를 확인하세요 |

## 설정

서버는 시작할 때 `~/.sentinel-ssh/config.json`을 한 번 읽습니다. 다른 파일을 쓰려면 `SENTINEL_SSH_CONFIG`를 지정하세요. 모르는 키나 주석이 있으면 거부합니다.

| 항목 | 뜻 | 기본값 |
|:---|:---|:---|
| `tenantId` | 상태 파일의 이름. 영문 소문자, 숫자, `.`, `_`, `-` | `local` |
| `hosts[].id` | 모델이 이 호스트를 부르는 이름 | 필수 |
| `hosts[].hostname`, `port`, `user` | 접속할 주소와 계정 | 포트 `22` |
| `hosts[].auth` | `{ "kind": "key", "identityFile": "…" }` 또는 `{ "kind": "agent" }`. 비밀번호는 지원하지 않습니다 | 필수 |
| `hosts[].defaultTimeoutMs` | 결과를 기다리는 시간. 연결 시간도 들어갑니다 | `120000` |
| `hosts[].maxOutputBytes` | 돌려줄 출력의 크기. 넘으면 가운데를 생략합니다 | `102400` |
| `policy.autoAllow` | 묻지 않고 실행할 명령 | 필수. 비워 둘 수 있음 |
| `tunnels.allowOpen` | 터널로 닿을 수 있는 목적지 | 터널 꺼짐 |
| `transfer.localRoot`, `remoteRoots` | 파일을 주고받을 수 있는 디렉터리 | 전송 꺼짐 |

**허용 규칙은 인자의 개수까지 정확히 맞아야 합니다.** `df -h` 규칙은 `df`에도, `df -h /`에도 맞지 않습니다.

| 인자 규칙 | 맞는 것 | 쓰는 곳 |
|:---|:---|:---|
| `{ "arg": "-h" }` | 적힌 글자 그대로 | 거의 모든 경우 |
| `{ "pathUnder": "/var/log" }` | 이 디렉터리 아래로 적힌 경로. 심볼릭 링크는 확인하지 않습니다 | 믿을 수 있는 계정만 쓸 수 있는 디렉터리의 파일을 읽을 때 |
| `{ "argPattern": "[0-9]{1,4}" }` | 정규식과 전체가 일치하는 인자 | 정말로 값이 달라질 때. `-`로 시작하는 값이 맞지 않게 하세요. 맞으면 모델이 옵션을 넘길 수 있습니다 |
| `{ "anyOne": true }` | 아무 인자나 하나 | 거의 쓰지 않습니다. 그 자리를 모델에게 맡기는 것입니다 |

테스트를 거친 출발점으로 [모니터링](examples/monitoring.config.json), [터널](examples/tunnel.config.json), [파일 전송](examples/transfer.config.json) 예제가 있습니다. 경로는 리눅스 기준입니다.

아래 한도는 고정되어 있어 설정으로 바꿀 수 없습니다.

| 한도 | 값 |
|:---|:---|
| 처리 중인 명령(승인을 기다리는 것 포함) | sentinel-ssh 프로세스마다 10개 |
| 열린 터널 | sentinel-ssh 프로세스마다 8개 |
| 진행 중인 파일 전송 | sentinel-ssh 프로세스마다 2개 |
| 전송하는 파일 하나의 크기 | 64 MiB |
| 승인 화면에 답할 수 있는 시간 | 5분 |
| 세션 창의 길이 | 5분 |

## 보안 모델

이 프로젝트를 규정하는 불변조건은 열 가지입니다. 하나라도 바꾸려면 소유자가 명시적으로 결정해야 합니다. 정본은 [GOVERNANCE.md](docs/superpowers/GOVERNANCE.md)입니다.

| # | 불변조건 |
|:---|:---|
| 1 | 감사 기록을 먼저 남기지 않으면 실행도, 터널도, 전송도 없다 |
| 2 | 호스트 키를 모르거나, 바뀌었거나, 확인할 수 없으면 연결하지 않는다. 키를 자동으로 믿지 않는다 |
| 3 | 승인을 받을 수 없으면 거부다 |
| 4 | 허용 목록에 없는 명령은 사람에게 묻는다. 그 사람이 호스트에 세션 창을 열어 둔 동안은 예외다. 기본으로 허용하는 일은 없다 |
| 5 | `cwd`나 `env`를 지정한 요청은 언제나 승인이 필요하다 |
| 6 | 비밀번호 인증은 없다 |
| 7 | 핵심 패키지는 MCP에 의존하지 않는다 |
| 8 | SSH는 정책이 검사하고 감사가 해시로 기록한 바로 그 명령을 실행한다 |
| 9 | 설정이 잘못되면 서버가 멈춘다. 일부만 읽거나 다른 설정으로 대신하지 않는다 |
| 10 | stdout에는 프로토콜 메시지만 쓴다 |

**위협 모델 밖:** 상태 디렉터리에 쓸 수 있는 사람, 그리고 원격 전송 디렉터리 안에 쓸 수 있는 다른 계정입니다. 두 곳 모두 꼭 필요한 계정만 쓸 수 있게 두세요. 무엇이 취약점인지, 어떻게 비공개로 신고하는지는 [SECURITY.md](SECURITY.md)에 있습니다.

## 알려진 한계

- **위험한 프로그램은 이름으로 알아봅니다.** 세션 창이 열려 있으면, 내부에서 셸을 부르는 스크립트나 목록에 없는 실행기가 묻지 않고 실행됩니다.
- **터널로 오가는 내용은 검사하지 않습니다.** 감사 기록에는 터널을 연 때와 닫은 때, 오간 바이트 수가 남습니다.
- **감사 기록은 손상을 찾아낼 뿐, 증거가 되지는 않습니다.** 서명도 외부 시각 인증도 없습니다. 상태 디렉터리에 쓸 수 있는 사람은 기록을 다시 쓸 수 있습니다.
- **인자와 스크립트는 그대로 기록됩니다.** 비밀 값을 넣지 마세요. `env`는 이름만 기록합니다.
- **시간 제한이 원격 명령을 멈추지는 않습니다.** 서버가 기다리기를 그만둘 뿐, 명령은 계속 돌 수 있습니다.
- **신뢰할 수 없다는 표시는 신호일 뿐 차단막이 아닙니다.** 모델이 그 표시를 따라야 효과가 있습니다.
- **`ssh2`는 아직 1.17입니다.** 우리가 아는 비정상 종료와 멈춤은 이 코드에서 막아 두었습니다.
- **메시지와 대부분의 문서가 한국어입니다.** README, [SECURITY.md](SECURITY.md), [CONTRIBUTING.md](CONTRIBUTING.md)는 다른 언어로도 읽을 수 있습니다.
- **npm에 올리지 않았습니다.** `npx sentinel-ssh`를 실행하지 마세요. 누군가 그 이름으로 패키지를 올리면 그것을 내려받게 됩니다.

남은 일은 [백로그](docs/superpowers/backlog.md)에서 관리합니다.

## 문제 해결

서버는 문제의 원인을 stderr에 적습니다. Claude Code에서는 `claude mcp list`로 서버가 떴는지 볼 수 있습니다.

| 보이는 것 | 원인 | 할 일 |
|:---|:---|:---|
| 시작할 때 `CONFIG_INVALID` | 설정이 거부되었습니다 | 아래에 이어지는 줄을 읽으세요. 줄마다 항목과 이유가 나옵니다 |
| `HOST_KEY_UNKNOWN` | 호스트 키가 등록되지 않았습니다 | 지문을 비교한 뒤 `trust add`를 실행하세요 |
| `HOST_KEY_MISMATCH` | 호스트 키가 바뀌었습니다 | 이유부터 알아보세요. 예정된 변경이면 `trust add`에 `--replace`를 붙입니다 |
| `SSH_CONNECT_FAILED` | 연결하지 못했거나 로그인이 거부되었습니다 | 메시지의 이유를 읽고 주소, 계정, 키를 확인하세요 |
| `APPROVAL_UNAVAILABLE` | 승인 화면을 띄우지 못했거나 제때 답이 없었습니다 | elicitation 양식을 지원하는 클라이언트를 쓰고 5분 안에 답하세요 |
| `TOO_MANY_IN_FLIGHT` | 한꺼번에 들어온 요청이 너무 많습니다 | 기다리고 있는 승인 화면에서 승인하거나 거부하세요 |
| 시작할 때 `AUDIT_WRITE_FAILED` | 감사 기록이 손상되었거나 잠겨 있습니다 | 직접 편집하지 마세요. [운영자 가이드](docs/operator-guide.md) 7절을 따르세요 |

| 명령 | 쓰임 |
|:---|:---|
| `node packages/mcp-server/dist/cli.js trust add <host>` | 지문을 비교한 뒤 호스트 키를 등록합니다 |
| `node packages/mcp-server/dist/cli.js trust list` | 등록된 키를 보여 줍니다 |
| `node packages/mcp-server/dist/cli.js audit verify` | 감사 기록 전체를 검사합니다. 종료 코드 0은 온전함, 1은 깨짐, 3은 파일이 없거나 읽지 못했다는 뜻입니다. 서버가 시작할 때는 가장 최근 파일만 검사합니다 |

상태는 설정 파일 옆의 `state/`에 저장됩니다. 등록한 호스트 키는 `<tenantId>.json`에, 감사 기록은 `audit/`에 있습니다.

## 개발

```bash
npm ci --ignore-scripts
npm run check
```

`npm run check`는 타입 검사, 린트, 단위 테스트를 실행합니다. `npm run test:integration`은 Docker로 띄운 진짜 `sshd`를 상대로 명령을 주고받습니다. 보안 경계를 건드렸다면 반드시 돌리세요. 따옴표 처리가 맞는지는 진짜 셸만 증명할 수 있습니다.

변경을 제안하는 방법은 [CONTRIBUTING.md](CONTRIBUTING.md)에 있습니다.

## 문서

| 문서 | 내용 | 언어 |
|:---|:---|:---|
| [운영자 가이드](docs/operator-guide.md) | 설치, 설정, 터널, 파일 전송, 복구를 자세히 다룹니다 | 한국어 |
| [SECURITY.md](SECURITY.md) | 취약점의 범위, 비공개 신고 방법, 신고 뒤의 절차 | 영어, 한국어 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 개발 환경, 검사, PR | 영어, 한국어 |
| [GOVERNANCE.md](docs/superpowers/GOVERNANCE.md) | 불변조건, 위협 모델, 로드맵 | 한국어 |
| [설계 문서](docs/superpowers/specs/) | 이렇게 만든 이유 | 한국어 |
| [검토 기록](docs/superpowers/reviews/) | 적대적 검토에서 나온 지적 사항 | 한국어 |
| [WORKFLOW.md](docs/superpowers/WORKFLOW.md) | 아이디어가 병합되기까지의 과정 | 한국어 |
| [CLAUDE.md](CLAUDE.md) | 작업 규칙과 지금의 진행 상황 | 한국어 |
| [HANDOFF.md](HANDOFF.md) | 확인된 도구 버전과 환경 메모 | 한국어 |

## 라이선스

[Apache License 2.0](LICENSE). Copyright 2026 xzawed.

배너와 다이어그램에는 SIL Open Font License 1.1로 배포되는 [IBM Plex](https://github.com/IBM/plex)를 썼습니다.

<sub>태그 `archive/sentinel-v1`까지의 커밋과 #28까지의 PR은 같은 이름을 썼던 다른 프로젝트의 것입니다. sentinel-ssh는 그 코드를 이어받지 않았습니다.</sub>
