import { forMessage, type ApprovalAnswer, type Approver } from '@sentinel-ssh/core'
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
      /**
       * **화면에 싣는 값은 전부 `forMessage` 를 거친다 (B-39).**
       *
       * `argvCanonical`·`script`·`reason` 은 이 시점에 이미 사람이 보는 화면이지만,
       * 그 바이트 자체는 원격 출력에서 왔을 수 있다(모델이 taint 된 문자열을 그대로
       * argv 에 되먹였다면). 개행 하나로 로그 줄을 위조하거나(`"echo\n\n승인됨…"`)
       * 터미널 제어열을 심을 수 있다 — 승인 화면이 마지막 사람 게이트이므로 그 눈을
       * 속이는 코드포인트는 제어문자와 같은 지위다. `forMessage` 는 이미 코드포인트
       * 절단 + `JSON.stringify` + BiDi/zero-width 이스케이프를 하므로 정의를 여기
       * 새로 만들지 않는다.
       */
      const argvForMessage = req.argvCanonical.map((v) => forMessage(v)).join(' ')
      const what =
        req.sourceKind === 'shell'
          ? `셸 스크립트: ${forMessage(req.script ?? '')}`
          : argvForMessage
      const taints = req.recentTaints.length
      const message =
        `${req.hostId} 에서 실행: ${what}\n` +
        `사유: ${forMessage(req.reason)}\n` +
        (taints > 0 ? `⚠ 직전에 신뢰 불가 출력을 ${String(taints)}건 읽었습니다\n` : '') +
        `\n"session" 을 고르면 앞으로 ${String(minutes)}분간 ${req.hostId} 의 allowlist 밖 ` +
        `exec 을 다시 묻지 않습니다. 셸 · cwd · env 는 제외이며, 그동안 이 경고도 뜨지 않습니다.`

      let r: { action: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown> }
      try {
        r = await ctx.mcpReq.elicitInput({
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
      } catch (e) {
        /**
         * **elicitation 자체의 실패도 승인 불가다 (불변조건 3).**
         *
         * 전송 장애로 `elicitInput` 이 거부되면 사람에게 물어보지 못한 것이지 거부당한
         * 게 아니다 — 그래도 "승인 없음" 이라는 결과는 같다. 여기서 놓치면 예외가
         * `pipeline.ts` 의 `await deps.approver.request(...)` 를 통과해 `fail()` 을
         * 거치지 않고 새어 나가고, 아무것도 실행되지 않았는데도 **감사 기록이 남지
         * 않는다** — 다른 모든 거부 경로와 다르게 흔적이 없다.
         *
         * 사유는 모델 컨텍스트로 나가지 않는다(의도적으로 숨김) — `console.error` 로만
         * 남긴다. stdout 가드는 `console.error` 를 건드리지 않으므로(server.ts) 이
         * 진단은 삼켜지지 않는다.
         */
        console.error('elicitInput 이 실패했다 — decline 으로 처리한다:', e)
        return { kind: 'decline' }
      }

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
