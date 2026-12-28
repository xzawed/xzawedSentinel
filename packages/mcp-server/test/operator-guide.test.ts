import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ProtocolErrorCode } from '@modelcontextprotocol/server'
import { describe, expect, it } from 'vitest'
import {
  APPROVAL_TIMEOUT_MS,
  MAX_COMMANDS_IN_FLIGHT,
  MAX_CONCURRENT_TRANSFERS,
  MAX_TRANSFER_BYTES,
  MAX_TRANSFER_PATH_CHARS,
  MAX_TUNNELS,
  SentinelError,
  createPolicyEngine,
  parseConfig,
} from '@sentinel-ssh/core'
import { ALL_TOOLS, createFailureNotifier } from '../src/register.js'
import { TUNNEL_CONNECT_TIMEOUT_MS } from '../src/server.js'

/**
 * **운영자 가이드가 있는 것을 없다고 말하지 않는다.**
 *
 * README 에는 그 게이트가 있는데([B-102], `doc-integrity.test.ts`) **운영자 가이드에는
 * 없었다.** 그리고 실제로 썩었다 — 2026-09-13 실측:
 *
 *     | **안 된다** | … 셸 스크립트 · 파일 전송 · 포트 포워딩 · `trust add` CLI |
 *
 * 그 시점에 `ssh_exec_shell` · `ssh_tunnel_open`/`close`/`list` 가 **전부 등록돼 있었고**
 * `trust add` 도 있었다. 운영자가 읽는 유일한 문서가 **제품의 절반이 없다고 말한** 것이다.
 *
 * ⚠ **이 게이트는 `core` 쪽에 둘 수 없다.** 툴 목록이 `mcp-server` 에 있고 `core` 테스트가
 * 그것을 import 하면 패키지 경계가 뒤집힌다(불변조건 7 과 같은 방향) — `error-codes.test.ts`
 * 를 이쪽에도 세운 것과 같은 이유다.
 *
 * 좁게 잡는다: **"안 된다" 칸에 실재하는 툴 이름이 있으면 빨강.** 내용 동기 전반은 여전히
 * 판단이고 [B-75] 가 진다. 기계가 세는 자리를 하나 만드는 것이, 판단에 맡겨 놓쳐 온 것보다 낫다.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../../..')
const GUIDE = path.join(ROOT, 'docs/operator-guide.md')

const body = (): string => readFileSync(GUIDE, 'utf8')

/**
 * "안 된다" 행과 그 **이어지는 칸**(`| | … |`)을 모은다.
 *
 * 표는 이어붙일 수 있으므로 첫 줄만 보면 다음 사람이 이어 붙인 줄을 놓친다 —
 * 그것이 이 게이트가 막으려는 실수와 정확히 같은 형태다.
 */
const unavailableRows = (text = body()): string[] => {
  const out: string[] = []
  let inBlock = false
  for (const line of text.split('\n')) {
    if (/^\|\s*\*\*안 된다\*\*\s*\|/.test(line)) {
      inBlock = true
      out.push(line)
      continue
    }
    if (inBlock) {
      // `| | … |` 만 이어지는 칸이다. 다른 행이나 표 밖이면 블록이 끝났다.
      if (/^\|\s*\|/.test(line)) out.push(line)
      else inBlock = false
    }
  }
  return out
}

/** 「안 된다」 칸에 이름이 적힌, 실제로 등록된 툴. */
const lyingIn = (text = body()): string[] => {
  const rows = unavailableRows(text).join('\n')
  return ALL_TOOLS.map((t) => t.name).filter((n) => rows.includes(n))
}

