/**
 * **공개 표면.** `core` 와 달리 이 패키지는 실행 파일이 본체이고, export 는 테스트와
 * 부팅 배선이 쓰는 것만 낸다.
 *
 * `registerAll` 이 나가는 이유: 다른 전송(B단계 HTTP 등)이 붙을 때 **같은 등록기**를
 * 써야 한다. 툴마다 핸들러를 새로 쓰게 두면 게이트가 갈린다.
 */
export { ALL_TOOLS, PipelineOutputSchema, ErrorOutputSchema, errorToMcpResult, toMcpResult } from './register.js'
export type { McpToolResult, PolicyMeta, ToolDef } from './register.js'
export { bootConfig, installStdoutGuard, main, registerAll } from './server.js'
export type { BootHooks, BootIo, HandlerCtx, RegisterContext, ToolRegistrar } from './server.js'
export { publicHostView } from './tools/list-hosts.js'
export type { PublicHostView, TrustState } from './tools/list-hosts.js'
