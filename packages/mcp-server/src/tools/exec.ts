import { z } from 'zod'
import { MAX_COMMANDS_IN_FLIGHT, MAX_TIMEOUT_MS, MIN_TIMEOUT_MS, type Intent } from '@sentinel-ssh/core'
import type { ToolDef } from '../tool-types.js'

/**
 * 스키마가 이미 검증한 모양. `extract` 는 이것만 받는다 — 등록기가 파싱한 값을 넘기므로
 * 여기서 `args as {...}` 로 눈감고 캐스트하지 않는다.
 */
/** 이름으로 내보낸다 — `ToolDef.inputSchema` 는 `z.ZodObject` 로 지워져 `.shape` 가 any 가 된다. */
export const ExecArgs = z
  .object({
    host: z.string().min(1).describe('설정에 등재된 호스트 id (정확 일치)'),
    argv: z
      .array(z.string())
      .min(1)
      .describe('실행할 명령. 각 원소가 하나의 인자가 된다. 셸 메타문자는 해석되지 않는다'),
    cwd: z.string().min(1).optional().describe('작업 디렉터리. 지정하면 항상 승인이 필요하다. `~` 와 변수는 펴지지 않고, 상대 경로는 로그인 디렉터리에서 시작한다'),
    env: z
      .record(z.string(), z.string())
      .optional()
      .describe('환경변수. 지정하면 항상 승인이 필요하다. 비밀을 넣지 마라 — 원격 프로세스 목록에 노출된다'),
    /**
     * **상한을 리터럴로 다시 적지 않는다 (B-24).** `core` 가 설정의 `defaultTimeoutMs` 에
     * 쓰는 것과 **같은 상수**다. 두 군데에 적으면 하나만 고쳐지고, 그러면 설정으로는 못
     * 넣는 값을 요청으로 넣을 수 있게 된다.
     *
     * 실측: 32비트를 넘기면 Node `setTimeout` 이 **1ms 로 접는다**(TimeoutOverflowWarning).
     * 거대한 값을 넣으면 타임아웃이 길어지는 게 아니라 **사라진다** — 모든 명령이 즉시
     * `timedOut` 이 된다. 정반대로 동작한다.
     *
     * 이 스키마는 방어의 **바깥 겹**일 뿐이다. `core` 도 스스로 같은 술어로 막는다 —
     * B단계에서 다른 전송이 붙는 날 이 층이 유일한 방어면 그날 열린다.
     */
    timeoutMs: z
      .number()
      .int()
      .min(MIN_TIMEOUT_MS)
      .max(MAX_TIMEOUT_MS)
      .optional()
      .describe(`결과를 기다리는 상한(ms). 넘기면 기다리기만 멈춘다 — 원격 명령은 계속 돌 수 있다. ${String(MIN_TIMEOUT_MS)} ~ ${String(MAX_TIMEOUT_MS)}`),
  })
  .strict()

/** 두 실행 툴이 같은 결과를 내므로 문장도 하나다 (B-193). */
export const OUTPUT_CONTRACT =
  '호출마다 새 세션이라 cd 와 변수는 다음 호출로 이어지지 않는다. 표준 입력은 없다 — 입력을 기다리는 명령은 시한까지 멈춘다. ' +
  '결과 본문은 stdout 다음에 stderr 이고, 호스트의 출력 상한을 넘으면 앞과 뒤를 남기고 가운데를 뺀다. ' +
  '그 자리의 표시 줄은 봉투의 nonce 로 시작한다. ' +
  `두 실행 툴을 합쳐 ${String(MAX_COMMANDS_IN_FLIGHT)}개까지 한꺼번에 다룬다(승인을 기다리는 것 포함). ` +
  '넘으면 줄을 세우지 않고 TOO_MANY_IN_FLIGHT 로 거절한다 — 하나가 끝난 뒤 다시 보낸다. '

export const execTool: ToolDef = {
  name: 'ssh_exec',
  description:
    '원격 호스트에서 명령을 실행한다. argv 배열로 받으며 셸 메타문자는 해석되지 않는다. ' +
    'allowlist 에 없는 명령은 사람에게 묻는다. 사람이 세션 승인을 준 동안은 다시 묻지 않지만, ' +
    'cwd 나 env 를 주거나 sh · sudo · env 처럼 인자를 다시 명령으로 돌리는 프로그램이면 언제나 묻는다. ' +
    OUTPUT_CONTRACT +
    // B-36 · 스펙 §9-18. description 은 **모델이 읽는 유일한 계약 문서**다.
    // 지시문이 계획 산문에만 있으면 복사되는 코드에는 안 들어간다(라운드19 R19-03).
    'env 로 넘긴 값은 원격 셸에 따라 그 머신의 프로세스 목록(ps · /proc)에 노출된다 ' +
    '(debian dash 에서 재현). 비밀번호·토큰·키를 env 로 넘기지 마라.',
  inputSchema: ExecArgs,
  policy: {
    mode: 'pipeline',
    /**
     * **`kind` 는 여기서 정한다.** 인자에서 읽으면 모델이 `kind:'shell'` 과 `script` 를
     * 밀어 넣어 argv 툴로 스크립트를 돌릴 수 있다. `.strict()` 가 이미 모르는 키를
     * 거부하지만, 정하는 쪽이 코드여야 그 스키마가 느슨해져도 열리지 않는다.
     */
    extract: (args: unknown): Intent => {
      const a = ExecArgs.parse(args)
      return {
        kind: 'exec',
        argv: a.argv,
        ...(a.cwd === undefined ? {} : { cwd: a.cwd }),
        ...(a.env === undefined ? {} : { env: a.env }),
        ...(a.timeoutMs === undefined ? {} : { timeoutMs: a.timeoutMs }),
      }
    },
  },
}
