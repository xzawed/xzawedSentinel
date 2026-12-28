import { createHash } from 'node:crypto'

/**
 * SSH 알고리즘 이름의 정의역 (RFC 4250 §4.6.1).
 *
 * 이름은 US-ASCII 인쇄 가능 문자로 제한되고, 실제로 쓰이는 이름은
 * `[A-Za-z0-9._@-]` 뿐이다 — 최장이 `ssh-ed25519-cert-v01@openssh.com`(32자)이다.
 *
 * **길이만 보면 안 되는 이유**: 이 문자열은 `VerifyOutcome` 을 타고 운영자 메시지와
 * 감사로 나간다. NUL·개행·ESC·BiDi 오버라이드가 든 이름을 그대로 통과시키면
 * 라운드28(R28-02)이 메시지 경로에서 막 닫은 클래스를 여기서 다시 여는 셈이다.
 * 정의역 밖이면 **빈 문자열** — 즉 `malformed` 로 떨어진다.
 */
const KEY_TYPE = /^[A-Za-z0-9._@-]{1,64}$/

/**
 * SSH 공개키 blob 의 첫 필드는 length-prefixed 알고리즘 이름이다 (RFC 4253 §6.6).
 *
 * **절대 던지지 않는다.** 호출자가 `hostVerifier` 안이고, 거기서 throw 하면 ssh2 가
 * 원인을 알 수 없는 프로토콜 에러로 바꿔버려 `outcome()` 매핑이 통째로 죽는다 —
 * 운영자는 "연결 실패" 만 보게 된다.
 *
 * 판정에 쓰이는 값이 아니다. 판정은 blob 바이트 동치이고, 이 이름은 **사람에게
 * 보여주기 위한 것**이다. 그래서 의심스러우면 빈 문자열로 떨어뜨려도 안전이 줄지 않는다.
 */
export function parseKeyType(blob: Buffer): string {
  if (blob.length < 4) return ''
  const len = blob.readUInt32BE(0)
  if (len > 64 || blob.length < 4 + len) return ''
  const name = blob.subarray(4, 4 + len).toString('utf8')
  return KEY_TYPE.test(name) ? name : ''
}

/**
 * 저장된 base64 둘이 같은 키인가. **글자가 아니라 푼 바이트로 견준다** — 손으로 넣은 등록은 채움이나 줄바꿈이 다를 수
 * 있고, 접속 판정(`makeHostVerifier`)도 풀어서 견준다. 여기만 글자로 보면 같은 키를 두고 중간자를 의심하게 한다(B-198).
 */
export const sameKeyBlob = (a: string, b: string): boolean => Buffer.from(a, 'base64').equals(Buffer.from(b, 'base64'))

/** OpenSSH `ssh-keygen -lf` 와 같은 표기: `SHA256:` + 패딩 없는 base64. */
export function sha256Fingerprint(blob: Buffer): string {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`
}
