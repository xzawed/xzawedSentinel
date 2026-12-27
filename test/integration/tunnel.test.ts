import { connect } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMemoryAuditSink } from '../../packages/core/src/audit/chain.js'
import { parseConfig } from '../../packages/core/src/config/load.js'
import { SentinelError } from '../../packages/core/src/errors.js'
import { createFileInventory } from '../../packages/core/src/inventory/file-inventory.js'
import { localPrincipal } from '../../packages/core/src/principal.js'
import { createSsh2TunnelConnector } from '../../packages/core/src/ssh/tunnel-connect.js'
import { createMemoryTrustStore } from '../../packages/core/src/ssh/trust-store.js'
import { createNetTunnelServer } from '../../packages/core/src/tunnel/net-server.js'
import { openTunnel } from '../../packages/core/src/tunnel/open.js'
import { createTunnelRegistry } from '../../packages/core/src/tunnel/registry.js'
import { resolveAllowedResource } from '../../packages/core/src/tunnel/resolve.js'
import { dockerAvailable, startSshd, type Sshd } from '../docker/harness.js'
import type { OpenedTunnel } from '../../packages/core/src/tunnel/open.js'

/**
 * **T-터널 — 바이트가 실제 sshd 를 건넌다 (1-T Task 9).**
 *
 * 유닛은 `tunnel-open.test.ts` 가 **실 TCP 소켓**으로 잰다. 여기서만 볼 수 있는 것은
 * **SSH 채널을 실제로 건넌 바이트**다 — `forwardOut` 이 원격에서 `direct-tcpip` 으로
 * 풀리고 그쪽 TCP 스택을 타는 경로는 페이크가 흉내 낼 수 없다.
 *
 * ## 목적지는 컨테이너 안의 **sshd 자신**이다
 *
 * 별도 서비스를 띄우지 않는다. sshd 는 확실히 살아 있고 **결정론적 배너**
 * (`SSH-2.0-…`)를 먼저 보내므로, 우리가 아무것도 안 써도 **원격 → 로컬** 방향이
 * 증명된다. 라운드56이 같은 방법으로 호스트키 우회를 재현했다.
 *
 * ⚠ **`AllowTcpForwarding yes` 가 이미지에 있어야 한다.** alpine 의 OpenSSH 는 기본이
 * `no` 다(실측 — `Dockerfile.sshd` 주석에 명령과 출력이 있다). 없으면 이 파일이
 * **채널 열기 실패**로 죽고 그 실패는 우리 결함과 구별되지 않는다.
 */

const describeIf = dockerAvailable() ? describe : describe.skip

/** 컨테이너 안에서 본 sshd. **`localhost` 가 아니라 원격이 해석하는 주소**다. */
const REMOTE_HOST = '127.0.0.1'
const REMOTE_PORT = 22

