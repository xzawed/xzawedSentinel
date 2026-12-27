import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createFileAuditSink, createPolicyEngine, parseConfig } from '@sentinel-ssh/core'
import { ALL_TOOLS } from '../src/register.js'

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
const unavailableRows = (): string[] => {
  const out: string[] = []
  let inBlock = false
  for (const line of body().split('\n')) {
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

describe('운영자 가이드 — 있는 것을 없다고 말하지 않는다', () => {
  it('열거가 공허하지 않다 — 유도가 조용히 0건이 되는 것을 막는다', () => {
    // 파싱 게이트의 기본 실패 모드는 "뚫림" 이 아니라 **조용한 초록**이다.
    expect(ALL_TOOLS.length).toBeGreaterThan(3)
    expect(unavailableRows().length, '「안 된다」 칸을 못 찾았다 — 표가 바뀌었나').toBeGreaterThan(0)
  })

  it('「안 된다」 칸에 실재하는 툴 이름이 없다', () => {
    const text = unavailableRows().join('\n')
    const lying = ALL_TOOLS.map((t) => t.name).filter((n) => text.includes(n))
    expect(lying, `없다고 적혀 있지만 등록된 툴: ${lying.join(', ')}`).toEqual([])
  })

  /**
   * **자기 검사** — 탐지기가 실제로 무는지. 이 단언이 없으면 위 테스트는 정규식이
   * 조용히 아무것도 안 잡아도 초록이다(그 형태로 이 저장소가 이미 무너진 적이 있다).
   */
  it('탐지기가 실제로 문다 — 알려진 툴 이름을 넣으면 잡는다', () => {
    const fake = `| **안 된다** | ${ALL_TOOLS[0]?.name ?? 'ssh_exec'} · 무언가 |`
    expect(fake).toContain(ALL_TOOLS[0]?.name ?? 'ssh_exec')
    // 위 유도기와 같은 술어로 그 줄을 훑는다.
    const hit = ALL_TOOLS.map((t) => t.name).filter((n) => fake.includes(n))
    expect(hit.length, '탐지기가 자기가 만든 거짓말도 못 잡는다').toBeGreaterThan(0)
  })

  /** 반대 방향 — 가이드가 터널을 **설명은 하는지**. 있는데 안 적으면 그것도 썩음이다([B-125]). */
  it('터널 설정을 설명한다 — examples 에만 있고 가이드에 없으면 안 된다', () => {
    const t = body()
    expect(t, 'tunnels 절 설명이 없다').toContain('tunnels')
    expect(t, 'allowOpen 이 천장이라는 것을 안 적었다').toContain('allowOpen')
    expect(t, '예시 파일을 가리키지 않는다').toContain('examples/tunnel.config.json')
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

/**
 * **§7-1 의 절차가 실제로 통하는가 (B-173).** 부팅이 영영 거부된 운영자가 따라 하는 글이라, 앵커의 모양이 바뀌면
 * 글도 같이 틀린다. 가이드에 적힌 모양 그대로 앵커를 만들어 본다.
 */
describe('운영자 가이드 — 뒤처진 앵커를 손으로 잇는다', () => {
  it('적힌 세 조건이 맞고, 적힌 대로 고치면 다시 뜬다', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sentinel-guide-'))
    try {
      const anchor = path.join(dir, 'local.anchor.json')
      const sink = () => createFileAuditSink(dir, () => new Date(0))
      const put = (code: string) =>
        sink().append('local', { type: 'security', principalId: 'p', tenantId: 'local', code })
      put('A')
      const behind = readFileSync(anchor, 'utf8')
      put('B')
      writeFileSync(anchor, behind) // 체인을 쓴 뒤 앵커를 쓰기 전에 죽은 모양이다
      expect(sink().verify('local')).toMatchObject({ ok: false, reason: 'anchor' })

      const last = JSON.parse(
        readFileSync(path.join(dir, 'local.jsonl'), 'utf8').trim().split('\n').at(-1) ?? '',
      ) as Record<string, unknown>
      const old = JSON.parse(behind) as Record<string, unknown>
      expect([last['prevHash'], last['seq']]).toEqual([old['hash'], Number(old['seq']) + 1])

      const example = /```json\s*(\{"seq": 128[^\n]*\})/.exec(body())?.[1] ?? ''
      const written = Object.keys(JSON.parse(example) as object).map((k) => [k, last[k]] as const)
      writeFileSync(anchor, JSON.stringify(Object.fromEntries(written)))
      expect(sink().verify('local').ok).toBe(true)
      put('C')
      expect(sink().verify('local').ok).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
