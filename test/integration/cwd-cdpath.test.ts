import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dockerAvailable, inContainer, startSshd, type Shell, type Sshd } from '../docker/harness.js'
import { clientFor } from './client.js'

/**
 * **B-21 · B-18 잔여 — `CDPATH` 가 실제로 설정된 sshd 에 대고 상대 `cwd` 를 잰다.**
 *
 * 백로그는 "`CDPATH= ` 접두로 고쳤으나 실제로 `CDPATH` 가 설정된 sshd 에 대고 확인한 적이
 * 없다" 고 적었다. 그런데 **그 모양으로 지으면 공허하다** — 라운드50 A4 가 짓기 전에 잡았다.
 *
 * 방어가 **둘**이기 때문이다:
 *
 *   normalizeCwd   상대경로에 `./` 를 붙인다 → POSIX 는 `/`·`./`·`../` 로 시작하면 CDPATH 를 안 본다
 *   CDPATH_GUARD   `CDPATH= ` 접두로 변수 자체를 비운다
 *
 * 실측(dash·bash·ash 전부 동일):
 *
 *     제품 (CDPATH= + ./proj)   REAL          ← 깨끗
 *     가드만 제거 (./proj)       REAL          ← **안 바뀐다**
 *     정규화만 제거 (CDPATH= proj) REAL         ← 안 바뀐다
 *     둘 다 제거 (proj)          DECOY + 오염   ← 여기서만 뚫린다
 *
 * 즉 **어느 한쪽만 지운 mutant 는 초록이다.** `assemble.ts` 의 `CDPATH_GUARD` 주석이 이미
 * "이 가드가 막는 경로는 0개다" 라고 적어 두었는데 백로그가 그것과 갈려 있었다.
 *
 * **그래서 오라클 팔이 필수다.** 같은 상자에서 두 가드가 모두 빠진 모양을 돌려
 * `DECOY` 가 실제로 나오는 것을 보여야, 제품 팔의 초록이 "가드가 막았다" 인지
 * "심기가 안 먹었다" 인지 구별된다. 이 저장소가 반복해서 당한 형태다.
 */

const SHELLS: readonly Shell[] = ['dash', 'bash', 'ash']

/** 미끼가 사는 곳. `CDPATH` 가 여기를 가리키면 상대 `cwd` 가 여기로 샌다. */
const DECOY_ROOT = '/tmp/elsewhere'
const REL = 'proj'

const boxes = new Map<Shell, Sshd>()
const have = dockerAvailable()

beforeAll(() => {
  if (!have) return
  for (const shell of SHELLS) {
    const box = startSshd({ shell })
    /**
     * **진짜와 미끼를 같은 이름으로 둔다.** 이름이 다르면 `cd` 가 실패해서 "안 샜다" 가
     * 되는데, 그것은 가드가 막은 것이 아니라 미끼가 없는 것이다 — 공허한 초록의 전형.
     */
    inContainer(box.id, 'sh', '-c',
      `mkdir -p /home/tester/${REL} ${DECOY_ROOT}/${REL} && ` +
      `echo REAL > /home/tester/${REL}/marker && ` +
      `echo DECOY > ${DECOY_ROOT}/${REL}/marker && ` +
      `chown -R tester:tester /home/tester/${REL}`)
    /**
     * 원격 프로필이 `CDPATH` 를 설정한 상태를 만든다. **이 상자에서는 `~/.bashrc` 로 안 된다** —
     * alpine 의 bash 는 ssh exec 에서 그것을 읽지 않는다. Debian 계열의 bash 는 읽는다(라운드51 A4).
     * `~/.ssh/environment` 는 sshd 가 **세션마다** 읽으므로 재시작이 필요 없다.
     */
    inContainer(box.id, 'sh', '-c',
      `printf 'CDPATH=${DECOY_ROOT}\\n' > /home/tester/.ssh/environment && ` +
      'chown tester:tester /home/tester/.ssh/environment && ' +
      'chmod 600 /home/tester/.ssh/environment')
    boxes.set(shell, box)
  }
}, 300_000)

