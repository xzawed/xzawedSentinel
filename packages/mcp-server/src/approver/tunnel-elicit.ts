import { APPROVAL_TIMEOUT_MS, type ApprovalAnswer, type Refuse, type TaintRef } from '@sentinel-ssh/core'
import { forApprovalDisplay, orderLine, taintLines } from './display.js'
import type { HandlerCtx } from '../server.js'
import { toldUnavailable } from './unavailable.js'

/** 사람이 승인하는 대상. **명령이 아니라 자원**이다(GOVERNANCE §5 · 불변조건 4 둘째 문장). */
export type TunnelApprovalRequest = {
  readonly hostId: string
  readonly remoteHost: string
  readonly remotePort: number
  readonly reason: string
  readonly recentTaints: readonly TaintRef[]
  /** 사람의 거부. 명령 · 전송의 요청과 같은 필드다. */
  readonly refuse: Refuse
}

/**
 * 터널 승인의 답. **`decline` 과 `unavailable` 을 가른다 (1-T Task 8).**
 *
 * 둘 다 결과는 DENY 다(불변조건 3). 그러나 운영자가 **고칠 곳이 다르다** —
 * 전자는 사람이 거부한 것이고, 후자는 애초에 **물어볼 수 없었던 것**이다
 * (클라이언트가 elicitation 을 모르거나 전송이 끊겼다). 같은 코드로 내보내면
 * 운영자는 자기가 거부한 적 없는 거부를 본다 — 화면 ≠ 실제의 작은 판본이다.
 */
export type TunnelApprovalAnswer = ApprovalAnswer

export type TunnelApprover = {
  request(req: TunnelApprovalRequest): Promise<TunnelApprovalAnswer>
}

/**
 * **터널 전용 승인 화면 — exec 화면을 재사용하지 않는다 (라운드53 A3).**
 *
 * exec 화면은 "session 을 고르면 앞으로 N분간 <host> 의 **exec** 을 묻지 않고 실행한다" 로 끝난다.
 * 터널이 그것을 그대로 쓰면 **사람은 exec 세션을 준 줄 알고 터널 창을 준다.**
 * 화면 ≠ 실제이고, 라운드48이 `wireHash` 에서 겪은 바로 그 형태다. 그래서 문안을
 * 따로 쓴다 — 공유하면 한쪽을 고칠 때 다른 쪽이 조용히 틀린다.
 *
 * ## 화면이 반드시 말해야 하는 것
 *
 * - **자원 튜플 셋** — `hostId · remoteHost · remotePort`. 포트만 보여주면 사람이
 *   무엇을 여는지 모른다(라운드52가 재현한 피벗이 정확히 dst 호스트의 문제였다).
 * - **창의 범위가 이 자원**이라는 것 — 호스트 전체가 아니다.
 * - **터널 안은 정책·감사가 못 본다**는 것. 승인 **전에** 알아야 하는 사실이다.
 *
 * 값은 전부 `forApprovalDisplay` 를 거친다. `remoteHost` 가 설정에서 왔더라도
 * **화면은 화면**이다 — 제어열 하나로 사람의 눈을 속일 수 있으면 마지막 게이트가 뚫린다.
 */
export function createTunnelApprover(ctx: HandlerCtx, ttlMs: number, warn: (message: string) => void): TunnelApprover {
  const minutes = Math.round(ttlMs / 60_000)
  return {
    async request(req) {
      const resource =
        `${forApprovalDisplay(req.hostId)} → ` +
        `${forApprovalDisplay(req.remoteHost)}:${String(req.remotePort)}`
      const reason = forApprovalDisplay(req.reason)

      const message =
        `터널을 엽니다 (원격 자원): ${resource}\n` +
        // 셋을 한 줄로 적는다 — 따로 적으면 뒤집힌 화면에서 포트와 호스트의 차례를 말하지 못한다.
        orderLine('자원', resource) +
        `사유: ${reason}\n` +
        orderLine('사유', reason) +
        taintLines(req.recentTaints) +
        '\n⚠ 터널 안에서 오가는 것은 정책도 감사도 보지 못합니다 — ' +
        '수명주기(열림·닫힘·바이트 수)만 기록됩니다.\n' +
        `"session" 을 고르면 앞으로 ${String(minutes)}분간 ` +
        '**같은 자원**(위 셋이 모두 같을 때)을 다시 묻지 않습니다. ' +
        '다른 호스트·다른 포트는 그때 다시 묻습니다.'

      let r: { action: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown> }
      try {
        // 시그널을 넘겨야 SDK 가 클라이언트에 취소를 알린다 — 안 그러면 죽은 요청의 화면이 남는다(B-168).
        r = await ctx.mcpReq.elicitInput({
          message,
          requestedSchema: {
            type: 'object',
            properties: {
              grant: {
                type: 'string',
                enum: ['once', 'session'],
                enumNames: ['이번 한 번만', `${String(minutes)}분간 이 자원`],
                default: 'once',
              },
            },
            required: ['grant'],
          },
        }, { signal: ctx.mcpReq.signal, timeout: APPROVAL_TIMEOUT_MS, refuse: req.refuse })
      } catch (e) {
        /**
         * **elicitation 자체의 실패도 승인 불가다 (불변조건 3).** 전송이 끊겼거나
         * 클라이언트가 이 기능을 모르면 사람이 답할 길이 없다 — 그때 여는 것은
         * "묻지 않고 허용" 과 같다.
         *
         * ⚠ **`decline` 이 아니라 `unavailable` 이다 (Task 8).** 결과는 같은 DENY
         * 이지만 운영자가 고칠 곳이 다르다 — 여기서 뭉뚱그리면 아무도 거부하지
         * 않았는데 "거부되었다" 를 읽는다.
         */
        return toldUnavailable(e, ctx.mcpReq.signal, warn, '터널을 열지')
      }

      if (r.action !== 'accept') return { kind: 'decline' }

      // **`session` 이 아닌 값은 전부 once 다.** 모르는 값을 세션으로 승격하면
      // 클라이언트가 보낸 임의 문자열이 창을 연다.
      return r.content?.['grant'] === 'session'
        ? { kind: 'accept', session: true, ttlMs }
        : { kind: 'accept', session: false }
    },
  }
}
