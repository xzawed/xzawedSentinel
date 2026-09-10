/**
 * 사람이 돌려주는 답. **`session: false` 가 기본이어야 한다** — 세션은 사람이
 * 고르는 것이지 기본값이 아니다(스펙 §5).
 */
export type ApprovalAnswer =
  | { readonly kind: 'decline' }
  | { readonly kind: 'accept'; readonly session: false }
  | { readonly kind: 'accept'; readonly session: true; readonly ttlMs: number }
