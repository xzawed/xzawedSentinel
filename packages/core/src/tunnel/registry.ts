import { randomBytes } from 'node:crypto'
import type { AuditSink } from '../audit/chain.js'
import { forMessage } from '../inventory/file-inventory.js'
import type { TunnelBytes } from './open.js'

/**
 * **`tunnelId` — grant id 와 같은 12바이트다 (라운드55).**
 *
 * 짧으면 목록으로 얻은 id 가 곧 절단 도구가 된다. 그리고 `randomBytes()` 는 인자 없이
 * 부르면 **던진다**(실측) — 배선이 그것을 직접 부르지 않도록 여기서 준다.
 */
export function newTunnelId(): string {
  return randomBytes(12).toString('hex')
}

/** 레지스트리가 아는 터널 하나. 소켓·채널은 이 뒤에 숨는다. */
export type RegisteredTunnel = {
  readonly tunnelId: string
  readonly hostId: string
  readonly principalId: string
  readonly tenantId: string
  /** 승인 창이 끝나는 시각. 이후 **유예**가 시작된다. */
  readonly expiresAtMs: number
  /** 수명주기 합계. 던질 수 있다 — 그래도 터널은 닫는다. */
  bytes(): TunnelBytes
  /** 유예에 들어갈 때 부른다. 새 연결만 막는다. */
  refuseNew(): void
  close(): void
}

export type CloseReason = 'expired' | 'policy' | 'requested' | 'disconnected' | 'shutdown'

/**
 * 누가 묻는가. **호출자가 자기 신원을 들고 온다** — 레지스트리가 추측하지 않는다
 * (B-119 · 라운드55).
 */
export type TunnelCaller = {
  readonly tenantId: string
  readonly principalId: string
}

