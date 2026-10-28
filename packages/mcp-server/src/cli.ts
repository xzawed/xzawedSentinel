#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { createInterface } from 'node:readline'
import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { Client } from 'ssh2'
import { createFileTrustStore, harvestHostKey } from '@sentinel-ssh/core'
import { bootConfig, main, runCli, type BootIo } from './server.js'
import { stateDirOf, stateFileWarnings } from './state-permissions.js'
import { trustCommand } from './trust-cli.js'

/**
 * **실행 진입점.** 여기만 `process` 를 만진다 — `server.ts` 는 전부 주입으로 받으므로
 * 테스트가 종료·읽기·출력을 다 흔들 수 있다.
 *
 * **`serveStdio` 는 루트가 아니라 `/stdio` 서브패스에 있다**(실측: 루트 89개 export 중
 * 없다). 계획은 어디서 가져오는지 적지 않았다.
 *
 * **`trust add`·`trust list` 는 착지했다**(B-89). `remove` 는 **만들지 않는다**(소유자 결정
 * 2026-09-15 · B-112) — 지우는 문은 재-TOFU 버튼이다. 키 교체의 정직한 경로는 따로 있다:
 * 맨 `trust add` 가 등록된 키와 제시된 키를 **나란히** 보여 주고 거절하며
 * (`trust-cli.ts`), 운영자가 대조한 뒤 `--replace` 로 다시 실행한다.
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
  // **서버 부팅과 같은 점검이다 (B-152).** `trust` 는 `main` 을 거치지 않으므로 여기서 따로
  // 부른다 — 등록이 쓰는 그 신뢰 저장소가 남에게 열려 있으면 등록 직전에 알아야 한다.
  for (const w of stateFileWarnings(bio.env, bio.homedir(), cfg.tenantId)) bio.stderr(`[경고] ${w}\n`)
  const store = createFileTrustStore(stateDirOf(bio.env, bio.homedir()))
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

/**
 * **분기는 `runCli` 가 갖는다 (라운드67 S2-1·S2-2).**
 *
 * 여기 최상위 `if/else if` 로 두면 **아무 테스트도 못 본다** — 실제로 못 봤고,
 * 그 사이에 `trust` 가 부팅 그물 밖으로 새어 있었다. 이 파일은 이제 **무엇을 주입할지**
 * 만 말한다.
 *
 * **`trust` 서브커맨드 (B-89)** 는 불변조건 2 의 유일한 복구 경로다 — `exec.ts` 가
 * 미등록 호스트에 대해 안내하는 바로 그 명령이고, 오랫동안 **없었다.**
 * 서버로 뜨지 않는다: 등록은 사람이 지문을 읽고 끝내는 단발 행위다.
 */
await runCli(process.argv.slice(2), io, {
  runTrust: () => runTrust(process.argv.slice(2), io),

  // 등록기는 `main` 이 만든다 — 여기서 미리 만들면 가드보다 먼저 생긴다.
  serve: () =>
    main(io, {
      // **`serveStdio` 는 서버가 아니라 팩토리를 받는다**(실측: McpServerFactory =
      // (ctx) => McpServer). 인스턴스를 그대로 넘기면 타입이 거부한다 — 계획 스니펫은
      // '6. serveStdio' 한 줄이라 이 모양을 적지 않았다.
      // 이 함수는 동기다(실측: await-thenable 이 잡았다). 연결은 여기서 끝나고 이후
      // 프로세스는 전송이 살아 있는 동안 돈다.
      connect: (registrar) => {
        serveStdio(() => registrar as McpServer)
        return Promise.resolve()
      },
    }),
})
