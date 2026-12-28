import { SentinelError } from '../errors.js'

/**
 * 승인을 기다리는 상한. 승인자들이 같이 쓴다. 넘기지 않으면 MCP SDK 의 기본값 60초가 기한이 된다. 세션 창의
 * 길이(`GRANT_TTL_MS`)와 같은 값이지만 다른 결정이다.
 */
export const APPROVAL_TIMEOUT_MS = 300_000

/** 승인 화면이 싣는 값 하나의 상한(코드포인트). 넘으면 묻지 않는다. */
export const SCREEN_VALUE_MAX = 4000

/**
 * 요청이 고르는 부분 전체의 상한. 이스케이프까지 끝난, **사람이 보는 글자 수**로 센다. 상한을 꽉 채운 스크립트
 * 하나가 이스케이프로 절반쯤 불어나도 실리고, 그런 값 둘은 실리지 않는 자리다. 그보다 크면 80자 줄로 75줄을
 * 넘어 위험한 한 조각이 묻힌다.
 */
export const SCREEN_TOTAL_MAX = 6000

/** 왜 답을 못 받았나. 모르면(전송이 끊김 · 클라이언트가 못 물음) 비운다. */
export type UnansweredWhy =
  /** 답이 없거나 양식과 맞지 않았다(B-195). */
  | 'form'
  /** `APPROVAL_TIMEOUT_MS` 안에 답이 없었다. */
  | 'timeout'
  /** 화면이 요청을 다 보여 줄 수 없어 묻지 않았다. */
  | 'too-long'
  // 아래 셋은 답이 질문과 따로 올 수 있는 판에만 있다(B-164).
  /** 답이 물었던 것과 다른 툴이나 인자에 실려 왔다. */
  | 'changed'
  /** 이미 쓴 답이다. **앞서 온 답이 승인이었으면 그 명령은 돌았을 수 있다.** */
  | 'used'
  /** 답을 기다리는 질문이 없다 — 묻기 전에 실어 보냈거나, 재시작 전의 것이거나, 잊을 만큼 오래됐거나, 묻던 요청이 취소됐다. */
  | 'unasked'

/**
 * 사람이 돌려주는 답. **`session: false` 가 기본이어야 한다** — 세션은 사람이
 * 고르는 것이지 기본값이 아니다(스펙 §5).
 */
export type ApprovalAnswer =
  | { readonly kind: 'decline' }
  /** 묻지 못했거나 답을 읽지 못했다. 결과는 거부와 같지만(불변조건 3) 고칠 곳이 다르다 — 사람이 거부한 것이 아니다. */
  | { readonly kind: 'unavailable'; readonly why?: UnansweredWhy }
  | { readonly kind: 'accept'; readonly session: false }
  | { readonly kind: 'accept'; readonly session: true; readonly ttlMs: number }

const MESSAGE: Readonly<Record<UnansweredWhy | 'unknown', string>> = {
  form: '승인 답이 없거나 양식과 맞지 않아 받지 않았다 — 사람은 거부하지 않았다. 클라이언트가 화면의 양식대로 답을 채워 보내야 한다',
  timeout:
    `승인 답이 ${String(APPROVAL_TIMEOUT_MS / 60_000)}분 안에 오지 않았다 — 사람은 거부하지 않았다. ` +
    '사람이 화면을 볼 수 있을 때 다시 요청한다',
  'too-long':
    '승인 화면이 이 요청을 다 보여 줄 수 없어 묻지 않았다 — 사람은 거부하지 않았다. ' +
    `값 하나는 ${String(SCREEN_VALUE_MAX)}자, 합쳐서 ${String(SCREEN_TOTAL_MAX)}자까지다. 합은 화면에 그려진 글자로 센다 — 아랍 · 히브리 글자나 보이지 않는 글자는 한 자가 여러 자다. 스크립트나 인자는 여러 요청으로 나눠 보내고, 파일 전송이면 경로를 줄인다`,
  changed:
    '승인 답이 물었던 것과 다른 요청에 실려 왔다 — 아무것도 실행하지 않았고 그 답은 버렸다. 처음 인자로 다시 요청하면 새로 묻는다',
  used:
    '이 질문의 답은 이미 받았다 — 이 요청으로는 아무것도 하지 않았다. 앞서 온 답이 승인이었으면 그것은 돌았거나 돌고 있을 수 있다. ' +
    '결과를 못 받았으면 원격에서 확인한 뒤 다시 요청한다',
  unasked:
    '이 답에 맞는 질문이 없다 — 이 요청으로는 아무것도 하지 않았다. 앞의 요청이 돌았는지는 알 수 없다. 같은 인자로 다시 요청하면 새로 묻는다',
  unknown:
    '승인을 받을 수 없었다 — 사람은 거부하지 않았다. MCP 클라이언트가 elicitation 을 지원하지 않거나, 답을 기다리다 끊겼을 수 있다',
}

/** `unavailable` 을 거부로 옮긴다. exec · 터널 · 전송이 같이 쓴다 — `detail.approval` 이 감사에서 만료와 끊김을 가른다. */
export const unavailableError = (a: { readonly why?: UnansweredWhy }): SentinelError =>
  new SentinelError(
    'APPROVAL_UNAVAILABLE',
    MESSAGE[a.why ?? 'unknown'],
    a.why === undefined ? undefined : { approval: a.why },
  )
