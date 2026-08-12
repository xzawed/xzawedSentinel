import { describe, expect, it } from 'vitest'
import { vet, vetRecordOf, type VetRecord } from '../src/policy/vet.js'
import { createPolicyEngine } from '../src/policy/engine.js'
import { assemble } from '../src/wire/assemble.js'
import { parseConfig } from '../src/config/load.js'
import { createFileInventory } from '../src/inventory/file-inventory.js'
import { localPrincipal } from '../src/principal.js'
import { SentinelError } from '../src/errors.js'

const cfg = parseConfig({
  tenantId: 'local',
  hosts: [
    { id: 'web1', hostname: 'h', user: 'u', auth: { kind: 'agent' } },
    { id: 'db1', hostname: 'h2', user: 'u', auth: { kind: 'agent' } },
  ],
  policy: { autoAllow: [{ argv0: 'df', args: [{ arg: '-h' }] }] },
})
const inv = createFileInventory(cfg)
const engine = createPolicyEngine(cfg)
const p = localPrincipal('local')
const host = inv.resolve(p, 'web1')
const otherHost = inv.resolve(p, 'db1')

const op = () => assemble({ kind: 'exec', argv: ['df', '-h'] }, 'posix-sh')
const record = (over: Partial<VetRecord> = {}): VetRecord => ({
  principal: p,
  hostId: host.config.id,
  tenantId: host.tenantId,
  decision: 'allow',
  policyEpoch: engine.epoch,
  inventoryEpoch: host.inventoryEpoch,
  ...over,
})