afterAll(() => {
  for (const b of boxes.values()) b.stop()
})

describe.runIf(have)('상대 cwd 와 CDPATH — 이중 방어 (B-21 · B-18)', () => {
  describe.each(SHELLS)('%s', (shell) => {
    const box = () => {
      const b = boxes.get(shell)
      if (b === undefined) throw new Error(`${shell} 상자가 없다`)
      return b
    }

    /**
     * **오라클 팔이 먼저다.** 이것이 빨가면 심기가 안 먹은 것이고, 그러면 아래 제품 팔의
     * 초록은 아무 의미가 없다. 순서를 이렇게 읽으라고 먼저 쓴다.
     */
    it('두 가드가 모두 빠지면 실제로 샌다 — 오라클 (이 팔이 없으면 아래가 공허하다)', async () => {
      const c = clientFor(box())
      // 제품 경로를 **쓰지 않는다.** `cd -- 'proj'` 를 직접 셸에 넘겨 두 방어를 모두 뺀다.
      const r = await c.exec({ kind: 'shell', script: `cd -- '${REL}' && cat marker` })
      const out = r.stdout.toString('utf8')
      expect(out, 'CDPATH 심기가 안 먹었다 — 이 스위트 전체가 공허하다').toContain('DECOY')
      // POSIX 는 CDPATH 로 찾았을 때 **디렉터리를 stdout 에 찍는다** — 봉투 본문 오염이다.
      expect(out).toContain(DECOY_ROOT)
      expect(out).not.toContain('REAL')
    })

    it('제품 와이어는 상대 cwd 를 써도 새지 않고 본문도 깨끗하다', async () => {
      const c = clientFor(box())
      const r = await c.exec({ kind: 'exec', argv: ['cat', 'marker'], cwd: REL })
      const out = r.stdout.toString('utf8')
      expect(out).toContain('REAL')
      expect(out).not.toContain('DECOY')
      // `cd` 의 경로 출력이 본문에 섞이지 않는다.
      expect(out).not.toContain(DECOY_ROOT)

      /**
       * ⚠ **`exitCode` 를 단언하지 않는다.** 초판은 `toBe(0)` 을 걸었고 CI 의 dash 상자에서
       * `expected null to be +0` 으로 **한 번 빨갰다**(로컬 5/5 초록) — B-92 가 고친 exit
       * 래치의 **잔여 산발성**이다. 그 축은 이 테스트의 주제가 아니고(여기는 CDPATH 누출),
       * 무관한 산발 실패가 섞이면 **이 스위트의 빨강이 무엇의 빨강인지 모르게 된다.**
       *
       * **숨기는 것이 아니다** — CI 증거를 [B-117] 로 등재했다. 종료값 축은 거기가 소유한다.
       * 본문에 `REAL` 이 있다는 것이 "명령이 실제로 돌았다" 의 증거로 충분하다.
       *
       * ✅ **B-117 은 닫혔다**(2026-09-12): 근본 원인은 `end` 를 종단으로 취급한 것이고
       * `collect.ts` 가 `close`(종단)와 `end`(exit-status 앞)를 가른다. 그래도 이 단언을
       * **되살리지 않는다** — 이 테스트의 주제는 CDPATH 누출이고, 종료값 축은
       * `collect.test.ts`(결정론)와 `exit-latch.test.ts`(N회 하네스)가 갖는다.
       * 한 테스트가 두 축을 지면 빨강이 무엇의 빨강인지 다시 모르게 된다.
       */
    })

    it('와이어가 두 방어를 **둘 다** 싣는다 — 하나만 있으면 mutant 가 산다', () => {
      const wire = clientFor(box()).wireOf({ kind: 'exec', argv: ['cat', 'marker'], cwd: REL })
      expect(wire.startsWith('CDPATH= '), `가드 접두가 없다: ${wire}`).toBe(true)
      expect(wire, `./ 정규화가 없다: ${wire}`).toContain(`'./${REL}'`)
    })
  })
})
