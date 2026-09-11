import { epochOf } from '../config/load.js'
import { sameHostId, type SentinelConfig } from '../config/schema.js'
import { SentinelError } from '../errors.js'
import type { FrozenResource, RequestedResource } from './open.js'

/**
 * **터널 천장의 세대 (B-118 · 라운드55).**
 *
 * `GrantScope` 의 터널 변종이 이 값을 싣는다. `policyEpoch = epochOf(cfg.policy)` 와
 * `inventoryEpoch = epochOf(cfg.hosts)` 중 **어느 것도 `tunnels` 를 보지 않으므로**,
 * 이 셋째 축이 없으면 `allowOpen` 을 조여도 기존 grant 가 그대로 산다.
 *
 * **`cfg.tunnels` 가 없어도 던지지 않는다** — `epochOf(undefined)` 는
 * `canonicalJson(undefined) === 'null'` 의 해시다(실측). 그 상태에서는 `resolve` 가
 * 어차피 전부 거부하므로 grant 가 생길 수 없고, 여기서 던지면 **부팅이 아니라 요청
 * 시점에** 죽는다 — 그것은 fail-closed 가 아니라 사고다.
 */
export function tunnelEpochOf(cfg: SentinelConfig): string {
  return epochOf(cfg.tunnels)
}

/**
 * **요청을 설정의 항목으로 바꾼다 — 여기가 "동결" 이 만들어지는 자리다 (B-113).**
 *
 * 요청 값은 **어느 항목인지 고르는 데만** 쓰인다. 돌려주는 것은 **설정에 적힌 객체
 * 그대로**이고, `openTunnel` 은 그것만 `forwardOut` 에 넘긴다. 요청을 되돌려주면
 * "동결" 이 이름뿐이 되고 라운드52가 재현한 피벗이 그대로 산다:
 *
 *     allowOpen 이 포트 9999 만 등재했다고 가정
 *     → dstIP 를 바꾸니 172.17.0.2:9999 (다른 호스트)에 도달 → "INTERNAL-SECRET-SERVICE"
 *
 * 그래서 **셋 다** 본다. `remotePort` 만 핀하면 등재된 포트 하나가 배스천이 닿는 모든
 * 호스트로 번진다(측정된 sshd 는 `permitopen any` — OpenSSH 기본값).
 *
 * ## 미등재는 **거부**이지 에스컬레이션이 아니다
 *
 * 불변조건 4 둘째 문장이 말하는 **천장**이다 — 사람이 승인해도 열 수 없으므로 승인
 * 화면을 띄우지 않는다. 이 축은 첫째 문장과 **방향이 반대**다(allowlist 미스는 묻는다).
 *
 * **`remoteHost` 를 정규화하지 않는다.** `localhost` 와 `127.0.0.1` 은 다른 문자열이고
 * **해석하는 것은 원격**이다 — 우리가 정규화하면 검사한 값과 넘긴 값이 갈린다.
 * `hostId` 만 NFC 로 비교한다(스키마의 죽은 규칙 검사와 **같은 술어**여야 한다).
 */
export function resolveAllowedResource(
  cfg: SentinelConfig,
  hostId: string,
  requested: RequestedResource,
): FrozenResource {
  const deny = (why: string): never => {
    throw new SentinelError(
      'TUNNEL_NOT_ALLOWED',
      `${why} — tunnels.allowOpen 에 (hostId, remoteHost, remotePort) 로 등재해야 한다. 승인으로는 열리지 않는다`,
    )
  }

  // `tunnels` 절이 없으면 기능 자체가 비활성이다(`transfer` 와 같은 fail-closed 규율).
  if (cfg.tunnels === undefined) deny('터널 기능이 설정되지 않았다')

  // `sameHostId` 를 **가져다 쓴다** — 여기서 `normalize` 를 다시 부르면 세 번째 해석기가
  // 되고, C1 구조 가드가 그것을 막는다(레퍼런스 C1 이 정확히 그 사고였다).
  const found = cfg.tunnels?.allowOpen.find(
    (t) =>
      sameHostId(t.hostId, hostId) &&
      t.remoteHost === requested.remoteHost &&
      t.remotePort === requested.remotePort,
  )
  if (found === undefined) {
    deny(`등재되지 않은 자원이다: ${hostId}:${requested.remoteHost}:${String(requested.remotePort)}`)
  }

  // **설정 객체를 그대로 돌려준다.** 새로 만들어 돌려주면 "어디서 왔는가" 가 흐려진다.
  return found as FrozenResource
}