describe('Vetted — 이중 경계', () => {
  it('vet 하지 않은 Operation 은 NOT_VETTED 로 거부한다', () => {
    try {
      vetRecordOf(op(), host)
      throw new Error('거부되지 않았다')
    } catch (e) {
      expect(e).toBeInstanceOf(SentinelError)
      expect((e as SentinelError).code).toBe('NOT_VETTED')
    }
  })

  it('as 캐스트로는 멤버십을 위조할 수 없다 — 경계는 WeakMap 이다', () => {
    // 타입 브랜드는 마찰이지 경계가 아니다(Grok 1라운드 F2).
    const forged = op() as never
    expect(() => vetRecordOf(forged, host)).toThrow(SentinelError)
  })

  it('vet 은 원본 객체 동일성을 보존한다', () => {
    const o = op()
    expect(vet(o, record())).toBe(o)
  })

  it('서로 다른 Operation 의 기록이 섞이지 않는다', () => {
    const a = assemble({ kind: 'exec', argv: ['a'] }, 'posix-sh')
    const b = assemble({ kind: 'exec', argv: ['b'] }, 'posix-sh')
    vet(a, record())
    vet(b, record({ hostId: 'db1' }))
    expect(vetRecordOf(a, host).hostId).toBe('web1')
    expect(vetRecordOf(b, otherHost).hostId).toBe('db1')
  })

  /**
   * **T6-02 (Grok 사전 검증) — 동결되지 않은 Operation 은 vet 하지 않는다.**
   *
   * 동결의 주인은 `assemble` 이다. 여기서 다시 확인하는 이유는 `vet` 이 **객체 동일성**을
   * 토큰으로 쓰기 때문이다 — 토큰의 전제(바이트가 고정됐다)가 깨진 값을 받으면
   * 이중 경계 전체가 무의미해진다. 다른 경로로 만든 `Operation` 유사 객체가 들어오는 것을
   * 여기서 막는다.
   */
  it('동결되지 않은 Operation 은 vet 이 거부한다', () => {
    const mutable = { ...op(), wire: { ...op().wire } }
    expect(() => vet(mutable, record())).toThrow(SentinelError)
  })

  it('거부 사유가 동결을 가리킨다', () => {
    const mutable = { ...op(), wire: { ...op().wire } }
    try {
      vet(mutable, record())
    } catch (e) {
      expect((e as SentinelError).message).toMatch(/동결/)
    }
  })

  /**
   * **T6-04 (Grok 사전 검증) — 한 Operation 은 한 번만 vet 된다.**
   *
   * `vetted.set` 은 덮어쓴다. 같은 객체를 `'allow'` 로 vet 한 뒤 다른 hostId 로 다시
   * vet 하면 마지막 것이 이긴다(실측). 파이프라인은 승인 후에 한 번만 vet 하므로
   * A단계에서 발현하지 않지만, **공유된 `op` · 재시도 · 테스트 헬퍼**에서 열린다.
   */
  it('같은 Operation 을 두 번 vet 하면 거부한다', () => {
    const o = op()
    vet(o, record())
    expect(() => vet(o, record({ hostId: 'db1', decision: 'approved' }))).toThrow(SentinelError)
  })

  /**
   * **T6-04 — 기록은 저장 시점의 값으로 얼어붙는다.**
   *
   * `vetted.set(op, rec)` 은 참조를 저장한다. 호출자가 `rec.decision` 을 나중에 바꾸면
   * `vetRecordOf` 가 바뀐 값을 돌려준다(실측: `allow` → `approved`, `web1` → `db-prod`).
   * 승인 등급과 대상 호스트가 사후에 바뀌는 것은 감사·grant 의 전제를 무너뜨린다.
   */
  it('vet 이후 원본 record 를 바꿔도 조회 결과가 변하지 않는다', () => {
    const o = op()
    const rec = record()
    vet(o, rec)
    ;(rec as { decision: string }).decision = 'approved'
    ;(rec as { hostId: string }).hostId = 'db-prod'
    const got = vetRecordOf(o, host)
    expect(got.decision).toBe('allow')
    expect(got.hostId).toBe('web1')
  })

  it('반환된 기록도 동결돼 있다 — 호출자가 바꿔도 저장분이 안 변한다', () => {
    const o = op()
    vet(o, record())
    const got = vetRecordOf(o, host)
    expect(Object.isFrozen(got)).toBe(true)
    expect(() => {
      ;(got as { decision: string }).decision = 'approved'
    }).toThrow(TypeError)
    expect(vetRecordOf(o, host).decision).toBe('allow')
  })

  /**
   * **T6-03 (Grok 사전 검증) — 조회는 실행 대상과의 결합을 검사한다.**
   *
   * 초판 `vetRecordOf(op)` 는 **존재 확인만** 했다. 라운드19 P2-01 이 실측했듯
   * Task 8 어댑터는 그 반환값을 버리고 `hostId`·`tenantId` 를 실행 대상과 대조하지
   * 않는다 — `VetRecord` 의 범위 필드 3개가 설계상 죽은 필드였다.
   *
   * 1인자 오버로드를 두지 않는다. **호출자가 검사를 건너뛸 방법 자체를 없앤다.**
   */
  it('다른 호스트로 실행하려 하면 거부한다', () => {
    const o = op()
    vet(o, record())
    expect(() => vetRecordOf(o, otherHost)).toThrow(SentinelError)
  })

  it('테넌트가 다르면 거부한다', () => {
    const o = op()
    vet(o, record({ tenantId: 'other' }))
    expect(() => vetRecordOf(o, host)).toThrow(SentinelError)
  })

  it('inventoryEpoch 이 다르면 EPOCH_MISMATCH 로 거부한다', () => {
    const o = op()
    vet(o, record({ inventoryEpoch: 'stale' }))
    try {
      vetRecordOf(o, host)
      throw new Error('거부되지 않았다')
    } catch (e) {
      expect((e as SentinelError).code).toBe('EPOCH_MISMATCH')
    }
  })

  it('결합이 맞으면 통과한다 — 거부만 하는 함수가 아니다', () => {
    const o = op()
    vet(o, record())
    expect(vetRecordOf(o, host).decision).toBe('allow')
  })
})

/**
 * **T6-01 (Grok 사전 검증) — 깊은 경로 import 를 봉인하는 것은 `exports` 필드다.**
 *
 * 스펙 §10-1 은 "`vet` 을 index 에서 export 하지 않는다" 를 통제로 적었는데, 그것만으로는
 * `@sentinel-ssh/core/dist/policy/vet.js` 를 막지 못한다 — 막는 것은 `package.json` 의
 * `exports` 가 `"."` 하나뿐이라는 사실이다. 그 필드에 `"./dist/*"` 를 추가하는 순간
 * 조용히 열린다. **index.ts 가 아직 없는 지금도 이 테스트는 유효하다.**
 */
