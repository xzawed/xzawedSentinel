import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { dockerAvailable, inContainer, startSshd, type Sshd } from '../docker/harness.js'
import { clientFor } from './client.js'

/**
 * **B-100 — §9-17(원격 셸 함수 하이재킹)을 실측으로 못 박는다.**
 *
 * 스펙 §9-17 은 `cd()` 함수가 `CDPATH=` 가드와 `|| exit $?` 를 **동시에** 무력화한다고
 * 적고 재현 스니펫까지 싣는다. Task 13 이 실 sshd 를 놓은 뒤로 시험 가능해졌는데
 * 시험되지 않았다 — **"막지 못한다" 를 실측으로 못 박지 않으면 다음 사람이 막힌다고
 * 믿을 수 있다.**
 *
 * ## 이 파일은 회귀 방지가 아니라 **특성화**다
 *
 * 라운드50 이 경고했다: 뚫림을 `toContain('CD-FUNC-OUTPUT')` 으로 잠그면 **결함을
 * 요구사항으로 고정**해 나중에 완화책이 생겨도 그 테스트가 빨개진다. 그래서 뚫리는 팔은
 * **알려진 한계의 증거**로만 읽는다 — 완화가 채택되면 **이 파일이 같이 바뀌는 것이 정상**이다.
 *
 * ## 왜 완화를 채택하지 않았나
 *
 * `command cd` 는 POSIX 상 함수 조회를 건너뛰므로 순진한 `cd()` 하이재킹을 닫는다(실측).
 * 그러나 같은 공격자가 `command()` 자신도 정의할 수 있고, 세 셸 전부에서 그렇게 하면
 * 다시 뚫린다(실측). **무한 후퇴라 계열이 닫히지 않는다.** 얻는 것 없이 와이어만 바뀌므로
 * §9-17 의 "통제 불가" 결론을 유지한다. 근거: 라운드50 A1.
 *
 * ## 도달 경로 — **이 상자에 한정된 관찰이다**
 *
 * 아래 첫 팔은 "`~/.bashrc` 에 심어도 안 닿는다" 를 재는데, **그것은 일반 법칙이 아니다.**
 * 라운드50에서 alpine 실측만 보고 일반화했다가 라운드51에서 반박당했다 — 소싱 여부는
 * 호출 모드가 아니라 **bash 빌드 옵션**(`SSH_SOURCE_BASHRC`)이 정한다:
 *
 *     ubuntu 24.04 · bash 5.2.21 (glibc) · SSH_CLIENT 있음 → 읽는다
 *     alpine 3.24  · bash 5.3.9  (musl)  · SSH_CLIENT 있음 → 안 읽는다
 *
 * 실 sshd 는 항상 `SSH_CLIENT` 를 세우므로 **Debian 계열에서는 `~/.bashrc` 가 실제
 * 도달 경로다.** 이 하네스가 alpine 이라 그 축을 못 보는 것이지 경로가 없는 것이 아니다.
 * 그러므로 첫 팔은 **이 픽스처의 특성화**이지 "스펙이 과장했다" 의 증거가 아니다.
 */

const HIJACK = 'CD-FUNC-OUTPUT'
const TARGET = '/tmp/target'

let box: Sshd | undefined
const have = dockerAvailable()

beforeAll(() => {
  if (!have) return
  // 로그인 셸이 bash 인 상자. `BASH_ENV` 는 bash 에만 있는 기전이다.
  box = startSshd({ shell: 'bash' })
  inContainer(box.id, 'sh', '-c', `mkdir -p ${TARGET} && echo MARKER > ${TARGET}/marker`)
  // `cd` 를 가로채는 함수. 어디서 읽히느냐가 이 파일의 주제다.
  inContainer(box.id, 'sh', '-c',
    `printf 'cd() { echo ${HIJACK}; }\\n' > /home/tester/hijack.sh && ` +
    `printf 'cd() { echo ${HIJACK}; }\\n' > /home/tester/.bashrc && ` +
    'chown tester:tester /home/tester/hijack.sh /home/tester/.bashrc')
}, 300_000)

afterAll(() => {
  box?.stop()
})

const boxOf = (): Sshd => {
  if (box === undefined) throw new Error('상자가 없다')
  return box
}

/** `~/.ssh/environment` 에 심는다 — sshd 가 **세션마다** 읽으므로 재시작이 필요 없다. */
const plantEnv = (line: string | undefined): void => {
  const b = boxOf()
  if (line === undefined) {
    inContainer(b.id, 'sh', '-c', 'rm -f /home/tester/.ssh/environment')
    return
  }
  inContainer(b.id, 'sh', '-c',
    `printf '${line}\\n' > /home/tester/.ssh/environment && ` +
    'chown tester:tester /home/tester/.ssh/environment && ' +
    'chmod 600 /home/tester/.ssh/environment')
}

