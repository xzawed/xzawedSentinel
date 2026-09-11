import type { AuditSink } from '../audit/chain.js'

/** 레지스트리가 아는 터널 하나. 소켓·채널은 이 뒤에 숨는다. */
export type RegisteredTunnel = {
  readonly tunnelId: string
  readonly hostId: string
  readonly principalId: string
  readonly tenantId: string
  /** 승인 창이 끝나는 시각. 이후 **유예**가 시작된다. */
  readonly expiresAtMs: number
  /** 수명주기 합계. 던질 수 있다 — 그래도 터널은 닫는다. */
  bytes(): { up: number; down: number }
  close(): void
}

export type CloseReason = 'expired' | 'policy' | 'requested'

export type TunnelRegistry = {
  add(t: RegisteredTunnel): void
  list(): readonly RegisteredTunnel[]
  /** 만료·유예를 진행시킨다. 호출자가 주기적으로 부른다. */
  sweep(): void
  /** 설정 강화 등으로 창을 닫는다 — **유예를 준다.** */
  revoke(tunnelId: string, reason: CloseReason): void
  /** 사람이 닫는다 — 유예 없이 즉시. */
  closeNow(tunnelId: string): void
}

type Deps = {
  readonly audit: AuditSink
  readonly now: () => number
  /** 유예 길이. **상수가 아니라 설정에서 온다**(B-105 클래스 반복 방지). */
  readonly graceMs: number
  readonly warn: (message: string) => void
}

/**
 * **터널 수명주기를 `GrantStore` 와 분리해 소유한다 (B-115 · 라운드53 A2c).**
 *
 * `GrantStore.find()` 는 **조회될 때만** 만료분을 지우고 타이머도 콜백도 없다. 아무도
 * 조회하지 않으면 만료가 **아무 일도 일으키지 않는다** — 열려 있는 터널은 그대로 산다.
 * 그리고 `policyEpoch` 는 **다음 `find` 만** 무효화하므로 `allowOpen` 을 좁혀도 이미
 * 열린 터널에는 닿지 않는다. 즉 **천장이 아직 안 열린 것에만 천장**이 된다.
 *
 * ## 유예 후 끊는다 (소유자 결정 2026-09-11)
 *
 *     만료 · 강화  →  경고  →  graceMs  →  닫기  →  tunnel.close
 *
 * **즉시 끊지 않는 이유**: 드레인이 없으므로 RST 는 승인된 psql·JDBC 를 작업 중간에
 * 죽인다. 짧은 유예가 진행 중인 트랜잭션이 끝날 틈을 준다.
 * **두지 않는 이유**: 그러면 설정을 조인 운영자의 의도가 살아 있는 터널에 닿지 않는다.
 *
 * 닫힘은 **정상 경로**이므로 `tunnel.close` 가 남는다 — 프로세스가 죽는 경우와 구별된다.
 * 크래시는 이 코드를 아예 안 타므로 `open`(+`bound`)만 남고, 그것이 정직한 서술이다.
 */
export function createTunnelRegistry(deps: Deps): TunnelRegistry {
  /** `deadlineMs` 가 있으면 **유예 중**이다. */
  type Entry = { t: RegisteredTunnel; deadlineMs?: number; reason?: CloseReason }
  const live = new Map<string, Entry>()

  /**
   * 닫고 증적을 남긴다. **합계 수집이 던져도 닫는다** — 증적을 못 거둔 것이 터널을
   * 살려 둘 이유가 되면 안 된다. 그때는 `incomplete` 로 표시한다.
   */
  const finish = (e: Entry, reason: CloseReason): void => {
    if (!live.has(e.t.tunnelId)) return
    live.delete(e.t.tunnelId)

    let up = 0
    let down = 0
    let incomplete = false
    try {
      const b = e.t.bytes()
      up = b.up
      down = b.down
    } catch {
      incomplete = true
    }

    try {
      e.t.close()
    } catch {
      // 이미 죽은 소켓을 닫는 것은 무해하다. 증적은 남긴다.
      incomplete = true
    }

    deps.audit.append(e.t.tenantId, {
      type: 'tunnel.close',
      principalId: e.t.principalId,
      tenantId: e.t.tenantId,
      tunnelId: e.t.tunnelId,
      bytesUp: up,
      bytesDown: down,
      durationMs: 0,
      reason,
      ...(incomplete ? { incomplete: true } : {}),
    })
  }

  return {
    add(t) {
      live.set(t.tunnelId, { t })
    },
    list: () => [...live.values()].map((e) => e.t),

    sweep() {
      const now = deps.now()
      for (const e of [...live.values()]) {
        // 유예 중이면 기한만 본다.
        if (e.deadlineMs !== undefined) {
          if (now >= e.deadlineMs) finish(e, e.reason ?? 'expired')
          continue
        }
        if (now > e.t.expiresAtMs) {
          // **경고가 먼저다.** 유예의 목적은 사람이 알아채고 마무리할 틈을 주는 것이다.
          e.deadlineMs = now + deps.graceMs
          e.reason = 'expired'
          deps.warn(
            `터널 ${e.t.tunnelId}(${e.t.hostId}) 의 승인 창이 끝났다 — ` +
              `${String(deps.graceMs)}ms 뒤에 닫는다`,
          )
        }
      }
    },

    revoke(tunnelId, reason) {
      const e = live.get(tunnelId)
      if (e === undefined || e.deadlineMs !== undefined) return
      // 강화도 유예를 준다 — 즉시 끊으면 진행 중인 작업이 죽는다.
      e.deadlineMs = deps.now() + deps.graceMs
      e.reason = reason
      deps.warn(
        `터널 ${tunnelId}(${e.t.hostId}) 가 설정 변경으로 닫힌다 — ` +
          `${String(deps.graceMs)}ms 뒤`,
      )
    },

    closeNow(tunnelId) {
      const e = live.get(tunnelId)
      // 사람이 닫는 것은 유예가 필요 없다 — 본인이 끝냈다는 뜻이다.
      if (e !== undefined) finish(e, 'requested')
    },
  }
}
