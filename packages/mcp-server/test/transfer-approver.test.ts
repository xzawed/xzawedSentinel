import { SdkError, SdkErrorCode } from '@modelcontextprotocol/server'
import { APPROVAL_TIMEOUT_MS, MAX_TRANSFER_BYTES, MAX_TRANSFER_PATH_CHARS, denial, localPrincipal, type TransferApprovalRequest } from '@sentinel-ssh/core'
import { describe, expect, it } from 'vitest'
import { createTransferApprover } from '../src/approver/transfer-elicit.js'
import type { HandlerCtx } from '../src/server.js'

/**
 * **전송 화면은 파일이 어떻게 되는지를 말한다 (설계 §6).** 명령도 창도 아니므로 다른 두 화면의 문장이 섞이면 사람은
 * 자기가 무엇을 승인했는지 잘못 안다. 그래서 있어야 할 문장과 있으면 안 되는 말을 같이 잠근다.
 */

const SHA = '0123456789abcdef'.repeat(4)
const COMMON = {
  principal: localPrincipal('local'),
  hostId: 'web1',
  localResolved: '/work/out/app.tar',
  remotePath: '/srv/app/app.tar',
  remoteRoot: '/srv/app',
  maxBytes: MAX_TRANSFER_BYTES,
  recentTaints: [],
  refuse: denial('거부', undefined, { tenantId: 'local', principalId: 'local', hostId: 'web1' }),
} as const
const UP: TransferApprovalRequest = { ...COMMON, direction: 'upload', bytes: 1234, sha256: SHA }
const DOWN: TransferApprovalRequest = { ...COMMON, direction: 'download' }
const BOTH = [['upload', UP], ['download', DOWN]] as const

type Seen = { message: string; schema: unknown; options: { signal: AbortSignal; timeout: number; refuse?: unknown } }
const ask = async (req: TransferApprovalRequest, reply: { action: string; content?: object } | Error = { action: 'accept' }, signal = new AbortController().signal) => {
  const seen: Seen[] = []
  const warns: string[] = []
  const ctx = {
    mcpReq: {
      signal,
      elicitInput: (p: { message: string; requestedSchema: unknown }, options: Seen['options']) => {
        seen.push({ message: p.message, schema: p.requestedSchema, options })
        return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply)
      },
    },
  } as unknown as HandlerCtx
  const answer = await createTransferApprover(ctx, (m) => void warns.push(m)).request(req)
  return { answer, seen, warns, message: seen[0]?.message ?? '' }
}

