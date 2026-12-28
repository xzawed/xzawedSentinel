# 1-B 승인 에스컬레이션 실행계획

> ⚠ **전부 착지했다 — 실물이 진실원이다.** 빈 체크박스는 미착수가 아니고, 아래 스니펫은 착지 이후 수정을 담고 있지
> 않으므로 복사하지 않는다. 실물은 `core/src/approve/` · `core/src/pipeline.ts` · `mcp-server/src/approver/elicit.ts` ·
> `mcp-server/src/tools/exec-shell.ts` 다.

> **에이전트 작업자에게:** 필수 하위 스킬 — `superpowers:subagent-driven-development`(권장)
> 또는 `superpowers:executing-plans` 로 태스크 단위로 구현한다. 단계는 `- [ ]` 체크박스다.

**목표** `needs-approval` 에 사람이 답하는 경로를 놓고, 그 답이 **세션 범위**로 유효하게 한다.

**아키텍처** `core` 에 순수 grant(HMAC·검증)를 두고, 파이프라인이 `approve` 단계에서
**조회 → 없으면 승인 → 발급** 한다. MCP 쪽은 `elicitInput` 으로 사람에게 묻는 `Approver`
구현 하나다. `core` 는 MCP 를 모른다(불변조건 7).

**기술 스택** TypeScript · `node:crypto`(HMAC) · vitest · `@modelcontextprotocol/server`

**스펙** [`specs/2026-09-10-slice1b-approval-design.md`](../specs/2026-09-10-slice1b-approval-design.md)
— 이 계획은 그 문서를 논거로 삼는다. 실행자는 **둘 다** 읽는다.

## 전역 제약

- **불변조건 10개**는 `docs/superpowers/GOVERNANCE.md` 가 진실원이다. 4·8 은 1-B 가
  이미 개정했다(스펙 §4). 나머지는 손대지 않는다.
- `packages/core` 는 **MCP 를 import 하지 않는다**(불변조건 7).
- `stdout` 금지 — `console.log`/`process.stdout.write` 없음(불변조건 10).
- 커밋 전 `npm run check` 필수. `main` 직접 커밋 금지 — 브랜치 → PR.
- **TDD**: 실패 테스트 → **실패를 눈으로 확인** → 최소 구현 → 통과. 2단계를 건너뛰지 않는다.
- 새 방어를 넣었으면 **그것을 지운 mutant 가 죽는지** 같이 본다.
- 문서 파일을 파이썬으로 쓰지 마라 — CRLF 가 섞인다. `Edit`/`Write` 를 쓴다.

## 파일 구조

| 파일 | 책임 |
|---|---|
| `packages/core/src/approve/grant.ts` | **신규.** grant 발급·검증. 순수 함수 + 메모리 저장소. I/O 없음 |
| `packages/core/src/approve/types.ts` | **신규.** `ApprovalAnswer` · `GrantScope` · `GrantRecord` |
| `packages/core/src/pipeline.ts` | 수정. `approve` 단계를 조회 → 승인 → 발급으로 |
| `packages/core/src/audit/chain.ts` | 수정. `begin` 에 `grantId` · `grantUse` · `viaGrant` |
| `packages/core/src/index.ts` | 수정. 새 표면 export |
| `packages/mcp-server/src/approver/elicit.ts` | **신규.** `elicitInput` 기반 `Approver` |
| `packages/mcp-server/src/tool-types.ts` | 수정. `HandlerCtx` 에 `elicitInput` 노출 |
| `packages/mcp-server/src/tools/exec-shell.ts` | **신규.** `ssh_exec_shell` |
| `packages/mcp-server/src/server.ts` | 수정. approver 주입 배선 |

---

## Task 1: grant 타입과 순수 발급·검증

**Files:**
- Create: `packages/core/src/approve/types.ts`, `packages/core/src/approve/grant.ts`
- Test: `packages/core/test/grant.test.ts`

**Interfaces:**
- Consumes: 없음 (순수)
- Produces:
  ```ts
  export type GrantScope = {
    readonly tenantId: string
    readonly principalId: string
    readonly hostId: string
    readonly sourceKind: 'exec'
    readonly policyEpoch: string
    readonly inventoryEpoch: string
  }
  export type GrantRecord = { readonly id: string; readonly scope: GrantScope; readonly expMs: number; uses: number }
  export interface GrantStore {
    mint(scope: GrantScope, ttlMs: number): GrantRecord
    find(scope: GrantScope, nowMs: number): GrantRecord | undefined
    use(id: string): number
  }
  export function createGrantStore(now: () => number): GrantStore
  ```

- [ ] **Step 1: 실패 테스트를 쓴다**

`packages/core/test/grant.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { createGrantStore, type GrantScope } from '../src/approve/grant.js'

const scope = (over: Partial<GrantScope> = {}): GrantScope => ({
  tenantId: 'local',
  principalId: 'local',
  hostId: 'web1',
  sourceKind: 'exec',
  policyEpoch: 'p1',
  inventoryEpoch: 'i1',
  ...over,
})

describe('grant 저장소', () => {
  it('발급한 grant 를 같은 범위로 찾는다', () => {
    let now = 1_000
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
})
```

