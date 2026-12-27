import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dockerAvailable, startSshd, type Sshd } from '../docker/harness.js'
import { clientFor } from './client.js'

/**
 * **시한 · 취소 · 절단 · 신호를 실물 sshd 로 잰다 (B-166 · F142).**
 *
 * `ssh-adapter.test.ts` 는 같은 배선을 ssh2 서버로 잠근다. 그 서버는 우리가 쓰는 라이브러리와 **같은 구현**이라
 * 양쪽이 같이 틀리면 안 보인다 — 여기는 OpenSSH 가 상대다.
 */
const describeIf = dockerAvailable() ? describe : describe.skip

describeIf('exec 의 끝 — 실물 sshd', () => {
  let box: Sshd
  beforeAll(() => {
    box = startSshd({ shell: 'dash' })
  }, 180_000)
  afterAll(() => {
    box.stop()
  })

  it('끝나지 않는 명령은 시한에 끊고, 그때까지의 출력을 준다', async () => {
    const r = await clientFor(box).exec({ kind: 'shell', script: 'echo before; sleep 30' }, { timeoutMs: 1_500 })
    expect(r).toMatchObject({ timedOut: true, aborted: false, exitCode: null })
    expect(r.stdout.toString()).toBe('before\n')
  })

  it('실행 중에 취소하면 시한이 아니라 취소로 끝난다', async () => {
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 1_000)
    const r = await clientFor(box).exec({ kind: 'exec', argv: ['sleep', '30'] }, { signal: ac.signal, timeoutMs: 20_000 })
    expect(r).toMatchObject({ timedOut: false, aborted: true })
  })

  it('상한에서 자르고 원래 크기와 종료 코드는 그대로 말한다', async () => {
    const r = await clientFor(box, { maxOutputBytes: 2_048 }).exec({
      kind: 'shell',
      script: 'head -c 300000 /dev/zero | tr "\\0" a; printf END; printf WHY >&2; exit 5',
    })
    expect(r).toMatchObject({ truncated: true, bytesRawStdout: 300_003, exitCode: 5, timedOut: false })
    expect([r.stdout.toString(), r.stderr.toString()]).toEqual([`${'a'.repeat(2_042)}END`, 'WHY'])
  })

  it('출력을 전부 돌린 명령도 끝날 때까지 기다리고 종료 코드를 준다', async () => {
    const r = await clientFor(box).exec({ kind: 'shell', script: 'exec >/dev/null 2>&1; sleep 3; exit 9' })
    expect(r).toMatchObject({ exitCode: 9, timedOut: false, noExitStatus: false })
  })

  it('신호로 죽은 명령은 종료 코드가 아니라 신호로 보고한다', async () => {
    const r = await clientFor(box).exec({ kind: 'shell', script: 'kill -TERM $$' })
    expect(r).toMatchObject({ exitCode: null, exitSignal: 'SIGTERM', timedOut: false, aborted: false })
  })
})
