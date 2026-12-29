<p align="center">
  <img src="docs/assets/banner-ja.svg" width="100%" alt="sentinel-ssh。AIにSSHコマンドの実行を任せても、実行される内容は変えさせない。コマンドは一度だけ組み立て、監査ログにはそのハッシュを記録し、SSHはまさにそのバイト列を実行します。">
</p>

<div align="center">

[![CI](https://img.shields.io/github/actions/workflow/status/xzawed/xzawedSentinel/ci.yml?branch=main&style=flat-square&label=CI&labelColor=0B1424)](https://github.com/xzawed/xzawedSentinel/actions/workflows/ci.yml)
![状態: プレアルファ](https://img.shields.io/badge/status-pre--alpha-B23A2C?style=flat-square&labelColor=0B1424)
![Node.js 22.12以降](https://img.shields.io/badge/node-%3E%3D22.12-0B7A75?style=flat-square&labelColor=0B1424)
![MCPサーバー](https://img.shields.io/badge/MCP-server-0B7A75?style=flat-square&labelColor=0B1424)
[![ライセンス: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-4A5E76?style=flat-square&labelColor=0B1424)](LICENSE)

[English](README.md) · [한국어](README.ko.md) · **日本語**

[クイックスタート](#クイックスタート) · [自分のサーバーにつなぐ](#自分のサーバーにつなぐ) · [ツール](#ツール) · [セキュリティモデル](#セキュリティモデル) · [既知の制限](#既知の制限)

</div>

sentinel-sshは、AIモデルがSSH経由でサーバーのコマンドを実行できるようにする[MCP](https://modelcontextprotocol.io)サーバーです。確認なしで実行してよいコマンドは、あらかじめ決めておきます。それ以外のコマンドは、人が承認するまで実行されません。

設計全体で守っている約束は一つです。**検査を終えたコマンドを、モデルが変えることはできません。** 要求は一度だけコピーして固定します。ポリシーの検査、承認画面、SSHで送るコマンドは、すべてその一つのコピーから作られます。監査ログには、実際に実行される文字列のハッシュを記録します。

> [!WARNING]
> **まだプレアルファ版です。失って困るサーバーには接続しないでください。** 一人の開発者がAIによるレビューを受けながら作っており、独立したセキュリティ監査は受けていません。実際の業務で使う前に[既知の制限](#既知の制限)をお読みください。

## できること

| やりたいこと | sentinel-sshの動作 |
|:---|:---|
| 日常的な確認は任せたい | 許可リストに一致するコマンドは、確認なしで実行します。規則はプログラム名とすべての引数を順番どおりに照合します |
| それ以外は自分で判断したい | 実行を止めて確認を求めます。拒否した場合や答えなかった場合は実行しません |
| 何が起きたかを把握したい | コマンドの実行前と終了後に監査ログを残します。記録はハッシュで連結しているため、`audit verify`で破損や欠落を見つけられます |
| 違うサーバーへの接続を防ぎたい | ホスト鍵が登録済みのものと一致したときだけ接続します。初めて見る鍵を自動で信頼することはありません |
| サーバーの出力がモデルへの指示になるのを防ぎたい | 出力に「信頼できない」という印を付けて返します。モデルがデータと指示を区別しやすくなります |
| データベースクライアントやブラウザーを使いたい | 手元のツールのためにトンネルを開きます。接続先は、あらかじめ書いておいたものに限ります |
| ファイルを移したい | 決めておいたディレクトリの中で、ファイルを一つずつ送受信します。毎回確認します |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-ja-dark.svg">
  <img src="docs/assets/architecture-ja-light.svg" width="100%" alt="AIモデルはMCPクライアントで動作し、ホストとコマンドを指定します。sentinel-sshはコマンドを組み立てて固定し、許可リストと照合し、規則になければ利用者に確認し、監査ログに記録してからSSHで実行し、出力を「信頼できない」と示して返します。設定、信頼するホスト鍵、監査ログは手元のPCに保存されます。">
</picture>

## クイックスタート

空のフォルダーから始めて、実際に動く状態まで進めます。Dockerで動かす練習用のSSHサーバーを使うので、お持ちのサーバーには触れません。どのブロックも、そのまま貼り付けて実行できます。

**必要なもの**

| ツール | 補足 |
|:---|:---|
| [Node.js](https://nodejs.org) 22.12以降 | Windowsでは22.17以降を使ってください。それより古い22.xはWindowsでファイルを正しく識別できず、ファイル転送が拒否されます |
| [Git](https://git-scm.com)と[Docker](https://docs.docker.com/get-docker/) | Dockerが必要なのは、この体験と統合テストだけです |
| `ssh-keygen` | OpenSSHに含まれています。macOS、Windows、ほとんどのLinuxディストリビューションに標準で入っています |
| MCPクライアント | 以下の手順では[Claude Code](https://code.claude.com/docs)を使います。承認には、MCPのelicitationフォームに対応したクライアントが必要です |

Linuxでは、監査ログのために`util-linux`の`flock`コマンドも必要です。ほとんどのディストリビューションに標準で入っています。

### 1. インストール

```bash
git clone https://github.com/xzawed/xzawedSentinel.git sentinel-ssh
cd sentinel-ssh
npm ci --ignore-scripts
npm run typecheck
```

`npm run typecheck`はサーバーのビルドも兼ねています。この後の手順も、このフォルダーで進めてください。WindowsではGit BashではなくPowerShellを使ってください。Git Bashは、コンテナーに渡すパスを書き換えてしまいます。

### 2. 練習用のSSHサーバーを起動する

手元のPCの2222番ポートでサーバーを起動し、接続用の鍵を作り、`~/.sentinel-demo`に小さな設定ファイルを書き込みます。

<details open>
<summary><b>macOS、Linux</b></summary>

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
<summary><b>Windows（PowerShell）</b></summary>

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

### 3. ホスト鍵を登録する

最初のコマンドは、コンテナーの中から本物のフィンガープリントを読み取ります。二つ目のコマンドは、サーバーがネットワーク経由で提示するフィンガープリントを表示します。二つが同じなら、`y`を入力してEnterを押してください。

```bash
docker exec sentinel-demo ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
node packages/mcp-server/dist/cli.js trust add demo
```

### 4. MCPクライアントにつなぐ

<details open>
<summary><b>macOS、Linux</b></summary>

```bash
claude mcp add sentinel-demo -e SENTINEL_SSH_CONFIG="$SENTINEL_SSH_CONFIG" -- node "$PWD/packages/mcp-server/dist/cli.js"
claude mcp list
```

</details>

<details>
<summary><b>Windows（PowerShell）</b></summary>

```powershell
claude mcp add sentinel-demo -e SENTINEL_SSH_CONFIG="$env:SENTINEL_SSH_CONFIG" '--' node "$PWD\packages\mcp-server\dist\cli.js"
claude mcp list
```

</details>

一覧で`sentinel-demo`が接続済みになっていれば成功です。同じフォルダーで`claude`を起動して、次に進んでください。

### 5. 試してみる

| モデルへの頼み方 | 起きること |
|:---|:---|
| `demoホストでuptimeを実行して。` | すぐに実行されます。`uptime`の規則が許可リストにあるためです |
| `demoホストでwhoamiを実行して。` | 承認画面が出ます。**이번 한 번만**（今回だけ）で承認すると`tester`と返ります |
| `demoホストの/tmp/cacheを削除して。` | 承認画面が出ます。拒否すると何も実行されません。直前のコマンドをセッションで承認していた場合は、確認なしで実行されます |

Claude Codeが、このツールを使ってよいかを先に尋ねることがあります。それはClaude Code自身の確認で、ここで説明している承認とは別のものです。

**承認画面とサーバーのメッセージは、今のところ韓国語だけです。** `whoami`の承認画面は、次のように始まります。

```text
wireHash: sha256:de2af0a86a49c1fb60e51eccb2f2693d279b87388a9e42243fb42a3b53081423
호스트 "demo" 에서 실행: "whoami"
사유: "allowlist 에 매칭되는 규칙이 없다"
```

意味は「ホスト『demo』で実行: 『whoami』。理由: 許可リストに一致する規則がない」です。選択肢は**이번 한 번만**（今回だけ）と**5분간 세션**（このホストのほとんどのコマンドを5分間許可）の二つです。

### 6. 記録を確認して片付ける

監査ログが無傷であることを確認します。

```bash
node packages/mcp-server/dist/cli.js audit verify
```

終了コードが0なら、最初の記録から最後の記録まで途切れていません。試し終えたら、この体験で作ったものをすべて削除します。

<details open>
<summary><b>macOS、Linux</b></summary>

```bash
claude mcp remove sentinel-demo
docker rm -f sentinel-demo
docker rmi sentinel-demo
rm -rf ~/.sentinel-demo
unset SENTINEL_SSH_CONFIG
```

</details>

<details>
<summary><b>Windows（PowerShell）</b></summary>

```powershell
claude mcp remove sentinel-demo
docker rm -f sentinel-demo
docker rmi sentinel-demo
Remove-Item -Recurse -Force "$HOME\.sentinel-demo"
Remove-Item Env:SENTINEL_SSH_CONFIG
```

</details>

## 自分のサーバーにつなぐ

> [!CAUTION]
> 接続に使うアカウントのログインシェルは、`sh`、`bash`、`dash`、`ash`、`zsh`のいずれかでなければなりません。`csh`や`tcsh`では、承認したものと違うコマンドが実行されることがあります。

**1. 設定ファイルを作ります。** 最初の3行を自分の値に書き換えてから、ブロック全体を貼り付けてください。設定ファイルがすでにある場合は、何も変更しません。

<details open>
<summary><b>macOS、Linux</b></summary>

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
<summary><b>Windows（PowerShell）</b></summary>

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

パスフレーズ付きの鍵ファイルは使えません。鍵にパスフレーズがある場合は、SSHエージェントに登録し、設定には`"auth": { "kind": "agent" }`と書いてください。

**2. ホスト鍵を登録します。** サーバー本体のコンソールで`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`を実行すると、本物のフィンガープリントが分かります。続いて手元のPCで次のコマンドを実行し、二つを見比べてから`y`を入力してください。

```bash
node packages/mcp-server/dist/cli.js trust add web1
```

**3. MCPクライアントにサーバーを追加します。**

<details open>
<summary><b>macOS、LinuxのClaude Code</b></summary>

```bash
claude mcp add sentinel-ssh --scope user -- node "$PWD/packages/mcp-server/dist/cli.js"
```

</details>

<details>
<summary><b>WindowsのClaude Code（PowerShell）</b></summary>

```powershell
claude mcp add sentinel-ssh --scope user '--' node "$PWD\packages\mcp-server\dist\cli.js"
```

</details>

<details>
<summary><b>その他のMCPクライアント</b></summary>

多くのクライアントは、次のようなJSONファイルを読み込みます。パスは、クローンしたフォルダーの絶対パスに置き換えてください。Windowsでもスラッシュ（`/`）で書きます。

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

クライアントがサーバーに渡す環境変数は、たいていごく一部です。SSHエージェントを使う場合や、設定ファイルを別の場所に置く場合は、`SSH_AUTH_SOCK`や`SENTINEL_SSH_CONFIG`をサーバーの項目に直接書いてください。設定を変更したら、クライアントからサーバーを再起動します。

## ツール

| ツール | 機能 | 承認を求めるとき |
|:---|:---|:---|
| `ssh_list_hosts` | 設定済みのホストを一覧表示します。接続はしません | 求めない |
| `ssh_exec` | 一つのプログラムを引数のリストとともに実行します | 一致する許可規則がなく、セッション枠も使えないとき |
| `ssh_exec_shell` | シェルスクリプトをそのまま実行します | 毎回 |
| `ssh_tunnel_open` | `psql`やブラウザーなど手元のツールのために、リモートのサービスにつながるローカルポートを開きます | 同じ接続先への承認がまだ有効な場合を除き、毎回 |
| `ssh_tunnel_list` | 開いているトンネルを一覧表示します | 求めない |
| `ssh_tunnel_close` | トンネルを閉じ、通過したバイト数を記録します | 求めない |
| `ssh_upload` | ローカルのファイルを一つアップロードします。リモートに同名のファイルがあれば置き換えます | 毎回 |
| `ssh_download` | リモートのファイルを一つダウンロードします。ローカルのファイルは上書きしません | 毎回 |

トンネルとファイル転送は、設定に`tunnels`や`transfer`の項目を加えるまで無効です。その範囲は、承認しても広がりません。書いていない接続先やディレクトリは、確認せずに拒否します。

トンネルのローカルポート番号は、モデルには伝えません。サーバーがstderrに出力するので、利用者がそこで確認します。監査ログにも残るため、手元のPCでシェルを使えるモデルなら、そこから見つけることができます。

## 承認の仕組み

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/approval-ja-dark.svg">
  <img src="docs/assets/approval-ja-light.svg" width="100%" alt="許可リストの規則と正確に一致するコマンドは、確認せずに実行します。一致しなければ、そのホストのセッション枠が開いているときに枠の中で実行します。それもなければ人に確認します。今回だけ承認するとこのコマンドだけを実行し、セッションを承認すると5分間の枠も開き、拒否または無回答なら実行しません。">
</picture>

許可リストにないコマンドも、すぐに却下するわけではありません。人に確認します。拒否された場合、5分以内に答えがない場合、クライアントが承認画面を表示できない場合は、いずれも拒否として扱います。

**セッション枠を開くと、実際の権限をモデルに渡すことになります。** 5分間、モデルはそのホストでほかの`ssh_exec`コマンドも確認なしに実行できます。`sh`、`sudo`、`python`のように、引数をコマンドとして実行することが知られているプログラムは、枠の中でも毎回確認します。枠を早く閉じたいときは、そのホストへの要求をどれか一つ拒否してください。答えずに放置しても枠は閉じません。また、拒否しても、実行中のコマンドや開いているトンネルは止まりません。

> [!IMPORTANT]
> **Claude Codeは承認画面の最初の3行しか表示せず**、長い行は途中で切ります（2.1.358で確認）。コマンドの末尾、`env`の値、サーバーからの警告、アップロードするファイルのサイズとSHA-256が隠れることがあります。答える前に`Ctrl+O`を押すと、モデルが送った引数をすべて確認できます。ただし、サーバーが付けた警告、アップロードするファイルのサイズ、SHA-256はそこにも表示されません。確認できないものがあれば、拒否してください。

## コマンドが実行されるまで

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pipeline-ja-dark.svg">
  <img src="docs/assets/pipeline-ja-light.svg" width="100%" alt="三つの区間に分かれた12の段階です。判定はresolve、assemble、policy、approve。封印はvet、epoch、audit.begin。ここまではサーバーに何も送りません。実行はexecute、truncate、taint、envelope、audit.endです。">
</picture>

設計を支える性質は四つです。

| 性質 | 守り方 |
|:---|:---|
| **コマンドを組み立てる場所は一つだけ** | `assemble`が引数を引用符で囲み、結果を固定します。SSHアダプターはその文字列をそのまま渡します |
| **実行の資格を得る道は一つだけ** | `vet`は検査済みの印をモジュール内の`WeakMap`に保管します。ほかのコードは、型をどう偽ってもその印を作れません |
| **記録なしに実行されるものはない** | 監査ログを先に書きます。書き込めなければ、コマンドも実行しません |
| **不正な設定ではサーバーが起動しない** | 繰り返しが入れ子になったパターン、重複したホスト、正規形でないパスは起動時に拒否し、理由をstderrに出力します。そのほかの遅いパターンや、危険なプログラムを許可する規則は警告だけなので、設定を変えるたびにstderrを確認してください |

## 設定

サーバーは起動時に一度だけ`~/.sentinel-ssh/config.json`を読み込みます。別のファイルを使うには`SENTINEL_SSH_CONFIG`を指定します。未知のキーやコメントがあると拒否します。

| 項目 | 意味 | 既定値 |
|:---|:---|:---|
| `tenantId` | 状態ファイルの名前。英小文字、数字、`.`、`_`、`-` | `local` |
| `hosts[].id` | モデルがこのホストを呼ぶときの名前 | 必須 |
| `hosts[].hostname`、`port`、`user` | 接続先とアカウント | ポート`22` |
| `hosts[].auth` | `{ "kind": "key", "identityFile": "…" }`または`{ "kind": "agent" }`。パスワードには対応していません | 必須 |
| `hosts[].defaultTimeoutMs` | 結果を待つ時間。接続にかかる時間も含みます | `120000` |
| `hosts[].maxOutputBytes` | 返す出力の大きさ。超えると中央部分を省略します | `102400` |
| `policy.autoAllow` | 確認なしで実行するコマンド | 必須。空でも可 |
| `tunnels.allowOpen` | トンネルで到達できる接続先 | トンネル無効 |
| `transfer.localRoot`、`remoteRoots` | ファイルを送受信できるディレクトリ | 転送無効 |

**許可規則は、引数の個数まで正確に一致する必要があります。** `df -h`の規則は、`df`にも`df -h /`にも一致しません。

| 引数の規則 | 一致するもの | 使いどころ |
|:---|:---|:---|
| `{ "arg": "-h" }` | 書いたとおりの文字列 | ほとんどの場合 |
| `{ "pathUnder": "/var/log" }` | このディレクトリの下として書かれたパス。シンボリックリンクは確認しません | 信頼できるアカウントだけが書き込めるディレクトリのファイルを読むとき |
| `{ "argPattern": "[0-9]{1,4}" }` | 引数全体が正規表現に一致するもの | 値が本当に変わるとき。`-`で始まる値に一致させないでください。一致すると、モデルがオプションを渡せてしまいます |
| `{ "anyOne": true }` | 任意の引数一つ | ほとんど使いません。その位置をモデルに委ねることになります |

テスト済みの出発点として、[監視](examples/monitoring.config.json)、[トンネル](examples/tunnel.config.json)、[ファイル転送](examples/transfer.config.json)の設定例があります。パスはLinux向けです。

次の上限は固定で、設定では変えられません。

| 上限 | 値 |
|:---|:---|
| 処理中のコマンド（承認待ちを含む） | sentinel-sshのプロセスごとに10件 |
| 開いているトンネル | sentinel-sshのプロセスごとに8本 |
| 進行中のファイル転送 | sentinel-sshのプロセスごとに2件 |
| 転送するファイル一つの大きさ | 64 MiB |
| 承認画面に答えられる時間 | 5分 |
| セッション枠の長さ | 5分 |

## セキュリティモデル

このプロジェクトは、10の不変条件で成り立っています。どれか一つでも変えるには、所有者の明示的な決定が必要です。正本は[GOVERNANCE.md](docs/superpowers/GOVERNANCE.md)（韓国語）です。

| # | 不変条件 |
|:---|:---|
| 1 | 先に監査ログを残さない限り、実行も、トンネルも、転送もしない |
| 2 | ホスト鍵が未知、変更済み、または確認不能なら接続しない。鍵を自動で信頼しない |
| 3 | 承認が得られなければ拒否とする |
| 4 | 許可リストにないコマンドは人に確認する。その人がホストのセッション枠を開いている間は例外とする。既定で許可することはない |
| 5 | `cwd`や`env`を指定した要求には、必ず承認が必要 |
| 6 | パスワード認証はない |
| 7 | コアパッケージはMCPに依存しない |
| 8 | SSHは、ポリシーが検査し、監査ログがハッシュで記録した、まさにそのコマンドを実行する |
| 9 | 設定が不正ならサーバーは停止する。一部だけの読み込みも、ほかの設定での代用もしない |
| 10 | stdoutにはプロトコルのメッセージだけを書く |

**脅威モデルの対象外:** 状態ディレクトリに書き込める人と、リモートの転送ディレクトリの中に書き込めるほかのアカウントです。どちらも、必要なアカウントだけが書き込めるようにしてください。何が脆弱性に当たるか、非公開で報告するにはどうするかは[SECURITY.md](SECURITY.md)にあります。

## 既知の制限

- **危険なプログラムは名前で見分けています。** セッション枠の中では、内部でシェルを呼ぶスクリプトや、一覧にない実行プログラムは確認なしで動きます。
- **トンネルを通る内容は検査しません。** 監査ログに残るのは、トンネルを開いた時刻、閉じた時刻、通過したバイト数です。
- **監査ログは破損を見つけるもので、証明にはなりません。** 署名も外部のタイムスタンプもありません。状態ディレクトリに書き込める人は、記録を書き換えられます。
- **引数とスクリプトはそのまま記録されます。** 秘密の値を入れないでください。`env`は名前だけを記録します。
- **タイムアウトしても、リモートのコマンドは止まりません。** サーバーが待つのをやめるだけで、コマンドは動き続けることがあります。
- **「信頼できない」という表示は合図であり、壁ではありません。** モデルがその表示に従うことが前提です。
- **`ssh2`はまだ1.17です。** 把握しているクラッシュとハングアップには、このコードの中で対策しています。
- **メッセージとほとんどの文書は韓国語です。** READMEのほか、[SECURITY.md](SECURITY.md)と[CONTRIBUTING.md](CONTRIBUTING.md)は英語でも読めます。
- **npmには公開していません。** `npx sentinel-ssh`は実行しないでください。だれかがその名前でパッケージを公開すると、それをダウンロードしてしまいます。

残っている作業は[バックログ](docs/superpowers/backlog.md)（韓国語）で管理しています。

## トラブルシューティング

サーバーは問題の原因をstderrに出力します。Claude Codeでは、`claude mcp list`でサーバーが起動したかどうかを確認できます。

| 表示 | 原因 | 対処 |
|:---|:---|:---|
| 起動時の`CONFIG_INVALID` | 設定が拒否されました | 続く行を読んでください。行ごとに項目と理由が書かれています |
| `HOST_KEY_UNKNOWN` | ホスト鍵が登録されていません | フィンガープリントを見比べてから`trust add`を実行します |
| `HOST_KEY_MISMATCH` | ホスト鍵が変わりました | まず理由を調べてください。予定された変更なら、`trust add`に`--replace`を付けて実行します |
| `SSH_CONNECT_FAILED` | 接続できないか、ログインが拒否されました | メッセージの理由を読み、アドレス、アカウント、鍵を確認します |
| `APPROVAL_UNAVAILABLE` | 承認画面を表示できないか、時間内に答えがありませんでした | elicitationフォームに対応したクライアントを使い、5分以内に答えてください |
| `TOO_MANY_IN_FLIGHT` | 同時の要求が多すぎます | 待っている承認画面で、承認または拒否してください |
| 起動時の`AUDIT_WRITE_FAILED` | 監査ログが破損しているか、ロックされています | 編集しないでください。[運用者ガイド](docs/operator-guide.md)の7節に従ってください |

| コマンド | 用途 |
|:---|:---|
| `node packages/mcp-server/dist/cli.js trust add <host>` | フィンガープリントを見比べたうえで、ホスト鍵を登録します |
| `node packages/mcp-server/dist/cli.js trust list` | 登録済みの鍵を表示します |
| `node packages/mcp-server/dist/cli.js audit verify` | 監査ログ全体を検査します。終了コード0は無傷、1は破損、3はファイルがないか、読み取れなかったことを示します。起動時に検査するのは最新のファイルだけです |

状態は設定ファイルの隣の`state/`に保存されます。登録済みのホスト鍵は`<tenantId>.json`に、監査ログは`audit/`にあります。

## 開発

```bash
npm ci --ignore-scripts
npm run check
```

`npm run check`は型検査、リント、単体テストを実行します。`npm run test:integration`は、Dockerで動かす本物の`sshd`に接続し、コマンドを実際に送受信します。セキュリティ境界に触れたら、必ず実行してください。引用符の処理が正しいことを証明できるのは、本物のシェルだけです。

変更を提案する方法は[CONTRIBUTING.md](CONTRIBUTING.md)にあります。

## 文書

| 文書 | 内容 | 言語 |
|:---|:---|:---|
| [運用者ガイド](docs/operator-guide.md) | インストール、設定、トンネル、ファイル転送、復旧の詳細 | 韓国語 |
| [SECURITY.md](SECURITY.md) | 脆弱性の範囲、非公開での報告方法、報告後の流れ | 英語、韓国語 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 開発環境、検査、プルリクエスト | 英語、韓国語 |
| [GOVERNANCE.md](docs/superpowers/GOVERNANCE.md) | 不変条件、脅威モデル、ロードマップ | 韓国語 |
| [設計文書](docs/superpowers/specs/) | この作りにした理由 | 韓国語 |
| [レビュー記録](docs/superpowers/reviews/) | 敵対的レビューでの指摘事項 | 韓国語 |
| [WORKFLOW.md](docs/superpowers/WORKFLOW.md) | 着想からマージまでの進め方 | 韓国語 |
| [CLAUDE.md](CLAUDE.md) | 作業規則と現在の進み具合 | 韓国語 |
| [HANDOFF.md](HANDOFF.md) | 確認済みのツールのバージョンと環境のメモ | 韓国語 |

## ライセンス

[Apache License 2.0](LICENSE)。Copyright 2026 xzawed.

バナーと図には、SIL Open Font License 1.1で配布されている[IBM Plex](https://github.com/IBM/plex)を使っています。

<sub>タグ`archive/sentinel-v1`までのコミットと#28までのプルリクエストは、同じ名前を使っていた別のプロジェクトのものです。sentinel-sshはそのコードを引き継いでいません。</sub>
