import type { z } from 'zod'
import type { Intent } from '@sentinel-ssh/core'

/**
 * **타입만 있는 잎 모듈 (B-7).**
 *
 * `register.ts` 가 `ALL_TOOLS` 를 채우려면 `tools/*` 를 import 해야 하고, 각 툴은
 * `ToolDef` 를 import 해야 한다 — 그 둘을 한 파일에 두면 **순환**이다. 계획은 이 분리를
 * 지시해 놓고 스니펫에서는 하지 않았다(라운드39 R39-02 와 함께 실측으로 확인).
 *
 * ESM 순환은 조용히 깨진다: 순환 진입점에 따라 `ALL_TOOLS` 가 초기화 전에 읽혀
 * **빈 배열**이 되는 경로가 생긴다. 툴 목록이 비면 서버는 정상 부팅하고 아무 툴도
 * 노출하지 않는다 — 부팅 오류가 아니라 **조용한 무력화**다.
 */

/**
 * **폐쇄 유니온.** `'none'` / `'skip'` 같은 탈출구가 없다.
 *
 * 레퍼런스 프로젝트는 게이트 호출을 규율에 맡겼고, `ssh_db_query` 에서 그 호출이 통째로
 * 빠져 **비게이트·무감사 RCE** 가 됐다. 여기서는 모드가 정해져 있고 등록기가 그것을
 * `never` 로 닫으므로, 새 모드를 더하면 **컴파일이 깨진다.**
 */
export type PolicyMeta =
  | {
      readonly mode: 'pipeline'
      /**
       * 검증된 인자에서 `Intent` 를 만든다. **`kind` 는 이 함수가 정한다** — 인자에서
       * 읽으면 모델이 `kind:'shell'` 을 밀어 넣어 argv 툴로 스크립트를 돌릴 수 있다.
       */
      readonly extract: (args: unknown) => Intent
    }
  | { readonly mode: 'local-only' }
  /**
   * **터널 전용 (1-T · 라운드53 A5).**
   *
   * `pipeline` 은 `Intent`(exec|shell)만 만들 수 있고 `local-only` 핸들러는 인자를 무시한다 —
   * 터널이 들어갈 자리가 **둘 다 아니다.** 그래서 **가장 싼 착지가 `registerAll` 에 이름
   * 분기를 넣는 것**이고, 그것이 정확히 위 주석이 적은 레퍼런스의 비게이트 사고다.
   *
   * 이 모드의 핸들러는 **승인 · 감사 · 동결 dst 를 전부 거쳐야** 한다. 게이트 1·2 는
   * 코어 게이트라 등록이 여기로 안 오면 **한 번도 안 닿는다.**
   */
  | {
      readonly mode: 'tunnel'
      /** `open` · `close` · `list` 중 무엇인가. 핸들러가 분기한다. */
      readonly op: 'open' | 'close' | 'list'
    }
  /**
   * **전송 전용 (1-C · 설계 §5).** `pipeline` 에 태우면 exec 의 allowlist · 세션 창 · 승인 화면이 따라온다 — 전송은
   * 창이 없고 매번 묻는다. 방향은 툴이 정한다. 인자에서 읽으면 모델이 받은 승인의 방향을 바꾼다.
   */
  | { readonly mode: 'transfer'; readonly direction: 'upload' | 'download' }

/**
 * **4필드다.** `handler` 도 `outputSchema` 도 없다.
 *
 * `handler` 를 툴이 직접 들면 게이트를 우회할 자리가 생긴다 — 등록기가 `policy` 로부터
 * 만든다. `outputSchema` 를 툴별로 두면 스펙 §6-5 와 §7-1 예시가 갈렸던
 * 이원화가 다시 생긴다 — 파이프라인 툴의 출력 모양은 전부 같으므로 하나에서 파생한다.
 */
export type ToolDef = {
  readonly name: string
  readonly description: string
  /**
   * **`z.object` 다, raw shape 이 아니다.** SDK 2.0.0 의 `ZodRawShape` 오버로드는
   * `@deprecated` 이고 *"Wrap with `z.object({...})` instead"* 라고 적혀 있다(실측).
   */
  readonly inputSchema: z.ZodObject
  readonly policy: PolicyMeta
}