describe('운영자 가이드 — 있는 것을 없다고 말하지 않는다', () => {
  it('열거가 공허하지 않다 — 유도가 조용히 0건이 되는 것을 막는다', () => {
    // 파싱 게이트의 기본 실패 모드는 "뚫림" 이 아니라 **조용한 초록**이다.
    expect(ALL_TOOLS.length).toBeGreaterThan(3)
    expect(unavailableRows().length, '「안 된다」 칸을 못 찾았다 — 표가 바뀌었나').toBeGreaterThan(0)
  })

  it('「안 된다」 칸에 실재하는 툴 이름이 없다', () => {
    const lying = lyingIn()
    expect(lying, `없다고 적혀 있지만 등록된 툴: ${lying.join(', ')}`).toEqual([])
  })

  /**
   * **자기 검사** — 탐지기가 실제로 무는지. 이 단언이 없으면 위 테스트는 정규식이
   * 조용히 아무것도 안 잡아도 초록이다(그 형태로 이 저장소가 이미 무너진 적이 있다).
   * 위 시험이 쓰는 **그 탐지기**를 부른다 — 술어를 여기 다시 적으면 탐지기가 죽어도 초록이다(F159).
   */
  it.each([
    ['첫 줄', '| **안 된다** | ssh_exec · 무언가 |', ['ssh_exec']],
    ['이어진 줄', '| **안 된다** | 무언가 |\n| | ssh_upload |', ['ssh_upload']],
    ['다른 행 (오탐 가드)', '| **안 된다** | 무언가 |\n| **된다** | ssh_exec |\n| | ssh_upload |', []],
  ])('탐지기가 실제로 문다 — %s', (_where, text, found) => {
    expect(lyingIn(text)).toEqual(found)
  })

  /** 반대 방향 — 가이드가 터널을 **설명은 하는지**. 있는데 안 적으면 그것도 썩음이다([B-125]). */
  it('터널 설정을 설명한다 — examples 에만 있고 가이드에 없으면 안 된다', () => {
    const t = body()
    expect(t, 'tunnels 절 설명이 없다').toContain('tunnels')
    expect(t, 'allowOpen 이 천장이라는 것을 안 적었다').toContain('allowOpen')
    expect(t, '예시 파일을 가리키지 않는다').toContain('examples/tunnel.config.json')
  })

  it('전송 설정을 설명한다', () => {
    for (const said of ['transfer', 'localRoot', 'remoteRoots', 'examples/transfer.config.json']) expect(body()).toContain(said)
  })
})

/** 운영자는 이 줄을 베낀다. `-` 로 시작하는 값이 맞으면 모델이 **옵션**을 승인 없이 넣는다([B-171] F123). */
describe('운영자 가이드 — "좋다" 고 적은 패턴은 옵션을 자동 허용하지 않는다', () => {
  const good = [...body().matchAll(/^좋다\s+(\[\S+)/gm)].map((m) => m[1] ?? '')
  const decide = (argPattern: string, arg: string) => {
    const cfg = parseConfig({
      hosts: [{ id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } }],
      policy: { autoAllow: [{ argv0: 'tool', args: [{ argPattern }] }] },
    })
    const host = { config: cfg.hosts[0], epoch: 'i1' } as never
    const who = { tenantId: 'local', id: 'local', source: 'stdio-local' } as const
    return createPolicyEngine(cfg).evaluate(who, host, { kind: 'exec', argv: ['tool', arg] }).kind
  }

  it('패턴을 실제로 찾는다', () => expect(good.length).toBeGreaterThan(1))

  it.each(good)('%s', (p) => {
    expect(['1', 'a'].map((v) => decide(p, v)), '아무것도 안 맞는 패턴은 이 시험을 공허하게 만든다').toContain('allow')
    for (const opt of ['-c', '--config', '-1']) expect(decide(p, opt), opt).toBe('needs-approval')
  })
})

it('운영자 가이드 — 동시에 다루는 수가 상수와 같다 (B-182)', () => {
  expect(body()).toContain(`명령은 한꺼번에 ${String(MAX_COMMANDS_IN_FLIGHT)}개까지`)
  expect(body()).toContain(`터널은 한꺼번에 **${String(MAX_TUNNELS)}개까지**`)
})

