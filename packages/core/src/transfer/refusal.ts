import type { AuditSink } from '../audit/chain.js'
import { whitelistDetail } from '../audit/detail.js'
import type { SentinelError } from '../errors.js'
import { forAuditDetail } from '../inventory/file-inventory.js'
import { MAX_TRANSFER_PATH_CHARS } from './limits.js'

/** 오류의 `detail` 에서 옮기는 키. 사유 문장은 싣지 않는다 — 모델이 준 글자를 되풀이한다. */
const REFUSAL_DETAIL_KEYS: ReadonlySet<string> = new Set(['windowsClosed', 'approval'])

/**
 * 요청이 고른 글자와 그 상한. 요청이 받아들여지는 길이까지는 자르지 않는다 — 글자마다 이스케이프돼도 한 줄이 꼬리 캐시
 * 창(64 KiB)보다 짧다.
 */
const ASKED_BOUNDS = { host: 128, localPath: MAX_TRANSFER_PATH_CHARS, remotePath: MAX_TRANSFER_PATH_CHARS } as const

export type RefusedTransfer = {
  readonly tenantId: string
  readonly principalId: string
  readonly direction: 'upload' | 'download'
  /** **요청한 그대로**다 — 푼 경로도 설정의 id 도 아니다. 읽지 못했거나 문자열이 아닌 칸은 기록에서 빠진다. */
  readonly asked: Readonly<Partial<Record<keyof typeof ASKED_BOUNDS, unknown>>>
}

/**
 * **원격에 닿지 않은 전송의 흔적 (B-204).** 터널의 거부(`tunnel/refusal.ts`)와 같은 지위다 — 최선 노력이고, 못 적어도 거부의
 * 까닭을 가리지 않는다. 게이트는 `transfer.begin` 이다(불변조건 1). `transfer.begin` 이 없는 전송이라 무엇을 요청했는지가
 * 여기 없으면 어디에도 없다.
 */
export function recordTransferRefusal(audit: AuditSink, req: RefusedTransfer, err: SentinelError): void {
  try {
    const asked: Record<string, string> = {}
    for (const [k, max] of Object.entries(ASKED_BOUNDS)) {
      const v = req.asked[k as keyof typeof ASKED_BOUNDS]
      // `core` 를 직접 부르면 무엇이든 온다. 문자열로 바꾸는 일도 던질 수 있어 문자열만 싣는다.
      if (typeof v === 'string') asked[k] = forAuditDetail(v, max)
    }
    audit.append(req.tenantId, {
      type: 'security',
      principalId: req.principalId,
      tenantId: req.tenantId,
      code: err.code,
      detail: { op: 'transfer', direction: req.direction, ...asked, ...whitelistDetail(err.detail, REFUSAL_DETAIL_KEYS) },
    })
  } catch {
    // 아무것도 나가지 않았다. 이 실패가 거부의 까닭을 가리면 안 된다.
  }
}
