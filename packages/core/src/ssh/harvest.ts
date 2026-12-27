import { SentinelError } from '../errors.js'
import { ALGORITHMS } from './client.js'
import { connectReason } from './connect-reason.js'
import { hostKeyErrorOf } from './host-verifier.js'
import type { ClientLike } from './exec.js'
import { parseKeyType, sha256Fingerprint } from './key-blob.js'

/** 호스트가 제시한 키. `TrustEntry` 를 만들기에 충분한 만큼만 담는다. */
export type HarvestedKey = {
  readonly keyType: string
  readonly fingerprint: string
  readonly keyBlobBase64: string
}

export interface HostKeyHarvester {
  /** **항상 false 다.** 아래 주석을 읽을 것. */
  verify(key: Buffer): boolean
  harvested(): HarvestedKey | undefined
  /** 키를 받았지만 해석하지 못했다. */
  malformed(): boolean
}

/**
 * **`trust add` 를 위한 수확기 — 보되 신뢰하지 않는다 (B-89).**
 *
 * `makeHostVerifier` 는 "이 키가 등록된 것과 같은가" 를 묻는다. 등록 자체를 하려면
 * 등록된 것이 없는 상태에서 **제시된 키를 봐야** 하는데, 그 자리가 여기다.
 *
 * **`verify` 는 어떤 키에도 `false` 를 돌려준다.** 이것이 이 파일의 계약이고 타협 지점이
 * 아니다 — 수확기가 붙은 연결은 **반드시 실패**하므로, 이 경로로는 명령이 절대 실행되지
 * 않는다. 신뢰 판정은 사람이 지문을 보고 `y` 를 누를 때 일어난다.
 *
 * `true` 를 돌려주는 순간 `trust add` 는 **자동 TOFU** 가 된다 — 불변조건 2 가
 * 금지하는 바로 그것이다. `harvest.test.ts` 가 그 mutant 를 죽인다.
 *
 * **던지지 않는다.** `makeHostVerifier` 와 같은 이유다 — `hostVerifier` 안에서 throw 하면
 * ssh2 가 원인 불명 프로토콜 에러로 바꿔 버려 수확 결과를 읽을 자리가 사라진다.
 *
 * `hostHash` 를 설정하지 않는 것이 전제다 — 그래야 `key` 가 원본 blob Buffer 다.
 */
export function makeHostKeyHarvester(): HostKeyHarvester {
  let first: HarvestedKey | undefined
  let malformed = false

  return Object.freeze({
    verify(key: Buffer): boolean {
      // **첫 키만 남긴다.** 사람에게 보여준 지문과 저장하는 blob 이 갈리면
      // 확인의 의미가 사라진다 — 재협상이 와도 판정 대상은 하나다.
      if (first === undefined) {
        const keyType = parseKeyType(key)
        // 정의역 밖이면 수확하지 않는다. 식별할 수 없는 항목을 저장소에 남기지 않는다.
        if (keyType !== '') {
          first = Object.freeze({
            keyType,
            fingerprint: sha256Fingerprint(key),
            keyBlobBase64: key.toString('base64'),
          })
        } else {
          malformed = true
        }
      }
      // ⚠ 항상 false. 위 주석을 읽을 것.
      return false
    },
    harvested: () => first,
    malformed: () => malformed,
  })
}

/**
 * **호스트가 제시한 키를 받아 온다 — 연결은 반드시 실패한다 (B-89).**
 *
 * 호스트 키는 **인증보다 먼저** 오는 KEX 단계에서 제시된다. 그래서 `trust add` 는
 * 개인키도 에이전트도 필요 없다 — 자격 증명 없이 연결해도 키는 본다. 그것이 이 함수가
 * `auth` 를 받지 않는 이유이고, **운영자의 개인키를 등록 경로에 들이지 않는 이유**다.
 *
 * 수확기가 `false` 를 돌려주므로 ssh2 는 항상 `error`(또는 `close`/`end`)로 끝난다.
 * **그 실패는 기대 경로다** — 우리가 원한 것은 연결이 아니라 키다. 그러므로 결말을
 * 오류가 아니라 **키를 봤는가**로 가른다.
 *
 * 키를 못 봤으면 던진다. 조용히 빈 값을 주면 호출부가 그것을 저장할 수 있다.
 */
export function harvestHostKey(
  client: ClientLike,
  cfg: { readonly host: string; readonly port: number; readonly username: string },
  opts: { readonly signal: AbortSignal; readonly timeoutMs: number },
): Promise<HarvestedKey> {
  return new Promise<HarvestedKey>((resolve, reject) => {
    const harvester = makeHostKeyHarvester()
    let settled = false

    /**
     * 어느 경로로 끝나든 소켓·타이머를 놓지 않는다(P2-08 과 같은 자리). 그리고
     * **여기가 유일한 결말 지점**이다 — 키를 봤으면 성공, 아니면 실패.
     */
    const settle = (err?: Error): void => {
      if (settled) return
      settled = true
      opts.signal.removeEventListener('abort', onAbort)
      try {
        client.destroy()
      } catch {
        // 이미 죽은 소켓을 destroy 하는 것은 무해하다.
      }
      const key = harvester.harvested()
      if (key === undefined) {
        reject(
          hostKeyErrorOf(
            harvester.malformed() ? { kind: 'malformed' } : undefined,
            `호스트 키를 받지 못했다 — ${connectReason(err)}`,
            err && { why: err.message },
          ),
        )
        return
      }
      resolve(key)
    }

    const onAbort = (): void => {
      if (settled) return
      settled = true
      opts.signal.removeEventListener('abort', onAbort)
      try {
        client.destroy()
      } catch {
        // 위와 같다.
      }
      reject(new SentinelError('ABORTED', '호스트 키를 받는 중 취소됐다'))
    }

    if (opts.signal.aborted) {
      queueMicrotask(onAbort)
      return
    }
    opts.signal.addEventListener('abort', onAbort, { once: true })

    client
      // `ready` 는 오지 않는다 — 수확기가 false 를 주기 때문이다. 그래도 배선해 둔다:
      // 만약 온다면 그것은 **수확기가 신뢰를 준 것**이므로 즉시 끊어야 한다.
      .on('ready', (() => settle()))
      .on('error', ((err: Error) => settle(err)))
      .on('close', (() => settle()))
      .on('end', (() => settle()))
      .connect({
        host: cfg.host,
        port: cfg.port,
        username: cfg.username,
        hostVerifier: (key: Buffer) => harvester.verify(key),
        readyTimeout: opts.timeoutMs,
        algorithms: ALGORITHMS,
      })
  })
}
