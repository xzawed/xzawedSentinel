/**
 * **승인 창과 터널의 수명을 세는 시계 (B-202).** 뒤로 가지 않고, 두 시계 가운데 **더 많이 간 쪽**을 따른다.
 *
 * - 벽시계만 쓰면 시각 동기화나 손으로 되돌린 시계가 사람이 준 5분을 늘린다.
 * - 단조 시계만 쓰면 절전한 시간이 빠진다 — 리눅스와 macOS 에서는 자는 동안 멈춘다.
 *
 * 못 보는 것이 하나 있다: 자는 동안 단조 시계가 멈추고 깰 때 벽시계까지 되돌아가면 그 되돌린 만큼 늦게 닫힌다.
 * 그 밖에는 틀려도 창은 일찍 닫힌다. 값은 벽시계의 ms 처럼 보이지만 시계가 뛴 뒤에는 그만큼 앞선다 — 감사의 시각으로 쓰지 않는다.
 */
export function createLifetimeClock(wall: () => number, monotonic: () => number): () => number {
  let ahead = Number.NEGATIVE_INFINITY
  return () => {
    const m = monotonic()
    ahead = Math.max(ahead, wall() - m)
    return m + ahead
  }
}

/** 프로세스에 하나다. 창을 만드는 곳과 견주는 곳이 다른 시계를 쓰면 만료가 어긋난다. */
export const lifetimeNow = createLifetimeClock(
  () => Date.now(),
  () => performance.now(),
)