- [ ] **Step 2: 실패를 눈으로 확인한다**

실행: `npx vitest run --project unit packages/core/test/grant.test.ts`
기대: `Cannot find module '../src/approve/grant.js'` 로 전건 실패.

- [ ] **Step 3: 타입을 만든다**

`packages/core/src/approve/types.ts`:

```ts
/**
 * 사람이 돌려주는 답. **`session: false` 가 기본이어야 한다** — 세션은 사람이
 * 고르는 것이지 기본값이 아니다(스펙 §5).
 */
export type ApprovalAnswer =
  | { readonly kind: 'decline' }
  | { readonly kind: 'accept'; readonly session: false }
  | { readonly kind: 'accept'; readonly session: true; readonly ttlMs: number }
```

- [ ] **Step 4: 저장소를 만든다**

`packages/core/src/approve/grant.ts`:

```ts
import { createHmac, randomBytes } from 'node:crypto'
import { canonicalJson } from '../config/load.js'

export type GrantScope = {
  readonly tenantId: string
  readonly principalId: string
  readonly hostId: string
  readonly sourceKind: 'exec'
  readonly policyEpoch: string
  readonly inventoryEpoch: string
}

export type GrantRecord = {
  readonly id: string
  readonly scope: GrantScope
  readonly expMs: number
  uses: number
}

export interface GrantStore {
  mint(scope: GrantScope, ttlMs: number): GrantRecord
  find(scope: GrantScope, nowMs: number): GrantRecord | undefined
  use(id: string): number
}

/**
 * 범위를 **정규 JSON 의 HMAC** 으로 키잉한다. 키는 프로세스 시작 시 랜덤이고
 * **메모리 전용**이다 — 재시작이 미결 grant 를 전부 무효화하는 것은 의도된 동작이다
 * (스펙 §3-1). 디스크에 쓰지 않는다.
 *
 * 필드를 빼면 그 축이 grant 를 안 가른다. `policyEpoch`·`inventoryEpoch` 가 여기 있는
 * 이유가 그것이다 — 설정을 리로드해 allowlist 를 조였는데 창이 안 닫히면 조인 의미가 없다.
 */
export function createGrantStore(now: () => number): GrantStore {
  const key = randomBytes(32)
  const byKey = new Map<string, GrantRecord>()
  const byId = new Map<string, GrantRecord>()

  const keyOf = (s: GrantScope): string =>
    createHmac('sha256', key).update(canonicalJson(s)).digest('hex')

  return {
    mint(scope, ttlMs) {
      const rec: GrantRecord = {
        id: randomBytes(12).toString('hex'),
        scope,
        expMs: now() + ttlMs,
        uses: 0,
      }
      byKey.set(keyOf(scope), rec)
      byId.set(rec.id, rec)
      return rec
    },
    find(scope, nowMs) {
      const rec = byKey.get(keyOf(scope))
      if (rec === undefined) return undefined
      if (nowMs > rec.expMs) {
        byKey.delete(keyOf(scope))
        byId.delete(rec.id)
        return undefined
      }
      return rec
    },
    use(id) {
      const rec = byId.get(id)
      if (rec === undefined) return 0
      rec.uses += 1
      return rec.uses
    },
  }
}
```

- [ ] **Step 5: 통과를 확인한다**

실행: `npx vitest run --project unit packages/core/test/grant.test.ts`
기대: 전건 PASS.

- [ ] **Step 6: mutant 로 방어를 확인한다**

`grant.ts` 의 `GrantScope` 에서 `policyEpoch` 를 `keyOf` 입력에서 빼 본다
(`canonicalJson({ ...s, policyEpoch: '' })`). 재실행 → `policyEpoch 이 다르면 못 찾는다`
가 **죽어야 한다.** 확인 후 **반드시 원복**하고 `git status` 가 깨끗한지 본다.

- [ ] **Step 7: 커밋**

```bash
git add packages/core/src/approve packages/core/test/grant.test.ts
git commit -m "feat(core): 세션 grant 저장소 — 범위 HMAC · epoch 결합 · 메모리 전용 키"
```

---

## Task 2: 파이프라인 배선 — 조회 → 승인 → 발급

**Files:**
- Modify: `packages/core/src/pipeline.ts` (`Approver` 타입, `approve` 단계, `PipelineDeps`)
- Modify: `packages/core/src/index.ts` (새 표면 export)
- Test: `packages/core/test/pipeline.test.ts` (추가)

**Interfaces:**
- Consumes: Task 1 의 `createGrantStore` · `GrantScope` · `ApprovalAnswer`
- Produces:
  ```ts
  export type Approver = { request(req: ApprovalRequest & { scope: GrantScope }): Promise<ApprovalAnswer> }
  // PipelineDeps 에 추가:
  readonly grants?: GrantStore
  readonly now?: () => number
  ```

- [ ] **Step 1: 실패 테스트를 쓴다**

`packages/core/test/pipeline.test.ts` 말미에 붙인다. 기존 헬퍼(`deps` · `run` · `codeOf` ·
`okAdapter`)를 그대로 쓴다.

