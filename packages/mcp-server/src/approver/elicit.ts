import type { ApprovalAnswer, Approver } from '@sentinel-ssh/core'
import type { HandlerCtx } from '../server.js'

/**
 * **범위를 말하지 않는 세션 승인은 함정이다.** `df -h` 승인이 조용히 창을 열면 사람은
 * 자기가 무엇을 줬는지 모른다(스펙 §6). 그리고 창 안에서는 taint 경고가 다시 뜨지
 * 않는다 — 그 사실 자체를 화면이 말한다.
 */
export function createElicitApprover(ctx: HandlerCtx, ttlMs: number): Approver {
  const minutes = Math.round(ttlMs / 60_000)
  return {
    async request(req) {
      const what =
        req.sourceKind === 'shell'
          ? `셸 스크립트: ${req.script ?? ''}`
          : req.argvCanonical.join(' ')
      const taints = req.recentTaints.length
      const message =
        `${req.hostId} 에서 실행: ${what}\n` +
        `사유: ${req.reason}\n` +
        (taints > 0 ? `⚠ 직전에 신뢰 불가 출력을 ${String(taints)}건 읽었습니다\n` : '') +
        `\n"session" 을 고르면 앞으로 ${String(minutes)}분간 ${req.hostId} 의 allowlist 밖 ` +
        `exec 을 다시 묻지 않습니다. 셸 · cwd · env 는 제외이며, 그동안 이 경고도 뜨지 않습니다.`

      const r = await ctx.mcpReq.elicitInput({
        message,
        requestedSchema: {
          type: 'object',
          properties: {
            grant: {
              type: 'string',
              enum: ['once', 'session'],
              enumNames: ['이번 한 번만', `${String(minutes)}분간 세션`],
              default: 'once',
            },
          },
          required: ['grant'],
        },
      })

      // **cancel 도 decline 이다.** 무응답을 통과로 읽으면 불변조건 3 이 깨진다.
      if (r.action !== 'accept') return { kind: 'decline' }

      // 모르면 좁은 쪽. `session` 은 사람이 **명시적으로** 골랐을 때만이다.
      const answer: ApprovalAnswer =
        r.content?.['grant'] === 'session'
          ? { kind: 'accept', session: true, ttlMs }
          : { kind: 'accept', session: false }
      return answer
    },
  }
}
