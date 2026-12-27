/**
 * 사람이 돌려주는 답. **`session: false` 가 기본이어야 한다** — 세션은 사람이
 * 고르는 것이지 기본값이 아니다(스펙 §5).
 */
export type ApprovalAnswer =
  | { readonly kind: 'decline' }
  /**
   * 묻지 못했거나 답을 읽지 못했다. 결과는 거부와 같지만(불변조건 3) 고칠 곳이 다르다 — 사람이 아니라 클라이언트다.
   * `form` 은 승인은 왔는데 답이 양식과 맞지 않은 경우다(B-195).
   */
  | { readonly kind: 'unavailable'; readonly why?: 'form' }
  | { readonly kind: 'accept'; readonly session: false }
  | { readonly kind: 'accept'; readonly session: true; readonly ttlMs: number }

/** `unavailable` 을 모델에게 말하는 문장. exec 과 터널이 같이 쓴다. */
export const unavailableMessage = (a: { readonly why?: 'form' }): string =>
  a.why === 'form'
    ? '승인 답이 양식과 맞지 않아 받지 않았다 — 사람은 거부하지 않았다. 클라이언트가 고른 범위(grant)를 함께 보내야 한다'
    : '승인을 받을 수 없었다 — 사람은 거부하지 않았다. MCP 클라이언트가 elicitation 을 지원하지 않거나, 답을 기다리다 끊겼을 수 있다'