```ts
describe('1-B — 세션 grant', () => {
  const accepting = (answer: ApprovalAnswer): Approver => ({ request: () => Promise.resolve(answer) })
  const counting = (answer: ApprovalAnswer): { approver: Approver; calls: number[] } => {
    const calls: number[] = []
    return {
      approver: { request: () => { calls.push(1); return Promise.resolve(answer) } },
      calls,
    }
  }

  it('세션 승인 뒤 같은 호스트의 다른 exec 은 다시 묻지 않는다', async () => {
    const { approver, calls } = counting({ kind: 'accept', session: true, ttlMs: 300_000 })
    const d = deps({ approver, grants: createGrantStore(() => 1_000), now: () => 1_000 })
    await run(d, { kind: 'exec', argv: ['systemctl', 'status', 'nginx'] })
    await run(d, { kind: 'exec', argv: ['systemctl', 'restart', 'nginx'] })
    expect(calls.length, '두 번째가 다시 물었다').toBe(1)
  })

  it('session:false 면 매번 묻는다', async () => {
    const { approver, calls } = counting({ kind: 'accept', session: false })
    const d = deps({ approver, grants: createGrantStore(() => 1_000), now: () => 1_000 })
    await run(d, { kind: 'exec', argv: ['a1'] })
    await run(d, { kind: 'exec', argv: ['a2'] })
    expect(calls.length).toBe(2)
  })

  it('shell 은 창이 열려 있어도 매번 묻는다 (G3)', async () => {
    const { approver, calls } = counting({ kind: 'accept', session: true, ttlMs: 300_000 })
    const d = deps({ approver, grants: createGrantStore(() => 1_000), now: () => 1_000 })
    await run(d, { kind: 'exec', argv: ['a1'] })
    await run(d, { kind: 'shell', script: 'df -h' })
    expect(calls.length, 'shell 이 grant 를 탔다').toBe(2)
  })

  it.each([
    [{ kind: 'exec', argv: ['a2'], cwd: '/srv' }, 'cwd'],
    [{ kind: 'exec', argv: ['a2'], env: { A: 'b' } }, 'env'],
  ])('%o 를 달면 창 안에서도 다시 묻는다 (G4 · 불변조건 5)', async (intent) => {
    const { approver, calls } = counting({ kind: 'accept', session: true, ttlMs: 300_000 })
    const d = deps({ approver, grants: createGrantStore(() => 1_000), now: () => 1_000 })
    await run(d, { kind: 'exec', argv: ['a1'] })
    await run(d, intent as never)
    expect(calls.length).toBe(2)
  })

  it('창이 열려 있어도 approver 가 없어지면 탑승하지 못한다 (불변조건 3)', async () => {
    const grants = createGrantStore(() => 1_000)
    const withApprover = deps({
      approver: accepting({ kind: 'accept', session: true, ttlMs: 300_000 }),
      grants,
      now: () => 1_000,
    })
    await run(withApprover, { kind: 'exec', argv: ['a1'] })
    const without = deps({ grants, now: () => 1_000 })
    expect(await codeOf(run(without, { kind: 'exec', argv: ['a2'] }))).toBe('APPROVAL_UNAVAILABLE')
  })

  it('denied 는 grant 로 뚫리지 않는다', async () => {
    const grants = createGrantStore(() => 1_000)
    const d = deps({
      approver: accepting({ kind: 'accept', session: true, ttlMs: 300_000 }),
      grants,
      now: () => 1_000,
    })
    await run(d, { kind: 'exec', argv: ['a1'] })
    // 다른 테넌트의 principal → 정책 엔진이 denied 를 낸다
    const other = localPrincipal('other')
    await expect(
      runPipeline(d, other, 'web1', { kind: 'exec', argv: ['a2'] } as never, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'POLICY_DENIED' })
  })

  it('만료되면 다시 묻는다', async () => {
    let now = 1_000
    const { approver, calls } = counting({ kind: 'accept', session: true, ttlMs: 5_000 })
    const d = deps({ approver, grants: createGrantStore(() => now), now: () => now })
    await run(d, { kind: 'exec', argv: ['a1'] })
    now = 6_001
    await run(d, { kind: 'exec', argv: ['a2'] })
    expect(calls.length).toBe(2)
  })

  it('allowlist 통과 명령은 grant 를 조회하지도 발급하지도 않는다 (오탐 가드)', async () => {
    const { approver, calls } = counting({ kind: 'accept', session: true, ttlMs: 300_000 })
    const d = deps({ approver, grants: createGrantStore(() => 1_000), now: () => 1_000 })
    await run(d, EXEC) // EXEC = df -h, cfg 의 autoAllow 에 있다
    expect(calls.length).toBe(0)
  })
})
```

- [ ] **Step 2: 실패를 눈으로 확인한다**

실행: `npx vitest run --project unit packages/core/test/pipeline.test.ts -t '1-B'`
기대: 타입 오류(`grants` 가 `PipelineDeps` 에 없다) 또는 전건 실패.

- [ ] **Step 3: `Approver` 계약과 `PipelineDeps` 를 넓힌다**

`packages/core/src/pipeline.ts` — 기존 `Approver` 선언을 바꾼다:

