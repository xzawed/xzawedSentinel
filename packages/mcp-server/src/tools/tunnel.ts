import { z } from 'zod'
import { MAX_TUNNELS } from '@sentinel-ssh/core'
import type { ToolDef } from '../tool-types.js'

/**
 * **터널 툴 셋 — AI 는 열고 닫기만 한다 (GOVERNANCE §5).**
 *
 * 셋 다 **전용 `PolicyMeta` 모드**로 등록된다. `pipeline` 은 `Intent`(exec|shell)만
 * 만들 수 있고 `local-only` 핸들러는 인자를 무시하므로 터널이 들어갈 자리가 **둘 다
 * 아니다.** 그래서 가장 싼 착지가 `registerAll` 에 이름 분기를 넣는 것이고, 그것이
 * 레퍼런스를 **비게이트·무감사 RCE** 로 만든 형태다(`tool-types.ts` 주석).
 *
 * 게이트 1(grant 격리)·2(동결 dst)는 **코어 게이트**라, 등록이 전용 모드로 오지 않으면
 * **한 번도 안 닿는다.** 그 우회를 막는 것이 게이트 3 이다.
 *
 * ## 인자에 없는 것들이 요점이다
 *
 * - **바인드 주소가 없다.** 항상 `127.0.0.1` 이다. 고를 자리를 주면 `0.0.0.0` 이
 *   운영자 기계의 터널을 사내망에 연다 — 이 기능의 최악 사고다.
 * - **로컬 포트가 없다.** 커널이 배정한다. 모델이 고르면 충돌 처리와 특권 포트 판정이
 *   새 표면이 된다.
 * - **반환에도 `localPort` 가 없다**(설계 §5-1). MCP 클라이언트는 같은 기계에서 돌고,
 *   포트를 쥐면 모델이 `127.0.0.1:<port>` 에 붙어 프로토콜 세션을 그대로 읽는다.
 *   모델이 닫는 데 필요한 것은 `tunnelId` 뿐이고 **쓰는 것은 사람**이다.
 */
export const tunnelOpenTool: ToolDef = {
  name: 'ssh_tunnel_open',
  description:
    '원격 자원으로 가는 로컬 터널을 연다. **사람·로컬 도구가 쓰는 프로토콜 세션** 전용이다 — ' +
    '대화형 psql · 브라우저 · JDBC 처럼 ssh_exec 이 덮지 못하는 경우에만 쓴다. ' +
    '값을 읽는 것이 목적이면 터널이 아니라 `ssh_exec [curl, -s, localhost:9090/metrics]` 로 ' +
    '원격에서 실행하라 — 그 경로는 allowlist · 정책 · 감사 · 봉투가 전부 작동한다. ' +
    '터널은 그 중 아무것도 작동하지 않으므로 설정에 등재된 자원만 열리고 승인이 필요하다. ' +
    '로컬 포트는 돌려주지 않는다(운영자에게만 보인다). ' +
    `열린 것과 승인을 기다리는 것을 합쳐 ${String(MAX_TUNNELS)}개까지다. 넘으면 TOO_MANY_IN_FLIGHT 로 거절한다 — 안 쓰는 터널을 ssh_tunnel_close 로 닫는다. 승인 화면이 쥔 자리는 사람이 답하거나 화면이 만료되면 빈다.`,
  inputSchema: z
    .object({
      host: z.string().min(1).describe('설정의 hosts[].id'),
      remoteHost: z.string().min(1).describe('원격이 해석할 목적지. tunnels.allowOpen 에 등재돼야 한다'),
      remotePort: z.number().int().min(1).max(65_535),
    })
    .strict(),
  policy: { mode: 'tunnel', op: 'open' },
}

export const tunnelCloseTool: ToolDef = {
  name: 'ssh_tunnel_close',
  description: '연 터널을 닫는다. 닫으면 수명주기 합계(바이트 수)가 감사에 남는다.',
  inputSchema: z.object({ tunnelId: z.string().min(1) }).strict(),
  policy: { mode: 'tunnel', op: 'close' },
}

export const tunnelListTool: ToolDef = {
  name: 'ssh_tunnel_list',
  description:
    '열려 있는 터널을 나열한다. 로컬 포트는 포함하지 않는다 — 터널을 쓰는 것은 사람이고 ' +
    '모델에게 필요한 것은 닫기 위한 tunnelId 뿐이다.',
  inputSchema: z.object({}).strict(),
  policy: { mode: 'tunnel', op: 'list' },
}

export const TUNNEL_TOOLS: readonly ToolDef[] = [tunnelOpenTool, tunnelCloseTool, tunnelListTool]