describe.runIf(have)('원격 셸 함수 하이재킹 — §9-17 특성화 (B-100)', () => {
  /**
   * **심기를 매 테스트 뒤에 지운다** (라운드51 A3). 단언이 던지면 그 테스트 끝의
   * 정리가 실행되지 않아 다음 테스트로 샌다. 지금은 각 테스트가 시작할 때도 지우므로
   * 거짓 초록이 나지는 않지만, 정리를 끝에만 두는 구조는 **다음 사람이 테스트를
   * 추가할 때** 깨진다.
   */
  afterEach(() => {
    plantEnv(undefined)
  })

  /**
   * **이 픽스처(alpine/musl bash)에서는 `~/.bashrc` 가 안 읽힌다.**
   *
   * ⚠ 일반화 금지. Debian 계열 bash 는 `SSH_CLIENT` 가 있으면 읽는다(라운드51 실측:
   * ubuntu 24.04 bash 5.2.21 → `BASHRC_HIT`). 즉 **다른 상자에서는 이 팔이 빨갈 수 있고,
   * 그것이 정상이다** — 그때는 §9-17 의 `~/.bashrc` 축이 그 상자에서 살아 있다는 뜻이다.
   *
   * 회귀 방지로는 값지다: 이 이미지에 로그인 셸 래퍼가 끼어들면 여기가 빨개진다.
   */
  it('이 상자(alpine/musl bash)에서는 ~/.bashrc 의 cd() 가 도달하지 않는다 — 픽스처 특성화', async () => {
    plantEnv(undefined)
    const r = await clientFor(boxOf()).exec({ kind: 'exec', argv: ['cat', 'marker'], cwd: TARGET })
    const out = r.stdout.toString('utf8')
    expect(out).toContain('MARKER')
    expect(out, '이 이미지에서 .bashrc 가 소싱됐다 — 픽스처가 바뀌었는지 본다').not.toContain(HIJACK)
    expect(r.exitCode).toBe(0)
  })

  it('BASH_ENV 도 기본값으로는 설정돼 있지 않다', async () => {
    plantEnv(undefined)
    const r = await clientFor(boxOf()).exec({
      kind: 'shell',
      script: 'echo "BASH_ENV=[${BASH_ENV-UNSET}]"',
    })
    expect(r.stdout.toString('utf8')).toContain('BASH_ENV=[UNSET]')
  })

  /**
   * **여기가 §9-17 의 증거다 — 특성화이지 요구사항이 아니다.**
   *
   * 공격자가 시작 환경을 통제해 `BASH_ENV` 를 걸면 함수가 해석 셸에 들어오고, 그 순간
   * 스펙이 적은 그대로가 된다: chdir 이 **안 일어나는데** `cd` 가 rc=0 이라 `&&` 가
   * 그대로 진행하고, 본문이 오염된다.
   *
   * ⚠ 완화가 채택되면 이 팔은 **바뀌는 것이 정상**이다. 뚫림을 계약으로 읽지 마라.
   */
  it('BASH_ENV 로 함수가 들어오면 가드가 뚫린다 — 알려진 한계의 증거', async () => {
    plantEnv('BASH_ENV=/home/tester/hijack.sh')
    const r = await clientFor(boxOf()).exec({ kind: 'exec', argv: ['cat', 'marker'], cwd: TARGET })
    const out = r.stdout.toString('utf8')
    // 함수가 불렸다 → chdir 이 안 일어났다.
    expect(out, '심기가 안 먹었다 — 이 팔이 공허하다').toContain(HIJACK)
    // 그런데도 뒤따르는 명령이 실행됐다(`cd` 가 rc=0 이므로 `&&` 가 통과한다).
    // 즉 **엉뚱한 디렉터리에서 돌았고** 그래서 marker 를 못 찾는다.
    expect(out).not.toContain('MARKER')
  })

  /**
   * 스펙 스니펫 그대로 — 함수가 **같은 셸 안**에 있을 때. 기전 자체가 참임을 못 박는다.
   * 이것은 `shell` 인텐트라 사용자가 스크립트에 무엇을 넣든 자유인 자리이고,
   * 제품 결함이 아니라 **셸의 동작**이다.
   */
  it('함수가 같은 셸에 있으면 cd 가 rc=0 으로 거짓말한다 — 기전 재현', async () => {
    plantEnv(undefined)
    const r = await clientFor(boxOf()).exec({
      kind: 'shell',
      script: `cd() { echo ${HIJACK}; }; CDPATH= cd -- '${TARGET}' && echo REACHED; echo "PWD=$(pwd)"`,
    })
    const out = r.stdout.toString('utf8')
    expect(out).toContain(HIJACK)
    // `&&` 가 통과했다 — `|| exit $?` 도 같은 이유로 무력이다.
    expect(out).toContain('REACHED')
    // 그런데 chdir 은 안 일어났다.
    expect(out).not.toContain(`PWD=${TARGET}`)
  })
})