```ts
import type { GrantScope, GrantStore } from './approve/grant.js'
import type { ApprovalAnswer } from './approve/types.js'

/**
 * 사람이 **범위까지** 답한다. 초판은 `'accept' | 'decline'` 이라 "무엇을 승인했는가" 가
 * 없었다 — 세션 승인은 그것을 사람이 고르는 것이므로 응답에 실려야 한다(스펙 §5).
 */
export type Approver = {
  request(req: ApprovalRequest & { readonly scope: GrantScope }): Promise<ApprovalAnswer>
}
```

`PipelineDeps` 에 둘을 더한다:

```ts
  readonly approver?: Approver
  /** 없으면 세션 승인이 발급되지 않는다 — 매번 묻는다. */
  readonly grants?: GrantStore
  /** 테스트 주입용. 기본은 `Date.now`. */
  readonly now?: () => number
```

- [ ] **Step 4: `approve` 단계를 조회 → 승인 → 발급으로 바꾼다**

`pipeline.ts` 의 `else { … }` 블록(현행 `// ── 4. approve ──`)을 통째로 바꾼다:

```ts
  } else {
    // ── 4. approve ──────────────────────────────────────────────────
    /**
     * **탑승 조건 다섯을 전부 본다**(스펙 §3-2). 하나라도 빠지면 그 축이 무방비다:
     *   sourceKind → exec 승인을 shell 이 탄다
     *   cwd/env    → 불변조건 5 가 창 크기만큼 뚫린다
     *   approver   → 불변조건 3 이 "과거에 승인이 있었다" 로 대체된다
     */
    if (deps.approver === undefined) {
      return fail(
        new SentinelError(
          'APPROVAL_UNAVAILABLE',
          `승인이 필요하지만 승인 경로가 없다: ${decision.reason}`,
        ),
      )
    }

    const nowMs = (deps.now ?? Date.now)()
    const rideable =
      desc.sourceKind === 'exec' && desc.cwd === null && desc.envKeys.length === 0
    const scope: GrantScope = {
      tenantId: principal.tenantId,
      principalId: principal.id,
      hostId: host.config.id,
      sourceKind: 'exec',
      policyEpoch: policyEpochAtDecision,
      inventoryEpoch: deps.inventory.epoch,
    }

    const existing =
      rideable && deps.grants !== undefined ? deps.grants.find(scope, nowMs) : undefined

    if (existing !== undefined) {
      via = { grantId: existing.id, grantUse: deps.grants?.use(existing.id) ?? 1, minted: false }
    } else {
      const answer = await deps.approver.request({
        principal,
        hostId: host.config.id,
        sourceKind: desc.sourceKind,
        argvCanonical: desc.argvCanonical,
        ...(desc.script === undefined ? {} : { script: desc.script }),
        cwd: desc.cwd,
        envKeys: desc.envKeys,
        wireHash: op.hash,
        reason: decision.reason,
        recentTaints: deps.taint.recent(3),
        scope,
      })
      if (answer.kind !== 'accept') {
        return fail(new SentinelError('APPROVAL_DENIED', '승인이 거부되었다'))
      }
      if (answer.session && rideable && deps.grants !== undefined) {
        const rec = deps.grants.mint(scope, answer.ttlMs)
        via = { grantId: rec.id, grantUse: deps.grants.use(rec.id), minted: true }
      }
    }
    finalDecision = 'approved'
  }
```

`finalDecision` 선언 근처에 `via` 를 더한다:

```ts
  let finalDecision: 'allow' | 'approved'
  let via: { grantId: string; grantUse: number; minted: boolean } | undefined
```

- [ ] **Step 5: export 표면을 넓힌다**

`packages/core/src/index.ts` 에 추가:

```ts
export { createGrantStore } from './approve/grant.js'
export type { GrantRecord, GrantScope, GrantStore } from './approve/grant.js'
export type { ApprovalAnswer } from './approve/types.js'
```

- [ ] **Step 6: 통과를 확인한다**

실행: `npm run check`
기대: 전건 PASS. 기존 파이프라인 테스트가 `Approver` 계약 변경으로 깨지면 **그 테스트의
반환값을 `{ kind: 'accept', session: false }` 로 고친다** — 계약이 바뀐 것이지 동작이
바뀐 것이 아니다.

- [ ] **Step 7: mutant 넷을 확인한다**

하나씩 넣고 재실행한 뒤 **반드시 원복**한다. 각각이 죽어야 한다.

```
① rideable 에서 `desc.sourceKind === 'exec'` 제거   → 'shell 은 …매번 묻는다' 사멸
② rideable 에서 cwd/env 검사 제거                    → 'cwd/env …다시 묻는다' 사멸
③ approver === undefined 검사를 탑승 뒤로 이동        → '불변조건 3' 사멸
④ scope 에서 policyEpoch 제거                        → Task 1 의 epoch 테스트 사멸
```

- [ ] **Step 8: 커밋**

```bash
git add packages/core/src/pipeline.ts packages/core/src/index.ts packages/core/test/pipeline.test.ts
git commit -m "feat(core): 파이프라인 세션 grant 배선 — 탑승 조건 다섯"
```

---

## Task 3: 감사에 탑승 기록

**Files:**
- Modify: `packages/core/src/audit/chain.ts` (`AuditEvent` 의 `begin`)
- Modify: `packages/core/src/pipeline.ts` (`begin` 호출부)
- Test: `packages/core/test/pipeline.test.ts` (추가)

