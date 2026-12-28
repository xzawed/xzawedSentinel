import { describe, expect, it } from 'vitest'
import { DECLINED_MAX, createGrantStore, type GrantScope } from '../src/approve/grant.js'
import { epochOf, parseConfig } from '../src/config/load.js'
import { tunnelEpochOf } from '../src/tunnel/resolve.js'

/**
 * `GrantScope` 는 **판별 유니온**이라 `Partial<GrantScope>` 로 덮어쓰면 판별자가
 * `'exec'|'tunnel'` 로 넓어져 어느 변종에도 안 맞는다. 공유 축만 받는다.
 */
type ExecOver = { tenantId?: string; principalId?: string; hostId?: string; policyEpoch?: string; inventoryEpoch?: string }

const scope = (over: ExecOver = {}): GrantScope => ({
  tenantId: 'local',
  principalId: 'local',
  hostId: 'web1',
  policyEpoch: 'p1',
  inventoryEpoch: 'i1',
  ...over,
  sourceKind: 'exec',
})

describe('grant 저장소', () => {
  it('발급한 grant 를 같은 범위로 찾는다', () => {
    const now = 1_000
    const s = createGrantStore(() => now)
    const g = s.mint(scope(), 5_000)
    expect(s.find(scope(), now)?.id).toBe(g.id)
  })

  it('만료되면 못 찾는다', () => {
    let now = 1_000
    const s = createGrantStore(() => now)
    s.mint(scope(), 5_000)
    now = 6_001
    expect(s.find(scope(), now)).toBeUndefined()
  })

  it('policyEpoch 이 다르면 못 찾는다 — 설정 리로드가 창을 닫는다', () => {
    const s = createGrantStore(() => 1_000)
    s.mint(scope(), 5_000)
    expect(s.find(scope({ policyEpoch: 'p2' }), 1_000)).toBeUndefined()
  })

  it('inventoryEpoch 이 다르면 못 찾는다', () => {
    const s = createGrantStore(() => 1_000)
    s.mint(scope(), 5_000)
    expect(s.find(scope({ inventoryEpoch: 'i2' }), 1_000)).toBeUndefined()
  })

  it.each([['tenantId'], ['principalId'], ['hostId']] as const)(
    '%s 가 다르면 못 찾는다',
    (field) => {
      const s = createGrantStore(() => 1_000)
      s.mint(scope(), 5_000)
      expect(s.find(scope({ [field]: 'other' }), 1_000)).toBeUndefined()
    },
  )

  it('사용 횟수를 센다 — 승인 1회에 실행 N회가 보여야 한다', () => {
    const s = createGrantStore(() => 1_000)
    const g = s.mint(scope(), 5_000)
    expect(s.use(g.id)).toBe(1)
    expect(s.use(g.id)).toBe(2)
  })

  it('같은 범위로 재발급하면 이전 grant 는 id 로도 못 쓴다 — byId 누수 금지', () => {
    const s = createGrantStore(() => 1_000)
    const g1 = s.mint(scope(), 5_000)
    const g2 = s.mint(scope(), 5_000)
    expect(g2.id).not.toBe(g1.id)
    expect(s.use(g1.id)).toBe(0)
    expect(s.use(g2.id)).toBe(1)
  })

  it('만료 경계는 expMs 포함 — expMs 에서는 찾고 expMs+1 에서는 못 찾는다', () => {
    const s = createGrantStore(() => 1_000)
    s.mint(scope(), 5_000)
    expect(s.find(scope(), 6_000)).toBeDefined()
    expect(s.find(scope(), 6_001)).toBeUndefined()
  })
})

/**
 * **게이트 1 — 자원 grant (B-111 · 라운드52 A2 · 라운드53 A1·A5).**
 *
 * 1-T 는 exec 이 아니라 **자원**(`hostId · remoteHost · remotePort`)을 승인한다.
 * 그 둘이 **같은 키로 섞이면 `df -h` 세션 승인이 포트를 연다** — B-111 이 경고한 사고다.
 *
 * 함정은 optional 필드다. `canonicalJson` 이 `undefined` 키를 **버리므로**(실측)
 * `{...execScope, resource: undefined}` 는 execScope 와 **바이트로 같은 JSON** 이고
 * 따라서 **같은 HMAC** 이다. 그래서 판별 유니온이어야 한다.
 *
 * ⚠ **타입만으로는 이 게이트가 성립하지 않는다**(라운드53 A5). 불완전한 scope 는
 * 컴파일이 안 돼 테스트가 **사라지고**, 그러면 "구현이 옳다" 가 아니라 "시험하지
 * 않았다" 가 된다. 그래서 아래는 **런타임 캐스트로** 불완전 scope 를 만들어 건다.
 */
