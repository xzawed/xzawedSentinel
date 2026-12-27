import { createSsh2Adapter, type SshAdapter } from '../../packages/core/src/ssh/exec.js'
import { parseConfig } from '../../packages/core/src/config/load.js'
import { createFileInventory } from '../../packages/core/src/inventory/file-inventory.js'
import { localPrincipal } from '../../packages/core/src/principal.js'
import { vet } from '../../packages/core/src/policy/vet.js'
import { assemble } from '../../packages/core/src/wire/assemble.js'
import { createMemoryTrustStore } from '../../packages/core/src/ssh/trust-store.js'
import type { RawResult } from '../../packages/core/src/ssh/collect.js'
import type { ResolvedHost } from '../../packages/core/src/inventory/types.js'
import type { Intent } from '../../packages/core/src/types.js'
import type { Sshd } from '../docker/harness.js'

/**
 * 통합 테스트가 쓰는 최소 클라이언트.
 *
 * **`vet` 을 직접 import 한다.** 공개 표면(`index.ts`)은 그것을 내보내지 않는데, 그것이
 * 바로 설계다 — 공개 API 만 가진 코드는 `Vetted` 를 만들지 못한다. 통합 테스트는 어댑터
 * **하나만** 시험하려고 파이프라인을 건너뛰므로 소스 경로로 들어간다. 제품 코드가 이
 * 경로를 쓰면 정책·감사를 통째로 건너뛰게 되므로, **여기 말고 어디서도 하지 않는다.**
 *
 * **`@sentinel-ssh/core`(dist)와 `src` 를 섞지 않는다.** 섞으면 `Vetted` 의 WeakMap 과
 * `SentinelError` 의 클래스가 **서로 다른 모듈 인스턴스**가 되어 `vetRecordOf` 가
 * `NOT_VETTED` 를 던지고 `instanceof` 가 거짓이 된다(실측: 40개 테스트가 통째로 죽었다).
 * 경계가 설계대로 작동한 것이지 결함이 아니다 — 그래서 이 파일은 **전부 `src` 경로**다.
 */

export type Client = {
  readonly host: ResolvedHost
  exec(intent: Intent, opts?: { timeoutMs?: number; signal?: AbortSignal }): Promise<RawResult>
  /** 조립만 하고 실행하지 않는다 — 와이어 바이트를 보기 위해. */
  wireOf(intent: Intent): string
}

export function clientFor(
  box: Sshd,
  opts: { trust?: 'register' | 'empty' | { blob: Buffer; type: string }; hostId?: string; maxOutputBytes?: number } = {},
): Client {
  const hostId = opts.hostId ?? 'box'
  const cfg = parseConfig({
    tenantId: 'local',
    hosts: [
      {
        id: hostId,
        hostname: box.host,
        port: box.port,
        user: 'tester',
        auth: { kind: 'key', identityFile: box.identityFile },
        // 큰 코퍼스 항목이 잘리지 않게 넉넉히. 잘리면 왕복 비교가 **잘림 때문에** 깨지고
        // 인용기 결함과 구별되지 않는다.
        maxOutputBytes: opts.maxOutputBytes ?? 1_048_576,
      },
    ],
    policy: { autoAllow: [] },
  })
  const inventory = createFileInventory(cfg)
  const principal = localPrincipal('local')
  const host = inventory.resolve(principal, hostId)
  const store = createMemoryTrustStore()

  const mode = opts.trust ?? 'register'
  if (mode === 'register') {
    store.put('local', {
      hostId,
      hostname: box.host,
      port: box.port,
      keyType: box.hostKeyType,
      keyBlobBase64: box.hostKeyBlob.toString('base64'),
      addedAt: new Date(0).toISOString(),
      addedBy: 'integration',
    })
  } else if (mode !== 'empty') {
    store.put('local', {
      hostId,
      hostname: box.host,
      port: box.port,
      keyType: mode.type,
      keyBlobBase64: mode.blob.toString('base64'),
      addedAt: new Date(0).toISOString(),
      addedBy: 'integration',
    })
  }

  const adapter: SshAdapter = createSsh2Adapter({ store, tenantId: 'local' })

  return {
    host,
    wireOf: (intent) => assemble(intent, 'posix-sh').wire.text,
    exec: async (intent, o = {}) => {
      const op = assemble(intent, 'posix-sh')
      // `vet` 이 돌려주는 값을 쓴다 — 브랜드는 WeakMap 이 경계이고 타입은 마찰이지만,
      // 그 마찰이 "검증 안 된 Operation 을 넘겼다" 를 컴파일에서 잡는다.
      const vetted = vet(op, host, { principal, decision: 'allow', policyEpoch: 'integration' })
      return adapter.exec(host, vetted, o.signal ?? new AbortController().signal, {
        timeoutMs: o.timeoutMs ?? 30_000,
      })
    },
  }
}

/**
 * `printf '%s\0' …` 의 출력을 인자 배열로 되돌린다.
 *
 * **꼬리 빈 조각을 정확히 하나 벗긴다.** `printf '%s\0'` 은 구분자가 아니라 **종결자**를
 * 찍으므로 마지막에 항상 빈 조각이 하나 생긴다(실측: dash·bash·ash 전부 `"a\0b\0c\0"`).
 * `filter(Boolean)` 로 치우면 **빈 인자를 통째로 떨구는 인용기가 통과한다**(실측 `true`).
 * 바이트로 비교해야 UTF-16 동일성이 아니라 바이트 동일성을 본다.
 */
export function splitNul(buf: Buffer): Buffer[] {
  const out: Buffer[] = []
  let start = 0
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] === 0) {
      out.push(buf.subarray(start, i))
      start = i + 1
    }
  }
  if (start !== buf.length) {
    throw new Error(`NUL 로 끝나지 않았다 — 꼬리 ${String(buf.length - start)}바이트`)
  }
  return out
}
