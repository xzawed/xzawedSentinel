import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dockerAvailable, startSshd, type Sshd } from '../docker/harness.js'
import { clientFor } from './client.js'

/**
 * **B-117 — exit 래치 잔여 산발성을 재현하는 하네스.**
 *
 * [B-92] 가 `latchExit` 로 `exitCode: null` 을 고쳤고 **"수정 후 10회 중 0회"** 로 닫았다.
 * 그것은 0의 증명이 아니었다 — CI 가 우분투 러너의 dash 상자에서 다시 재현했다:
 *
 *     test/integration/cwd-cdpath.test.ts > dash > 제품 와이어는 …
 *     AssertionError: expected null to be +0
 *
 * 같은 케이스가 **로컬에서는 5회 연속 초록**이었다. 즉 러너 타이밍에 민감하고, 한두 번
 * 돌려서는 안 보인다. **그래서 횟수가 필요하다** — 이 파일이 그 횟수다.
 *
 * ## 이 하네스가 지켜야 하는 것
 *
 * - **숫자를 세고 그 숫자를 단언한다.** "한 번 돌려서 초록" 은 B-92 를 닫았던 그 증거이고
 *   그것이 부족했다는 것이 이 항목의 존재 이유다.
 * - **N 은 설정이다.** CI 는 짧게, 조사할 때는 길게 — `SENTINEL_EXIT_LATCH_N` 으로 올린다.
 *   기본을 크게 잡으면 CI 가 몇 분씩 길어지고, 작게만 두면 이 하네스가 무엇도 못 잡는다.
 * - **결말의 분포를 남긴다.** 실패했을 때 "몇 번이 null 이었나" 만으로는 원인을 못 좁힌다 —
 *   `timedOut`·`aborted` 와 같이 봐야 "종료값만 잃었다" 와 "아예 안 끝났다" 가 갈린다.
 */

const describeIf = dockerAvailable() ? describe : describe.skip

/** 조사할 때 올린다: `SENTINEL_EXIT_LATCH_N=500 npm run test:integration`. */
const N = Number(process.env['SENTINEL_EXIT_LATCH_N'] ?? '40')

type Tally = {
  runs: number
  nullExit: number
  nonZero: number
  timedOut: number
  aborted: number
  emptyBody: number
}

describeIf('B-117 — exit 래치 산발성 하네스', () => {
  let box: Sshd
  beforeAll(() => {
    // CI 가 재현한 상자가 **dash** 다. 셸을 바꾸면 재현 조건이 달라진다.
    box = startSshd({ shell: 'dash' })
  }, 180_000)
  afterAll(() => {
    box.stop()
  })

  const tally = async (runs: number): Promise<Tally> => {
    const t: Tally = { runs, nullExit: 0, nonZero: 0, timedOut: 0, aborted: 0, emptyBody: 0 }
    for (let i = 0; i < runs; i += 1) {
      // 매번 새 연결이다 — A단계는 호출마다 연결을 연다(커넥션 풀은 1-C).
      const r = await clientFor(box).exec({ kind: 'exec', argv: ['echo', 'ok'] })
      if (r.exitCode === null) t.nullExit += 1
      else if (r.exitCode !== 0) t.nonZero += 1
      if (r.timedOut) t.timedOut += 1
      if (r.aborted) t.aborted += 1
      if (r.stdout.length === 0) t.emptyBody += 1
    }
    return t
  }

  /**
   * **정상 종료한 명령은 종료값을 잃지 않는다.**
   *
   * 이것이 불변조건 8 의 출력 쪽이다 — 감사와 봉투가 "종료 정보 없음" 을 말하면,
   * 성공한 명령과 결말을 모르는 명령이 **증적에서 구별되지 않는다.**
   */
  it(`${String(N)}회 연속으로 exitCode 를 잃지 않는다`, async () => {
    const t = await tally(N)

    // 실패하면 분포가 통째로 보인다 — 원인 좁히기가 여기서 시작된다.
    expect(t, `종료값을 ${String(t.nullExit)}회 잃었다`).toMatchObject({
      nullExit: 0,
      nonZero: 0,
      timedOut: 0,
      aborted: 0,
    })
  }, 600_000)

  /**
   * **오탐 가드 — 하네스가 실제로 명령을 돌리고 있는가.**
   *
   * 위 단언은 전부 "0이어야 한다" 이므로, 명령이 **한 번도 안 돌아도** 초록이다.
   * 본문이 실제로 왔다는 양성이 없으면 이 파일은 공허하다.
   */
  it('하네스가 실제로 명령을 돌린다 — 본문이 온다', async () => {
    const r = await clientFor(box).exec({ kind: 'exec', argv: ['echo', 'ok'] })
    expect(r.stdout.toString('utf8')).toContain('ok')
    expect(r.exitCode).toBe(0)
  }, 60_000)
})