type TunnelOver = {
  hostId?: string
  remoteHost?: string
  remotePort?: number
  policyEpoch?: string
  tunnelEpoch?: string
}

const tunnelScope = (over: TunnelOver = {}): GrantScope => ({
  tenantId: 'local',
  principalId: 'local',
  hostId: 'db1',
  policyEpoch: 'p1',
  inventoryEpoch: 'i1',
  remoteHost: '127.0.0.1',
  remotePort: 5432,
  tunnelEpoch: 't1',
  ...over,
  sourceKind: 'tunnel',
})

describe('게이트 1 — 자원 grant 는 exec grant 와 섞이지 않는다 (B-111)', () => {
  /**
   * **양성 경로가 먼저다 (라운드54 A4).**
   *
   * 착지분은 음성 단언(`undefined`)만 다섯이었고, 그래서 **`find` 가 터널이면 무조건
   * `undefined` 를 주는 mutant 아래에서도 15건이 전부 초록이었다**(실측). 즉 그 게이트는
   * "터널 조회가 실패한다" 만 증명했을 뿐 **정당한 터널 grant 가 실제로 동작한다**는
   * 것은 한 번도 증명하지 않았다 — 초록이 무엇의 초록인지 모르는 상태다.
   *
   * 음성 단언은 양성 단언이 있을 때만 의미가 있다.
   */
  it('같은 튜플로는 찾는다 — 이 양성이 없으면 아래 음성들이 공허하다', () => {
    const s = createGrantStore(() => 1_000)
    const g = s.mint(tunnelScope(), 5_000)
    expect(s.find(tunnelScope(), 1_000)?.id).toBe(g.id)
  })

  it('터널 grant 도 만료된다 — 창이 실제로 닫힌다', () => {
    let now = 1_000
    const s = createGrantStore(() => now)
    s.mint(tunnelScope(), 5_000)
    expect(s.find(tunnelScope(), now)).toBeDefined()
    now = 6_001
    expect(s.find(tunnelScope(), now)).toBeUndefined()
  })

  it('exec 세션을 민트해도 터널 범위로는 못 찾는다', () => {
    const s = createGrantStore(() => 1_000)
    s.mint(scope({ hostId: 'db1' }), 5_000)
    // 같은 호스트 · 같은 epoch. 다른 것은 **자원이라는 사실**뿐이다.
    expect(s.find(tunnelScope(), 1_000)).toBeUndefined()
  })

  it('터널 grant 로는 exec 을 못 찾는다 — 반대 방향도 막힌다', () => {
    const s = createGrantStore(() => 1_000)
    s.mint(tunnelScope(), 5_000)
    expect(s.find(scope({ hostId: 'db1' }), 1_000)).toBeUndefined()
  })

  it('포트가 다르면 다른 grant 다 — 한 번 승인이 모든 포트를 열지 않는다', () => {
    const s = createGrantStore(() => 1_000)
    s.mint(tunnelScope({ remotePort: 5432 }), 5_000)
    expect(s.find(tunnelScope({ remotePort: 6379 }), 1_000)).toBeUndefined()
  })

  it('remoteHost 가 다르면 다른 grant 다 — 포트만으로 피벗되지 않는다', () => {
    const s = createGrantStore(() => 1_000)
    s.mint(tunnelScope({ remoteHost: '127.0.0.1' }), 5_000)
    expect(s.find(tunnelScope({ remoteHost: '10.0.0.5' }), 1_000)).toBeUndefined()
  })

  /**
   * **이 테스트가 이 파일의 요점이다.** 구현자가 튜플을 빼먹고 scope 를 조립하면
   * (타입이 막지만 `as` 한 번이면 뚫린다) 그 grant 는 **그 호스트의 모든 포트**에
   * 매칭될 수 있다. `keyOf` 가 튜플을 실제로 보는지를 런타임으로 확인한다.
   */
  it('튜플 없이 만든 터널 scope 는 포트를 가진 조회와 매칭되지 않는다 — 런타임 확인', () => {
    const s = createGrantStore(() => 1_000)
    const incomplete = {
      tenantId: 'local',
      principalId: 'local',
      hostId: 'db1',
      sourceKind: 'tunnel',
      policyEpoch: 'p1',
      inventoryEpoch: 'i1',
      // remoteHost · remotePort 가 **없다**
    } as unknown as GrantScope
    const g = s.mint(incomplete, 5_000)

    // **양성 먼저**: 그 불완전 grant 자체는 자기 모양으로 찾힌다. 이것이 없으면
    // 아래 음성이 "민트가 아예 안 됐다" 와 구별되지 않는다(라운드54 A4).
    expect(s.find(incomplete, 1_000)?.id, '불완전 grant 가 민트조차 안 됐다').toBe(g.id)

    // **그리고 확대되지 않는다**: 포트를 가진 조회에는 안 맞는다.
    expect(
      s.find(tunnelScope(), 1_000),
      '튜플 없는 grant 가 포트를 가진 조회에 매칭됐다 — 한 승인이 모든 포트를 연다',
    ).toBeUndefined()
  })
})

