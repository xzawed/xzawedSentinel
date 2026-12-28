import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dockerAvailable, inContainer, remoteFileExists, startSshd, type Sshd } from '../docker/harness.js'
import { clientFor } from './client.js'

/**
 * **서버가 명령을 바꿔치면 보낸 것과 실행된 것이 다르다 — 스펙 §9 의 2 를 실증한다.**
 *
 * 막는 시험이 아니다. `authorized_keys` 의 `command=`(`ForceCommand` 와 같은 일)는 서버 관리자의 것이고 클라이언트는 알 길이 없다.
 * 여기가 빨개지면 한계가 닫혔거나 상자가 달라진 것이다 — 어느 쪽이든 §9 를 다시 읽는다.
 */
const have = dockerAvailable()
let box: Sshd

beforeAll(() => {
  if (!have) return
  box = startSshd({ shell: 'ash' })
}, 300_000)

afterAll(() => {
  if (have) box.stop()
})

describe.runIf(have)('command= 가 걸린 서버', () => {
  const PROOF = '/tmp/forced-proof'
  const touch = () => clientFor(box).exec({ kind: 'exec', argv: ['touch', PROOF] })

  it('명령은 돌지 않는데 결과는 성공이고, 서버가 받은 글은 보낸 와이어 그대로다', async () => {
    // 전제: 걸기 전에는 그 명령이 정말 돈다.
    expect((await touch()).exitCode).toBe(0)
    expect(remoteFileExists(box.id, PROOF)).toBe(true)
    inContainer(box.id, 'rm', PROOF)

    const forced = `command="printf '%s' \\"forced:$SSH_ORIGINAL_COMMAND\\"" `
    inContainer(box.id, 'sh', '-c', 'f=/home/tester/.ssh/authorized_keys; { printf %s "$1"; cat "$f"; } > /tmp/k && cat /tmp/k > "$f"', 'sh', forced)

    const r = await touch()
    expect(r.stdout.toString('utf8')).toBe(`forced:${clientFor(box).wireOf({ kind: 'exec', argv: ['touch', PROOF] })}`)
    expect(r.exitCode, '성공으로 보인다 — 그래서 한계다').toBe(0)
    expect(remoteFileExists(box.id, PROOF), '보낸 명령이 돌았다').toBe(false)
  })
})