describe('export 표면 — 깊은 경로 봉인', () => {
  it.each([
    '@sentinel-ssh/core/dist/policy/vet.js',
    '@sentinel-ssh/core/dist/policy/allowlist.js',
    '@sentinel-ssh/core/dist/wire/assemble.js',
  ])('%s 를 import 할 수 없다', async (spec) => {
    await expect(import(/* @vite-ignore */ spec)).rejects.toThrow()
  })
})

describe('PolicyEngine.evaluate', () => {
  it('allowlist 매칭은 allow', () => {
    expect(engine.evaluate(p, host, { kind: 'exec', argv: ['df', '-h'] })).toEqual({ kind: 'allow' })
  })

  it('매칭 실패는 거부가 아니라 에스컬레이션이다', () => {
    expect(engine.evaluate(p, host, { kind: 'exec', argv: ['rm', '-rf', '/tmp/x'] }).kind).toBe(
      'needs-approval',
    )
  })

  it('shell 은 언제나 에스컬레이션이다 — 거부가 아니다', () => {
    expect(engine.evaluate(p, host, { kind: 'shell', script: 'df -h' }).kind).toBe('needs-approval')
  })

  /**
   * T6-06 — 인라인 매처로 바꿔치기하는 것을 막는다.
   *
   * `evaluate` 가 `isAutoAllowed` 를 부르지 않고 "argv 가 맞으면 allow" 를 직접 쓰면
   * 위 세 건이 전부 초록인 채로 `env`·`cwd` 를 통과시킨다. 그 갈림을 여기서 잠근다.
   */
  it.each<[string, Record<string, unknown>]>([
    ['cwd 지정', { cwd: '/tmp' }],
    ['빈 문자열 cwd — 필드 존재 자체가 신호다', { cwd: '' }],
    ['env 지정', { env: { A: '1' } }],
    ['빈 env 객체', { env: {} }],
  ])('auto-allow 되는 argv 여도 %s 면 에스컬레이션이다', (_label, extra) => {
    const d = engine.evaluate(p, host, {
      kind: 'exec',
      argv: ['df', '-h'],
      ...extra,
    } as never)
    expect(d.kind).toBe('needs-approval')
  })

  it('timeoutMs 는 에스컬레이션 사유가 아니다 — 와이어에 안 들어간다', () => {
    expect(
      engine.evaluate(p, host, { kind: 'exec', argv: ['df', '-h'], timeoutMs: 5000 }).kind,
    ).toBe('allow')
  })

  /**
   * B-5 — 다른 테넌트의 principal 은 auto-allow 규칙과 무관하게 거부된다.
   * argv 를 일부러 auto-allow 되는 것으로 둔다 — 순서가 뒤집히면 allow 가 나온다.
   */
  it('다른 테넌트의 principal 은 auto-allow 되는 명령이어도 거부한다', () => {
    const d = engine.evaluate(localPrincipal('other-tenant'), host, {
      kind: 'exec',
      argv: ['df', '-h'],
    })
    expect(d.kind).toBe('denied')
    if (d.kind !== 'denied') throw new Error('unreachable')
    expect(d.reason).toMatch(/테넌트/)
  })

  /**
   * T6-05 — `epoch` 은 `cfg.policy` 의 해시다. 무엇이 포함되고 무엇이 안 되는지를
   * 못 박는다. 호스트 정체성 변경은 `policyEpoch` 을 바꾸지 **않으므로**,
   * 그 축은 `vetRecordOf` 의 `inventoryEpoch` 결합이 담당한다(T6-03).
   */
  it('정책이 바뀌면 epoch 이 바뀐다', () => {
    const other = createPolicyEngine(
      parseConfig({ ...JSON.parse(JSON.stringify(cfg)), policy: { autoAllow: [] } }),
    )
    expect(other.epoch).not.toBe(engine.epoch)
  })

  it('호스트 정체성이 바뀌어도 policyEpoch 은 그대로다 — 그 축은 inventoryEpoch 이 맡는다', () => {
    const raw = JSON.parse(JSON.stringify(cfg)) as { hosts: { hostname: string }[] }
    raw.hosts[0]!.hostname = 'EVIL.example'
    expect(createPolicyEngine(parseConfig(raw)).epoch).toBe(engine.epoch)
  })
})
