import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assemble } from '../../packages/core/src/wire/assemble.js'
import { openChannel, type ClientLike } from '../../packages/core/src/ssh/exec.js'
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
 *   ② **ssh2 이음매** — `ClientLike` 에 페이크를 끼워 `client.exec` 가 **받은 인자**를 본다.
 *      어댑터가 무엇을 하든 여기를 통과해야 한다.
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
] as const

describe('T2 ① 와이어 바이트 스냅샷', () => {
  it.each(CASES)('$name', ({ intent }) => {
    expect(assemble(intent, 'posix-sh').wire.text).toMatchSnapshot()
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

describe('T2 ② ssh2 이음매가 받는 바이트', () => {
  /** `client.exec` 이 **실제로 받은** 인자를 잡는다. 어댑터 바깥에서는 볼 수 없는 지점이다. */
  const capturingClient = () => {
    const seen: string[] = []
    const listeners = new Map<string, (...a: never[]) => void>()
    const self: ClientLike = {
      on(event, listener) {
        listeners.set(event, listener)
        return self
      },
      connect() {
        queueMicrotask(() => {
          listeners.get('ready')?.()
        })
        return self
      },
      exec(cmd, cb) {
        seen.push(cmd)
        // **콜백을 반드시 부른다.** 안 부르면 `openChannel` 이 영원히 기다린다
        // (실측: 첫 판본이 10분 타임아웃까지 매달렸다). 우리가 보려는 것은 채널이
        // 아니라 **넘어간 인자**이므로 즉시 실패시킨다.
        type Ch = Parameters<Parameters<ClientLike['exec']>[1]>[1]
        cb(new Error('페이크: 채널을 열지 않는다'), undefined as unknown as Ch)
      },
      destroy() {
        /* 페이크 */
      },
      end() {
        /* 페이크 */
      },
    }
    return { client: self, seen }
  }

  it.each(CASES)('$name — 조립한 바이트가 그대로 간다', async ({ intent }) => {
    const { client, seen } = capturingClient()
    const wire = assemble(intent, 'posix-sh').wire.text
    const p = openChannel(
      client,
      { host: 'h', port: 22, username: 'u', hostVerifier: () => true },
      { verify: () => true, outcome: () => undefined },
      wire,
      { signal: new AbortController().signal, timeoutMs: 50 },
    )
    // 채널은 안 열리고 타임아웃으로 끝난다 — 우리가 보는 것은 **넘어간 인자**다.
    await expect(p).rejects.toThrow()
    expect(seen).toEqual([wire])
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
