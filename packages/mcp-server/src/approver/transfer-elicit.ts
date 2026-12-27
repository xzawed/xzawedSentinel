import { APPROVAL_TIMEOUT_MS, SentinelError, type TransferApprovalRequest, type TransferApprover } from '@sentinel-ssh/core'
import type { HandlerCtx } from '../server.js'
import { fitsScreen, forApprovalDisplay, inStoredOrder, taintLines } from './display.js'
import { toldUnavailable } from './unavailable.js'

/** 읽은 바이트가 화면에 없으면 사람은 무엇이 올라가는지 모른 채 승인한다. 그래서 묻지 않는다. */
function sizeLine({ bytes, sha256 }: TransferApprovalRequest): string {
  if (bytes === undefined || sha256 === undefined) throw new SentinelError('INTERNAL', '업로드의 크기나 sha256 없이 승인을 물으려 했다')
  return `크기 ${String(bytes)} 바이트 · sha256 ${sha256}\n`
}

/** 전송 화면에는 경로를 달리 확인할 값이 없다 — 명령 화면의 `wireHash` 같은 것이 없으므로 순서를 여기서 말한다. */
function orderLine(label: string, value: string): string {
  const order = inStoredOrder(value)
  return order === undefined
    ? ''
    : `  ${label}의 저장된 순서: ${order} — 윗줄은 클라이언트가 글자의 방향에 따라 순서를 바꿔 그릴 수 있다\n`
}

const UPLOAD_EFFECT =
  '승인하면 이 바이트를 임시 이름으로 쓴 뒤 이 이름으로 바꿔 놓는다(posix-rename) — 같은 이름이 있으면 대체된다.\n' +
  '권한 비트(rwx)는 지키고 소유자·그룹은 SSH 사용자의 것이 된다. 새 파일의 권한은 서버 기본값이다\n' +
  '이 이름이 심볼릭 링크면 거부한다. 바꿔 놓은 뒤 그 이름의 바이트는 다시 확인하지 않는다\n'

const downloadEffect = (maxBytes: number): string =>
  `상한 ${maxBytes.toLocaleString('en-US')} 바이트(${String(maxBytes / 2 ** 20)} MiB) · 로컬에 같은 이름이 있으면 거부한다\n`

/**
 * **전송 전용 승인 화면 (설계 §6).** exec · 터널 화면과 문안을 나눠 쓰지 않는다 — 둘은 창을 말하는데 전송에는 창이
 * 없어서, 섞이면 사람이 주지 않은 것을 준 줄 안다. 같은 까닭으로 고를 것도 없다: 답은 이번 한 번이다.
 *
 * 원격 경로는 **요청한 것**이다. 확인했다고 적지 않고, 승인 뒤에 푼다고 적는다(설계 §3-1).
 */
export function createTransferApprover(ctx: HandlerCtx, warn: (message: string) => void): TransferApprover {
  return {
    async request(req) {
      const upload = req.direction === 'upload'
      const shown =
        `${upload ? '업로드' : '다운로드'}: ${forApprovalDisplay(req.hostId)}\n` +
        `로컬: ${forApprovalDisplay(req.localResolved)}\n` +
        orderLine('로컬', req.localResolved) +
        `원격: ${forApprovalDisplay(req.remotePath)}  (루트 ${forApprovalDisplay(req.remoteRoot)})\n` +
        orderLine('원격', req.remotePath) +
        orderLine('루트', req.remoteRoot) +
        (upload ? sizeLine(req) : '')
      if (!fitsScreen([req.localResolved, req.remotePath, req.remoteRoot], shown)) return { kind: 'unavailable', why: 'too-long' }

      const message =
        shown +
        taintLines(req.recentTaints) +
        (upload ? UPLOAD_EFFECT : downloadEffect(req.maxBytes)) +
        `원격 경로는 승인 뒤에 원격에서 풀어 루트 안인지 다시 본다 — 밖이면 ${upload ? '보내지' : '받지'} 않는다\n` +
        '거부하면, 이 호스트의 명령을 묻지 않고 실행하는 창이 열려 있을 때 그것도 닫힌다'

      try {
        const r = await ctx.mcpReq.elicitInput(
          { message, requestedSchema: { type: 'object', properties: {} } },
          // 시그널이 없으면 취소된 요청의 화면이 남고, 시한이 없으면 SDK 가 60초에 끊는다.
          { signal: ctx.mcpReq.signal, timeout: APPROVAL_TIMEOUT_MS },
        )
        // 모르는 답은 거부다.
        return r.action === 'accept' ? { kind: 'accept' } : { kind: 'decline' }
      } catch (e) {
        return toldUnavailable(e, ctx.mcpReq.signal, warn, '전송')
      }
    },
  }
}