/** 강제 종료 뒤 운영자가 찾아볼 줄이다. 서버의 문안이 바뀌면 가이드의 표도 같이 틀린다. */
it('운영자 가이드 — 이은 흔적을 알리는 줄이 서버의 문안 그대로다 (B-173)', () => {
  const said = /`\[경고\] (앞선 서버가[^`]*?) …`/.exec(body())?.[1] ?? '없음'
  const server = readFileSync(path.join(import.meta.dirname, '../src/server.ts'), 'utf8')
  expect(server).toContain(said)
})

it('운영자 가이드 — 전송의 상한이 상수와 같다', () => {
  expect(body()).toContain(`파일 하나에 ${String(MAX_TRANSFER_BYTES / 1024 / 1024)} MiB까지`)
  expect(body()).toContain(`파일 전송은 한꺼번에 **${String(MAX_CONCURRENT_TRANSFERS)}개까지**`)
  expect(body()).toContain(`경로는 ${MAX_TRANSFER_PATH_CHARS.toLocaleString('en-US')}자까지`)
})

/** 클라이언트의 읽기 시한이 이보다 짧으면, 클라이언트가 포기한 뒤에 터널이 열린다. */
it('운영자 가이드 — 읽기 시한에 더하라는 여유가 터널의 연결 시한보다 길다', () => {
  const slack = Number(/`defaultTimeoutMs`\)에 (\d+)초를 더한 것보다/.exec(body())?.[1])
  expect(slack * 1000).toBeGreaterThan(TUNNEL_CONNECT_TIMEOUT_MS)
  expect(body()).toContain(`연결에만 ${String(TUNNEL_CONNECT_TIMEOUT_MS / 1000)}초까지`)
})

/** 운영자는 가이드의 글자로 stderr 를 찾는다. 통보기가 실제로 내는 줄과 대조한다 — 이름은 따옴표 안, 경로는 따옴표 없이 나온다. */
it.each([
  ['(operator="tree-limit")', { operator: 'tree-limit' }],
  ['(operator="created-left" localLeft=<경로>)', { operator: 'created-left', localLeft: '<경로>' }],
])('운영자 가이드 — stderr 의 꼬리가 통보기가 내는 모양 그대로다: %s', (tail, detail) => {
  const lines: string[] = []
  createFailureNotifier((m) => lines.push(m))(new SentinelError('PATH_PROTECTED', '까닭', detail), 'app1')
  expect(lines).toHaveLength(1)
  expect(lines[0]?.endsWith(tail), lines[0]).toBe(true)
  expect(body()).toContain(tail)
})

/** 운영자는 stderr 의 `operator=` 값으로 이 표를 찾는다. 이름이 빠지면 할 일을 찾을 수 없다. */
it('운영자 가이드 — 전송이 운영자에게 말하는 까닭의 이름을 전부, 그것만 적는다', () => {
  const local = readFileSync(path.join(ROOT, 'packages/core/src/transfer/local.ts'), 'utf8')
  const named = [...(/type OperatorCause =([^\n]*(?:\r?\n {2}\|[^\n]*)+)/.exec(local)?.[1] ?? '').matchAll(/'([a-z-]+)'/g)].map((m) => m[1])
  expect(named.length).toBeGreaterThan(3)
  const table = /\| `operator` \|[^\n]*\n\|[-|]+\|\r?\n((?:\|[^\n]*\n)+)/.exec(body())?.[1] ?? ''
  const told = [...table.matchAll(/^\| `([a-z-]+)` \|/gm)].map((m) => m[1])
  expect(told.sort()).toEqual(named.sort())
})

/** 화면과 stderr 에서 이 글자를 찾는다. 서버의 문안이 바뀌면 가이드도 같이 틀린다. */
it('운영자 가이드 — 전송 화면과 묻지 못했다는 줄이 서버의 문안 그대로다', () => {
  const approver = (f: string): string => readFileSync(path.join(import.meta.dirname, '../src/approver', f), 'utf8')
  const labels = ['elicit.ts', 'tunnel-elicit.ts', 'transfer-elicit.ts'].map((f) =>
    [...approver(f).matchAll(/orderLines?\('([^']+)', /g)].map((m) => m[1] ?? ''),
  )
  expect(labels.map((l) => l.length)).toEqual([6, 2, 4])
  const told = /`명령의 저장된 순서:` 처럼 시작하는 줄이[^]*?가운데 하나다/.exec(body())?.[0] ?? ''
  for (const label of labels.flat()) expect(told).toContain(`\`${label}\``)
  expect(approver('display.ts')).toContain('${label}의 저장된 순서: ')
  expect(approver('unavailable.ts')).toContain('`승인을 받을 수 없어 ${what} 않았다: ')
  for (const [f, what] of [['elicit.ts', '실행하지'], ['tunnel-elicit.ts', '터널을 열지'], ['transfer-elicit.ts', '전송하지']] as const) {
    expect(approver(f)).toContain(`warn, '${what}')`)
    expect(body()).toContain(`${what} 않았다`)
  }
  expect(body()).toContain('`승인을 받을 수 없어 전송하지 않았다: …`')
})

/** 감사의 `detail.approval` 로 할 일을 찾는 표다. 낱말이 늘었는데 줄이 없으면 운영자는 모르는 까닭을 만난다(B-164). */
it('운영자 가이드 — 답을 받지 못한 까닭의 낱말을 전부, 그것만 적는다', () => {
  const types = readFileSync(path.join(ROOT, 'packages/core/src/approve/types.ts'), 'utf8')
  const union = /export type UnansweredWhy =([^]*?)\r?\n\r?\n/.exec(types)?.[1] ?? ''
  const words = [...union.matchAll(/^ {2}\| '([a-z-]+)'/gm)].map((m) => m[1])
  expect(words.length).toBeGreaterThan(3)
  const table = /\| `approval` \|[^\n]*\n\|[-|]+\|\r?\n((?:\|[^\n]*\n)+)/.exec(body())?.[1] ?? ''
  const told = [...table.matchAll(/^\| `([a-z-]+)` \|/gm)].map((m) => m[1])
  expect(told.sort()).toEqual(words.sort())
})

