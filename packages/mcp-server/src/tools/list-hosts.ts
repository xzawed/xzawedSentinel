import { z } from 'zod'
import type { HostConfig } from '@sentinel-ssh/core'
import type { ToolDef } from '../tool-types.js'

/** `unreadable` 은 등록 여부를 모른다는 뜻이다. `missing` 과 섞으면 고장 난 저장소에 `trust add` 를 시킨다(라운드122). */
export type TrustState = 'ok' | 'missing' | 'unreadable'

/** 모델에게 나가는 호스트 한 줄. **이 타입이 화이트리스트의 선언이다.** */
export type PublicHostView = {
  readonly id: string
  readonly hostname: string
  readonly port: number
  readonly user: string
  readonly authKind: string
  readonly trust: TrustState
}

/**
 * **`HostConfig` → 모델이 볼 수 있는 것 (B-38).**
 *
 * 실측이 이렇게 나왔다:
 *
 *     list() 원소의 키   ["id","hostname","port","user","auth","shellFamily",
 *                        "defaultTimeoutMs","maxOutputBytes"]
 *     키 경로가 결과에 있는가   true
 *
 * `inventory.list()` 는 **`HostConfig` 전체**를 돌려주고 `auth.identityFile` 이 그대로
 * 들어 있다. 계획은 "반환은 id/hostname/port/user/auth.kind/trust 만" 이라고 **산문으로만**
 * 적었다 — 산문에 있는 지시는 복사되는 코드에 안 들어간다(라운드19 R19-03 이 같은 이유로
 * 터졌다).
 *
 * **화이트리스트여야 한다.** 블랙리스트(`delete row.auth` 같은 것)면 `core` 에 필드가
 * 하나 붙는 날 조용히 새 나간다. 여기서는 여섯 개를 이름으로 꺼내므로, 새 필드는
 * **기본적으로 안 나간다.**
 */
export function publicHostView(host: HostConfig, trust: TrustState): PublicHostView {
  return {
    id: host.id,
    hostname: host.hostname,
    port: host.port,
    user: host.user,
    // `auth` 통째로가 아니라 **kind 만**. `{kind:'key', identityFile:'…'}` 의 뒤 절반이
    // 모델 컨텍스트로 나가면 그 경로가 다음 명령의 인자가 된다.
    authKind: host.auth.kind,
    trust,
  }
}

export const listHostsTool: ToolDef = {
  name: 'ssh_list_hosts',
  description:
    '설정에 등재된 호스트 목록을 돌려준다. 원격 연결을 하지 않는 로컬 메타 조회다. ' +
    'trust 가 missing 인 호스트는 호스트키가 등록되지 않아 실행이 하드 실패한다 — ' +
    '운영자가 터미널에서 서버 CLI 의 `trust add` 를 해야 하며 모델은 그것을 할 수 없다. ' +
    'unreadable 이면 신뢰 저장소가 깨진 것이다 — 등록하지 말고 운영자가 저장소를 고쳐야 한다.',
  inputSchema: z.object({}).strict(),
  policy: { mode: 'local-only' },
}
