#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { installStdoutGuard, main, type BootIo } from './server.js'

/**
 * **실행 진입점.** 여기만 `process` 를 만진다 — `server.ts` 는 전부 주입으로 받으므로
 * 테스트가 종료·읽기·출력을 다 흔들 수 있다.
 *
 * **`serveStdio` 는 루트가 아니라 `/stdio` 서브패스에 있다**(실측: 루트 89개 export 중
 * 없다). 계획은 어디서 가져오는지 적지 않았다.
 *
 * A단계의 `trust` 서브커맨드(`sentinel-ssh trust add|list|remove`)는 아직 없다 —
 * 그것은 TTY 확인과 지문 표시가 필요해 별도 작업이다. 지금은 인자를 받으면 거절한다.
 * **조용히 무시하면 운영자가 등록했다고 믿는다.**
 */

const io: BootIo = {
  env: process.env,
  homedir,
  readFile: (p) => readFileSync(p, 'utf8'),
  stderr: (s) => process.stderr.write(s),
  exit: (code) => process.exit(code),
}

// 부팅보다 먼저 건다. 조립 중에 의존성이 한 줄이라도 stdout 에 쓰면 전송이 죽는다.
installStdoutGuard()

const args = process.argv.slice(2)
if (args.length > 0) {
  io.stderr(
    `[미구현] 서브커맨드는 아직 없다: ${args.join(' ')}\n` +
      '호스트키 등록(trust add)은 TTY 확인이 필요해 별도로 온다. ' +
      '지금은 인자 없이 실행해 stdio MCP 서버로만 쓴다.\n',
  )
  io.exit(2)
}

const server = new McpServer({ name: 'sentinel-ssh', version: '0.1.0' })

await main(io, {
  registrar: server,
  // **`serveStdio` 는 서버가 아니라 팩토리를 받는다**(실측: McpServerFactory =
  // (ctx) => McpServer). 인스턴스를 그대로 넘기면 타입이 거부한다 — 계획 스니펫은
  // '6. serveStdio' 한 줄이라 이 모양을 적지 않았다.
  // 이 함수는 동기다(실측: await-thenable 이 잡았다). 연결은 여기서 끝나고 이후
  // 프로세스는 전송이 살아 있는 동안 돈다.
  connect: () => {
    serveStdio(() => server)
    return Promise.resolve()
  },
})