describe('무엇을 승인하는지 말한다', () => {
  it('업로드 — 방향 · 두 경로 · 크기 · sha256 전체 · 이름을 바꿔 놓는다는 것', async () => {
    const { message } = await ask(UP)
    expect(message.split('\n')).toEqual([
      '업로드: "web1"',
      '로컬: "/work/out/app.tar"',
      '원격: "/srv/app/app.tar"  (루트 "/srv/app")',
      `크기 1234 바이트 · sha256 ${SHA}`,
      '승인하면 이 바이트를 임시 이름으로 쓴 뒤 이 이름으로 바꿔 놓는다(posix-rename) — 같은 이름이 있으면 대체된다.',
      '권한 비트(rwx)는 지키고 소유자·그룹은 SSH 사용자의 것이 된다. 새 파일의 권한은 서버 기본값이다',
      '이 이름이 심볼릭 링크면 거부한다. 바꿔 놓은 뒤 그 이름의 바이트는 다시 확인하지 않는다',
      '원격 경로는 승인 뒤에 원격에서 풀어 루트 안인지 다시 본다 — 밖이면 보내지 않는다',
      '거부하면, 이 호스트의 명령을 묻지 않고 실행하는 창이 열려 있을 때 그것도 닫힌다',
    ])
  })

  it('다운로드 — 상한과 새 파일만 만든다는 것 · 보내는 것이 없으므로 업로드의 문장은 없다', async () => {
    const { message } = await ask(DOWN)
    expect(message.split('\n')).toEqual([
      '다운로드: "web1"',
      '로컬: "/work/out/app.tar"',
      '원격: "/srv/app/app.tar"  (루트 "/srv/app")',
      '상한 67,108,864 바이트(64 MiB) · 로컬에 같은 이름이 있으면 거부한다',
      '원격 경로는 승인 뒤에 원격에서 풀어 루트 안인지 다시 본다 — 밖이면 받지 않는다',
      '거부하면, 이 호스트의 명령을 묻지 않고 실행하는 창이 열려 있을 때 그것도 닫힌다',
    ])
  })

  it.each(BOTH)('%s — 다른 두 화면의 말이 섞이지 않는다', async (_n, req) => {
    const { message, seen } = await ask(req)
    for (const word of ['session', '세션', 'allowlist 밖', '터널', '분간']) expect(message).not.toContain(word)
    // 고를 것이 없다. 전송에는 창이 없다.
    expect(seen[0]?.schema).toEqual({ type: 'object', properties: {} })
  })

  it.each(BOTH)('%s — 직전에 읽은 신뢰 불가 출력을 exec 화면과 같은 줄로 보인다', async (_n, req) => {
    const source = { hostId: 'db1', sourceKind: 'exec' as const, argvCanonical: ['cat', 'x'] }
    const { message } = await ask({ ...req, recentTaints: [{ id: 't7', source }] })
    expect(message).toContain('⚠ 직전에 신뢰 불가 출력을 읽었습니다 — 최근 1건:\n  t7 · "db1": "cat" "x"\n')
    expect((await ask(req)).message).not.toContain('신뢰 불가')
  })
})

describe('화면이 속지 않는다', () => {
  it.each(['hostId', 'localResolved', 'remotePath', 'remoteRoot'] as const)('%s 의 기만 문자와 개행은 이스케이프로 보인다', async (key) => {
    const rlo = String.fromCharCode(0x202e)
    const { message } = await ask({ ...UP, [key]: `/a${rlo}b\n승인됨` })
    expect(message).not.toContain(rlo)
    expect(message).toContain('"/a\\u202eb\\n승인됨"')
    expect(message.split('\n')).not.toContain('승인됨')
  })

  /**
   * 히브리 · 아랍 글자 뒤의 숫자와 `/` 는 클라이언트가 순서를 바꿔 그린다 — 뒤쪽 조각이 앞에 보인다. 글자는 읽을 수 있게
   * 두고, 바이트의 순서를 따로 적는다.
   */
  it.each([
    ['hostId', '호스트'],
    ['localResolved', '로컬'],
    ['remotePath', '원격'],
    ['remoteRoot', '루트'],
  ] as const)('%s 에 오른쪽에서 왼쪽으로 쓰는 글자가 있으면 저장된 순서를 한 줄 더 보인다', async (key, label) => {
    for (const [cp, escaped] of [[0x5d0, '\\u05d0'], [0x627, '\\u0627'], [0xfe8d, '\\ufe8d'], [0x1e900, '\\u{1e900}']] as const) {
      const value = `/srv/${String.fromCodePoint(cp)}/1/2`
      const lines = (await ask({ ...DOWN, [key]: value })).message.split('\n')
      expect(lines.some((l) => l.includes(`"${value}"`)), '글자 그대로도 보인다').toBe(true)
      expect(lines).toContain(`  ${label}의 저장된 순서: "/srv/${escaped}/1/2" — 위에 그린 그 값은 클라이언트가 글자의 방향에 따라 순서를 바꿔 그릴 수 있다`)
    }
  })

  it('방향이 바뀌지 않는 글자에는 그 줄이 없다 (오탐 가드)', async () => {
    expect((await ask({ ...UP, remotePath: '/srv/app/보고서 é 漢字 😀 ไทย/1/2' })).message).not.toContain('저장된 순서')
  })

  it('긴 공백으로 뒤를 밀어내지 못한다', async () => {
    const { message } = await ask({ ...UP, remotePath: `/srv/app/ok${' '.repeat(200)}x` })
    expect(message).toContain('"/srv/app/ok"[공백 200개]"x"')
  })

  it('다 보여 줄 수 없으면 묻지 않는다', async () => {
    const wide = String.fromCharCode(0xa0).repeat(MAX_TRANSFER_PATH_CHARS - 10)
    const { answer, seen } = await ask({ ...UP, remotePath: `/srv/app/${wide}` })
    expect(answer).toEqual({ kind: 'unavailable', why: 'too-long' })
    expect(seen, '못 보여 줄 것을 물었다').toEqual([])
  })

  it.each(['hostId', 'localResolved', 'remotePath', 'remoteRoot'] as const)('%s 의 저장된 순서 줄도 상한에 센다', async (key) => {
    const wide = (n: number): string => `/${String.fromCharCode(0x5d0).repeat(n)}`
    expect((await ask({ ...UP, [key]: wide(700) })).answer).not.toMatchObject({ kind: 'unavailable' })
    expect(await ask({ ...UP, [key]: wide(900) })).toMatchObject({ answer: { kind: 'unavailable', why: 'too-long' }, seen: [] })
  })

  it('상한을 꽉 채운 평범한 두 경로는 전부 보인다', async () => {
    const long = `/srv/app/${'가'.repeat(MAX_TRANSFER_PATH_CHARS - 9)}`
    const { message } = await ask({ ...UP, remotePath: long, localResolved: long })
    expect(message.split(`"${long}"`)).toHaveLength(3)
  })

  it.each([['bytes', { sha256: SHA }], ['sha256', { bytes: 1 }]])('%s 를 모르는 업로드는 묻지 않는다', async (_n, known) => {
    await expect(ask({ ...COMMON, direction: 'upload', ...known })).rejects.toMatchObject({ code: 'INTERNAL' })
  })
})

