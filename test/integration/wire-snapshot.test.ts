import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Client } from 'ssh2'
import { assemble } from '../../packages/core/src/wire/assemble.js'
import { dockerAvailable, startSshd, type Sshd } from '../docker/harness.js'
import { clientFor, splitNul } from './client.js'

/**
 * **T2 — 실제로 보낸 문자열.**
 *
 * 레퍼런스가 "정책이 본 것 ≠ 실행된 것" 으로 무너진 클래스의 회귀 가드다(불변조건 8).
 *
 * 계획은 `SshAdapter` 를 **데코레이터로 감싸** `vetted.wire.text` 를 기록하라고 했다.
 * 라운드41 R41-06 이 그것을 깼다: **데코레이터는 어댑터 바깥이라 어댑터 안을 못 본다.**
 * 어댑터가 안에서 다시 조립하거나 `argvCanonical.join(' ')` 을 넘겨도 그 스냅샷은 그대로
 * 초록이다 — 이미 유닛 테스트가 보는 값을 한 번 더 보는 것에 지나지 않는다.
 *
 * 그래서 세 층으로 나눈다:
 *   ① **바이트 스냅샷** — 조립 결과 자체를 고정한다. Docker 가 필요 없다.
 *   ② **ssh2 가 받은 바이트** — `Client.prototype.exec` 를 감시한다.
 *      라운드42 R42-05 가 초판(`ClientLike` 페이크)을 깼다: **어댑터가 스택에 없어**
 *      양변이 같은 지역 변수인 동어반복이었다. 감시로 바꿔 어댑터를 스택에 올렸다.
 *      (sshd 로그도 시도했으나 **DEBUG3 에서도 명령 텍스트를 남기지 않는다** — 실측.)
 *   ③ **실셸 대조** — 그 스냅샷 문자열이 실제 셸에서 기대한 출력을 낸다.
 *      ①이 고정한 바이트가 *의미상* 옳다는 것은 셸만 말해 준다.
 */

const CASES = [
  { name: 'exec 단순', intent: { kind: 'exec', argv: ['printf', '%s\\0', 'a', 'b'] } },
  { name: 'exec 인용', intent: { kind: 'exec', argv: ['printf', '%s\\0', "a'b", '$(id)'] } },
  { name: 'exec cwd', intent: { kind: 'exec', argv: ['pwd'], cwd: '/tmp' } },
  { name: 'exec env', intent: { kind: 'exec', argv: ['sh', '-c', 'printf %s "$A"'], env: { A: "x'y" } } },
  { name: 'shell 단순', intent: { kind: 'shell', script: 'echo hi' } },
  { name: 'shell cwd', intent: { kind: 'shell', script: 'pwd', cwd: '/tmp' } },
  // **글롭을 반드시 하나 넣는다 (R42-04).** 스냅샷에 글롭 문자가 하나도 없으면
  // '글롭만 안 감싸고 set -f 로 때운다' 판본이 스냅샷을 그대로 통과한다.
  { name: 'exec 글롭', intent: { kind: 'exec', argv: ['printf', '%s\\0', '*', '?', '[a-z]'] } },
] as const

describe('T2 ① 와이어 바이트 스냅샷', () => {
  it.each(CASES)('$name', ({ intent }) => {
    expect(assemble(intent, 'posix-sh').wire.text).toMatchSnapshot()
  })

  it('argv0 도 인용된다 — printf 는 stdout 에 자기 이름을 안 찍는다', () => {
    // 왕복 비교는 **포맷 뒤의 인자만** 본다. argv0 을 안 감싸는 판본은 stdout 으로는
    // 보이지 않는다(R42-04). 와이어 바이트에서 직접 본다.
    const wire = assemble(CASES[0].intent, 'posix-sh').wire.text
    expect(wire.startsWith("'printf' ")).toBe(true)
  })

  it('글롭 문자가 와이어에서 감싸여 있다', () => {
    // `set -f` 로 확장을 끄고 인용을 생략하는 판본은 왕복으로는 통과한다.
    const wire = assemble(CASES[6].intent, 'posix-sh').wire.text
    expect(wire).toContain("'*'")
    expect(wire).toContain("'?'")
    expect(wire).toContain("'[a-z]'")
    expect(wire).not.toContain('set -f')
  })

  it('해시가 바이트에서 나온다 — 둘이 갈리면 감사가 다른 것을 증언한다', () => {
    const a = assemble(CASES[1].intent, 'posix-sh')
    const b = assemble(CASES[1].intent, 'posix-sh')
    expect(a.hash).toBe(b.hash)
    expect(a.hash).toMatch(/^sha256:[0-9a-f]{64}$/)
    const c = assemble(CASES[0].intent, 'posix-sh')
    expect(c.hash).not.toBe(a.hash)
  })
})

