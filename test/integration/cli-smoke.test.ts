import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * **불변조건 10을 프로세스 수준에서 잰다** ([B-88] · [B-19] 잔여).
 *
 * 유닛은 `main` 에 페이크 io 를 주입해 잰다 — 그것으로는 전송 배선과
 * **실제 파일 서술자 1번**을 못 본다. `installStdoutGuard` 는 `console` 의
 * 메서드만 stderr 로 돌리므로 `process.stdout.write`·`fs.writeSync(1,…)` 는 그대로
 * 샌다. 한 줄이면 stdio MCP 가 죽는다. **그것은 프로세스를 띄워야만 잴 수 있다.**
 *
 * ⚠ 이 파일은 `dist` 를 **import 하지 않는다** — 자식 프로세스로 띄울 뿐이다.
 * 그래서 [B-90] 의 모듈 인스턴스 분열 함정에 걸리지 않는다. `import` 를 추가하지 마라.
 *
 * ⚠ Docker 가 필요 없다. 다른 통합 파일과 달리 이 스위트는 어디서나 돈다.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const CLI = path.join(ROOT, 'packages/mcp-server/dist/cli.js')

/** 유효한 최소 설정. `auth.kind: 'agent'` 라 키 파일을 읽지 않는다. */
const CONFIG = {
  tenantId: 'local',
  hosts: [{ id: 'web1', hostname: '10.0.0.11', user: 'deploy', auth: { kind: 'agent' } }],
  policy: { autoAllow: [{ argv0: 'df', args: [{ arg: '-h' }] }] },
}

let stage: string

beforeAll(() => {
  // `dist` 가 없으면 **조용히 스킵하지 않는다** — 그러면 불변조건 10이 검사 없이 초록이다.
  expect(
    existsSync(CLI),
    `${CLI} 가 없다. \`npm run typecheck\` (tsc -b) 로 먼저 빌드하라 — 스킵하지 않는다`,
  ).toBe(true)
  stage = path.join(tmpdir(), `sentinel-cli-smoke-${String(process.pid)}`)
  rmSync(stage, { recursive: true, force: true })
  mkdirSync(path.join(stage, 'state'), { recursive: true })
  writeFileSync(path.join(stage, 'config.json'), JSON.stringify(CONFIG))
  writeFileSync(path.join(stage, 'broken.json'), '{ 이건 JSON 이 아니다')
})

afterAll(() => {
  rmSync(stage, { recursive: true, force: true })
})

type Run = { code: number | null; stdout: Buffer; stderr: Buffer }

/**
 * `cli.js` 를 띄우고 `lines` 를 한 줄씩 stdin 에 흘린 뒤 결과를 거둔다. **정해 둔 시간을 기다리지 않는다** — 바쁜 PC 에서 제품과
 * 무관하게 빨갰다(B-179). `replies` 가 있으면 그만큼의 줄이 오면 `quietMs` 뒤에 stdin 을 닫고, 없으면 스스로 끝나기를 기다린다. 상한은 매달린
 * 것을 끊는 자리이고, 거기 닿으면 던진다.
 *
 * `HOME`·`USERPROFILE` 을 스테이지로 돌린다 — 그래야 상태 디렉터리가 사용자 홈이 아니라
 * 임시 디렉터리에 생긴다.
 */
const run = (args: string[], cfg: string, lines: unknown[], replies = 0, quietMs = 0): Promise<Run> =>
  new Promise<Run>((resolve, reject) => {
    const p = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, SENTINEL_SSH_CONFIG: cfg, HOME: stage, USERPROFILE: stage },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const out: Buffer[] = []
    const err: Buffer[] = []
    const texts = (): Omit<Run, 'code'> => ({ stdout: Buffer.concat(out), stderr: Buffer.concat(err) })
    const limit = setTimeout(() => {
      p.kill('SIGKILL')
      const { stdout, stderr } = texts()
      reject(new Error(`30초 안에 끝나지 않았다. stdout=${stdout.toString('utf8')} stderr=${stderr.toString('utf8')}`))
    }, 30_000)
    p.stdout.on('data', (d: Buffer) => {
      out.push(d)
      if (replies > 0 && Buffer.concat(out).toString('utf8').split('\n').length > replies) setTimeout(() => p.stdin.end(), quietMs)
    })
    p.stderr.on('data', (d: Buffer) => void err.push(d))
    // `exit` 가 아니라 `close` 다 — 그때는 두 스트림의 나머지가 다 왔다.
    p.on('close', (code) => {
      clearTimeout(limit)
      resolve({ code, ...texts() })
    })
    // 먼저 끝나는 명령은 stdin 을 읽지 않고 닫는다.
    p.stdin.on('error', () => undefined)
    for (const l of lines) p.stdin.write(`${JSON.stringify(l)}\n`)
  })