describe('답', () => {
  it('승인은 이번 한 번이다 — 클라이언트가 덧붙인 것은 읽지 않는다', async () => {
    expect((await ask(UP, { action: 'accept', content: { grant: 'session' } })).answer).toEqual({ kind: 'accept' })
    expect((await ask(UP, { action: 'accept' })).answer).toEqual({ kind: 'accept' })
  })

  it.each(['decline', 'cancel', 'other'])('%s 는 거부다', async (action) => {
    expect((await ask(UP, { action })).answer).toEqual({ kind: 'decline' })
  })

  it('묻지 못한 것은 거부가 아니다', async () => {
    expect((await ask(UP, new Error('전송이 끊겼다'))).answer).toEqual({ kind: 'unavailable' })
  })

  it('묻지 못한 까닭을 운영자에게 한 줄로 알린다 — 거부와 취소는 알리지 않는다', async () => {
    expect((await ask(UP, new Error('양식을 못 띄운다\n    at stack'))).warns).toEqual([
      expect.stringMatching(/^승인을 받을 수 없어 전송하지 않았다: ".*양식을 못 띄운다.*"$/),
    ])
    expect((await ask(UP, { action: 'decline' })).warns).toEqual([])
    expect((await ask(UP, new Error('취소'), AbortSignal.abort())).warns).toEqual([])
  })

  it('시한이 지난 것도 거부가 아니다 · 취소는 만료로 읽지 않는다', async () => {
    const late = new SdkError(SdkErrorCode.RequestTimeout, 'Request timed out')
    expect((await ask(UP, late)).answer).toEqual({ kind: 'unavailable', why: 'timeout' })
    expect((await ask(UP, late, AbortSignal.abort())).answer).toEqual({ kind: 'unavailable' })
  })

  it('요청의 시그널과 5분 시한을 넘긴다', async () => {
    const { signal } = new AbortController()
    const { seen } = await ask(UP, { action: 'accept' }, signal)
    expect(seen[0]?.options.signal).toBe(signal)
    expect(seen[0]?.options.timeout).toBe(APPROVAL_TIMEOUT_MS)
    expect(seen[0]?.options.refuse, '늦게 온 거부가 부를 것이다(B-164)').toBe(UP.refuse)
  })
})