export type TunnelRegistry = {
  add(t: RegisteredTunnel): void
  /** **자기 것만** 준다. A단계는 principal 이 하나라 잠복이지만 굳기 전에 세운다. */
  list(by: TunnelCaller): readonly RegisteredTunnel[]
  /** 만료·유예를 진행시킨다. 호출자가 주기적으로 부른다. */
  sweep(): void
  /**
   * 설정 강화 등으로 창을 닫는다 — **유예를 준다.**
   * 호출자가 **시스템**이므로 `TunnelCaller` 를 받지 않는다. 사람의 요청은 `closeNow` 다.
   */
  revoke(tunnelId: string, reason: CloseReason): void
  /** SSH 가 끊겼다. 살릴 것이 없으므로 유예 없이 목록에서 빼고 기록한다(B-169). */
  disconnected(tunnelId: string): void
  /**
   * 사람이 닫는다 — 유예 없이 즉시. **소유자만.**
   *
   * ⚠ 남의 터널과 **없는 id 를 구별하지 않는다.** 구별하면 그 차이가 **열거 오라클**이
   * 되어 "이 id 는 존재한다" 를 알려 준다. 둘 다 `undefined` 다.
   *
   * `audited: false` 는 **닫혔지만 기록하지 못했다**는 뜻이다. exec 의 `auditIncomplete` 와 같은 사실이라
   * 부른 쪽에게 숨기지 않는다.
   */
  closeNow(by: TunnelCaller, tunnelId: string): { readonly audited: boolean } | undefined
  /** 서버가 끝난다 — 유예 없이 전부 닫고 적는다. 이 뒤에 등록되는 것도 바로 닫는다(열던 중이던 것이 있다). */
  closeAll(): void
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
  type Entry = { t: RegisteredTunnel; readonly sinceMs: number; deadlineMs?: number; reason?: CloseReason }
  const live = new Map<string, Entry>()
  let ending = false

  /** 통보가 막혀도 **닫는 일은 계속한다.** `sweep` 은 타이머 안이라 여기서 새면 프로세스가 죽는다. */
  const tell = (message: string): void => {
    try {
      deps.warn(message)
    } catch {
      // 말할 곳이 없다. 할 수 있는 것은 터널을 제때 닫는 것뿐이다.
    }
  }

  /**
   * 닫고 증적을 남긴다. **합계 수집이 던져도 닫는다** — 증적을 못 거둔 것이 터널을
   * 살려 둘 이유가 되면 안 된다. 그때는 `incomplete` 로 표시한다.
   *
   * **던지지 않는다 (B-165 F55 · ORD-1).** 여기 왔을 때 터널은 이미 닫혔으므로 기록 실패는 닫기의 실패가
   * 아니다. `sweep` 은 타이머가 부르니 던지면 프로세스가 죽고, `closeNow` 가 던지면 닫힌 터널을 안 닫혔다고
   * 답한다. 대신 운영자에게 **바이트까지** 말한다 — 그것이 유일한 증적이고 재시도는 없다([B-141]).
   */
  const finish = (e: Entry, reason: CloseReason): boolean => {
    if (!live.has(e.t.tunnelId)) return true
    live.delete(e.t.tunnelId)

    let up = 0
    let down = 0
    let incomplete = false
    try {
      const b = e.t.bytes()
      up = b.up
      down = b.down
      // `up` 에 셌지만 원격에 못 간 것이 있다(B-183). 끊긴 소켓은 줄을 비워 버리므로 0 이어도 믿을 수 없다.
      incomplete = b.pending > 0 || reason === 'disconnected'
    } catch {
      incomplete = true
    }

    try {
      e.t.close()
    } catch {
      // 이미 죽은 소켓을 닫는 것은 무해하다. 증적은 남긴다.
      incomplete = true
    }

    try {
      deps.audit.append(e.t.tenantId, {
        type: 'tunnel.close',
        principalId: e.t.principalId,
        tenantId: e.t.tenantId,
        tunnelId: e.t.tunnelId,
        bytesUp: up,
        bytesDown: down,
        durationMs: Math.max(0, deps.now() - e.sinceMs),
        reason,
        ...(incomplete ? { incomplete: true } : {}),
      })
      return true
    } catch (err) {
      tell(
        `터널 ${e.t.tunnelId}(${e.t.hostId}) 는 닫혔지만 감사에 남기지 못했다 — 사유 ${reason} · ` +
          `올림 ${String(up)} · 내림 ${String(down)} 바이트${incomplete ? '(불완전)' : ''}: ` +
          forMessage(err instanceof Error ? err.message : String(err)),
      )
      return false
    }
  }

  /** 유예는 하던 일을 마칠 틈이다. 끝난 창으로 **새 연결**까지 받으면 창이 그만큼 늘어난다(B-169). */
  const startGrace = (e: Entry, reason: CloseReason): void => {
    e.deadlineMs = deps.now() + deps.graceMs
    e.reason = reason
    try {
      e.t.refuseNew()
    } catch {
      // 리스너를 못 닫아도 기한은 이미 섰다. 그때 통째로 닫는다.
    }
  }

  return {
    add(t) {
      const e: Entry = { t, sinceMs: deps.now() }
      live.set(t.tunnelId, e)
      if (ending) finish(e, 'shutdown')
    },
    list: (by) =>
      [...live.values()]
        .map((e) => e.t)
        .filter((t) => t.tenantId === by.tenantId && t.principalId === by.principalId),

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
          startGrace(e, 'expired')
          tell(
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
      startGrace(e, reason)
      tell(
        `터널 ${tunnelId}(${e.t.hostId}) 가 설정 변경으로 닫힌다 — ` +
          `${String(deps.graceMs)}ms 뒤`,
      )
    },

    disconnected(tunnelId) {
      const e = live.get(tunnelId)
      if (e !== undefined) finish(e, 'disconnected')
    },

    closeAll() {
      ending = true
      for (const e of [...live.values()]) finish(e, 'shutdown')
    },

    closeNow(by, tunnelId) {
      const e = live.get(tunnelId)
      // **한 술어로 판정한다.** 없는 id 와 남의 id 를 갈라 적으면 그 갈래가 곧 오라클이다.
      if (e === undefined || e.t.tenantId !== by.tenantId || e.t.principalId !== by.principalId) {
        return undefined
      }
      // 사람이 닫는 것은 유예가 필요 없다 — 본인이 끝냈다는 뜻이다.
      return { audited: finish(e, 'requested') }
    },
  }
}