describeIf('T-터널 — 실 sshd 왕복', () => {
  let box: Sshd
  beforeAll(() => {
    box = startSshd({ shell: 'ash' })
  }, 180_000)
  afterAll(() => {
    box.stop()
  })

  const cfgFor = (allowOpen: { hostId: string; remoteHost: string; remotePort: number }[]) =>
    parseConfig({
      tenantId: 'local',
      hosts: [
        {
          id: 'box',
          hostname: box.host,
          port: box.port,
          user: 'tester',
          auth: { kind: 'key', identityFile: box.identityFile },
        },
      ],
      policy: { autoAllow: [] },
      tunnels: { allowOpen },
    })

  const registeredStore = () => {
    const store = createMemoryTrustStore()
    store.put('local', {
      hostId: 'box',
      hostname: box.host,
      port: box.port,
      keyType: box.hostKeyType,
      keyBlobBase64: box.hostKeyBlob.toString('base64'),
      addedAt: new Date(0).toISOString(),
      addedBy: 'integration',
    })
    return store
  }

  /** 설정 → 연결 → 터널. 배선(`server.ts`)이 하는 일을 같은 순서로 손으로 한다. */
  const openReal = async (
    requested: { remoteHost: string; remotePort: number },
    audit = createMemoryAuditSink(() => new Date(0)),
  ): Promise<{ opened: OpenedTunnel; end: () => void; audit: typeof audit }> => {
    const cfg = cfgFor([{ hostId: 'box', remoteHost: REMOTE_HOST, remotePort: REMOTE_PORT }])
    const principal = localPrincipal('local')
    const host = createFileInventory(cfg).resolve(principal, 'box')
    const frozen = resolveAllowedResource(cfg, 'box', requested)

    const conn = await createSsh2TunnelConnector({
      store: registeredStore(),
      tenantId: 'local',
    }).connect(host, { signal: new AbortController().signal, timeoutMs: 30_000 })

    const opened = await openTunnel(
      {
        client: conn.client,
        uplink: conn.uplink,
        audit,
        makeServer: createNetTunnelServer,
        frozen,
        principalId: principal.id,
        tenantId: 'local',
        tunnelId: 'it-tunnel-1',
        grant: { kind: 'once' },
        warn: () => undefined,
        // 설정에서 온다 — 여기서 지어내면 통합 테스트가 제품과 다른 상한을 잰다.
        maxConcurrent: cfg.tunnels?.maxConcurrent ?? 0,
        expired: () => false,
      },
      requested,
    )
    // 메서드를 그대로 넘기면 `this` 가 끊긴다 — 감싸서 넘긴다.
    return { opened, end: () => conn.end(), audit }
  }

  /** 로컬 포트에 붙어 **원격이 먼저 보내는** 바이트를 읽는다. */
  const readBanner = (port: number): Promise<string> =>
    new Promise((resolve, reject) => {
      const s = connect(port, '127.0.0.1')
      const t = setTimeout(() => {
        s.destroy()
        reject(new Error('배너가 오지 않았다 — 바이트가 안 건넜다'))
      }, 20_000)
      s.on('data', (c: Buffer) => {
        clearTimeout(t)
        resolve(c.toString())
        s.destroy()
      })
      s.on('error', (e) => {
        clearTimeout(t)
        reject(e)
      })
    })

  it('등재된 자원으로 실제 바이트가 오간다 — 원격 sshd 배너를 읽는다', async () => {
    const t = await openReal({ remoteHost: REMOTE_HOST, remotePort: REMOTE_PORT })
    try {
      const banner = await readBanner(t.opened.localPort)
      // 이 문자열은 **원격 프로세스가 만든 것**이다. 우리 코드가 지어낼 수 없다.
      expect(banner, `배너가 아니다: ${JSON.stringify(banner)}`).toMatch(/^SSH-2\.0-/)
    } finally {
      t.opened.close()
      t.end()
    }
  }, 60_000)

  it('수명주기 합계가 실제로 건넌 바이트를 센다', async () => {
    const t = await openReal({ remoteHost: REMOTE_HOST, remotePort: REMOTE_PORT })
    try {
      const banner = await readBanner(t.opened.localPort)
      // 배너는 원격 → 로컬이므로 **down** 이다. 우리는 아무것도 안 썼으므로 up 은 0 이다.
      expect(t.opened.bytes().down, '내려온 바이트를 못 셌다').toBeGreaterThanOrEqual(
        banner.length,
      )
      expect(t.opened.bytes().up, '보낸 적 없는데 up 이 늘었다').toBe(0)
    } finally {
      t.opened.close()
      t.end()
    }
  }, 60_000)

  it('tunnel.close 가 그 합계를 싣는다 — 닫은 뒤에 온다', async () => {
    const audit = createMemoryAuditSink(() => new Date(0))
    const t = await openReal({ remoteHost: REMOTE_HOST, remotePort: REMOTE_PORT }, audit)
    const registry = createTunnelRegistry({
      audit,
      now: () => 1_000,
      graceMs: 1,
      warn: () => undefined,
    })
    registry.add({
      tunnelId: 'it-tunnel-1',
      hostId: 'box',
      principalId: 'local',
      tenantId: 'local',
      expiresAtMs: 999_999,
      bytes: () => t.opened.bytes(),
      refuseNew: () => t.opened.refuseNew(),
      close: () => {
        t.opened.close()
        t.end()
      },
    })
    await readBanner(t.opened.localPort)

    registry.closeNow({ tenantId: 'local', principalId: 'local' }, 'it-tunnel-1')

    const rec = audit.read('local').find((r) => r.type === 'tunnel.close')
    if (rec?.type !== 'tunnel.close') throw new Error('tunnel.close 가 없다')
    expect(rec.bytesDown, '실 바이트가 증적에 안 실렸다').toBeGreaterThan(0)
    expect(rec.incomplete, '합계를 못 거뒀다').toBeUndefined()
  }, 60_000)

  /**
   * **피벗 재현 — 천장은 원격 설정에 기대지 않는다.**
   *
   * 이 컨테이너의 `permitopen` 은 **any** 다(실측, `Dockerfile.sshd` 주석). 즉 원격은
   * 어디로든 열어 준다 — 라운드52가 재현한 그 상태 그대로다. 막는 것은 **우리 설정**이고,
   * 그래서 이 거부는 SSH 에 닿기도 전에 일어나야 한다.
   */
  it('등재되지 않은 dst 는 열리지 않는다 — 원격이 허용해도', () => {
    const cfg = cfgFor([{ hostId: 'box', remoteHost: REMOTE_HOST, remotePort: REMOTE_PORT }])
    let code: string | undefined
    try {
      // 포트는 등재된 것과 같고 **호스트만 다르다** — 라운드52의 피벗 그 자체다.
      resolveAllowedResource(cfg, 'box', { remoteHost: '10.0.0.5', remotePort: REMOTE_PORT })
    } catch (e) {
      expect(e).toBeInstanceOf(SentinelError)
      code = (e as SentinelError).code
    }
    expect(code, '미등재 dst 가 통과했다').toBe('TUNNEL_NOT_ALLOWED')
  })
})
