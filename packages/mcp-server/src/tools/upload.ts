import { z } from 'zod'
import { MAX_CONCURRENT_TRANSFERS, MAX_TRANSFER_BYTES, MAX_TRANSFER_PATH_CHARS } from '@sentinel-ssh/core'
import type { ToolDef } from '../tool-types.js'

/** 길이는 여기서도 막는다. 모양은 `core` 가 본다 — 규칙을 두 곳에 적으면 갈린다. */
const transferPath = () => z.string().min(1).max(MAX_TRANSFER_PATH_CHARS)
export const HostArg = z.string().min(1).describe('설정에 등재된 호스트 id (정확 일치)')
export const RemotePathArg = transferPath().describe('원격의 절대 경로. ssh_list_hosts 의 transfer.remoteRoots 아래여야 한다')
export const localPathArg = (what: string) =>
  transferPath().describe(`${what}. transfer.localRoot 기준 상대 경로이고 구분자는 "/" 다 (예: build/app.tar.gz)`)

/** 두 전송 툴이 같이 지키는 것. 어느 자리가 열려 있는지는 여기 적지 않는다 — `ssh_list_hosts` 가 지금 값을 말한다. */
export const TRANSFER_LIMITS =
  '쓸 수 있는 자리는 ssh_list_hosts 의 transfer 가 말한다 — null 이면 이 서버는 전송을 하지 않고 TRANSFER_DISABLED 로 거절한다. ' +
  `파일 하나에 ${String(MAX_TRANSFER_BYTES / 2 ** 20)} MiB 까지다. ` +
  `올리기와 내려받기를 합쳐 ${String(MAX_CONCURRENT_TRANSFERS)}개까지 한꺼번에 돈다(승인을 기다리는 것 포함). 넘으면 TOO_MANY_IN_FLIGHT 로 거절한다 — 하나가 끝난 뒤 다시 보낸다.`

export const uploadTool: ToolDef = {
  name: 'ssh_upload',
  description:
    '로컬 파일 하나를 원격에 올린다. **항상 사람 승인이 필요하다** — 승인은 그 파일의 크기와 sha256 에 대한 것이고 한 번뿐이다. ' +
    '원격에 같은 이름이 있으면 대체한다. 권한 비트(rwx)는 지키지만 소유자는 유지되지 않는다 — SSH 사용자의 것이 된다. ' +
    '원격의 심볼릭 링크 이름은 거부한다. 디렉터리는 만들지도 올리지도 않는다. ' +
    '소유자나 ACL 을 지켜야 하는 파일은 ssh_exec 으로 다룬다. 올린 뒤의 바이트는 확인하지 않으니, 필요하면 ssh_exec 으로 sha256sum 을 돌려 견준다. ' +
    TRANSFER_LIMITS,
  inputSchema: z.object({ host: HostArg, localPath: localPathArg('올릴 로컬 파일'), remotePath: RemotePathArg }).strict(),
  policy: { mode: 'transfer', direction: 'upload' },
}
