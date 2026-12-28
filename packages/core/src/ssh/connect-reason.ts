/** 로그인 전에 끊긴 연결. sshd 는 동시 연결 한도에서도, OpenSSH 9.8 의 일시 차단에서도 까닭 없이 이렇게 끊는다. */
const CUT =
  '로그인이 끝나기 전에 서버가 연결을 끊었다 — 동시 연결 한도나 이 주소의 일시 차단일 수 있다. 겹쳐 부르지 말고 잠시 뒤에 다시 하라'

const LOGIN_REFUSED = '로그인이 거부됐다 — 운영자가 설정의 user 와 키를 확인해야 한다. 되풀이하면 서버가 이 주소를 막을 수 있다'

/** SHA-1 말고는 서명을 얻을 수 없어 우리가 쓰지 않은 키(B-214). 표는 `client.ts` 의 `refuseSha1Login` 이 단다. */
const SHA1_KEYS = 'DSA 키, 그리고 서버나 에이전트가 rsa-sha2 서명을 하지 못하는 RSA 키'
/** 내밀 키가 하나도 없었다 — 서버가 거부한 것이 아니다. */
const NO_LOGIN_KEY =
  `로그인할 키가 없다 — SHA-1 이 아닌 서명을 할 수 없는 키는 쓰지 않는다(${SHA1_KEYS}). ` +
  '운영자가 이 서버에 ed25519 로그인 키를 등록해야 한다. RSA 키면 서버나 에이전트를 올려도 된다'

/** 실행의 자체 시한도 이것을 쓴다 — ssh2 의 시한과 같은 때에 먼저 울린다. */
export const TIMED_OUT =
  '시한 안에 연결을 마치지 못했다 — 주소와 포트, 방화벽을 확인하라. 맞다면 서버가 느리거나 멈춘 것이다'

/**
 * **연결이 왜 실패했는지를 고정된 문장으로 옮긴다 (B-194).** ssh2 가 오류에 붙이는 `level` 과 errno 만 본다.
 *
 * 라이브러리와 원격이 고른 글자는 싣지 않는다 — 이 문장은 모델에게 간다(B-139). 원문은 부르는 쪽이 `detail.why` 로 보낸다.
 * 오류 없이 닫힌 연결은 `undefined` 로 부른다.
 */
export function connectReason(err: Error | undefined): string {
  if (err === undefined) return CUT
  const { level, code, sha1KeySkipped } = err as Error & {
    readonly level?: unknown
    readonly code?: unknown
    readonly sha1KeySkipped?: unknown
  }
  const errno = typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,31}$/.test(code) ? code : 'UNKNOWN'
  // `code` 가 숫자면 서버가 보낸 DISCONNECT 의 사유 번호다. 인사도 못 받고 끊긴 것은 ssh2 가 이 문장으로만 알린다.
  if (typeof code === 'number' || err.message === 'Connection lost before handshake') return CUT
  switch (level) {
    case 'client-authentication':
      if (sha1KeySkipped === 'all') return NO_LOGIN_KEY
      if (sha1KeySkipped === 'some') return `${LOGIN_REFUSED}. SHA-1 이 아닌 서명을 할 수 없는 키는 건너뛰었다(${SHA1_KEYS})`
      return LOGIN_REFUSED
    case 'agent':
      return `SSH 에이전트를 쓸 수 없다 (${errno}) — 에이전트가 떠 있는지, MCP 서버 항목의 env 에 적은 SSH_AUTH_SOCK 이 맞는지 확인하라`
    case 'client-timeout':
      return TIMED_OUT
    case 'handshake':
    case 'protocol':
      return 'SSH 협상을 하지 못했다 — 그 포트가 SSH 서버가 아니거나, 서로 맞는 알고리즘이 없거나, 오가던 데이터가 깨졌다'
    default:
      if (errno === 'ECONNRESET' || errno === 'EPIPE') return `${CUT} (${errno})`
      return `서버에 연결하지 못했다 (${errno}) — 주소와 포트, 방화벽을 확인하라`
  }
}
