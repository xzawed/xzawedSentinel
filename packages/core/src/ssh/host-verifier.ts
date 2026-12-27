import type { HostConfig } from '../config/schema.js'
import { SentinelError } from '../errors.js'
import { parseKeyType, sha256Fingerprint } from './key-blob.js'
import type { HostKeyStore } from './trust-store.js'

export type VerifyOutcome =
  | { readonly kind: 'ok' }
  | { readonly kind: 'unknown'; readonly keyType: string; readonly fingerprint: string }
  | {
      readonly kind: 'mismatch'
      readonly keyType: string
      readonly fingerprint: string
      readonly knownFingerprint: string
    }
  | { readonly kind: 'malformed' }
  /** 저장소를 읽지 못했다 — 등록 여부를 **모른다**. 미등록과 구별한다 (P2-05 · R29-01). */
  | { readonly kind: 'store-unavailable'; readonly detail: string }

export interface HostVerifier {
  verify(key: Buffer): boolean
  outcome(): VerifyOutcome | undefined
}

/**
 * ssh2 는 `hostVerifier` 를 지정하지 않으면 호스트 키를 **무조건 수락**한다
 * (`lib/protocol/kex.js`: `if (this._protocol._hostVerifier === undefined) { ret = true }`).
 * 레퍼런스 프로젝트는 지정은 했으나 모든 분기가 `return true` 였다.
 *
 * **여기서는 절대 던지지 않는다.** verifier 안에서 throw 하면 ssh2 가 원인을 알 수 없는
 * 프로토콜 에러로 바꿔버려 `outcome()` 매핑이 통째로 죽고, 운영자는 "연결 실패" 만 본다.
 * 반환은 false, 이유는 `outcome()` 으로 낸다.
 *
 * `hostHash` 를 설정하지 않는 것이 전제다 — 그래야 `key` 가 원본 blob Buffer 다.
 *
 * **verifier 는 연결 하나짜리다.** `outcome()` 은 마지막 판정을 돌려주므로, 하나를
 * 여러 연결에 재사용하면 남의 결말을 읽게 된다. Task 8 이 연결마다 새로 만든다.
 */
/** 저장소가 담아 보낸 진단 원문을 꺼낸다 — 없으면 원래 문자열로 떨어진다. */
function whyOf(e: unknown): string {
  if (e instanceof SentinelError) {
    const why = e.detail?.['why']
    return typeof why === 'string' ? why : e.message
  }
  return String(e)
}

export function makeHostVerifier(
  store: HostKeyStore,
  tenantId: string,
  host: HostConfig,
): HostVerifier {
  /**
   * **R29-03 — 생성 시 스냅샷한다.**
   *
   * 초판은 `tenantId` 만 원시값이라 자연히 스냅샷되고 `host.id`/`hostname`/`port` 는
   * verify 마다 원본을 읽었다. 라운드28이 `createPolicyEngine`(epoch 은 스냅샷 ·
   * `autoAllow` 는 라이브)에서 닫은 것과 **같은 모양**이고, 실측에서 생성 후 host 를
   * 바꾸자 **다른 호스트의 키가 통과했다**(false → true).
   *
   * 인벤토리가 주는 `HostConfig` 는 이미 동결돼 있지만(라운드11 M1), 이 팩토리는
   * **호출자의 규율에 기대지 않는다** — 동결되지 않은 객체를 넘기는 경로가 생겨도
   * 판정은 흔들리지 않아야 한다.
   */
  const hostId = host.id
  const hostname = host.hostname
  const port = host.port

  let last: VerifyOutcome | undefined
  const settle = (o: VerifyOutcome): VerifyOutcome => {
    // 판정을 사후에 바꿀 수 없게 한다. 승인 화면·감사가 이 객체를 그대로 읽는다.
    last = Object.freeze(o)
    return last
  }

  return Object.freeze({
    verify(key: Buffer): boolean {
      /**
       * **R29-01 — 보증의 자리는 함수 전체다.**
       *
       * 초판은 `store.get()` **만** try 로 감쌌다. 그래서 저장소가 배열을 돌려주긴 하는데
       * 엔트리 형상이 깨져 있으면 `Buffer.from(undefined, 'base64')` 가 TypeError 로
       * 탈출했다(실측). "절대 던지지 않는다" 는 주석이 바로 위에 있는데도 그랬다.
       *
       * `store-unavailable` 로 떨어뜨리는 것이 옳다 — 등록 여부를 **모르는** 상태이지
       * 미등록이 아니다. 둘을 섞으면 운영자가 `trust add` 를 하고, 그 쓰기가 손상된
       * 파일을 덮어써 남아 있던 키까지 지운다.
       */
      try {
        const keyType = parseKeyType(key)
        if (keyType === '') {
          settle({ kind: 'malformed' })
          return false
        }
        const fingerprint = sha256Fingerprint(key)

        const known = store.get(tenantId, hostId, hostname, port)
        if (known === undefined) {
          settle({ kind: 'unknown', keyType, fingerprint })
          return false
        }

        // 비교는 지문 문자열이 아니라 **키 blob 바이트 동치**다. 지문은 사람이 읽는 값이고,
        // 판정을 지문으로 하면 해시 표기 변경·절단이 곧 판정 변경이 된다.
        const knownBlob = Buffer.from(known.keyBlobBase64, 'base64')
        if (knownBlob.equals(key)) {
          settle({ kind: 'ok' })
          return true
        }
        settle({
          kind: 'mismatch',
          keyType,
          fingerprint,
          knownFingerprint: sha256Fingerprint(knownBlob),
        })
        return false
      } catch (e) {
        // `String(e)` 는 `SentinelError: <문안>` 으로 **한 겹 더 감싼다** — 저장소가
        // 이미 `why` 에 원문을 담아 던지므로 그것을 꺼낸다(라운드79 A3).
        settle({ kind: 'store-unavailable', detail: whyOf(e) })
        return false // fail-closed. 모르면 연결하지 않는다.
      }
    },
    outcome: () => last,
  })
}