describe('T2 ② ssh2 가 받은 바이트', () => {
  /**
   * **초판은 동어반복이었다 (라운드42 R42-05).**
   *
   * `openChannel(client, …, assemble(intent).wire.text, …)` 를 직접 부르고
   * `expect(seen).toEqual([wire])` 로 비교했다 — **어댑터가 스택에 없었고** 양변이 같은
   * 지역 변수였다. `createSsh2Adapter` 가 `argvCanonical.join(' ')` 을 보내도 그대로 초록이다.
   *
   * 어댑터는 `new Client()` 를 안에서 만들므로 클라이언트를 주입할 수 없다. 서버 로그도
   * 안 된다 — OpenSSH 10.3 은 **DEBUG3 에서도 exec 명령 텍스트를 남기지 않는다**(실측).
   * 그래서 `ssh2.Client.prototype` 을 감시한다. 제품 코드에 테스트용 이음매를 뚫지 않고
   * **어댑터를 스택에 올린 채** 실제 인자를 본다.
   */
  const describeIfInner = dockerAvailable() ? describe : describe.skip
  describeIfInner('ssh2 가 실제로 받은 명령', () => {
    let box: Sshd
    beforeAll(() => {
      box = startSshd({ shell: 'dash' })
    }, 180_000)
    afterAll(() => {
      box.stop()
    })
    afterEach(() => {
      vi.restoreAllMocks()
    })

    it.each(CASES)('$name — 조립한 바이트가 ssh2 로 간다', async ({ intent }) => {
      // `ssh2.Client.prototype.exec` 를 감시한다. `createSsh2Adapter` 가 안에서
      // `new Client()` 를 만들어 부르므로 **어댑터가 스택에 있다** — 어댑터가 다시
      // 조립하거나 다른 문자열을 보내면 여기서 갈린다. 페이크와 달리 동어반복이 아니다.
      const spy = vi.spyOn(Client.prototype, 'exec')
      const wire = assemble(intent, 'posix-sh').wire.text
      await clientFor(box).exec(intent)
      expect(spy).toHaveBeenCalled()
      expect(spy.mock.calls.map((c) => c[0])).toEqual([wire])
    })

    it('감시자가 실제로 값을 본다 — 오탐 가드', async () => {
      // 위 단언이 "아무것도 안 봐도 통과" 로 무너지지 않는다는 확인.
      const spy = vi.spyOn(Client.prototype, 'exec')
      await clientFor(box).exec(CASES[0].intent)
      expect(spy.mock.calls[0]?.[0]).not.toBe('')
      expect(spy.mock.calls[0]?.[0]).not.toBe(
        assemble(CASES[1].intent, 'posix-sh').wire.text,
      )
    })
  })
})

const describeIf = dockerAvailable() ? describe : describe.skip

describeIf('T2 ③ 스냅샷 바이트가 실제 셸에서 뜻하는 것', () => {
  let box: Sshd
  beforeAll(() => {
    box = startSshd({ shell: 'dash' })
  }, 180_000)
  afterAll(() => {
    box.stop()
  })

  it('인용된 argv 가 원문 그대로 복원된다', async () => {
    const r = await clientFor(box).exec(CASES[1].intent)
    expect(splitNul(r.stdout).map((b) => b.toString('utf8'))).toEqual(["a'b", '$(id)'])
  })

  it('cwd 접두가 실제로 디렉터리를 바꾼다', async () => {
    const r = await clientFor(box).exec(CASES[2].intent)
    expect(r.stdout.toString('utf8').trim()).toBe('/tmp')
  })

  it('env 접두가 실제로 값을 넘긴다 — 확장되지 않은 채로', async () => {
    const r = await clientFor(box).exec(CASES[3].intent)
    expect(r.stdout.toString('utf8')).toBe("x'y")
  })
})