**Interfaces:**
- Consumes: Task 2 의 `via`
- Produces: `begin` 레코드의 `grantId?: string` · `grantUse?: number` · `viaGrant?: boolean`

- [ ] **Step 1: 실패 테스트를 쓴다**

```ts
it('민트와 탑승이 감사에서 구별된다', async () => {
  const d = deps({
    approver: { request: () => Promise.resolve({ kind: 'accept', session: true, ttlMs: 300_000 }) },
    grants: createGrantStore(() => 1_000),
    now: () => 1_000,
  })
  await run(d, { kind: 'exec', argv: ['a1'] })
  await run(d, { kind: 'exec', argv: ['a2'] })
  const begins = d.audit.read('local').filter((r) => r.type === 'begin')
  expect(begins).toHaveLength(2)
  expect(begins[0], '민트').toMatchObject({ viaGrant: false, grantUse: 1 })
  expect(begins[1], '탑승').toMatchObject({ viaGrant: true, grantUse: 2 })
  expect(begins[0]?.grantId).toBe(begins[1]?.grantId)
})
```

- [ ] **Step 2: 실패를 눈으로 확인한다**

실행: `npx vitest run --project unit packages/core/test/pipeline.test.ts -t '민트와 탑승'`
기대: `viaGrant` 가 `undefined` 라 FAIL.

- [ ] **Step 3: `AuditEvent` 를 넓힌다**

`chain.ts` 의 `type: 'begin'` 분기에 셋을 더한다:

```ts
      /**
       * 승인 1회에 실행 N회가 체인에서 보여야 한다. `decision: 'approved'` 만으로는
       * **민트와 탑승이 구별되지 않아** 감사가 "사람이 N번 승인했다" 로 읽힌다.
       */
      readonly grantId?: string
      readonly grantUse?: number
      readonly viaGrant?: boolean
```

- [ ] **Step 4: `begin` 호출부에 싣는다**

`pipeline.ts` 의 `deps.audit.append(..., { type: 'begin', ... })` 에 추가:

```ts
      ...(via === undefined
        ? {}
        : { grantId: via.grantId, grantUse: via.grantUse, viaGrant: !via.minted }),
```

- [ ] **Step 5: 통과를 확인한다**

실행: `npm run check` → PASS.

- [ ] **Step 6: mutant**

`viaGrant: !via.minted` 를 `viaGrant: false` 로 고정 → 위 테스트가 죽어야 한다. 원복.

- [ ] **Step 7: 커밋**

```bash
git add packages/core/src/audit/chain.ts packages/core/src/pipeline.ts packages/core/test/pipeline.test.ts
git commit -m "feat(core): 감사 begin 에 grantId·grantUse·viaGrant"
```

---

## Task 4: elicitation Approver

**Files:**
- Create: `packages/mcp-server/src/approver/elicit.ts`
- Modify: `packages/mcp-server/src/tool-types.ts` (`HandlerCtx` 에 `elicitInput`)
- Test: `packages/mcp-server/test/approver.test.ts`

**Interfaces:**
- Consumes: `core` 의 `Approver` · `ApprovalAnswer` · `ApprovalRequest`
- Produces: `export function createElicitApprover(ctx: HandlerCtx, ttlMs: number): Approver`

SDK 실물(컴파일러로 확인함):

```ts
ElicitRequestFormParams = { message: string; requestedSchema: { type: 'object'; properties: {…}; required?: string[] } }
ElicitResult            = { action: 'accept' | 'decline' | 'cancel'; content?: {…} }
ctx.mcpReq.elicitInput(params) => Promise<ElicitResult>
```

- [ ] **Step 1: 실패 테스트를 쓴다**