/** stdout 을 줄로 갈라 **전부** JSON-RPC 프레임인지 본다. */
const frames = (b: Buffer): { lines: string[]; bad: string[] } => {
  const lines = b.toString('utf8').split('\n').filter((l) => l.trim() !== '')
  const bad = lines.filter((l) => {
    try {
      return (JSON.parse(l) as { jsonrpc?: unknown }).jsonrpc !== '2.0'
    } catch {
      return true
    }
  })
  return { lines, bad }
}

const INIT = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'smoke', version: '0' },
  },
}
const LIST = { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }

describe('CLI 프로세스 스모크 — 불변조건 10 (B-88)', () => {
  it('정상 기동의 stdout 에 JSON-RPC 프레임 외의 바이트가 없다', async () => {
    const r = await run([], path.join(stage, 'config.json'), [INIT, LIST], 2, 1500)
    // 답이 온 뒤에 늦게 새는 것도 본다. 늘 이만큼 기다리는 것이라 바쁜 PC 에서도 헛되이 빨개지지 않는다.
    const { lines, bad } = frames(r.stdout)

    /**
     * **공허성 방지가 먼저다.** 서버가 아예 못 뜨면 stdout 이 0바이트이고 "위반 0건" 은
     * 자동으로 참이 된다 — 그 초록이 이 저장소를 태운 형태다. 그러므로 **프레임이
     * 실제로 왔다**는 것을 먼저 못 박는다.
     */
    expect(lines.length, `stdout 에 프레임이 없다 — 서버가 안 떴다. stderr=${r.stderr.toString('utf8').slice(0, 400)}`)
      .toBeGreaterThanOrEqual(2)
    expect(bad, 'stdout 에 JSON-RPC 아닌 줄이 있다 — stdio MCP 가 죽는다').toEqual([])
  })

  it('두 요청에 대한 응답이 실제로 돌아온다 (프레임이 우리 것인지 확인)', async () => {
    const r = await run([], path.join(stage, 'config.json'), [INIT, LIST], 2)
    const ids = frames(r.stdout).lines.map((l) => (JSON.parse(l) as { id?: unknown }).id)
    expect(ids).toContain(1)
    expect(ids).toContain(2)
  })

  /** 의존성이 `import { log } from 'node:console'` 로 들여온 것은 `console` 을 고쳐도 옛 함수를 쥔다. vitest 안에서는 `console` 이 가짜라 못 잰다(B-180). */
  it('이름으로 들여온 console 의 함수도 가드 뒤에는 stderr 로 가고, 풀면 돌아온다', () => {
    const script = `import { log } from 'node:console'
      import { installStdoutGuard } from ${JSON.stringify(pathToFileURL(path.join(path.dirname(CLI), 'server.js')).href)}
      log('앞')
      const restore = installStdoutGuard()
      log('이름')
      console.log('전역')
      restore()
      log('뒤')`
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' })
    expect([r.status, r.stdout, r.stderr]).toEqual([0, '앞\n뒤\n', '이름\n전역\n'])
  })

  /**
   * **실물 프로세스가 내놓는 툴 표면**이다 — 유닛의 `ALL_TOOLS` 단언과 달리 여기서는
   * SDK 등록까지 지나온 값을 잰다. 둘 다 있는 이유는 **등록기가 툴을 떨굴 수 있기**
   * 때문이다(유닛은 배열만 보고 그것을 못 본다).
   *
   * 이 설정에는 `transfer` 절이 없다 — 전송 둘은 그래도 등록되고, 부르면 `TRANSFER_DISABLED` 다.
   */
  it('등록된 툴이 여덟이다 — 부팅이 끝까지 갔다는 증거', async () => {
    const r = await run([], path.join(stage, 'config.json'), [INIT, LIST], 2)
    let names: string[] = []
    for (const l of frames(r.stdout).lines) {
      const j = JSON.parse(l) as { result?: { tools?: { name: string }[] } }
      if (j.result?.tools !== undefined) names = j.result.tools.map((t) => t.name)
    }
    expect(names.sort()).toEqual([
      'ssh_download',
      'ssh_exec',
      'ssh_exec_shell',
      'ssh_list_hosts',
      'ssh_tunnel_close',
      'ssh_tunnel_list',
      'ssh_tunnel_open',
      'ssh_upload',
    ])
  })

  /**
   * **탐침을 보내고 옛 판을 고르는 클라이언트다 (B-163 · B-164).** 이 파일의 다른 시험은 전부 `initialize` 로 시작해서,
   * 두 판을 함께 열던 진입점이 새 판에서 승인을 전부 거부하는 동안에도 초록이었다. 승인은 SSH 보다
   * 먼저 묻기 때문에 원격이 없어도 잴 수 있다. 새 판을 고른 클라이언트는 `process-survival.test.ts` 가 잰다.
   */
  it('server/discover 뒤에 initialize 하는 클라이언트에게도 승인을 묻는다', async () => {
    const p = spawn(process.execPath, [CLI], {
      env: { ...process.env, SENTINEL_SSH_CONFIG: path.join(stage, 'config.json'), HOME: stage, USERPROFILE: stage },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    type Msg = { id?: unknown; method?: string; result?: Record<string, unknown> }
    const seen: Msg[] = []
    let buf = ''
    p.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8')
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        seen.push(JSON.parse(buf.slice(0, i)) as Msg)
        buf = buf.slice(i + 1)
      }
    })
    const send = (m: unknown): void => void p.stdin.write(`${JSON.stringify(m)}\n`)
    const until = async (what: string, pick: (m: Msg) => boolean): Promise<Msg> => {
      for (let n = 0; n < 500; n++) {
        const m = seen.find(pick)
        if (m !== undefined) return m
        await new Promise((r) => setTimeout(r, 20))
      }
      throw new Error(`${what} 이 오지 않았다: ${JSON.stringify(seen)}`)
    }
    try {
      const _meta = {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientInfo': { name: 'smoke', version: '0' },
        'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } },
      }
      send({ jsonrpc: '2.0', id: 'probe', method: 'server/discover', params: { _meta } })
      expect((await until('discover 응답', (m) => m.id === 'probe')).result?.['supportedVersions']).toEqual(['2026-07-28'])
      send({ ...INIT, id: 'init', params: { ...INIT.params, capabilities: { elicitation: { form: {} } } } })
      await until('initialize 응답', (m) => m.id === 'init')
      send({ jsonrpc: '2.0', method: 'notifications/initialized' })
      send({
        jsonrpc: '2.0',
        id: 'exec',
        method: 'tools/call',
        params: { name: 'ssh_exec', arguments: { host: 'web1', argv: ['id'] } },
      })
      const q = await until('승인 질문', (m) => m.method === 'elicitation/create')
      send({ jsonrpc: '2.0', id: q.id, result: { action: 'decline' } })
      const r = await until('exec 응답', (m) => m.id === 'exec')
      expect((r.result?.['_meta'] as Record<string, unknown>)['sentinel-ssh/code']).toBe('APPROVAL_DENIED')
    } finally {
      p.kill()
    }
  })

  it('알 수 없는 서브커맨드는 exit(2) 이고 stdout 은 0바이트다', async () => {
    const r = await run(['frobnicate'], path.join(stage, 'config.json'), [])
    expect(r.code).toBe(2)
    expect(r.stdout.length, 'stdout 으로 샜다').toBe(0)
    // 조용히 무시하면 운영자가 등록했다고 믿는다 — 반드시 stderr 로 말해야 한다.
    expect(r.stderr.toString('utf8')).toMatch(/알 수 없는 서브커맨드/)
  })

  it('trust add 는 hostId 가 없으면 exit(2) 이고 사용법을 낸다 (B-89)', async () => {
    const r = await run(['trust', 'add'], path.join(stage, 'config.json'), [])
    expect(r.code).toBe(2)
    expect(r.stdout.length, 'stdout 으로 샜다').toBe(0)
    expect(r.stderr.toString('utf8')).toMatch(/trust add <hostId>/)
  })

  /**
   * **TTY 게이트를 실물 프로세스로 잰다 (B-89 · 불변조건 2).**
   *
   * 유닛은 `isTty()` 를 페이크로 흔들 수 있을 뿐이다. 여기서는 stdin 이 **진짜
   * 파이프**이므로 `process.stdin.isTTY` 가 실제로 undefined 이고, 그래서 이 테스트가
   * `echo y | sentinel-ssh trust add web1` 이 통하지 않는다는 것을 **실측으로** 못 박는다.
   *
   * 확인이 스크립트로 대체되면 그것은 자동 TOFU 와 관측상 같다 — 불변조건 2 가 금지한다.
   */
  it('파이프로 y 를 먹여도 trust add 가 거부한다 — 실물 TTY 게이트 (B-89)', async () => {
    const r = await run(['trust', 'add', 'web1'], path.join(stage, 'config.json'), ['y'])
    expect(r.code).toBe(2)
    expect(r.stdout.length, 'stdout 으로 샜다').toBe(0)
    expect(r.stderr.toString('utf8')).toMatch(/TTY/)
  })

  it('설정이 깨져 있으면 exit(1) 이고 stdout 은 0바이트다 (불변조건 9)', async () => {
    const r = await run([], path.join(stage, 'broken.json'), [INIT])
    expect(r.code).toBe(1)
    expect(r.stdout.length, 'stdout 으로 샜다').toBe(0)
    expect(r.stderr.toString('utf8')).toMatch(/부팅 실패/)
  })

  /**
   * **B-152 — `trust` 경로도 상태 파일을 점검한다.** `trust` 는 `main` 을 거치지 않아 따로
   * 배선했고, 그 배선은 프로세스를 띄워야 보인다(`cli.ts` 는 import 할 수 없다 — B-88).
   * 설정을 스테이지(= HOME) **밖**에 둔다. 무는 축은 플랫폼마다 다르다 — POSIX 는 모드(0644),
   * Windows 는 프로필 밖 경로. 기대 문안은 판정 함수를 부르지 않고 **운영자가 보는 글자**로 적는다.
   * 경고는 종료가 아니다 — 종료 코드는 `trust list` 의 것(0) 그대로다.
   */
  it('trust 경로가 상태 파일 경고를 stderr 로 내고 종료하지 않는다 (B-152)', async () => {
    const outside = mkdtempSync(path.join(tmpdir(), 'sentinel-cli-b152-'))
    try {
      mkdirSync(path.join(outside, 'state'), { recursive: true })
      const cfg = path.join(outside, 'config.json')
      writeFileSync(cfg, JSON.stringify(CONFIG))
      const trust = path.join(outside, 'state', 'local.json')
      writeFileSync(trust, '[]')
      if (process.platform !== 'win32') chmodSync(trust, 0o644)

      const r = await run(['trust', 'list'], cfg, [])
      const err = r.stderr.toString('utf8')
      expect(r.code, err).toBe(0)
      expect(r.stdout.length, 'stdout 으로 샜다').toBe(0)
      expect(err).toContain('등록된 호스트 키가 없다')
      const want =
        process.platform === 'win32'
          ? `[경고] 상태 파일이 사용자 프로필 밖에 있다: ${realpathSync(trust)}`
          : `[경고] 상태 파일 권한이 느슨하다: ${realpathSync(trust)} (mode 644)`
      expect(err).toContain(want)
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  /** passwd 에 없는 uid 로 도는 컨테이너의 모양이다. 진짜 uid 를 바꾸려면 root 여야 해서 던지는 함수를 먼저 심는다. */
  it('계정 이름을 못 얻어도 trust 명령이 돈다 (B-198)', () => {
    const noName = `import os from 'node:os'; import { syncBuiltinESMExports } from 'node:module'
      os.userInfo = () => { throw new Error('no passwd entry') }; syncBuiltinESMExports()`
    const r = spawnSync(
      process.execPath,
      ['--import', `data:text/javascript,${encodeURIComponent(noName)}`, CLI, 'trust', 'list'],
      { env: { ...process.env, SENTINEL_SSH_CONFIG: path.join(stage, 'config.json'), HOME: stage, USERPROFILE: stage }, encoding: 'utf8' },
    )
    expect(r.stderr).toContain('등록된 호스트 키가 없다')
    expect(r.status).toBe(0)
  })
})
