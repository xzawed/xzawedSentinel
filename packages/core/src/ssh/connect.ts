import { SentinelError } from '../errors.js'
import type { ResolvedHost } from '../inventory/types.js'
import { ALGORITHMS } from './client.js'
import { connectReason } from './connect-reason.js'
import { resolveAuth, type ConnectConfig } from './exec.js'
import { hostKeyErrorOf, makeHostVerifier } from './host-verifier.js'
import type { HostKeyStore } from './trust-store.js'

export type ReadyClientLike = {
  on(event: string, cb: (...args: never[]) => void): unknown
  connect(cfg: ConnectConfig): unknown
  destroy(): void
  end(): void
}

export type Ready<C> = {
  readonly client: C
  /** 선 뒤의 키 재협상에서 호스트키가 거절됐으면 그 오류다. 그냥 끊긴 것과 가르는 유일한 자리다(불변조건 2). */
  readonly hostKeyRefusal: () => SentinelError | undefined
}

/** 연결해 `ready` 까지만 간다. **채널을 열지 않는다** — 무엇을 여는지는 부르는 쪽의 게이트가 센다. */
export function connectReady<C extends ReadyClientLike>(
  makeClient: () => C,
  host: ResolvedHost,
  deps: { readonly store: HostKeyStore; readonly tenantId: string },
  opts: { readonly signal: AbortSignal; readonly timeoutMs: number },
): Promise<Ready<C>> {
  // 연결마다 새로 만든다. 재사용하면 앞 연결의 `outcome()` 을 뒤가 읽는다.
  const verifier = makeHostVerifier(deps.store, deps.tenantId, host.config)
  // 자원을 잡기 전에 실패시킨다.
  const auth = resolveAuth(host.config)
  const client = makeClient()

  return new Promise<Ready<C>>((resolve, reject) => {
    let settled = false
    const stop = (e: SentinelError): void => {
      if (settled) return
      settled = true
      opts.signal.removeEventListener('abort', onAbort)
      try {
        client.destroy()
      } catch {
        // 이미 죽은 소켓을 destroy 하는 것은 무해하다. 원래 오류를 가리지 않는다.
      }
      reject(e)
    }
    const fail = (err?: Error): void =>
      stop(hostKeyErrorOf(verifier.outcome(), connectReason(err), err && { why: err.message }))
    const onAbort = (): void => stop(new SentinelError('ABORTED', '연결 중 취소됐다'))

    if (opts.signal.aborted) {
      queueMicrotask(onAbort)
      return
    }
    opts.signal.addEventListener('abort', onAbort, { once: true })

    client.on('ready', () => {
      if (settled) return
      settled = true
      opts.signal.removeEventListener('abort', onAbort)
      resolve({
        client,
        hostKeyRefusal: () => {
          const last = verifier.outcome()
          return last === undefined || last.kind === 'ok' ? undefined : hostKeyErrorOf(last, '')
        },
      })
    })
    // `ready` 뒤에도 남아 있어야 한다 — 듣는 이 없는 `'error'` 는 프로세스를 죽인다. 원격이 TCP 를 안 놓아도 우리가 끊는다(B-169).
    client.on('error', (err?: Error) => {
      if (settled) client.destroy()
      else fail(err)
    })
    // 이 둘이 없으면 조용히 닫힌 소켓에서 영원히 기다린다(R31-03).
    client.on('close', () => fail())
    client.on('end', () => fail())

    try {
      client.connect({
        host: host.config.hostname,
        port: host.config.port,
        username: host.config.user,
        // hostHash 를 설정하지 않는다 — 그래야 key 가 원본 blob Buffer 다.
        hostVerifier: (key: Buffer) => verifier.verify(key),
        readyTimeout: opts.timeoutMs,
        algorithms: ALGORITHMS,
        ...auth,
      })
    } catch (e) {
      // 설정 오류는 이벤트가 아니라 여기로 온다. 놓치면 취소 리스너와 소켓이 남는다.
      if (e instanceof SentinelError) stop(e)
      else fail(e as Error)
    }
  })
}