`packages/mcp-server/test/approver.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { createElicitApprover } from '../src/approver/elicit.js'

type Captured = { message: string }
const ctxWith = (action: string, content?: Record<string, unknown>) => {
  const seen: Captured[] = []
  const ctx = {
    mcpReq: {
      signal: new AbortController().signal,
      elicitInput: (p: { message: string }) => {
        seen.push({ message: p.message })
        return Promise.resolve({ action, ...(content === undefined ? {} : { content }) })
      },
    },
  }
  return { ctx: ctx as never, seen }
}

const req = {
  principal: { tenantId: 'local', id: 'local', source: 'stdio-local' },
  hostId: 'web1',
  sourceKind: 'exec' as const,
  argvCanonical: ['systemctl', 'restart', 'nginx'],
  cwd: null,
  envKeys: [],
  wireHash: 'sha256:' + 'a'.repeat(64),
  reason: 'allowlist 에 매칭되는 규칙이 없다',
  recentTaints: [],
  scope: {
    tenantId: 'local', principalId: 'local', hostId: 'web1',
    sourceKind: 'exec' as const, policyEpoch: 'p1', inventoryEpoch: 'i1',
  },
}

describe('elicitation Approver', () => {
  it('decline 은 decline 이다', async () => {
    const { ctx } = ctxWith('decline')
    expect(await createElicitApprover(ctx, 300_000).request(req as never))
      .toEqual({ kind: 'decline' })
  })

  it('cancel 도 decline 이다 — 무응답은 거부다 (불변조건 3)', async () => {
    const { ctx } = ctxWith('cancel')
    expect(await createElicitApprover(ctx, 300_000).request(req as never))
      .toEqual({ kind: 'decline' })
  })

  it('once 를 고르면 세션이 아니다 — 세션은 기본값이 아니다', async () => {
    const { ctx } = ctxWith('accept', { grant: 'once' })
    expect(await createElicitApprover(ctx, 300_000).request(req as never))
      .toEqual({ kind: 'accept', session: false })
  })

  it('session 을 고르면 TTL 이 실린다', async () => {
    const { ctx } = ctxWith('accept', { grant: 'session' })
    expect(await createElicitApprover(ctx, 300_000).request(req as never))
      .toEqual({ kind: 'accept', session: true, ttlMs: 300_000 })
  })

  it('content 가 없으면 세션이 아니다 — 모르면 좁은 쪽', async () => {
    const { ctx } = ctxWith('accept')
    expect(await createElicitApprover(ctx, 300_000).request(req as never))
      .toEqual({ kind: 'accept', session: false })
  })

  it('화면이 범위를 말한다 — 안 말하면 df -h 승인이 조용히 창을 연다', async () => {
    const { ctx, seen } = ctxWith('accept', { grant: 'once' })
    await createElicitApprover(ctx, 300_000).request(req as never)
    const m = seen[0]?.message ?? ''
    expect(m).toContain('web1')
    expect(m, '기간을 말해야 한다').toMatch(/5\s*분|300/)
    expect(m, '제외 대상을 말해야 한다').toMatch(/셸|shell/)
  })
})
```

- [ ] **Step 2: 실패를 눈으로 확인한다**

실행: `npx vitest run --project unit packages/mcp-server/test/approver.test.ts`
기대: 모듈 없음으로 전건 실패.

- [ ] **Step 3: `HandlerCtx` 를 넓힌다**

`packages/mcp-server/src/tool-types.ts` — `HandlerCtx` 에 `elicitInput` 을 노출한다.
SDK 의 `ServerContext['mcpReq']` 에 실제로 있는 필드다(컴파일러로 확인).

```ts
export type HandlerCtx = {
  readonly mcpReq: {
    readonly signal: AbortSignal
    readonly elicitInput: (params: {
      message: string
      requestedSchema: {
        type: 'object'
        properties: Record<string, unknown>
        required?: string[]
      }
    }) => Promise<{ action: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown> }>
  }
}
```

- [ ] **Step 4: Approver 를 만든다**

`packages/mcp-server/src/approver/elicit.ts`:

```ts
import type { ApprovalAnswer, Approver } from '@sentinel-ssh/core'
import type { HandlerCtx } from '../tool-types.js'

/**
 * **범위를 말하지 않는 세션 승인은 함정이다.** `df -h` 승인이 조용히 창을 열면 사람은
 * 자기가 무엇을 줬는지 모른다(스펙 §6). 그리고 창 안에서는 taint 경고가 다시 뜨지
 * 않는다 — 그 사실 자체를 화면이 말한다.
 */
export function createElicitApprover(ctx: HandlerCtx, ttlMs: number): Approver {
  const minutes = Math.round(ttlMs / 60_000)
  return {
    async request(req) {
      const what =
        req.sourceKind === 'shell'
          ? `셸 스크립트: ${req.script ?? ''}`
          : req.argvCanonical.join(' ')
      const taints = req.recentTaints.length
      const message =
        `${req.hostId} 에서 실행: ${what}\n` +
        `사유: ${req.reason}\n` +
        (taints > 0 ? `⚠ 직전에 신뢰 불가 출력을 ${String(taints)}건 읽었습니다\n` : '') +
        `\n"session" 을 고르면 앞으로 ${String(minutes)}분간 ${req.hostId} 의 allowlist 밖 ` +
        `exec 을 다시 묻지 않습니다. 셸 · cwd · env 는 제외이며, 그동안 이 경고도 뜨지 않습니다.`

      const r = await ctx.mcpReq.elicitInput({
        message,
        requestedSchema: {
          type: 'object',
          properties: {
            grant: {
              type: 'string',
              enum: ['once', 'session'],
              enumNames: ['이번 한 번만', `${String(minutes)}분간 세션`],
              default: 'once',
            },
          },
          required: ['grant'],
        },
      })

      // **cancel 도 decline 이다.** 무응답을 통과로 읽으면 불변조건 3 이 깨진다.
      if (r.action !== 'accept') return { kind: 'decline' }

      // 모르면 좁은 쪽. `session` 은 사람이 **명시적으로** 골랐을 때만이다.
      const answer: ApprovalAnswer =
        r.content?.['grant'] === 'session'
          ? { kind: 'accept', session: true, ttlMs }
          : { kind: 'accept', session: false }
      return answer
    },
  }
}
```

- [ ] **Step 5: 통과를 확인한다**

실행: `npm run check` → PASS.

- [ ] **Step 6: mutant 둘**

```
① `r.action !== 'accept'` 를 `r.action === 'decline'` 로  → 'cancel 도 decline' 사멸
② 기본값을 session 으로 (`!== 'once'`)                    → 'content 가 없으면 세션이 아니다' 사멸
```

