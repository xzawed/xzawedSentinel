#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { createInterface } from 'node:readline'
import type { McpServer } from '@modelcontextprotocol/server'
import { Client } from 'ssh2'
import { auditDirOf, checkAudit, createFileTrustStore, harvestHostKey } from '@sentinel-ssh/core'
import { auditCommand } from './audit-cli.js'
import { bootConfig, main, runCli, type BootIo } from './server.js'
import { connectStdio } from './stdio.js'
import { stateDirOf, stateFileWarnings } from './state-permissions.js'
import { operatorName, trustCommand } from './trust-cli.js'

/**
 * **실행 진입점.** 여기만 `process` 를 만진다 — `server.ts` 는 전부 주입으로 받으므로
 * 테스트가 종료·읽기·출력을 다 흔들 수 있다.
 *
 * **전송 연결은 `stdio.ts` 가 한다**(B-163). SDK 의 두 판 진입점을 여기서 직접 부르지 않는다 —
 * 그 앞의 문을 지나지 않으면 클라이언트가 무엇을 그릴 수 있는지 모르는 채 붙는다.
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
            resolve(line)
            rl.close()
          })
          // 답하기 전에 입력이 끝나면 빈 답이다 — 곧 거절이다(B-171 F162).
          rl.once('close', () => resolve(''))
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
      addedBy: operatorName(userInfo, process.getuid),
    },
  )
}

/** 서버를 띄우지 않고 상태를 읽기만 한다. `trust` 와 같이 stdout 은 쓰지 않는다. 설정은 인자를 본 뒤에 읽는다. */
function runAudit(argv: readonly string[], bio: BootIo): number {
  return auditCommand(argv, bio.stderr, () => {
    const { tenantId } = bootConfig(bio)
    return checkAudit(auditDirOf(stateDirOf(bio.env, bio.homedir())), tenantId)
  })
}

/**
 * **통보 하나가 서버를 죽이지 않는다 (B-165 F339).** stderr 가 닫힌 뒤 쓰면 EPIPE 가 `'error'` 이벤트로
 * 온다 — 쓰는 쪽의 try/catch 는 못 잡는다. 듣는 이가 없으면 프로세스가 죽고 진행 중이던 명령의 `end` 와
 * 터널 닫힘이 감사에서 사라진다. 읽을 사람이 없는 통보보다 그 기록이 중요하다.
 */
process.stderr.on('error', () => undefined)

/**
 * **멈추라는 신호는 이벤트 루프에서 받는다 (B-190).** 기본 처리는 그 자리에서 죽인다 — 감사가 줄을 붙이고
 * 앵커를 옮기기 전이면 줄과 앵커가 갈라진다. 처리기가 있으면 신호는 동기 구간이 끝난 뒤에야 온다.
 *
 * 그다음 전송과 터널을 닫는다 — 하던 명령이 중단되고 그 `end` 가 남는다(B-174). 할 일이 끝나면 저절로 끝나고,
 * `SHUTDOWN_MS` 를 넘기면 끝낸다. 클라이언트 SDK 는 신호 뒤 2초면 강제로 죽인다. 두 번째 신호는 기다리지 않는다.
 * 종료코드는 셸 관례(128 + 신호 번호)다.
 */
const SHUTDOWN_MS = 1_500
/** 새 판에서 도는 것을 끊고 터널을 닫는다. 새 판의 파이프라인은 요청보다 오래 살아 전송을 닫는 것으로는 안 끊긴다(B-164). */
let shutdown = (): void => undefined
let hangUp: (() => void) | undefined
let stopping = false
for (const [signal, code] of [['SIGHUP', 129], ['SIGINT', 130], ['SIGTERM', 143]] as const) {
  process.on(signal, () => {
    if (stopping || hangUp === undefined) process.exit(code)
    stopping = true
    process.exitCode = code
    // 끊기가 먼저다 — 명령의 유예가 그때 돌기 시작한다. 시한은 터널을 다 적은 뒤에 잰다. 그 기록은 감사 잠금을 기다릴 수 있다.
    hangUp()
    shutdown()
    setTimeout(() => process.exit(code), SHUTDOWN_MS).unref()
  })
}

const io: BootIo = {
  env: process.env,
  homedir,
  readFile: (p) => readFileSync(p),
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
 * **`trust` 서브커맨드 (B-89)** 는 불변조건 2 의 유일한 복구 경로다 — `HOST_KEY_UNKNOWN` 의
 * 문장이 안내하는 바로 그 명령이고, 오랫동안 **없었다.**
 * 서버로 뜨지 않는다: 등록은 사람이 지문을 읽고 끝내는 단발 행위다.
 */
await runCli(process.argv.slice(2), io, {
  runTrust: () => runTrust(process.argv.slice(2), io),
  runAudit: () => Promise.resolve(runAudit(process.argv.slice(2), io)),

  // 등록기는 `main` 이 만든다 — 여기서 미리 만들면 가드보다 먼저 생긴다.
  serve: () =>
    main(io, {
      onShutdown: (f) => {
        shutdown = f
      },
      connect: (legacy, modern) => {
        const line = connectStdio({ legacy: legacy as McpServer, modern: modern as McpServer }, {
          warn: (m) => io.stderr(`[전송] ${m}\n`),
          // **`exit` 이 아니라 종료코드만 정한다.** 바로 끝내면 진행 중이던 명령의 결말이 안 남는다.
          broken: () => {
            process.exitCode = 1
          },
          // stdin 이 닫혀도 열린 리스너가 프로세스를 붙잡는다 — 닫을 사람이 없는 터널이 남는다(B-174).
          closed: () => {
            shutdown()
          },
        })
        hangUp = line.hangUp
        return line.started
      },
    }),
})
