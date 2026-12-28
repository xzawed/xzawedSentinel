import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createFileAuditSink, createMemoryAuditSink } from '../src/audit/chain.js'
import { parseConfig } from '../src/config/load.js'
import { epochOf } from '../src/config/load.js'
import { createFileInventory } from '../src/inventory/file-inventory.js'
import { createPolicyEngine } from '../src/policy/engine.js'
import { RISKY_ARGV0, isRiskyArgv0 } from '../src/policy/rules.js'
import { localPrincipal } from '../src/principal.js'
import { createSsh2Adapter } from '../src/ssh/exec.js'
import { createFileTrustStore, createMemoryTrustStore } from '../src/ssh/trust-store.js'
import { createTaintSession } from '../src/taint/session.js'
import type { Intent } from '../src/types.js'

/**
 * **동결/스냅샷 비대칭** — 라운드28(R28-01 · R28-04)이 연 자리.
 *
 * 이 저장소는 같은 결함을 세 번 고쳤다: `ResolvedHost` 2단 동결(라운드11·13) ·
 * `Operation` 동결(라운드19 B-52) · `vet` 기록 동결 사본(T6). 그때마다 고친 것은
 * **그 한 객체**였고, "생성 시 스냅샷한 값과 판정 시 읽는 값이 같은가" 라는 술어는
 * 아무 데도 없었다.
 *
 * 그래서 `createFileInventory` 는 `hosts` 를 동결 복사하면서 격리 술어인 `cfg.tenantId`
 * 는 원본을 라이브로 읽었고, `createPolicyEngine` 은 `epoch` 을 생성 시 한 번 해시하면서
 * `autoAllow` 는 매 판정마다 원본을 읽었다 — **공표한 epoch 과 실제 집행되는 정책이
 * 갈린다.** 감사·grant 가 보는 세계와 실행되는 세계가 다르다는 뜻이고, 불변조건 8이
 * 와이어에 대해 막는 것과 같은 클래스를 정책에 대해 연 것이다.
 *
 * 실측(라운드28 프로브, node v24.14.1):
 *
 *     변조 전 판정                 needs-approval
 *     autoAllow.push 후 판정       allow
 *     eng.epoch 이 그대로인가        true      ← 정책이 넓어졌는데 epoch 은 db6f0134…
 *     epochOf(cfg.policy)                    24281af0…
 *
 * 그러므로 이 파일의 술어는 개별 객체가 아니라 **클래스**다: 생성자에 넘긴 설정을
 * 나중에 어떻게 흔들어도 이미 만들어진 엔진·인벤토리의 판정이 바뀌지 않아야 한다.
 */

/** `parseConfig` 를 거치지 않은, 호출자가 직접 만든 설정. 방어가 팩토리 안에 있는지 본다. */
const rawConfig = (): {
  tenantId: string
  hosts: { id: string; hostname: string; user: string; auth: { kind: 'agent' } }[]
  policy: { autoAllow: unknown[] }
} => ({
  tenantId: 'local',
  hosts: [{ id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } }],
  policy: { autoAllow: [] },
})

const RM: Intent = { kind: 'exec', argv: ['rm', '-rf', '/tmp/x'] }

describe('parseConfig — 결과는 깊이 동결된다', () => {
  it('반환된 설정 트리가 동결돼 있다', () => {
    const cfg = parseConfig(rawConfig())
    expect(Object.isFrozen(cfg)).toBe(true)
    expect(Object.isFrozen(cfg.policy)).toBe(true)
    expect(Object.isFrozen(cfg.policy.autoAllow)).toBe(true)
    expect(Object.isFrozen(cfg.hosts)).toBe(true)
    expect(Object.isFrozen(cfg.hosts[0])).toBe(true)
    expect(Object.isFrozen(cfg.hosts[0]?.auth)).toBe(true)
  })

  it('테넌트 id 변조가 조용히 무시되지 않고 던진다', () => {
    const cfg = parseConfig(rawConfig())
    // ESM 은 strict mode 라 동결 객체 쓰기는 TypeError 다 — 조용한 무시가 아니다.
    expect(() => {
      ;(cfg as { tenantId: string }).tenantId = 'other'
    }).toThrow(TypeError)
  })

  it('allowlist 에 규칙을 밀어 넣지 못한다', () => {
    const cfg = parseConfig(rawConfig())
    expect(() => cfg.policy.autoAllow.push({} as never)).toThrow(TypeError)
  })
})