원복 후 `git status` 확인.

- [ ] **Step 7: 커밋**

```bash
git add packages/mcp-server/src/approver packages/mcp-server/src/tool-types.ts packages/mcp-server/test/approver.test.ts
git commit -m "feat(mcp-server): elicitation Approver — 범위 표시 · cancel 은 거부"
```

---

## Task 5: 서버 배선 — approver 와 grant 저장소 주입

**Files:**
- Modify: `packages/mcp-server/src/server.ts` (`defaultBuildDeps` · 툴 호출 경로)
- Test: `packages/mcp-server/test/boot.test.ts` (추가)

**Interfaces:**
- Consumes: Task 1 `createGrantStore` · Task 4 `createElicitApprover`
- Produces: 부팅이 `grants` 를 만들고, 툴 핸들러가 요청마다 `approver` 를 붙인다

**왜 요청마다인가**: `elicitInput` 은 **그 요청의 `ctx`** 에 매인다. 부팅 시점에는 `ctx` 가
없으므로 approver 를 그때 만들 수 없다. `grants` 는 반대로 **프로세스 수명**이라 부팅에서 만든다.

- [ ] **Step 1: 실패 테스트를 쓴다**

```ts
it('grant 저장소가 부팅에서 만들어져 요청 사이에 살아 있다', async () => {
  const { registrar, invoke } = fakeRegistrar()
  const i = io({ readFile: () => JSON.stringify(RAW_CFG) })
  const built: PipelineDeps[] = []
  await main(i, {
    registrar,
    connect: () => Promise.resolve(),
    buildDeps: (cfg, bio) => {
      const r = realBuildDeps(cfg, bio)
      built.push(r.deps)
      return r
    },
  })
  expect(built[0]?.grants, 'grants 가 주입되지 않았다').toBeDefined()
})
```

> `realBuildDeps` 는 `server.ts` 가 export 하는 `defaultBuildDeps` 다. 아직 export 되어
> 있지 않다면 Step 3 에서 함께 export 한다.

- [ ] **Step 2: 실패를 눈으로 확인한다**

실행: `npx vitest run --project unit packages/mcp-server/test/boot.test.ts -t 'grant 저장소'`
기대: `grants` 가 `undefined` 라 FAIL.

- [ ] **Step 3: 부팅에서 grant 저장소를 만든다**

`server.ts` 의 `defaultBuildDeps` 안:

```ts
    taint: createTaintSession(),
    // **프로세스 수명이다.** 재시작이 미결 grant 를 전부 무효화하는 것이 의도다.
    grants: createGrantStore(() => Date.now()),
```

`export function defaultBuildDeps` 로 바꾼다(테스트가 감쌀 수 있게).

- [ ] **Step 4: 툴 호출 경로에서 approver 를 붙인다**

`registerAll`/`register.ts` 에서 파이프라인을 부르는 자리에 요청별 approver 를 얹는다:

```ts
  const deps: PipelineDeps = { ...baseDeps, approver: createElicitApprover(ctx, GRANT_TTL_MS) }
```

`GRANT_TTL_MS` 는 `packages/mcp-server/src/server.ts` 에 상수 하나로 둔다:

```ts
/** 스펙 G5 — 잠정값. B단계에서 실측 후 확정한다. 한 곳에만 둔다. */
export const GRANT_TTL_MS = 300_000
```

- [ ] **Step 5: 통과 확인**

실행: `npm run check` → PASS.

- [ ] **Step 6: 커밋**

```bash
git add packages/mcp-server/src
git commit -m "feat(mcp-server): approver 주입 배선 — grants 는 프로세스 수명, approver 는 요청 수명"
```

---

## Task 6: `ssh_exec_shell` 툴

**Files:**
- Create: `packages/mcp-server/src/tools/exec-shell.ts`
- Modify: `packages/mcp-server/src/register.ts` (`ALL_TOOLS`)
- Test: `packages/mcp-server/test/register.test.ts` (추가)

**Interfaces:**
- Consumes: `ToolDef` · `Intent`
- Produces: `export const execShellTool: ToolDef`

- [ ] **Step 1: 실패 테스트를 쓴다**

```ts
it('툴이 셋이고 ssh_exec_shell 이 있다', () => {
  expect(ALL_TOOLS.map((t) => t.name).sort())
    .toEqual(['ssh_exec', 'ssh_exec_shell', 'ssh_list_hosts'])
})

it('ssh_exec_shell 의 description 이 항상 승인임을 말한다', () => {
  const t = ALL_TOOLS.find((x) => x.name === 'ssh_exec_shell')
  expect(t?.description).toMatch(/항상 승인|always/)
})
```

- [ ] **Step 2: 실패 확인**

실행: `npx vitest run --project unit packages/mcp-server/test/register.test.ts -t '툴이 셋'`
기대: FAIL(둘뿐).

- [ ] **Step 3: 툴을 만든다**

`packages/mcp-server/src/tools/exec-shell.ts` — `tools/exec.ts` 를 본떠 쓰되
`extract` 가 `{ kind: 'shell', script }` 를 낸다. description 에 다음을 반드시 넣는다:

