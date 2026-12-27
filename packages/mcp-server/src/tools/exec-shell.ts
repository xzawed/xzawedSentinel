import { z } from 'zod'
import { MAX_TIMEOUT_MS, MIN_TIMEOUT_MS, type Intent } from '@sentinel-ssh/core'
import type { ToolDef } from '../tool-types.js'
import { OUTPUT_CONTRACT } from './exec.js'

/**
 * 스키마가 이미 검증한 모양. `extract` 는 이것만 받는다 — 등록기가 파싱한 값을 넘기므로
 * 여기서 `args as {...}` 로 눈감고 캐스트하지 않는다.
 *
 * `env` 필드가 없다 — `core` 의 `shell` Intent 자체가 그것을 갖지 않는다
 * (`packages/core/src/types.ts`). 스크립트 안에 인라인으로 적은 값(`SECRET=x cmd`)은
 * 여전히 원격 프로세스 목록에 노출되므로 그 경고는 description 에 남긴다.
 */
/** 이름으로 내보낸다 — `ToolDef.inputSchema` 는 `z.ZodObject` 로 지워져 `.shape` 가 any 가 된다. */
export const ExecShellArgs = z
  .object({
    host: z.string().min(1).describe('설정에 등재된 호스트 id (정확 일치)'),
    script: z
      .string()
      .min(1)
      .describe('원격에서 그대로 실행될 셸 스크립트 원문. 인용되지 않는다'),
    cwd: z.string().min(1).optional().describe('작업 디렉터리. `~` 와 변수는 펴지지 않고, 상대 경로는 로그인 디렉터리에서 시작한다'),
    /**
     * **상한을 리터럴로 다시 적지 않는다 (B-24).** `tools/exec.ts` 와 같은 상수를 쓴다 —
     * 이유는 그 파일의 주석과 같다.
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

export const execShellTool: ToolDef = {
  name: 'ssh_exec_shell',
  description:
    '원시 셸 스크립트를 실행한다. **항상 사람 승인이 필요하며 세션 승인으로 건너뛸 수 없다.** ' +
    OUTPUT_CONTRACT +
    '줄바꿈은 LF 로 보낸다 — CRLF 면 줄마다 끝에 보이지 않는 CR 이 붙어 명령이 달라진다. ' +
    '스크립트에 적은 값(SECRET=x cmd 같은 것)은 원격 셸에 따라 그 머신의 프로세스 목록(ps · /proc)에 노출된다 — ' +
    '비밀번호·토큰·키를 스크립트에 적지 마라.',
  inputSchema: ExecShellArgs,
  policy: {
    mode: 'pipeline',
    /**
     * **`kind` 는 여기서 정한다.** `tools/exec.ts` 와 같은 이유 — 인자에서 읽으면
     * 모델이 다른 `kind` 를 밀어 넣을 길이 생긴다. `.strict()` 가 모르는 키를 이미
     * 거부하지만, 정하는 쪽이 코드여야 그 스키마가 느슨해져도 열리지 않는다.
     */
    extract: (args: unknown): Intent => {
      const a = ExecShellArgs.parse(args)
      return {
        kind: 'shell',
        script: a.script,
        ...(a.cwd === undefined ? {} : { cwd: a.cwd }),
        ...(a.timeoutMs === undefined ? {} : { timeoutMs: a.timeoutMs }),
      }
    },
  },
}
