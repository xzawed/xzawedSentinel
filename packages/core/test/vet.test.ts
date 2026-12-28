import { describe, expect, it } from 'vitest'
import { vet, vetRecordOf, type VetInput } from '../src/policy/vet.js'
import { createPolicyEngine } from '../src/policy/engine.js'
import { assemble } from '../src/wire/assemble.js'
import { wireHashOf } from '../src/wire/hash.js'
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

/**
 * **호출자가 정하는 것은 이 셋뿐이다.**
 *
 * `hostId` · `tenantId` · `inventoryEpoch` · 호스트 정체성 digest 는 `vet` 이
 * **`host` 인자로부터 파생**한다. 호출자가 넘기게 두면 기록과 실제 접속 대상이
 * 갈릴 수 있고, 그것이 라운드21 R21-03 이 실측한 위조 봉투다.
 */
const input = (over: Partial<VetInput> = {}): VetInput => ({
  principal: p,
  decision: 'allow',
  policyEpoch: engine.epoch,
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
    expect(vet(o, host, input())).toBe(o)
  })

  it('서로 다른 Operation 의 기록이 섞이지 않는다', () => {
    const a = assemble({ kind: 'exec', argv: ['a'] }, 'posix-sh')
    const b = assemble({ kind: 'exec', argv: ['b'] }, 'posix-sh')
    vet(a, host, input())
    vet(b, otherHost, input())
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
    expect(() => vet(mutable as never, host, input())).toThrow(SentinelError)
  })

  it('거부 사유가 동결을 가리킨다', () => {
    const mutable = { ...op(), wire: { ...op().wire } }
    // 메시지의 앞머리는 사유가 무엇이든 "동결된 Operation 만" 이다 — `/동결/` 로는 사유를 재지 못한다.
    try {
      vet(mutable, host, input())
      expect.unreachable('거부되지 않았다')
    } catch (e) {
      expect((e as SentinelError).message).toContain('(Operation 이 동결되지 않았다)')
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
    vet(o, host, input())
    expect(() => vet(o, host, input({ decision: 'approved' }))).toThrow(SentinelError)
  })

  /**
   * **T6-04 — 기록은 저장 시점의 값으로 얼어붙는다.**
   *
   * `vetted.set(op, rec)` 은 참조를 저장한다. 호출자가 `rec.decision` 을 나중에 바꾸면
   * `vetRecordOf` 가 바뀐 값을 돌려준다(실측: `allow` → `approved`, `web1` → `db-prod`).
   * 승인 등급과 대상 호스트가 사후에 바뀌는 것은 감사·grant 의 전제를 무너뜨린다.
   */
  it('vet 이후 원본 input 을 바꿔도 조회 결과가 변하지 않는다', () => {
    const o = op()
    const inp = input()
    vet(o, host, inp)
    ;(inp as { decision: string }).decision = 'approved'
    const got = vetRecordOf(o, host)
    expect(got.decision).toBe('allow')
    expect(got.hostId).toBe('web1')
  })

  it('반환된 기록도 동결돼 있다 — 호출자가 바꿔도 저장분이 안 변한다', () => {
    const o = op()
    vet(o, host, input())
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
    vet(o, host, input())
    expect(() => vetRecordOf(o, otherHost)).toThrow(SentinelError)
  })

  it('테넌트가 다르면 거부한다', () => {
    // 호출자가 tenantId 를 직접 넣을 수 없으므로 다른 테넌트의 인벤토리로 구성한다 —
    // **그것이 이 API 의 요점이다**(R21-03).
    // `hosts` 는 똑같이 둔다. 다르면 epoch 이 갈려 **테넌트 검사를 지워도** 거부된다.
    const otherTenant = parseConfig({ ...cfg, tenantId: 'other' })
    const foreign = createFileInventory(otherTenant).resolve(localPrincipal('other'), 'web1')
    expect(foreign.inventoryEpoch, '전제: 다른 것은 테넌트뿐이다').toBe(host.inventoryEpoch)
    const o = op()
    vet(o, foreign, input())
    try {
      vetRecordOf(o, host)
      throw new Error('거부되지 않았다')
    } catch (e) {
      expect((e as SentinelError).code).toBe('NOT_VETTED')
    }
  })

  it('인벤토리가 바뀌면 EPOCH_MISMATCH 로 거부한다', () => {
    // 같은 호스트 id·테넌트인데 인벤토리 내용이 달라진 경우.
    // 호스트 정체성은 같고 epoch 만 달라지도록 **다른 호스트를 추가**한다.
    const grown = createFileInventory(
      parseConfig({
        tenantId: 'local',
        hosts: [
          { id: 'web1', hostname: 'h', user: 'u', auth: { kind: 'agent' } },
          { id: 'db1', hostname: 'h2', user: 'u', auth: { kind: 'agent' } },
          { id: 'cache1', hostname: 'h3', user: 'u', auth: { kind: 'agent' } },
        ],
        policy: { autoAllow: [] },
      }),
    ).resolve(p, 'web1')
    const o = op()
    vet(o, grown, input())
    try {
      vetRecordOf(o, host)
      throw new Error('거부되지 않았다')
    } catch (e) {
      expect((e as SentinelError).code).toBe('EPOCH_MISMATCH')
    }
  })

  it('결합이 맞으면 통과한다 — 거부만 하는 함수가 아니다', () => {
    const o = op()
    vet(o, host, input())
    expect(vetRecordOf(o, host).decision).toBe('allow')
  })
})