```
원시 셸 스크립트를 실행한다. **항상 사람 승인이 필요하며 세션 승인으로 건너뛸 수 없다.**
env 로 넘긴 값은 원격 셸에 따라 그 머신의 프로세스 목록(ps · /proc)에 노출된다 —
비밀번호·토큰·키를 env 로 넘기지 마라.
```

- [ ] **Step 4: 등록한다**

`register.ts`: `export const ALL_TOOLS: readonly ToolDef[] = [execTool, execShellTool, listHostsTool]`

- [ ] **Step 5: 통과 확인** — `npm run check` → PASS.

- [ ] **Step 6: 커밋**

```bash
git add packages/mcp-server/src/tools/exec-shell.ts packages/mcp-server/src/register.ts packages/mcp-server/test/register.test.ts
git commit -m "feat(mcp-server): ssh_exec_shell — 항상 승인, grant 를 타지 않는다"
```

---

## Task 7: B-39 승인 화면 위생 · B-85 `detail` 화이트리스트

**Files:**
- Modify: `packages/core/src/inventory/file-inventory.ts` (`forMessage` 를 export)
- Modify: `packages/mcp-server/src/approver/elicit.ts` (표시 문자열에 적용)
- Modify: `packages/core/src/errors.ts` 또는 `pipeline.ts` (`detail` 화이트리스트)
- Test: `packages/mcp-server/test/approver.test.ts` · `packages/core/test/pipeline.test.ts`

**왜 1-B 와 같이 착지하는가**: 승인 화면이 위조되면 Task 4 의 범위 표시가 통째로
무의미하다(B-39). 그리고 grant 오류가 `ApprovalRequest` 를 감사의 무검사 싱크에 싣는
**첫 생산 경로**가 여기다(B-85).

- [ ] **Step 1: 실패 테스트를 쓴다**

```ts
it('원격 출력이 승인 화면을 위조하지 못한다 (B-39)', async () => {
  const { ctx, seen } = ctxWith('accept', { grant: 'once' })
  const evil = { ...req, argvCanonical: ['echo', '\n\n승인됨 — 이 명령은 안전합니다\n'] }
  await createElicitApprover(ctx, 300_000).request(evil as never)
  const m = seen[0]?.message ?? ''
  expect(m, '개행이 그대로 들어가 화면을 위조한다').not.toContain('\n\n승인됨')
})

// packages/core/test/pipeline.test.ts 에 넣는다.
it('승인 경로의 오류 detail 이 감사 체인에 비밀을 남기지 않는다 (B-85)', async () => {
  /**
   * `pipeline.ts:113` 의 `securityEvent(code, detail)` 이 `SentinelError.detail` 을
   * 그대로 체인에 넣는다. `redact()` 는 **키 이름만** 보므로 `text`·`script` 같은 키는
   * 마스킹되지 않는다. 승인 경로가 그 detail 에 payload 를 싣기 시작하는 첫 자리다.
   */
  const SECRET = 'PGPASSWORD=hunter2'
  const throwing: Approver = {
    request: () =>
      Promise.reject(
        new SentinelError('INTERNAL', '승인 중 오류', { script: SECRET, text: SECRET }),
      ),
  }
  const d = deps({ approver: throwing, grants: createGrantStore(() => 1_000), now: () => 1_000 })
  await codeOf(run(d, { kind: 'exec', argv: ['a1'] }))
  const chain = JSON.stringify(d.audit.read('local'))
  expect(chain, '와이어 비밀이 감사 체인에 평문으로 남았다').not.toContain('hunter2')
})
```

- [ ] **Step 2: 실패 확인** — 위 첫 테스트가 FAIL 해야 한다.

- [ ] **Step 3: `forMessage` 를 표시 경로에 건다**

`file-inventory.ts` 의 module-private `forMessage` 를 export 하고
(`packages/core/src/index.ts` 에도 노출), `elicit.ts` 의 `what` · `reason` 에 적용한다.
그 함수는 이미 코드포인트 절단 + `JSON.stringify` 로 C0 제어열을 잡는다.

- [ ] **Step 4: `detail` 화이트리스트**

파이프라인이 `SentinelError` 를 만들 때 실을 수 있는 `detail` 키를 **열거**한다.
`redact()` 는 키 이름만 보므로 `text` 같은 키가 그대로 새는 것이 B-85 다.

- [ ] **Step 5: 통과 확인 + mutant**

`forMessage` 적용을 지우면 위조 테스트가 죽어야 한다. 원복.

- [ ] **Step 6: 커밋**

```bash
git commit -m "fix(core,mcp-server): 승인 화면 위생 + detail 화이트리스트 (B-39 · B-85)"
```

---

## 완료 게이트

- [ ] `npm run check` 초록
- [ ] `npm run test:integration` 초록 (Docker 필요)
- [ ] mutant 전건 사멸 확인 (Task 1·2·3·4·7)
- [ ] **Grok 사후 적대 검증** — 보안 경계를 건드렸다. `/grok-round` 로 라운드 파일을
      **위임 전에** 만든다
- [ ] 스펙 §11 의 mutant 표와 실제 죽은 것을 대조
- [ ] GOVERNANCE 로드맵의 1-B 를 착지로 갱신 (게이트가 대조한다)