describe('createPolicyEngine — 정책을 생성 시점에 스냅샷한다', () => {
  it('생성 뒤 원본 allowlist 를 넓혀도 판정이 바뀌지 않는다', () => {
    const raw = rawConfig()
    const eng = createPolicyEngine(raw as never)
    const p = localPrincipal('local')
    const host = createFileInventory(raw as never).resolve(p, 'web1')

    expect(eng.evaluate(p, host, RM).kind).toBe('needs-approval')
    raw.policy.autoAllow.push({ argv0: 'rm', args: [{ anyOne: true }, { anyOne: true }] })
    // 초판은 여기서 'allow' 였다. 공표 epoch 은 그대로인 채 정책만 넓어졌다.
    expect(eng.evaluate(p, host, RM).kind).toBe('needs-approval')
  })

  it('epoch 이 다르면 판정도 달라야 한다 — 같은 epoch 에 두 세계가 붙지 않는다', () => {
    // 초판의 결함은 "epoch 은 그대로인데 판정이 바뀐다" 였다. 그러므로 술어는
    // **epoch 과 판정이 함께 움직이는가**다. 한 엔진 안에서만 보면 공허하므로
    // 같은 원본에서 만든 두 엔진(변조 전·후)을 나란히 놓고 짝을 확인한다.
    const raw = rawConfig()
    const before = createPolicyEngine(raw as never)
    const p = localPrincipal('local')
    const host = createFileInventory(rawConfig() as never).resolve(p, 'web1')

    raw.policy.autoAllow.push({ argv0: 'rm', args: [{ anyOne: true }, { anyOne: true }] })
    const after = createPolicyEngine(raw as never)

    // 넓어진 정책은 **새 epoch 과 함께만** 온다.
    expect(after.epoch).not.toBe(before.epoch)
    expect(after.evaluate(p, host, RM).kind).toBe('allow')
    // 그리고 옛 epoch 을 공표한 엔진은 옛 세계에 머문다 — 초판은 여기서 'allow' 였다.
    expect(before.evaluate(p, host, RM).kind).toBe('needs-approval')
  })

  it('생성 뒤 원본 tenantId 를 바꿔도 격리 판정이 바뀌지 않는다', () => {
    const raw = rawConfig()
    const eng = createPolicyEngine(raw as never)
    const other = { tenantId: 'other', id: 'x', source: 'stdio-local' } as const
    const host = createFileInventory(rawConfig() as never).resolve(localPrincipal('local'), 'web1')

    expect(eng.evaluate(other, host, RM).kind).toBe('denied')
    raw.tenantId = 'other'
    expect(eng.evaluate(other, host, RM).kind).toBe('denied')
  })

  it('엔진 객체 자신이 동결돼 공표 epoch 을 덮어쓸 수 없다', () => {
    const eng = createPolicyEngine(parseConfig(rawConfig()))
    expect(Object.isFrozen(eng)).toBe(true)
    expect(() => {
      ;(eng as { epoch: string }).epoch = 'deadbeef'
    }).toThrow(TypeError)
  })
})