/**
 * **호스트키 판정을 오류 코드로 옮긴다 — 이 저장소에 이 술어는 하나뿐이다.**
 *
 * exec 의 `openChannel` 안에 클로저로 있던 것을 꺼냈다(1-T Task 7b). 터널도 같은 판정이
 * 필요한데, 복사하면 **두 번째 해석기**가 되어 한쪽만 고쳐지는 날 exec 과 터널이 같은
 * 호스트키에 대해 다른 말을 한다 — 레퍼런스 C1 이 정확히 그 사고였다.
 *
 * `outcome` 이 없다는 것은 **호스트키 단계에 닿지도 못했다**는 뜻이다(DNS·TCP·인증).
 * 그때만 `fallback` 이 쓰인다.
 */
/**
 * **`fallbackDetail` 은 운영자용이다 (B-139).** 모델에게 가는 것은 `message` 뿐이고
 * `detail` 은 감사와 운영자 stderr 로만 간다(`register.ts` 의 통보기). 라이브러리가
 * 만든 **경계 없는 원문**을 모델 컨텍스트에 넣지 않으면서도 버리지 않는 자리다.
 */
export function hostKeyErrorOf(
  outcome: VerifyOutcome | undefined,
  fallback: string,
  fallbackDetail?: Record<string, unknown>,
): SentinelError {
  if (outcome?.kind === 'unknown') {
    return new SentinelError(
      'HOST_KEY_UNKNOWN',
      /**
       * **지문을 문안에 넣지 않는다 (B-139 · 라운드73 D2-2).** 초판은 그것을
       * 문자열에 박았고, 그 문자열은 **모델 컨텍스트로 나가는 마지막 표면**이다.
       * 지문이 필요한 것은 **운영자**이고 그쪽은 `detail` 로 받는다 — 모델은
       * `trust add` 를 할 수 없으므로 알아도 할 일이 없다.
       */
      '호스트 키가 등록되어 있지 않다. 운영자가 터미널에서 서버 CLI 의 `trust add <host>` 로 등록해야 한다',
      { keyType: outcome.keyType, fingerprint: outcome.fingerprint },
    )
  }
  if (outcome?.kind === 'mismatch') {
    return new SentinelError(
      'HOST_KEY_MISMATCH',
      '등록된 호스트 키와 다르다. 자동으로 갱신하지 않는다.',
      /**
       * **`keyType` 도 싣는다 (B-138 · 라운드75).** 미등록 경로는 이미 싣고 있었는데
       * 불일치는 빠져 있었다 — 조사하는 사람에게 "무슨 종류의 키가 왔나" 는 지문만큼
       * 이나 먼저 보는 것이다(알고리즘이 바뀌었으면 서버 교체일 수 있다).
       */
      { known: outcome.knownFingerprint, offered: outcome.fingerprint, keyType: outcome.keyType },
    )
  }
  if (outcome?.kind === 'store-unavailable') {
    /**
     * **P2-05 는 문안만 갈랐다 — 코드까지 가른다 (B-130 F2 · 라운드79).**
     *
     * 초판 주석은 "미등록과 구별한다" 고 적었는데 **구별한 것은 문장뿐**이고
     * 코드는 `HOST_KEY_UNKNOWN` 그대로였다. 자동화와 모델은 코드를 본다 —
     * 규칙 5 가 말하는 "주석이 방어를 서술하고 코드는 절반만" 의 여섯 번째다.
     *
     * **그리고 원문을 문안에서 뺀다 (B-139 부류).** 초판은 `${outcome.detail}` 로
     * 라이브러리 원문을 **모델이 보는 message 에** 박았다. `open` 단계 fs 오류는
     * 경로를 싣는다(실측: `EBUSY … open 'C:\\pagefile.sys'`). 운영자에게는
     * `why` 로 간다 — `connectFailure` 와 **같은 모양**이다.
     */
    return new SentinelError(
      'TRUST_STORE_UNREADABLE',
      '신뢰 저장소를 읽지 못해 호스트 키를 검증할 수 없다 — 등록하지 말고 저장소를 고쳐라',
      { why: outcome.detail },
    )
  }
  if (outcome?.kind === 'malformed') {
    // 지문을 싣지 않는다 — `parseKeyType` 이 실패한 뒤라 해시할 대상이 없다.
    return new SentinelError('HOST_KEY_MALFORMED', '호스트가 해석할 수 없는 키를 제시했다')
  }
  return new SentinelError('SSH_CONNECT_FAILED', fallback, fallbackDetail)
}
