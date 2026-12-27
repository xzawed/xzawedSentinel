/** 「방금 돌았다」 고 말하는 기간. 클라이언트가 포기하고 모델이 다시 보내는 데 걸리는 시간을 넉넉히 덮는다. */
export const REPEAT_WINDOW_MS = 600_000

/** 같은 요청이 이미 화면에 있거나(`waiting`), 방금 승인돼 나갔다(`ran` — 연결에 실패해 돌지 않은 것도 든다). 둘 다면 `both`. */
export type Repeat = 'waiting' | 'ran' | 'both'

/**
 * **같은 요청이 두 번 도는 것을 사람이 알게 한다 (B-195).** 읽기 시한이 지나도 취소를 보내지 않는 클라이언트가 있어,
 * 포기된 화면과 다시 보낸 화면이 함께 살아 있다. 막지는 않는다 — 일부러 두 번 돌리는 일도 있고, 고르는 것은 사람이다.
 */
export interface RepeatLog {
  /** 묻기 직전에 부른다. 답이 오면 `done` 을 부른다. */
  ask(key: string): { readonly repeat?: Repeat; done(): void }
  /** 승인을 지나 실행하러 나갔다. */
  ran(key: string): void
  /** 기억하는 실행의 수. */
  readonly size: number
}

export function createRepeatLog(now: () => number): RepeatLog {
  const waiting = new Map<string, number>()
  /** 넣은 순서가 곧 시각 순서다 — 다시 돌면 지우고 넣는다. */
  const lastRun = new Map<string, number>()
  const forget = (): void => {
    for (const [k, at] of lastRun) {
      if (now() - at <= REPEAT_WINDOW_MS) return
      lastRun.delete(k)
    }
  }

  return {
    ask(key) {
      forget()
      const n = waiting.get(key) ?? 0
      const left = lastRun.has(key)
      const repeat = n > 0 ? (left ? 'both' : 'waiting') : left ? 'ran' : undefined
      waiting.set(key, n + 1)
      let open = true
      return {
        ...(repeat === undefined ? {} : { repeat }),
        done() {
          if (!open) return
          open = false
          const left = (waiting.get(key) ?? 1) - 1
          if (left === 0) waiting.delete(key)
          else waiting.set(key, left)
        },
      }
    },
    ran(key) {
      forget()
      lastRun.delete(key)
      lastRun.set(key, now())
    },
    get size() {
      return lastRun.size
    },
  }
}
