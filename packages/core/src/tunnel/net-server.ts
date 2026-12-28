import { createServer } from 'node:net'
import type { TunnelServer } from './open.js'


/**
 * **`TunnelServer` 의 실물 — `node:net` 리스너 (B-120).**
 *
 * `openTunnel` 이 리스너를 주입받는 이유는 순서 계약(`append` → `listen` → `append`)을
 * 테스트가 소켓 없이 흔들 수 있어야 하기 때문이다. 그 대가로 **실물이 없으면 아무도
 * 바이트를 안 나른다** — 라운드56이 찾은 것이 정확히 그 구멍이었다. 이 파일이 그 실물이다.
 *
 * ⚠ **`close()` 는 새 연결만 막는다.** `net.Server.close()` 는 이미 붙어 있는 소켓을
 * 그대로 둔다(실측). 살아 있는 연결을 끊는 것은 **짝을 아는 쪽**, 즉 `openTunnel` 이
 * 한다 — 여기서 소켓을 추적하면 짝(채널)의 존재를 모르는 채 반만 끊게 된다.
 */
export function createNetTunnelServer(): TunnelServer {
  // 로컬이 다 보냈다고 닫아도 응답은 아직 오는 중이다. 기본값이면 Node 가 우리 쪽까지 닫아 그것을 버린다(B-169).
  const srv = createServer({ allowHalfOpen: true })
  // 리스너 자체의 오류로 프로세스가 죽지 않게 한다.
  srv.on('error', () => undefined)

  return {
    listen(port, host, cb) {
      // `net` 은 실패를 콜백이 아니라 이벤트로만 알린다. 안 옮기면 여는 쪽이 영영 기다린다(라운드117).
      srv.once('error', cb)
      srv.listen(port, host, () => {
        srv.off('error', cb)
        cb()
      })
    },
    address() {
      const a = srv.address()
      // 문자열 주소는 UDS 다 — 우리는 `127.0.0.1` 에만 묶으므로 오지 않는다.
      return a === null || typeof a === 'string' ? null : { port: a.port }
    },
    onConnection(cb) {
      srv.on('connection', (socket) => {
        // 원격의 답이 작은 조각 둘로 오면 뒤의 것이 앱의 확인을 기다릴 수 있다 — 리눅스면 40 ms 쯤이다(B-216).
        socket.setNoDelay(true)
        cb(socket)
      })
    },
    close() {
      srv.close()
    },
  }
}