/**
 * **B-121 — 실패한 open 이 창을 남기면 안 된다 (라운드56 A4).**
 *
 * 당시 exec 은 mint → abort → begin → execute 순서라 **실패해도 grant 가 남았다**(지금은
 * `begin` 을 못 쓰면 되돌린다 — B-168). exec 의 잔여는 "이 호스트에서 allowlist 밖 exec 을 해도 된다" 이고, 터널의 잔여는 **"바이트가
 * 감사되지 않는다는 화면 없이 이 자원을 열어도 된다"** 다 — 무게가 다르다.
 *
 * 구체적 경로: 첫 open 이 `HOST_KEY_UNKNOWN` 으로 실패 → 운영자가 `trust add` →
 * **두 번째 open 이 grant 를 타고 승인 화면을 안 본다.** 되돌릴 수단이 없으면 배선이
 * 이것을 못 고친다 — `mint`/`find`/`use` 뿐이었다.
 */
describe('B-121 — grant 를 되돌린다', () => {
  it('revoke 뒤에는 같은 범위로 못 찾는다', () => {
    const s = createGrantStore(() => 1_000)
    const g = s.mint(scope(), 5_000)
    expect(s.find(scope(), 1_000)?.id, '전제: 방금 민트한 것이 찾아진다').toBe(g.id)

    s.revoke(g.id)

    expect(s.find(scope(), 1_000), '되돌렸는데 창이 남아 있다').toBeUndefined()
  })

  it('revoke 한 id 는 use 도 못 한다 — 손에 쥔 id 가 뒷문이 되지 않는다', () => {
    const s = createGrantStore(() => 1_000)
    const g = s.mint(scope(), 5_000)
    s.revoke(g.id)
    expect(s.use(g.id), 'revoke 된 grant 를 썼다').toBe(0)
  })

  it('없는 id 를 revoke 해도 던지지 않는다 — 실패 경로가 실패 처리 중에 또 던지면 안 된다', () => {
    const s = createGrantStore(() => 1_000)
    expect(() => s.revoke('없는id')).not.toThrow()
  })

  /**
   * 배선이 "실패하면 내가 민트한 것을 되돌린다" 를 하는 순간 닿는 경로다: 그 사이에
   * 다른 요청이 같은 범위를 민트해 덮었을 수 있다.
   *
   * ⚠ **살아남는 이유가 `revoke` 안의 동일성 확인이 아니다.** `mint` 가 덮을 때 옛
   * 레코드를 `byId` 에서 이미 지우므로, 옛 id 로 온 `revoke` 는 **찾지 못하고 조용히
   * 끝난다.** 그것이 실제로 관측 가능한 불변조건이고 여기서 그것을 잠근다.
   * `revoke` 의 `byKey.get(k) === rec` 는 그 결합이 깨지는 날을 위한 이중 방어이고
   * **지금은 도달하지 않는다**(mutation 으로 확인: 지워도 초록). 그래서 "그 줄이
   * 테스트된다" 고 적지 않는다 — 적으면 다음 사람이 초록을 증거로 오해한다.
   */
  it('덮어써진 옛 grant 를 revoke 해도 새 grant 는 산다', () => {
    const s = createGrantStore(() => 1_000)
    const old = s.mint(scope(), 5_000)
    const fresh = s.mint(scope(), 5_000) // 같은 키를 덮는다

    expect(s.use(old.id), '덮어써진 id 가 아직 살아 있다').toBe(0)

    s.revoke(old.id)

    expect(s.find(scope(), 1_000)?.id, '옛 id 를 되돌렸는데 새 창까지 닫혔다').toBe(fresh.id)
  })

  it('revoke 가 다른 범위의 grant 를 건드리지 않는다', () => {
    const s = createGrantStore(() => 1_000)
    const a = s.mint(scope({ hostId: 'web1' }), 5_000)
    const b = s.mint(scope({ hostId: 'web2' }), 5_000)

    s.revoke(a.id)

    expect(s.find(scope({ hostId: 'web1' }), 1_000)).toBeUndefined()
    expect(s.find(scope({ hostId: 'web2' }), 1_000)?.id, '남의 창까지 닫았다').toBe(b.id)
  })
})

