#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { Client } from 'ssh2'
import { configPath, createFileTrustStore, harvestHostKey } from '@sentinel-ssh/core'
import { bootConfig, main, type BootIo } from './server.js'
import { trustCommand } from './trust-cli.js'

/**
 * **실행 진입점.** 여기만 `process` 를 만진다 — `server.ts` 는 전부 주입으로 받으므로
 * 테스트가 종료·읽기·출력을 다 흔들 수 있다.
 *
 * **`serveStdio` 는 루트가 아니라 `/stdio` 서브패스에 있다**(실측: 루트 89개 export 중
 * 없다). 계획은 어디서 가져오는지 적지 않았다.
 *
 * **`trust add`·`trust list` 는 착지했다**(B-89). `remove` 는 아직 없다 — 지우는 것은
 * 되돌릴 수 없고 "지웠으니 다시 등록하라" 가 곧 재-TOFU 유도라 별도 판단이 필요하다.
 * 그 밖의 인자는 계속 거절한다. **조용히 무시하면 운영자가 등록했다고 믿는다.**
 */

/**
 * `trust` 를 실물 세계에 붙인다. `trustCommand` 자체는 전부 주입으로 받으므로
 * **여기가 유일하게 `process`·`fs`·`ssh2` 를 만지는 자리**다.
 *
 * 개인키도 에이전트도 쓰지 않는다 — 호스트 키는 인증보다 먼저 오는 KEX 에서 제시되고,
 * `harvestHostKey` 의 수확기는 어떤 키에도 `false` 를 주므로 연결은 반드시 실패한다.
 * **등록 경로에 운영자의 자격 증명을 들이지 않는다.**
 */
async function runTrust(argv: readonly string[], bio: BootIo): Promise<number> {
  const cfg = bootConfig(bio)
  const stateDir = path.join(path.dirname(configPath(bio.env, bio.homedir())), 'state')
  const store = createFileTrustStore(stateDir)
  return trustCommand(
    argv,
    {
      isTty: () => process.stdin.isTTY === true,
      readLine: () =>
        new Promise<string>((resolve) => {
          const rl = createInterface({ input: process.stdin })
          rl.once('line', (line) => {
            rl.close()
            resolve(line)
          })
        }),
      stderr: (s) => process.stderr.write(s),
      // 불변조건 10 — 등록 경로는 stdout 을 쓰지 않는다. 이 자리는 계약을 보이게 둘 뿐이다.
      stdout: () => undefined,
    },
    {
      config: cfg,
      store,
      harvest: (h) =>
        harvestHostKey(new Client(), { host: h.hostname, port: h.port, username: h.username }, {
          signal: AbortSignal.timeout(20_000),
          timeoutMs: 20_000,
        }),
      now: () => new Date(),
      addedBy: `cli:${userInfo().username}`,
    },
  )
}

const io: BootIo = {
  env: process.env,
  homedir,
  readFile: (p) => readFileSync(p, 'utf8'),
  stderr: (s) => process.stderr.write(s),
  exit: (code) => process.exit(code),
}

// stdout 가드는 `main` 이 **가장 먼저** 건다. 여기 두면 아무 테스트도 그것이
// 실제로 걸리는지 못 본다(라운드40 R40-07).

const args = process.argv.slice(2)

/**
 * **`trust` 서브커맨드 (B-89).** 여기가 불변조건 2 의 유일한 복구 경로다 —
 * `exec.ts` 가 미등록 호스트에 대해 안내하는 바로 그 명령이고, 오랫동안 **없었다**.
 *
 * 서버로 뜨지 않는다: 등록은 사람이 지문을 읽고 끝내는 단발 행위다.
 */
if (args[0] === 'trust') {
  io.exit(await runTrust(args, io))
} else if (args.length > 0) {
  io.stderr(
    `[알 수 없는 서브커맨드] ${args.join(' ')}\n` +
      '쓸 수 있는 것: sentinel-ssh trust add <hostId> [--replace] | sentinel-ssh trust list\n' +
      '인자 없이 실행하면 stdio MCP 서버가 된다.\n',
  )
  io.exit(2)
}


await main(io, {
  // 등록기는 `main` 이 만든다 — 여기서 미리 만들면 가드보다 먼저 생긴다.

  // **`serveStdio` 는 서버가 아니라 팩토리를 받는다**(실측: McpServerFactory =
  // (ctx) => McpServer). 인스턴스를 그대로 넘기면 타입이 거부한다 — 계획 스니펫은
  // '6. serveStdio' 한 줄이라 이 모양을 적지 않았다.
  // 이 함수는 동기다(실측: await-thenable 이 잡았다). 연결은 여기서 끝나고 이후
  // 프로세스는 전송이 살아 있는 동안 돈다.
  connect: (registrar) => {
    serveStdio(() => registrar as McpServer)
    return Promise.resolve()
  },
})
