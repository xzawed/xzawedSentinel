import type { AuditSink } from '../audit/chain.js'
import { SentinelError } from '../errors.js'
import { forAuditDetail } from '../inventory/file-inventory.js'

/** 호스트키 사건의 지문. exec 의 `end` 와 전송의 `transfer.end` 도 같은 집합을 쓴다(`audit/detail.ts`). */
export const HOST_KEY_EVIDENCE_KEYS = ['known', 'offered', 'fingerprint', 'keyType'] as const

export type RefusedTunnel = {
  readonly tenantId: string
  readonly principalId: string
  /** **요청이 말한 값**이다. 등재 밖이면 동결 값이 없다. */
  readonly host: string
  readonly remoteHost: string
  readonly remotePort: number
}

/**
 * **열리지 않은 터널의 흔적 (B-168).** exec 의 거부가 남기는 `security` 와 같은 지위다 — 최선 노력이고,
 * 기록에 실패해도 원래 오류를 가리지 않는다. 게이트는 `tunnel.open` 이다(불변조건 1 · 1-T).
 *
 * exec 과 달리 무엇을 요청했는지도 싣는다. 호스트키 불일치를 담을 `end` 가 터널에는 없어서, 여기 없으면
 * 어느 호스트의 어떤 키였는지가 사라진다. 라이브러리 원문(`why`)은 싣지 않는다. 모델이 고른 문자열은 유계다.
 */
export function recordTunnelRefusal(
  audit: AuditSink,
  req: RefusedTunnel,
  e: unknown,
  /** 열린 뒤의 키 재협상에서 거절된 것이면 `tunnel.rekey` 다. */
  op: 'tunnel.open' | 'tunnel.rekey' = 'tunnel.open',
): void {
  const detail: Record<string, string | number> = {
    op,
    host: forAuditDetail(req.host, 128),
    remoteHost: forAuditDetail(req.remoteHost, 128),
    remotePort: String(req.remotePort),
  }
  const known = e instanceof SentinelError ? e.detail : undefined
  for (const k of [...HOST_KEY_EVIDENCE_KEYS, 'approval']) {
    const v = known?.[k]
    if (typeof v === 'string') detail[k] = forAuditDetail(v, 128)
  }
  // 거부가 닫은 exec 창의 수다. 명령의 거부가 남기는 것과 같은 값이다(`approve/denial.ts`).
  const closed = known?.['windowsClosed']
  if (typeof closed === 'number' || closed === 'failed') detail['windowsClosed'] = closed
  try {
    audit.append(req.tenantId, {
      type: 'security',
      principalId: req.principalId,
      tenantId: req.tenantId,
      code: e instanceof SentinelError ? e.code : 'INTERNAL',
      detail,
    })
  } catch {
    // 아무것도 열리지 않았다. 이 실패가 거부의 까닭을 가리면 안 된다.
  }
}