/** **거부는 창보다 세다 (B-196).** 파이프라인의 순서는 `pipeline.test.ts` 가, 범위와 기억은 여기가 잰다. */
describe('사람이 거부하면', () => {
  const at = (now = 1_000) => createGrantStore(() => now)
  const tunnel: GrantScope = {
    tenantId: 'local', principalId: 'local', hostId: 'web1', policyEpoch: 'p1', inventoryEpoch: 'i1',
    sourceKind: 'tunnel', remoteHost: '127.0.0.1', remotePort: 5432, tunnelEpoch: 't1',
  }

  it('그 호스트의 exec 창을 설정 세대와 무관하게 모두 닫고 몇인지 말한다', () => {
    const s = at()
    const old = s.mint(scope({ policyEpoch: 'p0', inventoryEpoch: 'i0' }), 5_000)
    s.mint(scope(), 5_000)
    expect(s.decline(scope(), 'q')).toBe(2)
    expect(s.find(scope(), 1_000)).toBeUndefined()
    expect(s.find(scope({ policyEpoch: 'p0', inventoryEpoch: 'i0' }), 1_000)).toBeUndefined()
    expect(s.use(old.id), '손에 쥔 id 가 뒷문이 된다').toBe(0)
  })

  it.each([['tenantId'], ['principalId'], ['hostId']] as const)('%s 가 다른 창은 그대로다', (field) => {
    const s = at()
    const other = s.mint(scope({ [field]: 'other' }), 5_000)
    expect(s.decline(scope(), 'q')).toBe(0)
    expect(s.find(scope({ [field]: 'other' }), 1_000)?.id).toBe(other.id)
  })

  it('터널 창은 그대로다 — 명령이 아니라 자원의 승인이다', () => {
    const s = at()
    const t = s.mint(tunnel, 5_000)
    expect(s.decline(scope(), 'q')).toBe(0)
    expect(s.find(tunnel, 1_000)?.id).toBe(t.id)
  })

  it('이미 끝난 창은 닫았다고 세지 않는다', () => {
    let now = 1_000
    const s = createGrantStore(() => now)
    s.mint(scope(), 5_000)
    now = 6_001
    expect(s.decline(scope(), 'q')).toBe(0)
  })

  it('거부한 요청은 승인할 때까지 기억한다 — 주체와 호스트마다 따로다', () => {
    const s = at()
    s.decline(scope(), 'q')
    expect([s.declined(scope(), 'q'), s.declined(scope(), 'z')]).toEqual([true, false])
    for (const f of ['tenantId', 'principalId', 'hostId'] as const) {
      expect(s.declined(scope({ [f]: 'other' }), 'q'), f).toBe(false)
      s.accepted(scope({ [f]: 'other' }), 'q')
    }
    expect(s.declined(scope(), 'q'), '남의 승인이 거부를 지웠다').toBe(true)
    s.accepted(scope(), 'q')
    expect(s.declined(scope(), 'q')).toBe(false)
  })

  it('기억할 요청이 없으면 창만 닫는다 — 터널은 exec 창을 타지 않아 기억할 것이 없다', () => {
    const s = at()
    s.mint(scope(), 5_000)
    expect(s.decline(scope())).toBe(1)
    expect(s.find(scope(), 1_000)).toBeUndefined()
    for (let i = 0; i < DECLINED_MAX; i += 1) s.decline(scope(), `n${String(i)}`)
    s.decline(scope())
    expect(s.declined(scope(), 'n0'), '기억할 것이 없는 거부가 옛 거부를 밀어냈다').toBe(true)
  })

  it('기억은 유계이고, 다시 거부한 것은 새것으로 친다', () => {
    const s = at()
    s.decline(scope(), 'q')
    s.decline(scope(), 'old')
    s.decline(scope(), 'q')
    for (let i = 0; i < DECLINED_MAX - 1; i += 1) s.decline(scope(), `n${String(i)}`)
    expect([s.declined(scope(), 'q'), s.declined(scope(), 'old')]).toEqual([true, false])
  })

  /** 어느 질문의 답인지 모르는 거부다. 호스트를 모르므로 그 사람의 것을 모두 닫는다(B-164). */
  it('declineAll 은 그 사람의 exec 창을 모든 호스트에서 닫고 수를 말한다', () => {
    const s = at()
    const mine = [scope(), scope({ hostId: 'web2' }), scope({ hostId: 'web2', policyEpoch: 'p0' })]
    const others = [scope({ tenantId: 'other' }), scope({ principalId: 'other' }), tunnel]
    const ids = mine.map((g) => s.mint(g, 5_000).id)
    for (const g of others) s.mint(g, 5_000)
    expect(s.declineAll({ tenantId: 'local', principalId: 'local' })).toBe(3)
    expect(mine.map((g) => s.find(g, 1_000))).toEqual([undefined, undefined, undefined])
    expect(ids.map((id) => s.use(id)), '손에 쥔 id 가 뒷문이 된다').toEqual([0, 0, 0])
    expect(others.map((g) => s.find(g, 1_000) !== undefined), '남의 창이나 터널 창을 닫았다').toEqual([true, true, true])
  })

  it('declineAll 도 이미 끝난 창은 세지 않는다', () => {
    let now = 1_000
    const s = createGrantStore(() => now)
    s.mint(scope(), 1_000)
    s.mint(scope({ hostId: 'web2' }), 5_000)
    now = 3_000
    expect(s.declineAll({ tenantId: 'local', principalId: 'local' })).toBe(1)
  })
})