describe('createFileInventory — 테넌트도 스냅샷한다', () => {
  it('생성 뒤 원본 tenantId 를 바꿔도 다른 테넌트에게 호스트가 보이지 않는다', () => {
    const raw = rawConfig()
    const inv = createFileInventory(raw as never)
    const other = { tenantId: 'other', id: 'x', source: 'stdio-local' } as const

    expect(inv.list(other)).toEqual([])
    raw.tenantId = 'other'
    // 초판은 여기서 길이 1 이었고 auth.identityFile 까지 그대로 나갔다(실측).
    expect(inv.list(other)).toEqual([])
    expect(() => inv.resolve(other, 'web1')).toThrow()
  })

  it('봉투의 tenantId 가 스키마를 통과한 값에 고정된다', () => {
    const raw = rawConfig()
    const inv = createFileInventory(raw as never)
    const p = localPrincipal('local')
    expect(inv.resolve(p, 'web1').tenantId).toBe('local')
    raw.tenantId = '../evil'
    // 스키마 TENANT_ID 가 막는 값이 봉투에 실려 상태 파일 경로가 되는 것을 막는다(B-27 인접).
    expect(inv.resolve(p, 'web1').tenantId).toBe('local')
  })

  it('인벤토리 객체 자신이 동결돼 공표 epoch 과 봉투가 갈리지 않는다', () => {
    const inv = createFileInventory(parseConfig(rawConfig()))
    expect(Object.isFrozen(inv)).toBe(true)
    expect(() => {
      ;(inv as { epoch: string }).epoch = 'cafebabe'
    }).toThrow(TypeError)
    expect(inv.epoch).toBe(inv.resolve(localPrincipal('local'), 'web1').inventoryEpoch)
  })
})

describe('모듈 상수 · principal — 판정 입력이 흔들리지 않는다', () => {
  it('RISKY_ARGV0 을 비워서 위험 argv0 경고를 끌 수 없다', () => {
    expect(Object.isFrozen(RISKY_ARGV0)).toBe(true)
    expect(isRiskyArgv0('bash')).toBe(true)
    expect(() => {
      ;(RISKY_ARGV0 as string[]).length = 0
    }).toThrow(TypeError)
    expect(isRiskyArgv0('bash')).toBe(true)
  })

  it('localPrincipal 이 동결된 principal 을 준다', () => {
    const p = localPrincipal('local')
    expect(Object.isFrozen(p)).toBe(true)
    expect(() => {
      ;(p as { tenantId: string }).tenantId = 'other'
    }).toThrow(TypeError)
  })
})

/** 파이프라인은 부팅 때 받은 객체를 요청마다 다시 부른다. 함수를 갈아끼울 수 있으면 기록 · 검증 · 실행이 통째로 바뀐다(B-180). */
describe('주입되는 부품 — 만든 뒤에 함수를 갈아끼울 수 없다', () => {
  let dir: string
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-freeze-'))
  })
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it.each<[string, () => object, string]>([
    ['메모리 감사 싱크', () => createMemoryAuditSink(() => new Date(0)), 'append'],
    ['파일 감사 싱크', () => createFileAuditSink(dir, () => new Date(0)), 'append'],
    ['SSH 어댑터', () => createSsh2Adapter({ store: createMemoryTrustStore(), tenantId: 'local' }), 'exec'],
    ['메모리 신뢰 저장소', () => createMemoryTrustStore(), 'get'],
    ['파일 신뢰 저장소', () => createFileTrustStore(dir), 'get'],
    ['taint 세션', () => createTaintSession(), 'next'],
  ])('%s', (_label, make, key) => {
    const part = make()
    // 이름이 바뀌면 없는 속성에 쓰는 시험이 된다.
    expect(part).toHaveProperty(key)
    expect(Object.isFrozen(part)).toBe(true)
    expect(() => {
      ;(part as Record<string, unknown>)[key] = () => undefined
    }).toThrow(TypeError)
  })
})

describe('epoch 유도 — 스냅샷이 해시의 입력이다', () => {
  it('엔진의 공표 epoch 이 스냅샷 정책의 해시와 같다', () => {
    const cfg = parseConfig(rawConfig())
    expect(createPolicyEngine(cfg).epoch).toBe(epochOf(cfg.policy))
  })
})
