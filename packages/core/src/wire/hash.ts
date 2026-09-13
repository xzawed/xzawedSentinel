import { createHash } from 'node:crypto'
import type { Operation } from '../types.js'

/**
 * **와이어 해시의 단일 서술 (B-127 · 라운드70 W1).**
 *
 * 설계 §2-1 이 값을 고정한다: `hash = sha256(sourceKind + "\0" + wire.text)`.
 * **소유자 결정이 박힌 값이라 여기서 바꾸지 않는다** — `argvCanonical` 을 정의역에
 * 넣는 것은 스펙 변경이다([B-136] 이 그 판단을 갖는다).
 *
 * 초판은 이 식이 `assemble` 안에 인라인으로만 있었다. 그래서 `vet` 이 해시를 대조하려면
 * **공식을 다시 적어야 했고**, 그 순간 둘은 갈릴 수 있게 된다 — 이 저장소가 반복해서
 * 잡는 결함 클래스(두 번째 해석기)다. 술어는 여기 하나이고 양쪽이 **호출**한다.
 *
 * `sourceKind` 가 정의역에 있는 이유: 같은 `text` 라도 `exec` 과 `shell` 은 다른 해시를
 * 가져야 한다. 설계 §2-1 이 *"shell 승인분을 exec 경로에 못 쓴다"* 로 적은 성질이다.
 * 구분자 NUL 은 `wire.text` 에 올 수 없으므로(§4-1, `assertWireEncodable` 이 집행한다)
 * 접합 모호성이 없다.
 *
 * ⚠ **접두사까지가 그 값이다.** `sha256:` 은 장식이 아니라 봉투가 `cmd=` 로 싣고
 * 감사가 `wireHash` 로 싣는 문자열의 일부다 — 떼면 기존 증적과 대조가 어긋난다.
 */
export function wireHashOf(sourceKind: Operation['sourceKind'], text: string): string {
  return `sha256:${createHash('sha256').update(`${sourceKind}\0${text}`, 'utf8').digest('hex')}`
}