/**
 * **B-118 — `allowOpen` 을 조여도 기존 터널 grant 가 안 닫혔다 (라운드55).**
 *
 * `grant.ts` 주석은 `policyEpoch`·`inventoryEpoch` 가 *"설정을 리로드해 allowlist 를
 * 조였는데 창이 안 닫히면 조인 의미가 없다"* 를 막는다고 적는다. **터널 천장에는 그
 * 문장이 참이 아니었다** — 그 둘 중 어느 것도 `tunnels.allowOpen` 을 보지 않기 때문이다.
 *
 * 새 open 은 배선이 `resolve` 를 `find` **앞**에 두므로 살아남지만, 그것은 **순서에만
 * 기댄 안전**이다. 누가 "승인 캐시 최적화" 로 `find` 를 앞으로 옮기면 조인 `allowOpen`
 * 이 grant 로 뚫린다. 세 번째 축이 그 의존을 없앤다.
 */
describe('B-118 — allowOpen 을 조이면 터널 grant 가 닫힌다', () => {
  it('policyEpoch 도 inventoryEpoch 도 allowOpen 변경을 못 본다 — 실측', () => {
    const withOpen = (allowOpen: unknown): unknown => ({
      tenantId: 'local',
      hosts: [{ id: 'db1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } }],
      policy: { autoAllow: [{ argv0: 'uptime', args: [] }] },
      tunnels: { allowOpen },
    })
    const wide = parseConfig(withOpen([{ hostId: 'db1', remoteHost: '127.0.0.1', remotePort: 5432 }]))
    const tight = parseConfig(withOpen([{ hostId: 'db1', remoteHost: '127.0.0.1', remotePort: 6379 }]))

    // 두 epoch 는 **같다** — 조여도 창이 안 닫힌다는 것의 실체다.
    expect(epochOf(wide.policy)).toBe(epochOf(tight.policy))
    expect(epochOf(wide.hosts)).toBe(epochOf(tight.hosts))

    // 세 번째 축만 다르다.
    expect(tunnelEpochOf(wide)).not.toBe(tunnelEpochOf(tight))
  })

  it('tunnelEpoch 이 다르면 못 찾는다', () => {
    const s = createGrantStore(() => 1_000)
    s.mint(tunnelScope(), 5_000)
    expect(s.find(tunnelScope({ tunnelEpoch: 'other' }), 1_000), '조였는데 창이 남았다').toBeUndefined()
  })

  it('tunnels 절이 없어도 epoch 을 만든다 — 던지지 않는다', () => {
    const cfg = parseConfig({
      tenantId: 'local',
      hosts: [{ id: 'db1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } }],
      policy: { autoAllow: [] },
    })
    expect(typeof tunnelEpochOf(cfg)).toBe('string')
  })
})
