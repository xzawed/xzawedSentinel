export const REDACT_KEYS: readonly string[] = [
  'password',
  'passphrase',
  'secret',
  'token',
  'apikey',
  'api_key',
  'privatekey',
  'private_key',
  'authorization',
  'cookie',
]

/**
 * 키 이름 기준 재귀 마스킹. 원본을 변경하지 않고, 순환에서 멈춘다.
 *
 * 스펙 §9-6 대로 **이것이 비밀 유출의 유일한 방어가 아니다** — 애초에 비밀번호 인증
 * 경로가 없다는 것이 1차 방어이고(불변조건 6), `begin` 이 와이어 텍스트를 싣지 않는
 * 것이 2차다(B-33). 이 함수는 **객체 키만** 본다.
 *
 * 라운드33이 초판에서 연 구멍 셋. 전부 실측으로 재현했다:
 *
 *   1. `out[k] = v` 가 `k === '__proto__'` 에서 **세터를 탄다.** `JSON.parse` 로 온
 *      own `__proto__` 는 실재하므로, 감사 레코드의 own 키가 사라지고 없는 필드가
 *      상속으로 생긴다(실측: own 키 `ok` 만 남고 `r.polluted === true`).
 *   2. `seen` 을 지우지 않아 **DAG 가 거짓 순환**이 된다. `{a: shared, b: shared}` 의
 *      `b` 가 `'[circular]'` 이 됐다 — 감사가 없는 순환을 보고하는 것이다.
 *   3. 함수를 그대로 복사해서 나중에 `JSON.stringify` 가 **`toJSON` 을 호출**한다.
 *      해시는 `canonicalJson` 이 만들고 저장은 `JSON.stringify` 가 하던 초판에서
 *      **해시가 덮지 않는 바이트가 파일에 남았다**(실측: 저장 줄에만 비밀이 있었다).
 */
export function redact<T>(value: T): T {
  return walk(value, new Set()) as T
}

/** 감사에 실을 수 있는 표현으로 좁힌다. JSON 왕복이 항등이어야 한다. */
function scalar(value: unknown): unknown {
  if (value === null) return null
  if (typeof value === 'string' || typeof value === 'boolean') return value
  // NaN·Infinity 는 JSON 에서 null 이 된다 — 해시와 저장이 갈리지는 않지만 감사가
  // "값이 없었다" 로 읽힌다. 문자열로 고정해 사실을 남긴다.
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value)
  if (typeof value === 'bigint') return value.toString()
  // 함수·심볼·undefined 는 감사 레코드에 있을 자리가 없다. 남기면 직렬화가 갈린다.
  return undefined
}

function walk(value: unknown, ancestors: Set<object>): unknown {
  const s = scalar(value)
  if (typeof value !== 'object' || value === null) return s

  // **조상만 본다.** 방문 기록을 영구히 들고 있으면 DAG 가 순환으로 오진된다.
  if (ancestors.has(value)) return '[circular]'

  // 직렬화가 갈리는 내장 타입은 여기서 **문자열로 고정**한다. 초판은 `Buffer` 를
  // 바이트 객체로 펼쳐 평문을 그대로 실었다(실측).
  if (value instanceof Date) return value.toISOString()
  if (Buffer.isBuffer(value)) return `[Buffer ${value.length} bytes]`
  if (value instanceof Map || value instanceof Set) return `[${value.constructor.name} ${value.size} entries]`
  /**
   * ⚠ `toJSON` 을 가진 객체를 `'[toJSON]'` 으로 접는 분기가 **여기 있었고 지웠다.**
   *
   * 그 분기를 지우는 mutant 가 844 를 전부 초록으로 두고 살아남았고, 조사해 보니
   * **등가**였다: 아래에서 `out` 은 프로토타입이 없는 객체이고 `scalar` 가 함수를
   * 떨어뜨리므로, `JSON.stringify` 가 사본에서 `toJSON` 을 부를 방법이 없다(실측 —
   * own · prototype · 혼합 셋 다 비밀 유출 0). 게다가 분기가 없으면 `{keep: 1}` 처럼
   * **남은 필드가 그대로 보여 감사 정보가 더 많다.**
   *
   * 테스트가 죽일 수 없는 방어는 방어가 아니다. 지우는 것이 정직하다.
   */

  ancestors.add(value)
  try {
    if (Array.isArray(value)) return value.map((v) => walk(v, ancestors))

    // **`Object.create(null)`.** 프로토타입이 없으므로 `out['__proto__'] = v` 가
    // 세터를 타지 않고 own 데이터 프로퍼티가 된다. 스프레드·`JSON.stringify` 는
    // null-프로토 객체에서 그대로 동작한다.
    const out = Object.create(null) as Record<string, unknown>
    for (const [k, v] of Object.entries(value)) {
      if (REDACT_KEYS.includes(k.toLowerCase())) {
        out[k] = '***'
        continue
      }
      const w = walk(v, ancestors)
      if (w !== undefined) out[k] = w
    }
    return out
  } finally {
    ancestors.delete(value)
  }
}
