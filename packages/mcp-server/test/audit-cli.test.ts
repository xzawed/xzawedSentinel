import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { auditDirOf, auditFilesOf, createFileAuditSink, type AuditCheck } from '@sentinel-ssh/core'
import { auditCommand } from '../src/audit-cli.js'

/** **`audit verify` (B-175).** 판정은 `checkAudit` 의 것이고 여기는 문안 · 종료코드 · 진입점을 본다. */
const run = (got: AuditCheck, args: readonly string[] = ['audit', 'verify']): { code: number; out: string } => {
  const errs: string[] = []
  const code = auditCommand(args, (s) => errs.push(s), () => got)
  return { code, out: errs.join('') }
}
const ok = { file: 'local.jsonl', result: 'ok', records: 2, first: 1 } as const

describe('종료코드와 문안', () => {
  it('전부 이어지면 0 이다 — 조각마다 기록 수와 범위', () => {
    const r = run({ segments: [ok, { file: 'local+2.jsonl', result: 'ok', records: 3, first: 3 }] })
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/local\.jsonl.*2.*seq 1~2/)
    expect(r.out).toMatch(/local\+2\.jsonl.*3.*seq 3~5/)
  })

  it('흔적이 남아 있어도 0 이다 — 다음 서버가 잇는다고 말한다', () => {
    const r = run({ segments: [ok], trace: 'torn-tail' })
    expect(r.code).toBe(0)
    expect(r.out).toContain('다음 서버가')
  })

  it('없는 조각은 3 이고 깨졌다고 말하지 않는다', () => {
    const r = run({ segments: [{ file: 'local.jsonl', result: 'missing', records: 0 }, { file: 'local+2.jsonl', result: 'ok', records: 1, first: 3 }] })
    expect(r.code).toBe(3)
    expect(r.out).toMatch(/local\.jsonl.*없다/)
    expect(r.out).not.toContain('깨졌다')
  })

  it('이어서 없는 조각들은 한 줄로 말한다', () => {
    const r = run({ segments: [{ file: 'local.jsonl', to: 'local+9.jsonl', result: 'missing', records: 0 }, { ...ok, file: 'local+10.jsonl' }] })
    expect(r.code).toBe(3)
    expect(r.out).toMatch(/^local\.jsonl ~ local\+9\.jsonl {2}여기 없다/)
  })

  it('읽지 못한 것도 3 이다', () => {
    expect(run({ segments: [{ file: 'local.jsonl', result: 'unreadable', records: 0, reason: 'EACCES' }] }).code).toBe(3)
    expect(run({ segments: [], anchor: { result: 'unreadable', reason: 'EACCES' } }).code).toBe(3)
  })

  it('기록이 하나도 없으면 0 이 아니다 — 다른 설정을 보고 있을 수 있다', () => {
    const r = run({ segments: [] })
    expect(r.code).toBe(3)
    expect(r.out).toContain('감사 기록이 없다')
  })

  it('깨졌으면 1 이고 어느 파일의 몇째 줄인지 말한다 — 없는 조각이 있어도 그렇다', () => {
    const r = run({
      segments: [
        { file: 'local.jsonl', result: 'missing', records: 0 },
        { file: 'local+2.jsonl', result: 'broken', records: 4, first: 3, line: 5, reason: 'hash' },
      ],
    })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/local\+2\.jsonl.*5번째 줄/)
    expect(run({ segments: [], anchor: { result: 'broken', reason: '감사 앵커가 손상됐다' } }).code).toBe(1)
  })

  it('운영체제의 문장도 정제해서 낸다', () => {
    const esc = String.fromCharCode(27)
    expect(run({ segments: [{ file: 'local.jsonl', result: 'unreadable', records: 0, reason: `x${esc}[2J` }] }).out).not.toContain(esc)
  })

  it.each([[['audit']], [['audit', 'list']], [['audit', 'verify', '--fix']]])('모르는 인자는 사용법과 2 다 — %j', (args) => {
    const r = run({ segments: [ok] }, args)
    expect(r.code).toBe(2)
    expect(r.out).toContain('audit verify')
  })
})

describe('실물 CLI', () => {
  const CLI = path.resolve(import.meta.dirname, '../dist/cli.js')
  const EVIL = `${String.fromCharCode(27)}[2J비밀`
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(tmpdir(), 'sentinel-audit-cli-'))
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({
        hosts: [{ id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } }],
        policy: { autoAllow: [] },
      }),
    )
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  const auditDir = (): string => auditDirOf(path.join(dir, 'state'))
  const chain = (): string => auditFilesOf(auditDir(), 'local').chain
  const cli = (...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, 'audit', ...(args.length > 0 ? args : ['verify'])], {
      env: { ...process.env, SENTINEL_SSH_CONFIG: path.join(dir, 'config.json') },
      encoding: 'utf8',
    })
    return { code: r.status, out: r.stdout, err: r.stderr }
  }
  const tree = (): unknown =>
    fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort().map((f) => [f, fs.statSync(path.join(dir, f)).mtimeMs])

  it('온전하면 0 · 바뀌었으면 1 — stdout 은 비어 있고 레코드의 내용은 나오지 않으며 아무것도 만들지 않는다', () => {
    const s = createFileAuditSink(auditDir(), () => new Date(0))
    for (const code of ['A', EVIL, 'C']) s.append('local', { type: 'security', principalId: 'p', tenantId: 'local', code })
    fs.rmSync(auditFilesOf(auditDir(), 'local').lock)
    const before = tree()
    const good = cli()
    expect(good).toMatchObject({ code: 0, out: '' })
    expect(good.err).toMatch(/local\.jsonl.*seq 1~3/)
    expect(tree()).toEqual(before)

    fs.writeFileSync(chain(), fs.readFileSync(chain(), 'utf8').replace('"code":"C"', '"code":"X"'))
    const bad = cli()
    expect(bad).toMatchObject({ code: 1, out: '' })
    expect(bad.err).toMatch(/local\.jsonl.*3번째 줄/)
    expect(bad.err + good.err).not.toContain('비밀')
    expect(bad.err).not.toContain(String.fromCharCode(27))
  }, 30_000)

  /** 1 은 「감사가 깨졌다」 다. 정해진 때마다 돌리는 쪽이 설정 실수를 조작으로 읽으면 안 된다. */
  it('설정을 읽지 못하면 1 이 아니라 3 이고, 잘못 적은 명령은 설정과 상관없이 2 다', () => {
    fs.rmSync(path.join(dir, 'config.json'))
    const r = cli()
    expect(r).toMatchObject({ code: 3, out: '' })
    expect(r.err).toContain('설정 파일을 읽을 수 없다')
    expect(cli('list')).toMatchObject({ code: 2, out: '' })
  }, 30_000)

  it('상태가 없으면 3 이고 상태 디렉터리도 만들지 않는다', () => {
    expect(cli()).toMatchObject({ code: 3, out: '' })
    expect(fs.existsSync(path.join(dir, 'state'))).toBe(false)
  }, 30_000)
})
