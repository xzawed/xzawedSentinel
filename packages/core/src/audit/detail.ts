import { forAuditDetail } from '../inventory/file-inventory.js'
import { HOST_KEY_EVIDENCE_KEYS } from '../tunnel/refusal.js'

/**
 * **`end` 레코드의 유계 화이트리스트 (B-138 · 라운드75 S2).**
 *
 * exec 의 `end` 와 전송의 `transfer.end` 가 **이 하나를** 쓴다 — 사본을 두면 한쪽만 넓어진다.
 *
 * `security` 집합(`pipeline.ts` 의 `DETAIL_KEYS`)과는 **따로 둔다.** 합치면 여기를 위해 넓힌 키가
 * 실행 **전** 이벤트에도 열리고, 그 반대도 같다. 특히 `why` 는 라이브러리가 만든
 * 문자열이라 `security` 에 실리면 안 된다.
 *
 * 각 키의 출처와 경계:
 *
 * | 키 | 값의 출처 | 누가 고르나 | 경계 |
 * |---|---|---|---|
 * | `known` | 우리 신뢰 저장소의 blob 을 `sha256Fingerprint` | 운영자가 등록 | `SHA256:`+43 |
 * | `offered` | **원격이 제시한** blob 을 같은 함수로 | 원격 바이트, 우리가 해시 | 같음 |
 * | `fingerprint` | `offered` 와 같은 값의 미등록 경로 이름 | 같음 | 같음 |
 * | `keyType` | 제시된 blob 의 `parseKeyType` | 원격 바이트, 우리 파서 | 짧음 |
 * | `why` | ssh2·libuv 의 `err.message` (B-139) | **라이브러리/OS** | 1024 코드포인트 |
 *
 * **들이지 않는 것**: `script`·`text`·`argv`·`env`·본문·키 blob 원본·`identityFile`
 * 경로·스택·중첩 객체. `redact()` 는 **키 이름**만 보므로 값의 관문은 이 집합이다.
 *
 * `error` 는 최상위 문자열로 **그대로 둔다** — 기존 레코드와 테스트가 그것을 읽는다.
 */
export const END_DETAIL_KEYS: ReadonlySet<string> = new Set([...HOST_KEY_EVIDENCE_KEYS, 'why'])

/** 지문·키종류는 짧고, 라이브러리 원문만 길다. 무한정은 꼬리 캐시 창을 넘긴다. */
export const endDetailBound = (k: string, v: string): string => forAuditDetail(v, k === 'why' ? 1024 : 128)

/**
 * **집합은 둘, 거르는 함수는 하나 (라운드75 S2).**
 *
 * 하나로 합치면 한쪽을 위해 넓힌 키가 다른 쪽에도 열린다 — 특히 `why`(라이브러리
 * 원문)가 실행 **전** `security` 이벤트에까지 실린다. **집합을 가르는 것이 방어이고,
 * 함수를 공유하는 것이 단일 해석기**다.
 */
export function whitelistDetail(
  detail: Record<string, unknown> | undefined,
  keys: ReadonlySet<string>,
  bound?: (k: string, v: string) => string,
): Record<string, unknown> | undefined {
  if (detail === undefined) return undefined
  const out: Record<string, unknown> = {}
  let any = false
  for (const k of Object.keys(detail)) {
    if (!keys.has(k)) continue
    const v = detail[k]
    if (bound === undefined) {
      out[k] = v
      any = true
      continue
    }
    // 유계 집합에서는 **문자열만** 받는다 — 중첩 객체는 증적의 크기를 못 묶는다.
    if (typeof v !== 'string') continue
    out[k] = bound(k, v)
    any = true
  }
  return any ? out : undefined
}
