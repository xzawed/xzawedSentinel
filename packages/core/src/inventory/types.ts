import type { HostConfig } from '../config/schema.js'
import type { Principal } from '../principal.js'

export type ResolvedHost = {
  readonly config: HostConfig
  readonly tenantId: string
  readonly inventoryEpoch: string
}

export interface HostInventory {
  readonly epoch: string
  /** 실패 시 SentinelError('HOST_NOT_FOUND') 를 던진다. null 을 반환하지 않는다 — 정책이 null 을 받지 못하게. */
  resolve(principal: Principal, name: string): ResolvedHost
  list(principal: Principal): readonly HostConfig[]
}
