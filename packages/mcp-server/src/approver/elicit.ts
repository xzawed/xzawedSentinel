import {
  APPROVAL_TIMEOUT_MS,
  REPEAT_WINDOW_MS,
  forMessage,
  unavailableError,
  type ApprovalAnswer,
  type Approver,
} from '@sentinel-ssh/core'
import { fitsScreen, forApprovalDisplay, taintLines } from './display.js'
import type { HandlerCtx } from '../server.js'
import { unavailable } from './unavailable.js'

/**
 * **범위를 말하지 않는 세션 승인은 함정이다.** `df -h` 승인이 조용히 창을 열면 사람은
 * 자기가 무엇을 줬는지 모른다(스펙 §6). 그리고 창 안에서는 taint 경고가 다시 뜨지
 * 않는다 — 그 사실 자체를 화면이 말한다.
 */
export function createElicitApprover(
  ctx: HandlerCtx,
  ttlMs: number,
  warn: (message: string) => void,
): Approver {
  const minutes = Math.round(ttlMs / 60_000)
  return {
    async request(req) {
      /**
       * **화면에 싣는 값은 전부 위생 처리를 거친다 (B-39 · F1 whole-branch 리뷰).**
       *
       * `argvCanonical`·`script`·`reason`·`cwd`·`env` 는 이 시점에 이미 사람이
       * 보는 화면이지만, 그 바이트 자체는 원격 출력에서 왔을 수 있다(모델이 taint
       * 된 문자열을 그대로 argv 에 되먹였다면). 개행 하나로 로그 줄을 위조하거나
       * (`"echo\n\n승인됨…"`) 터미널 제어열을 심을 수 있다 — 승인 화면이 마지막
       * 사람 게이트이므로 그 눈을 속이는 코드포인트는 제어문자와 같은 지위다.
       */
      const argvForMessage = req.argvCanonical.map((v) => forApprovalDisplay(v)).join(' ')
      const what =
        req.sourceKind === 'shell'
          ? `셸 스크립트: ${forApprovalDisplay(req.script ?? '')}`
          : argvForMessage
      /**
       * **`cwd` 와 `env` 를 화면에 싣는다 (F2 whole-branch 리뷰 · B-186).**
       *
       * 렌더링하지 않으면 `exec … cwd=/etc env={LD_PRELOAD}` 가 평범한 exec 과 화면상 구별되지 않는다.
       * **env 는 값까지 보인다** — 이름만으로는 `GIT_SSH_COMMAND` 에 든 명령을 못 본 채 승인한다.
       * 둘 다 없을 때는 줄 자체를 만들지 않는다 — 빈 `cwd:`/`env:` 줄은 소음이다.
       */
      const cwdLine = req.cwd === null ? '' : `cwd: ${forApprovalDisplay(req.cwd)}\n`
      const envLine =
        req.env.length === 0
          ? ''
          : `env: ${req.env.map(([k, v]) => `${forApprovalDisplay(k)}=${forApprovalDisplay(v)}`).join(', ')}\n`
      const host = forApprovalDisplay(req.hostId)
      const shown = `${host} 에서 실행: ${what}\n${cwdLine}${envLine}`
      const values = [...req.argvCanonical, req.script ?? '', req.cwd ?? '', ...req.env.flat()]
      if (!fitsScreen(values, shown)) return { kind: 'unavailable', why: 'too-long' }

      const sessionLine =
        `\n"session" 을 고르면 앞으로 ${String(minutes)}분간 ${host} 의 exec 을 묻지 않고 실행합니다. ` +
        `sh · sudo · env 처럼 인자를 다시 명령으로 돌리는 것으로 아는 프로그램과 ssh_exec_shell, ` +
        `cwd · env 를 지정한 요청은 다시 묻습니다. ` +
        `묻지 않고 도는 명령에는 이런 경고도 뜨지 않습니다. ` +
        `명령 · 터널 · 파일 전송 중 이 호스트의 요청을 하나라도 거부하면 바로 닫힙니다.`
      const repeatLine =
        (req.repeat === 'waiting' || req.repeat === 'both'
          ? '⚠ 같은 요청의 승인 화면이 이미 떠 있습니다 — 승인한 수만큼 실행됩니다\n'
          : '') +
        (req.repeat === 'ran' || req.repeat === 'both'
          ? `⚠ 같은 요청이 ${String(REPEAT_WINDOW_MS / 60_000)}분 안에 이미 승인돼 나갔습니다 — 돌았을 수 있고, 승인하면 다시 실행합니다\n`
          : '')
      const message =
        // 감사의 같은 값과 짝짓는 손잡이다.
        `wireHash: ${req.wireHash}\n` +
        repeatLine +
        shown +
        `사유: ${forApprovalDisplay(req.reason)}\n` +
        taintLines(req.recentTaints) +
        (req.sessionOffered ? sessionLine : '\n이 요청 하나만 승인합니다.')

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
                enum: req.sessionOffered ? ['once', 'session'] : ['once'],
                enumNames: ['이번 한 번만', ...(req.sessionOffered ? [`${String(minutes)}분간 세션`] : [])],
                default: 'once',
              },
            },
            required: ['grant'],
          },
        }, { signal: ctx.mcpReq.signal, timeout: APPROVAL_TIMEOUT_MS })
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
         * 사유는 모델 컨텍스트로 나가지 않는다(의도적으로 숨김) — 운영자 통로로만
         * 간다. **한 줄만** 낸다: 오류 객체를 통째로 찍으면 거부마다 스택이 쌓여, stderr 를 읽지
         * 않는 클라이언트에서 파이프가 차고 서버 전체가 멈춘다(B-165 F343).
         */
        const answer = unavailable(e, ctx.mcpReq.signal)
        if (!ctx.mcpReq.signal.aborted) {
          const why = answer.why === 'timeout' ? unavailableError(answer).message : forMessage(e instanceof Error ? e.message : String(e))
          warn(`승인을 받을 수 없어 실행하지 않았다: ${why}`)
        }
        return answer
      }

      // **cancel 도 decline 이다.** 무응답을 통과로 읽으면 불변조건 3 이 깨진다.
      if (r.action !== 'accept') return { kind: 'decline' }

      // 모르면 좁은 쪽. `session` 은 사람이 **명시적으로** 골랐을 때만이다.
      const answer: ApprovalAnswer =
        req.sessionOffered && r.content?.['grant'] === 'session'
          ? { kind: 'accept', session: true, ttlMs }
          : { kind: 'accept', session: false }
      return answer
    },
  }
}