/** 만료된 화면을 만난 사람이 화면 · stderr · 감사에서 찾는 글자다(B-164). */
it('운영자 가이드 — 새 판의 화면과 늦은 답의 흔적이 서버의 문안 그대로다', () => {
  const src = (f: string): string => readFileSync(path.join(ROOT, 'packages', f), 'utf8')
  const parking = src('mcp-server/src/parking.ts')
  expect(parking).toContain('이 화면은 ${until} 까지 유효하다(물은 때부터 ${String(timeout / 60_000)}분)')
  expect(body()).toContain(` 까지 유효하다(물은 때부터 ${String(APPROVAL_TIMEOUT_MS / 60_000)}분)\``)
  for (const [said, where] of [
    ['승인 답을 받지 않았다: ', parking],
    ['클라이언트가 양식을 그리지 못한다', parking],
    ['approval.answer', src('core/src/approve/answer-refusal.ts')],
    ['askedHost', src('core/src/approve/answer-refusal.ts')],
    ['2026-07-28', /const MODERN = '([^']+)'/.exec(src('mcp-server/src/stdio.ts'))?.[1] ?? '없음'],
  ] as const) {
    expect(where, said).toContain(said)
    expect(body()).toContain(said)
  }
  expect(body()).toContain(`\`${String(ProtocolErrorCode.MissingRequiredClientCapability)}\``)
})

/** 이 말이 답에 있으면 다시 올리지 않고 원격부터 본다. 어댑터의 문장과 갈리면 운영자가 찾지 못한다. */
it('운영자 가이드 — 결말을 모르는 업로드의 말이 어댑터의 문장에 있다', () => {
  const said = /\*\*답에 "([^"]+)" 가 있으면/.exec(body())?.[1] ?? '없음'
  expect(readFileSync(path.join(ROOT, 'packages/core/src/ssh/sftp.ts'), 'utf8')).toContain(`const MAYBE_PLACED = '${said}`)
})

/**
 * **감사 기록을 눈으로 읽는 명령이 적힌 그대로 돈다 (B-212).**
 *
 * 감사 파일은 명령을 값 그대로 적으므로 방향을 뒤집는 글자가 화면에서 명령을 다르게 보이게 한다. 가이드가 준 명령이 그런 글자를
 * 하나라도 그대로 내보내면 운영자는 안전하다고 믿고 속은 화면을 본다 — 그래서 문서에서 꺼내 돌린다.
 */
describe('감사 기록을 읽는 명령 (B-212)', () => {
  const command = (): RegExpExecArray | null =>
    /^node -e "([^"\n]+)" ~\/\.sentinel-ssh\/state\/audit\/local\.jsonl\r?$/m.exec(body())

  it('눈에 안 보이거나 순서를 바꾸는 글자를 하나도 그대로 내보내지 않고, 값은 그대로다', () => {
    const code = command()?.[1] ?? ''
    // 셸이 큰따옴표 안에서 풀어 버리는 글자가 있으면 셸마다 다른 것이 돈다.
    expect(code).toMatch(/^[^$`!%]+$/)
    expect(code).not.toContain('\\\\')
    const dir = mkdtempSync(path.join(tmpdir(), 'sentinel-guide-'))
    try {
      const file = path.join(dir, 'a b.jsonl')
      const show = (bytes: string | Buffer): string => {
        writeFileSync(file, bytes)
        const r = spawnSync(process.execPath, ['-e', code, file], { encoding: 'utf8', maxBuffer: 1 << 26 })
        expect(r.stderr).toBe('')
        expect(/[^\n -~]/.exec(r.stdout)).toBeNull()
        return r.stdout
      }
      // 고르지 않고 UTF-16 단위 전부를 싣는다 — 고른 열 글자로는 나머지를 흘리는 명령이 초록이었다.
      const every = Array.from({ length: 0x10000 }, (_, c) => String.fromCharCode(c)).join('')
      const rows = [{ argvCanonical: [every, 'a\u202eb'] }, { argvCanonical: ['\\u202e', '{}', 'c\r\nd'] }]
      const shown = show(rows.map((r) => `${JSON.stringify(r)}\n`).join(''))
      expect(shown).toContain('a\\u202eb')
      expect(shown.trimEnd().split('\n').map((l) => JSON.parse(l) as unknown)).toEqual(rows)
      // 우리가 쓴 파일에는 없는 바이트다. 누가 손댄 파일을 열어도 화면을 움직이지 못한다.
      const raw = Buffer.concat([Buffer.from(Array.from({ length: 0x100 }, (_, i) => i)), Buffer.from('\u009b끝')])
      expect(show(raw)).toContain('\\u001b')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
