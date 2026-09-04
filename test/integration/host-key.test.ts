import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SentinelError } from '../../packages/core/src/errors.js'
import { dockerAvailable, remoteFileExists, startSshd, type Sshd } from '../docker/harness.js'
import { clientFor } from './client.js'

/**
 * **T5 — 호스트키. 불변조건 2: 미등록/불일치는 하드 실패, 자동 TOFU 없음.**
 *
 * 라운드41이 계획의 T5 를 두 군데 고쳤다:
 *
 *   1. **"명령이 실행되지 않았음" 에 부작용이 지목돼 있지 않았다.** 클라이언트가
 *      `HOST_KEY_UNKNOWN` 을 던졌다는 것만으로는 원격에 아무것도 안 갔다는 증명이 아니다.
 *      그래서 **원격 카나리 파일**을 만들라고 시키고, 컨테이너에서 그 부재를 확인한다.
 *   2. **회전에 재시작이 빠져 있었다.** 실측: `rm -f /etc/ssh/ssh_host_* && ssh-keygen -A`
 *      만으로는 sshd 가 옛 키를 계속 들고 있어 **재접속이 성공한다.**
 *      그리고 `docker restart` 는 `-P` 게시 포트를 **재할당한다** — 포트를 다시 읽지
 *      않으면 "키가 바뀌었다" 시험이 조용히 "연결이 안 된다" 시험으로 바뀌고
 *      `SSH_CONNECT_FAILED` 가 나온다. 엉뚱한 이유로 초록이 되는 그 클래스다.
 */

const describeIf = dockerAvailable() ? describe : describe.skip
const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p
  } catch (e) {
    expect(e).toBeInstanceOf(SentinelError)
    return (e as SentinelError).code
  }
  throw new Error('거부되지 않았다')
}

describeIf('T5 호스트키', () => {
  let box: Sshd
  beforeAll(() => {
    box = startSshd({ shell: 'ash' })
  }, 180_000)
  afterAll(() => {
    box.stop()
  })

  it('신뢰 저장소가 비어 있으면 HOST_KEY_UNKNOWN 이고 원격에 아무것도 남지 않는다', async () => {
    const canary = `/tmp/canary-unknown-${String(Date.now())}`
    // **사전 확인.** 없던 파일이 없는 것은 증명이 아니다 — 시작점을 못 박는다.
    expect(remoteFileExists(box.id, canary)).toBe(false)
    const c = clientFor(box, { trust: 'empty' })
    expect(await codeOf(c.exec({ kind: 'exec', argv: ['touch', canary] }))).toBe('HOST_KEY_UNKNOWN')
    // **이것이 증명이다.** 오류 코드는 클라이언트의 주장일 뿐이고, 부작용 부재가 사실이다.
    expect(remoteFileExists(box.id, canary)).toBe(false)
  })

  it('등록하면 실행된다 — 오탐 가드', async () => {
    const canary = `/tmp/canary-ok-${String(Date.now())}`
    const r = await clientFor(box).exec({ kind: 'exec', argv: ['touch', canary] })
    expect(r.exitCode).toBe(0)
    // 위 테스트가 "무엇이든 막는다" 로 넓어지는 것을 막는다.
    expect(remoteFileExists(box.id, canary)).toBe(true)
  })

  it('다른 키가 등록돼 있으면 HOST_KEY_MISMATCH 이고 자동 갱신하지 않는다', async () => {
    const canary = `/tmp/canary-mismatch-${String(Date.now())}`
    // 길이는 맞고 내용만 다른 blob — 형식 오류가 아니라 **진짜 불일치**여야 한다.
    const other = Buffer.from(box.hostKeyBlob)
    other[other.length - 1] = (other[other.length - 1] ?? 0) ^ 0xff
    const c = clientFor(box, { trust: { blob: other, type: box.hostKeyType } })
    expect(await codeOf(c.exec({ kind: 'exec', argv: ['touch', canary] }))).toBe('HOST_KEY_MISMATCH')
    expect(remoteFileExists(box.id, canary)).toBe(false)
  })

  it('호스트키를 회전하면 등록된 엔트리로는 실행되지 않는다', async () => {
    const canary = `/tmp/canary-rotated-${String(Date.now())}`
    const before = box.hostKeyBlob.toString('base64')

    // **재시작이 필수다.** 파일만 갈면 sshd 는 옛 키를 계속 쓴다(실측: 재접속 성공).
    const rotated = box.rotateKeys()
    expect(rotated.hostKeyBlob.toString('base64')).not.toBe(before)

    // 옛 blob 을 **새 포트에** 등록해 둔다. 이렇게 해야 "포트가 바뀌어 연결이 안 됐다" 가
    // 아니라 "키가 달라졌다" 를 시험하는 것이 된다.
    const c = clientFor(rotated, { trust: { blob: box.hostKeyBlob, type: box.hostKeyType } })
    expect(await codeOf(c.exec({ kind: 'exec', argv: ['touch', canary] }))).toBe('HOST_KEY_MISMATCH')
    expect(remoteFileExists(rotated.id, canary)).toBe(false)

    // 새 키를 등록하면 다시 돈다 — 회전 자체가 서버를 망가뜨린 것이 아님을 보인다.
    const ok = await clientFor(rotated).exec({ kind: 'exec', argv: ['true'] })
    expect(ok.exitCode).toBe(0)
  }, 240_000)

  it('다른 포트의 sshd 는 별개 엔트리다 — 키를 물려주지 않는다', async () => {
    /**
     * 신뢰는 `(hostname, port)` 로 매인다. 포트가 다르면 등록된 적 없는 대상이므로
     * **자동으로 물려주지 않는다** — 그것이 TOFU 를 막는 방식이다.
     *
     * 초판은 `box.port + 1` 로 **닫힌 포트**를 찔렀고 `SSH_CONNECT_FAILED` 도 통과로
     * 받아들였다. 그러면 "키를 물려주지 않는다" 는 주장이 **한 번도 시험되지 않는다**
     * (라운드42 R42-08). 진짜 sshd 를 하나 더 띄워 그 포트에서 확인한다.
     */
    const other = startSshd({ shell: 'ash' })
    try {
      // 아무것도 등록하지 않았다 → 하드 실패. 연결은 되므로 UNKNOWN 이어야 한다.
      expect(await codeOf(clientFor(other, { trust: 'empty' }).exec({ kind: 'exec', argv: ['true'] })))
        .toBe('HOST_KEY_UNKNOWN')
      // 첫 상자의 키를 둘째 포트에 등록하면 **불일치**다 — 키가 포트를 넘어 통하지 않는다.
      const cross = clientFor(other, { trust: { blob: box.hostKeyBlob, type: box.hostKeyType } })
      expect(await codeOf(cross.exec({ kind: 'exec', argv: ['true'] }))).toBe('HOST_KEY_MISMATCH')
      // 자기 키로는 돈다 — 오탐 가드.
      expect((await clientFor(other).exec({ kind: 'exec', argv: ['true'] })).exitCode).toBe(0)
    } finally {
      other.stop()
    }
  }, 240_000)
})
