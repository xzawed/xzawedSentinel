import { describe, expect, it } from 'vitest'
import { makeHostKeyHarvester } from '../src/ssh/harvest.js'
import { sha256Fingerprint } from '../src/ssh/key-blob.js'

/** `parseKeyType` 이 읽는 모양의 blob — length-prefixed 알고리즘 이름 + 본문. */
const blobOf = (type: string, body = 'BODY'): Buffer => {
  const name = Buffer.from(type, 'utf8')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(name.length, 0)
  return Buffer.concat([len, name, Buffer.from(body, 'utf8')])
}

describe('호스트키 수확기 — 보되 신뢰하지 않는다 (B-89)', () => {
  /**
   * **이것이 이 파일에서 가장 중요한 단언이다.**
   *
   * `trust add` 는 호스트가 제시한 키를 **보기만** 한다. 신뢰 판정은 사람의 `y` 가
   * 하는 것이지 이 함수가 하는 것이 아니다. 그러므로 `verify` 는 **무조건 false** 다 —
   * 연결은 반드시 실패하고, 수확기가 붙은 경로로는 명령이 절대 실행되지 않는다.
   *
   * 이것이 true 를 돌려주기 시작하면 `trust add` 가 **자동 TOFU 경로**가 된다
   * (불변조건 2 가 금지하는 바로 그것). 그래서 mutant 로 지킨다.
   */
  it('verify 는 어떤 키에도 false 다 — 수확은 신뢰가 아니다', () => {
    const h = makeHostKeyHarvester()
    expect(h.verify(blobOf('ssh-ed25519'))).toBe(false)
    expect(h.verify(blobOf('ssh-rsa'))).toBe(false)
    expect(h.verify(Buffer.alloc(0))).toBe(false)
  })

  it('제시된 키의 타입·지문·blob 을 남긴다', () => {
    const blob = blobOf('ssh-ed25519')
    const h = makeHostKeyHarvester()
    h.verify(blob)
    expect(h.harvested()).toEqual({
      keyType: 'ssh-ed25519',
      fingerprint: sha256Fingerprint(blob),
      keyBlobBase64: blob.toString('base64'),
    })
  })

  it('아무 키도 안 왔으면 undefined 다', () => {
    expect(makeHostKeyHarvester().harvested()).toBeUndefined()
  })

  /**
   * 해석할 수 없는 키를 등록하면 저장소에 **식별 불가능한 항목**이 남는다.
   * 정의역 밖은 등록 대상이 아니다 — fail-closed.
   */
  it('해석할 수 없는 키는 수확하지 않는다 — fail-closed', () => {
    const h = makeHostKeyHarvester()
    // 알고리즘 이름 자리에 제어문자가 든 blob. `parseKeyType` 이 빈 문자열로 떨어뜨린다.
    expect(h.verify(blobOf(`ssh${String.fromCharCode(7)}evil`))).toBe(false)
    expect(h.harvested()).toBeUndefined()
  })

  it('첫 키를 이후 키가 덮어쓰지 않는다 — 판정 대상은 하나다', () => {
    const first = blobOf('ssh-ed25519')
    const h = makeHostKeyHarvester()
    h.verify(first)
    h.verify(blobOf('ssh-rsa', 'OTHER'))
    expect(h.harvested()?.fingerprint).toBe(sha256Fingerprint(first))
  })
})