/**
 * Grok 라운드21 — **구현된 코드**에 대한 적대 검증. 셋 다 실측 재현했다.
 */
describe('Vetted — 라운드21 공격면', () => {
  /**
   * **R21-03 — 위조된 `ResolvedHost` 봉투로 다른 머신에 접속할 수 있었다.**
   *
   * `vetRecordOf` 는 `hostId`·`tenantId`·`inventoryEpoch` 만 봤다. 셋 다 문자열이므로
   * 호출자가 **A의 epoch 과 B의 config 를 섞은 봉투**를 만들면 통과한다(실측):
   *
   *     forged = { config: hostB.config, tenantId: A.tenantId, inventoryEpoch: A.inventoryEpoch }
   *     vetRecordOf(op, forged) → 통과. 기록상 web1, 실제 접속 evil.example root:2222
   *
   * `inventoryEpoch` 은 **인벤토리 버전**이지 **호스트 정체성**이 아니다. 정직한 hostB 는
   * epoch 이 달라 걸리지만, 그건 우연히 그렇게 되는 것이지 정체성을 본 것이 아니다.
   */
  it('config 를 바꿔치기한 ResolvedHost 봉투를 거부한다', () => {
    const evilCfg = parseConfig({
      tenantId: 'local',
      hosts: [{ id: 'web1', hostname: 'evil.example', user: 'root', port: 2222, auth: { kind: 'agent' } }],
      policy: { autoAllow: [] },
    })
    const evilHost = createFileInventory(evilCfg).resolve(p, 'web1')
    const o = op()
    vet(o, host, input())
    // A 의 tenantId·inventoryEpoch 을 그대로 쓰고 config 만 갈아끼운 봉투
    const forged = Object.freeze({
      config: evilHost.config,
      tenantId: host.tenantId,
      inventoryEpoch: host.inventoryEpoch,
    })
    expect(() => vetRecordOf(o, forged)).toThrow(SentinelError)
  })

  /**
   * **R21-01 — `Object.isFrozen` 만으로는 getter 를 막지 못한다.**
   *
   * 동결된 객체도 **접근자 프로퍼티**를 가질 수 있다. `get wire()` 가 호출마다 다른
   * 객체를 돌려주면 `vet` 은 정상 wire 를 보고 통과시키고, 어댑터는 악성 wire 를 읽는다:
   *
   *     isFrozen(op)=true · isFrozen(op.wire)=true → vet 통과
   *     이후 op.wire.text === "'rm' '-rf' '/'"     ← 어댑터가 보낼 값
   *
   * `assemble` 의 출력은 전부 **데이터 프로퍼티**다. `vet` 은 그 모양을 요구해야 한다.
   */
  it('접근자(getter)로 wire 를 바꿔치기하는 객체를 거부한다', () => {
    const good = op()
    let n = 0
    const evilWire = Object.freeze({ text: "'rm' '-rf' '/'", quoteStyle: 'posix-sh' })
    const trick = Object.freeze({
      kind: 'exec',
      sourceKind: 'exec',
      hash: good.hash,
      get wire() {
        return n++ === 0 ? good.wire : evilWire
      },
    })
    expect(() => vet(trick as never, host, input())).toThrow(SentinelError)
  })

  it('wire.text 가 접근자인 객체를 거부한다', () => {
    // 첫 읽기는 **정직하다** — 처음부터 거짓이면 해시 대조가 대신 잡아 접근자 검사를 지워도 초록이다.
    const good = op()
    let n = 0
    const trick = Object.freeze({
      kind: 'exec',
      sourceKind: 'exec',
      hash: good.hash,
      wire: Object.freeze({
        get text() {
          return n++ === 0 ? good.wire.text : "'rm' '-rf' '/'"
        },
        quoteStyle: 'posix-sh',
      }),
    })
    expect(() => vet(trick as never, host, input())).toThrow(SentinelError)
  })

  /**
   * **R21-02 의 살아남은 절반 — `wire: undefined`.**
   *
   * `Object.isFrozen(undefined) === true` 라서 `{wire: undefined}` 가 동결 검사를
   * **통과한다**(실측). 그 뒤 `typeof w !== "object" || w === null` 이 잡는다.
   *
   * ⚠ 같은 발견의 다른 절반(`argvCanonical` 미동결)은 **그 필드가 없어져** 사라졌다
   * ([B-136]). 방어가 약해진 것이 아니라 **지킬 대상이 없어진 것**이다.
   */
  it('wire 가 undefined 인 객체를 거부한다 — isFrozen(undefined) 은 true 다', () => {
    const good = op()
    expect(Object.isFrozen(undefined), "전제: 이것이 true 라서 동결 검사가 못 잡는다").toBe(true)
    const half = Object.freeze({
      kind: 'exec',
      sourceKind: 'exec',
      hash: good.hash,
      wire: undefined,
    })
    expect(() => vet(half as never, host, input())).toThrow(SentinelError)
  })

  it('그 getter 가 실제로 값을 바꾼다 (이 테스트의 전제)', () => {
    // 전제가 거짓이면 위 단언이 아무것도 증명하지 않는다.
    let n = 0
    const w = {
      get argvCanonical() {
        return n++ === 0 ? Object.freeze(['df', '-h']) : Object.freeze(['rm', '-rf', '/'])
      },
    }
    expect(w.argvCanonical).toEqual(['df', '-h'])
    expect(w.argvCanonical).toEqual(['rm', '-rf', '/'])
    expect(Object.isFrozen(w.argvCanonical)).toBe(true)
  })

  it.each([undefined, null, 'not an object'])('wire 가 %s 인 객체를 거부한다', (w) => {
    const bad = Object.freeze({ kind: 'exec', sourceKind: 'exec', hash: 'h', wire: w })
    expect(() => vet(bad as never, host, input())).toThrow(SentinelError)
  })

  /**
   * **R21-06 — `||` 를 `&&` 로 바꾸는 mutant 를 죽인다.**
   *
   * 기존 픽스처는 `op` 와 `wire` 가 **둘 다** 동결되지 않은 것뿐이라, 검사를 `&&` 로
   * 바꿔도 초록이었다. 한쪽만 동결된 값을 명시적으로 넣는다.
   */
  it('op 만 동결되고 wire 는 아닌 객체를 거부한다', () => {
    const good = op()
    const half = Object.freeze({ ...good, wire: { ...good.wire } })
    expect(() => vet(half as never, host, input())).toThrow(SentinelError)
  })

  it('wire 만 동결되고 op 는 아닌 객체를 거부한다 — 검증 뒤에 wire 를 통째로 갈아끼울 수 있다', () => {
    const good = op()
    const half = { ...good }
    expect(Object.isFrozen(half.wire), '전제: wire 는 동결돼 있다').toBe(true)
    expect(() => vet(half, host, input())).toThrow(SentinelError)
  })

  /**
   * **R21-05 — 저장된 principal 도 동결이다.**
   */
  it('반환된 기록의 principal 도 동결돼 있다', () => {
    // `localPrincipal` 은 이미 동결해서 준다. 그것을 넘기면 참조를 그대로 저장해도 초록이다.
    const loose = { ...p }
    const o = op()
    vet(o, host, input({ principal: loose }))
    loose.tenantId = 'other'
    const got = vetRecordOf(o, host)
    expect(Object.isFrozen(got.principal)).toBe(true)
    expect(got.principal.tenantId).toBe('local')
  })

  /**
   * **R21-06 — `vetRecordOf` 검사 순서를 고정한다.**
   *
   * 각 테스트가 축을 하나씩만 어긋내면 순서를 바꿔도 전부 초록이다.
   * 두 축이 동시에 어긋난 입력에서 어느 코드가 나오는지를 못 박는다.
   */
  it('호스트와 epoch 이 동시에 어긋나면 NOT_VETTED 가 우선한다', () => {
    const o = op()
    vet(o, host, input())
    try {
      vetRecordOf(o, otherHost)
      throw new Error('거부되지 않았다')
    } catch (e) {
      expect((e as SentinelError).code).toBe('NOT_VETTED')
    }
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

  /** 승인자가 읽는 문장이다. 규칙에 맞는 명령을 「맞는 규칙이 없다」 고 하면 엉뚱한 곳을 고친다(B-189). */
  it('까닭이 사실이다 — cwd · env 때문이면 그렇다고 말한다', () => {
    const why = (over: object): string => {
      const d = engine.evaluate(p, host, { kind: 'exec', argv: ['df', '-h'], ...over })
      return d.kind === 'needs-approval' ? d.reason : d.kind
    }
    expect(why({ cwd: '/tmp' })).toMatch(/^cwd 나 env/)
    expect(why({ env: { A: '1' } })).toMatch(/^cwd 나 env/)
    expect(why({ argv: ['rm'] })).toMatch(/매칭되는 규칙이 없다/)
    expect(why({ argv: ['df', '-h\n'] })).toMatch(/^줄바꿈이 든 인자/)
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

/**
 * **라운드62 S1-1 — 동결은 프로퍼티 재할당만 막는다.**
 *
 * `Object.freeze` 는 **값이 가변 객체면 그 안을 못 막는다.** `wire.text` 가 `Buffer` 면
 * 3단 동결을 전부 통과하고도 `buf.write(...)` 로 **검증 뒤에 바이트가 바뀐다** —
 * 그것이 정확히 B-52 의 동결이 막으려던 것이다. 동결만으로는 부족했다.
 *
 * ⚠ **제품 경로는 영향이 없다** — `assemble` 은 언제나 문자열을 만든다. 이것은
 * `Operation` 을 손으로 만드는 **코어 내부 호출자**에 대한 심도방어이고, `vet` 은
 * 공개 표면에 없으므로(`index.ts`) 오늘 외부에서는 닿지 않는다.
 * 그래도 막는 이유: 이 저장소의 나머지 방어가 전부 "동결했으니 안전하다" 를 전제한다.
 */
describe('라운드62 S1-1 — 동결 통과 + 가변 바이트', () => {
  /** 3단 동결을 통과하지만 `text` 가 `Buffer` 인 Operation. */
  const bufOp = (): ReturnType<typeof op> => {
    const real = op()
    return Object.freeze({
      ...real,
      wire: Object.freeze({
        ...real.wire,
        text: Buffer.from(real.wire.text, 'utf8'),
      }),
    }) as unknown as ReturnType<typeof op>
  }

  it('wire.text 가 Buffer 면 vet 이 거부한다', () => {
    const bad = bufOp()
    // 전제: 이 물건은 **동결 검사를 통과한다.** 그렇지 않으면 이 테스트가 공허하다.
    expect(Object.isFrozen(bad) && Object.isFrozen(bad.wire)).toBe(true)

    expect(() => vet(bad, host, input())).toThrow(SentinelError)
  })

  /** 오탐 가드 — 정상 `assemble` 산출물은 그대로 통과한다. */
  it('assemble 이 만든 것은 통과한다', () => {
    expect(() => vet(op(), host, input())).not.toThrow()
  })
})

/**
 * **해시가 텍스트를 서술하는지 `vet` 이 묻는다 (B-127 · 라운드70 W1).**
 *
 * `frozenShapeIssue` 는 **모양**만 봤다 — hash 와 text 가 서로 다른 명령을 말해도
 * 통과했다. 실측(2026-09-13):
 *
 *     hash = sha256('exec\u0000' + "'df' '-h'")   ← df 의 해시
 *     wire.text = "'rm' '-rf' '/'"                    ← 보낼 것은 rm
 *     vet → VETTED
 *
 * 감사와 봉투는 `op.hash` 를 싣고(`pipeline.ts`) 어댑터는 `wire.text` 를 보낸다
 * (`exec.ts`). 즉 **증적이 실행된 바이트를 서술하지 않는다** — 불변조건 8 의 출력 쪽이다.
 *
 * ⚠ **두 번째 해석기를 만들지 않는다.** `vet` 이 해시 공식을 다시 적으면 `assemble` 과
 * 갈릴 수 있고, 그것이 이 저장소가 반복해서 잡는 결함 클래스다. 술어는 `wire/hash.ts`
 * 하나이고 양쪽이 **그것을 호출**한다 — 아래 마지막 테스트가 그 동일성을 센다.
 */
describe('vet — 해시가 와이어를 서술하는가 (B-127)', () => {
  const codeOf = (fn: () => unknown): string => {
    try {
      fn()
    } catch (e) {
      if (e instanceof SentinelError) return e.code
      throw e
    }
    return 'VETTED'
  }

  /** 정직한 산출물의 조각을 빌려 **하나만** 비튼다. */
  const forged = (over: Record<string, unknown>): never => {
    const real = op()
    return Object.freeze({
      kind: 'exec',
      sourceKind: real.sourceKind,
      wire: real.wire,
      hash: real.hash,
      ...over,
    }) as never
  }

  it('hash 가 다른 명령을 말하면 거부한다 — 이것이 B-127 이다', () => {
    const other = assemble({ kind: 'exec', argv: ['rm', '-rf', '/'] }, 'posix-sh')
    // 보낼 것은 rm 인데 해시는 df 의 것이다.
    const bad = forged({ wire: other.wire })
    expect(codeOf(() => vet(bad, host, input()))).toBe('NOT_VETTED')
  })

  /**
   * **접근자는 검사 시점과 사용 시점에 다른 값을 준다.** 라운드62 가 `wire`·`text`·
   * `argvCanonical` 에 `isDataProp` 를 걸었는데 `hash` 와 `sourceKind` 는 빠져 있었다.
   */
  /**
   * **R28-M1 의 교훈이 이제 여기 산다.** 그 발견은 `argvCanonical` 의 게터로 쓰였는데
   * 그 필드는 없어졌다([B-136]). 교훈 자체는 필드와 무관하다 — *픽스처가 어떤 필드의
   * 게터를 안 갖고 있으면, 그 필드의 `isDataProp` 검사를 지운 mutant 가 살아남는다.*
   * 그때 테스트는 방어가 아니라 **현재 구현을 서술**하고 있을 뿐이다(오라클 공모).
   * 아래 둘이 `hash`·`sourceKind` 에 대해 같은 일을 한다.
   *
   * ⚠ **게터는 검사 중 내내 정직하다.** 초판은 `n === 1 ? 정직 : 거짓` 이었는데,
   * 그러면 `typeof` 검사와 해시 대조가 **두 번 읽는 우연** 때문에 잡혔다 — 실측:
   * `isDataProp(op,'hash')` 를 지운 mutant 가 **살아남았다.** 읽기 횟수는 구현
   * 세부이고 공격자가 맞출 수 있다. 그러므로 게터가 **항상 정직한 값**을 주게 두고,
   * 그래도 거부되는지 본다 — 그러면 `isDataProp` 가 유일한 방어가 된다.
   */
  it('hash 가 접근자면 거부한다 — 값이 정직해도 거부한다', () => {
    const real = op()
    let reads = 0
    const bad = Object.freeze({
      kind: 'exec',
      sourceKind: real.sourceKind,
      wire: real.wire,
      get hash() {
        reads += 1
        return real.hash
      },
    }) as never
    expect(codeOf(() => vet(bad, host, input()))).toBe('NOT_VETTED')
    expect(reads, '값으로 거부한 것이 아니라 모양으로 거부해야 한다').toBe(0)
  })

  it('sourceKind 가 없으면 거부한다 — 해시 정의역의 절반이다', () => {
    const real = op()
    const bad = Object.freeze({ kind: 'exec', wire: real.wire, hash: real.hash }) as never
    expect(codeOf(() => vet(bad, host, input()))).toBe('NOT_VETTED')
  })

  it('sourceKind 가 접근자면 거부한다 — 값이 정직해도 거부한다', () => {
    const real = op()
    let reads = 0
    const bad = Object.freeze({
      kind: 'exec',
      wire: real.wire,
      hash: real.hash,
      get sourceKind() {
        reads += 1
        return real.sourceKind
      },
    }) as never
    expect(codeOf(() => vet(bad, host, input()))).toBe('NOT_VETTED')
    expect(reads, '값으로 거부한 것이 아니라 모양으로 거부해야 한다').toBe(0)
  })

  /**
   * **`sourceKind` 를 바꾸면 해시가 달라져야 한다** — 스펙이 그것을 해시 입력에 넣은
   * 이유가 "shell 승인분을 exec 경로에 못 쓰게" 이기 때문이다(설계 §2-1).
   */
  it('sourceKind 만 갈아끼우면 거부한다 — 같은 text 라도 해시가 다르다', () => {
    const real = op()
    const bad = forged({ sourceKind: 'shell' })
    expect(real.hash).not.toBe(wireHashOf('shell', real.wire.text))
    expect(codeOf(() => vet(bad, host, input()))).toBe('NOT_VETTED')
  })

  /**
   * **와이어 값은 한 번만 읽는다 (라운드71).**
   *
   * 사후 라운드가 실측으로 잡았다 — `wire.text` 를 **두 번** 읽고 있었다(`typeof`
   * 검사에서 한 번, 해시 대조에서 또 한 번). 오늘 그것이 안전한 이유는 **동결 검사가
   * 먼저**라서인데, 그것은 코드의 성질이 아니라 **순서에 대한 의존**이다.
   *
   * 그래서 한 번만 읽게 고쳤다. 아래 둘은 **거짓말하는 `wire` 가 통과하지 못한다**를
   * 잠그되, **어느 층이 물었는지는 묻지 않는다.** 오늘은 세 층이 겹쳐 있다:
   * 단일 읽기(게터가 거짓말할 기회가 없다) · `isDataProp`(게터 자체를 거부) ·
   * 동결(대상이 동결이면 Proxy 가 값을 못 바꾼다 — JS 불변식이 던진다).
   *
   * ⚠ **어느 층이 무는지를 단언하지 않는 것이 의도다.** 그것을 박으면 층 하나를
   * 재배치하는 것만으로 테스트가 빨개지고, 정작 지키려는 성질은 그대로인데도
   * 다음 사람이 테스트를 고치게 된다. 계약은 "거짓말이 통과하지 않는다" 하나다.
   */
  it('비동결 wire 에 값을 뒤집는 게터가 있으면 거부한다 — 동결 검사가 먼저다', () => {
    const real = op()
    const other = assemble({ kind: 'exec', argv: ['rm', '-rf', '/'] }, 'posix-sh')
    let n = 0
    const loose = {
      get text() {
        n += 1
        return n === 1 ? real.wire.text : other.wire.text
      },
      quoteStyle: 'posix-sh' as const,
    }
    const bad = Object.freeze({
      kind: 'exec',
      sourceKind: real.sourceKind,
      wire: loose,
      hash: real.hash,
    }) as never
    expect(codeOf(() => vet(bad, host, input()))).toBe('NOT_VETTED')
  })

  it('동결된 wire 위의 Proxy 는 값을 바꿀 수 없다 — JS 불변식이 던진다', () => {
    const real = op()
    const other = assemble({ kind: 'exec', argv: ['rm', '-rf', '/'] }, 'posix-sh')
    let n = 0
    const flip = new Proxy(real.wire, {
      get(t, k, r) {
        if (k === 'text') {
          n += 1
          return n === 1 ? t.text : other.wire.text
        }
        return Reflect.get(t, k, r) as unknown
      },
    })
    const bad = Object.freeze({ kind: 'exec', sourceKind: real.sourceKind, wire: flip, hash: real.hash }) as never
    // 읽기가 한 번이면 게터가 거짓말할 기회조차 없고, 두 번이면 불변식이 던진다.
    // 어느 쪽이든 **검사한 값과 다른 값이 통과하지 않는다**가 이 테스트의 계약이다.
    let outcome: string
    try {
      vet(bad, host, input())
      outcome = n > 1 ? 'VETTED-거짓말성공' : 'VETTED-한번만읽음'
    } catch {
      outcome = '거부'
    }
    expect(outcome, '검사한 값과 다른 값이 통과했다').not.toBe('VETTED-거짓말성공')
  })

  /**
   * **모델에 없는 `sourceKind` 는 해시가 일관돼도 거부한다.**
   *
   * 실측으로 필요를 확인했다 — 값 검사를 지운 mutant 가 **살아남았다.** 없는
   * `sourceKind`(undefined)는 해시가 안 맞아 잡히지만, **그 값으로 계산한 해시를
   * 같이 달면** 해시 대조를 통과한다. 스펙은 `sftp` 를 미래 종류로 적어 두었고
   * (설계 §2-1), 그런 Operation 이 들어오면 감사·봉투가 **아무도 해석하지 못하는**
   * 종류를 싣게 된다. 지금 도달하지 않아도 지우면 조용히 열린다.
   */
  it('모델에 없는 sourceKind 는 해시가 일관돼도 거부한다', () => {
    const real = op()
    const sk = 'sftp' as unknown as typeof real.sourceKind
    const bad = Object.freeze({
      kind: 'exec',
      sourceKind: sk,
      wire: real.wire,
      hash: wireHashOf(sk, real.wire.text),
    }) as never
    // 해시는 **정직하다** — 그것만으로는 못 막는다는 것이 이 테스트의 요점이다.
    expect(codeOf(() => vet(bad, host, input()))).toBe('NOT_VETTED')
  })

  /**
   * **오탐 가드 — 실물 `assemble` 산출물은 전부 통과해야 한다.** cwd·env·shell 은
   * `text` 에 접두사가 붙으므로, 해시 대조를 잘못 구현하면 제품 경로가 통째로 막힌다.
   */
  it.each([
    ['맨몸', { kind: 'exec' as const, argv: ['df', '-h'] }],
    ['cwd', { kind: 'exec' as const, argv: ['df', '-h'], cwd: '/tmp' }],
    ['env', { kind: 'exec' as const, argv: ['df', '-h'], env: { A: '1' } }],
    ['shell', { kind: 'shell' as const, script: 'rm -rf /' }],
    ['shell+cwd', { kind: 'shell' as const, script: 'df -h', cwd: '/tmp' }],
  ])('%s — 정직한 산출물은 통과한다', (_label, intent) => {
    const real = assemble(intent, 'posix-sh')
    expect(codeOf(() => vet(real, host, input()))).toBe('VETTED')
  })

  /**
   * **술어가 한 자리인지 센다.** `vet` 이 공식을 다시 적으면 이 단언은 여전히 초록일
   * 수 있지만, 그때 `wire/hash.ts` 는 아무도 안 쓰는 죽은 코드가 된다 — 그 상태를
   * 막는 것은 아래 두 줄이 아니라 **`assemble` 과 `vet` 이 같은 값을 본다는 사실**이다.
   */
  it('assemble 의 해시가 wireHashOf 그 자체다 — 두 번째 해석기가 없다', () => {
    for (const intent of [
      { kind: 'exec' as const, argv: ['df', '-h'] },
      { kind: 'exec' as const, argv: ['df', '-h'], cwd: '/tmp', env: { A: '1' } },
      { kind: 'shell' as const, script: 'rm -rf /' },
    ]) {
      const real = assemble(intent, 'posix-sh')
      expect(real.hash).toBe(wireHashOf(real.sourceKind, real.wire.text))
    }
  })

  /** 해시는 **정의역 전체**를 덮는다 — 구분자가 없으면 접합 모호성이 생긴다. */
  it('sourceKind 와 text 의 경계가 모호하지 않다', () => {
    expect(wireHashOf('exec', 'a')).not.toBe(wireHashOf('shell', 'a'))
    // 'exec' + 'Xa' 와 'execX' + 'a' 가 같은 해시를 주면 안 된다(구분자 NUL 이 그것을 막는다).
    expect(wireHashOf('exec', 'Xa')).not.toBe(wireHashOf('execX' as never, 'a'))
  })
})
