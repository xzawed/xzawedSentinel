import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createMemoryAuditSink, type AuditRecord } from '../../packages/core/src/audit/chain.js'
import { parseConfig } from '../../packages/core/src/config/load.js'
import { SentinelError } from '../../packages/core/src/errors.js'
import { createSlots } from '../../packages/core/src/in-flight.js'
import { createFileInventory } from '../../packages/core/src/inventory/file-inventory.js'
import { localPrincipal } from '../../packages/core/src/principal.js'
import { createSsh2TransferAdapter, type StageHooks } from '../../packages/core/src/ssh/sftp.js'
import { createMemoryTrustStore } from '../../packages/core/src/ssh/trust-store.js'
import { createTaintSession } from '../../packages/core/src/taint/session.js'
import { tempNameOf } from '../../packages/core/src/transfer/limits.js'
import { realLocalFs } from '../../packages/core/src/transfer/local.js'
import { runTransfer, type TransferResult } from '../../packages/core/src/transfer/run.js'
import { dockerAvailable, inContainer, sshdLogs, startSshd, type Sshd } from '../docker/harness.js'

/**
 * **전송 — 진짜 `sftp-server` 를 건넌다 (1-C · [B-154]).**
 *
 * 유닛의 ssh2 서버는 링크 · FIFO · umask · 모드가 없고 `posix-rename` 도 광고하지 못한다. 여기서만 볼 수 있는 것은
 * **원격 파일시스템이 실제로 어떻게 되는가**다.
 *
 * 이름에 「선언된 한계」 가 든 시험은 막는 것이 아니라 **뚫린다는 것**을 단언한다(GOVERNANCE §2-2). 빨개지면 창이
 * 닫힌 것이다 — 시험을 맞추지 말고 문서를 같이 고친다.
 */

const describeIf = dockerAvailable() ? describe : describe.skip

const APPROVED = 'approved bytes'
const SECRET = 'outside bytes'
const ID = 'ab'.repeat(16)
const ROOT = '/srv/root'
const VICTIM = '/home/tester/outside/victim'
const sha256 = (b: string | Buffer): string => createHash('sha256').update(b).digest('hex')

const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'sentinel-it-xfer-')))
const local = path.join(base, 'work')
const cfgDir = path.join(base, 'cfg')
mkdirSync(local)
mkdirSync(cfgDir)
writeFileSync(path.join(local, 'a.txt'), APPROVED)
afterAll(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))

const until = async (what: string, f: () => boolean, ms = 15_000): Promise<void> => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) if (f()) return
  throw new Error(`기다렸지만 오지 않았다: ${what}`)
}

const trusted = (box: Sshd) => ({
  hostId: 'box', hostname: box.host, port: box.port, keyType: box.hostKeyType,
  keyBlobBase64: box.hostKeyBlob.toString('base64'), addedAt: new Date(0).toISOString(), addedBy: 'integration',
})
const hostOf = (box: Sshd, over: object = {}) => ({
  id: 'box', hostname: box.host, port: box.port, user: 'tester', auth: { kind: 'key', identityFile: box.identityFile }, ...over,
})

describeIf('T-전송 — 실 sshd', () => {
  let box: Sshd
  /** 시험마다 새 폴더다. 앞 시험이 남긴 것이 다음 시험의 답이 되지 않는다. */
  let dir = ''
  let nth = 0
  let got = 0

  /** SSH 사용자로 돈다 — 바꿔치기하는 자가 우리보다 센 권한을 가질 필요가 없다는 것까지 같이 본다. */
  const sh = (script: string): string => inContainer(box.id, 'su', '-s', '/bin/sh', 'tester', '-c', `set -e; ${script}`).trim()
  const sumOf = (p: string): string => sh(`sha256sum '${p}'`).slice(0, 64)
  const modeOf = (p: string): string => sh(`stat -c %a '${p}'`)
  const fresh = (): string => {
    dir = `${ROOT}/t${String((nth += 1))}`
    sh(`mkdir -p '${dir}'; printf '%s' '${SECRET}' > ${VICTIM}`)
    return dir
  }
  const leftovers = (at = dir): string => sh(`find '${at}' -name '.sentinel-*'`)
  /** 이 사용자의 세션을 맡은 sshd 자식 — 하나라도 남으면 원격에 멈춘 프로세스가 쌓인다. */
  const sessions = (): number => inContainer(box.id, 'ps', '-o', 'args').split('\n').filter((l) => /^sshd-session: tester\b/.test(l)).length

  beforeAll(() => {
    box = startSshd({ shell: 'ash' })
    inContainer(box.id, 'sh', '-c', `mkdir -p ${ROOT} /home/tester/outside && chown tester:tester ${ROOT} /home/tester/outside`)
  }, 180_000)
  afterAll(() => {
    box.stop()
  })
  afterEach(async () => {
    await until('앞 시험의 세션이 끝난다', () => sessions() === 0)
  })

  type Ran = { readonly result?: TransferResult; readonly error?: SentinelError; readonly records: readonly AuditRecord[]; readonly file: string }
  const run = async (
    direction: 'upload' | 'download',
    remotePath: string,
    over: { hooks?: StageHooks; host?: object } = {},
  ): Promise<Ran> => {
    const config = parseConfig({
      tenantId: 'local',
      hosts: [hostOf(box, over.host)],
      policy: { autoAllow: [] },
      transfer: { localRoot: local, remoteRoots: [ROOT] },
    })
    const store = createMemoryTrustStore()
    store.put('local', trusted(box))
    const audit = createMemoryAuditSink(() => new Date(0))
    const localPath = direction === 'upload' ? 'a.txt' : `got-${String((got += 1))}`
    const outcome = await runTransfer(
      {
        config,
        inventory: createFileInventory(config),
        audit,
        taint: createTaintSession(),
        approver: { request: () => Promise.resolve({ kind: 'accept' }) },
        grants: undefined,
        transferAdapter: createSsh2TransferAdapter({ store, tenantId: 'local' }),
        slots: createSlots(1, 'x'),
        local: realLocalFs,
        configPath: path.join(cfgDir, 'config.json'),
        stateDir: path.join(cfgDir, 'state'),
        warn: () => undefined,
        newTransferId: () => ID,
        ...(over.hooks === undefined ? {} : { stageHooks: over.hooks }),
      },
      localPrincipal('local'),
      direction,
      { host: 'box', localPath, remotePath },
      new AbortController().signal,
    ).then(
      (result) => ({ result }),
      (error: unknown) => {
        if (error instanceof SentinelError) return { error }
        throw error
      },
    )
    return { ...outcome, records: audit.read('local'), file: path.join(local, localPath) }
  }
  const swap = (script: string) => (): Promise<void> => Promise.resolve(void sh(script))

  describe('올린다', () => {
    it('posix-rename 까지 가고 원격의 바이트가 승인된 것과 같다', async () => {
      const at = fresh()
      const r = await run('upload', `${at}/a.txt`)
      expect(r.error).toBeUndefined()
      expect(r.result).toMatchObject({ outcome: 'renamed', bytes: APPROVED.length, sha256: sha256(APPROVED) })
      expect(sumOf(`${at}/a.txt`)).toBe(sha256(APPROVED))
      expect(r.records.map((x) => x.type)).toEqual(['transfer.begin', 'transfer.end'])
      expect(leftovers()).toBe('')
    })

    it.each([['600', '600'], ['755', '755'], ['4755', '755']])('덮어쓴 파일의 모드 %s 는 %s 가 된다', async (had, has) => {
      const at = fresh()
      sh(`printf old > ${at}/a.txt; chmod ${had} ${at}/a.txt`)
      expect(modeOf(`${at}/a.txt`)).toBe(had)
      expect((await run('upload', `${at}/a.txt`)).error).toBeUndefined()
      expect([modeOf(`${at}/a.txt`), sumOf(`${at}/a.txt`), leftovers()]).toEqual([has, sha256(APPROVED), ''])
    })

    it('새 파일의 모드는 그 자리에서 만든 파일과 같다', async () => {
      const at = fresh()
      sh(`touch ${at}/made`)
      expect((await run('upload', `${at}/a.txt`)).error).toBeUndefined()
      expect(modeOf(`${at}/a.txt`)).toBe('644')
      expect([modeOf(`${at}/a.txt`), leftovers()]).toEqual([modeOf(`${at}/made`), ''])
    })

    it('폴더에 기본 ACL 이 있어도 새 파일의 모드는 그 자리에서 만든 파일과 같다', async () => {
      const at = fresh()
      sh(`setfacl -d -m u::rw-,g::r--,o::--- ${at}; touch ${at}/made`)
      expect((await run('upload', `${at}/a.txt`)).error).toBeUndefined()
      expect(modeOf(`${at}/a.txt`)).toBe('640')
      expect([modeOf(`${at}/a.txt`), leftovers()]).toEqual([modeOf(`${at}/made`), ''])
    })

    it('링크인 이름에는 올리지 않는다 — 가리키는 파일도 링크도 그대로다', async () => {
      const at = fresh()
      sh(`printf old > ${at}/real; ln -s real ${at}/ln`)
      const r = await run('upload', `${at}/ln`)
      expect(r.error?.code).toBe('TRANSFER_SOURCE_INVALID')
      expect([sumOf(`${at}/real`), sh(`readlink ${at}/ln`), leftovers()]).toEqual([sha256('old'), 'real', ''])
    })

    it('폴더인 이름에는 올리지 않고 임시 파일도 남기지 않는다', async () => {
      const at = fresh()
      sh(`mkdir ${at}/d`)
      expect((await run('upload', `${at}/d`)).error?.code).toBe('TRANSFER_SOURCE_INVALID')
      expect(leftovers()).toBe('')
    })

    it('없는 부모는 한 겹이든 두 겹이든 같은 문장이고 만들지 않는다', async () => {
      const at = fresh()
      const one = await run('upload', `${at}/no/a.txt`)
      const two = await run('upload', `${at}/no/where/a.txt`)
      expect(one.error?.code).toBe('TRANSFER_FAILED')
      expect(one.error?.message).toContain('원격 경로를 풀 수 없다')
      expect([two.error?.code, two.error?.message]).toEqual([one.error?.code, one.error?.message])
      expect(sh(`ls -A ${at}`)).toBe('')
    })

    it.each([['심볼릭 링크', 'ln -sf'], ['하드 링크', 'ln -f']])('이름을 놓기 직전에 대상이 밖을 가리키는 %s 가 돼도 밖의 파일은 그대로다', async (_, ln) => {
      const at = fresh()
      sh(`printf old > ${at}/a.txt`)
      const r = await run('upload', `${at}/a.txt`, { hooks: { beforeRename: swap(`${ln} ${VICTIM} ${at}/a.txt`) } })
      expect(r.error).toBeUndefined()
      expect(sumOf(VICTIM)).toBe(sha256(SECRET))
      expect([sh(`stat -c '%F %h' ${at}/a.txt`), sumOf(`${at}/a.txt`)]).toEqual(['regular file 1', sha256(APPROVED)])
    })
  })

  describe('루트 밖', () => {
    it.each(['upload', 'download'] as const)('%s — 풀면 루트 밖이면 거부한다. 풀린 경로는 감사에만 있다', async (direction) => {
      const at = fresh()
      sh(`ln -s /etc ${at}/escape`)
      const r = await run(direction, `${at}/escape/passwd`)
      expect(r.error?.code).toBe('PATH_OUTSIDE_ROOT')
      expect(r.error?.message).not.toContain('/etc')
      expect(r.records.at(-1)).toMatchObject({ type: 'transfer.end', outcome: 'failed', stage: 'contain', remoteResolved: '/etc/passwd' })
      expect(existsSync(r.file)).toBe(direction === 'upload')
    })
  })

  describe('내려받는다', () => {
    it('여러 조각으로 나뉘는 파일이 그대로 온다', async () => {
      const at = fresh()
      sh(`head -c 700001 /dev/urandom > ${at}/big`)
      const r = await run('download', `${at}/big`)
      expect(r.error).toBeUndefined()
      const want = sumOf(`${at}/big`)
      expect(r.result).toMatchObject({ outcome: 'created', bytes: 700_001, sha256: want })
      expect(sha256(readFileSync(r.file))).toBe(want)
    })

    it('FIFO 는 열지 않는다 — 원격에 멈춘 세션이 남지 않는다', async () => {
      const at = fresh()
      sh(`mkfifo ${at}/pipe`)
      expect((await run('download', `${at}/pipe`)).error?.code).toBe('TRANSFER_SOURCE_INVALID')
      await until('세션이 끝난다', () => sessions() === 0)
    })

    it('종류를 보기 전에 링크로 바뀐 것은 거부한다', async () => {
      const at = fresh()
      sh(`printf in > ${at}/a.txt`)
      const r = await run('download', `${at}/a.txt`, { hooks: { afterContain: swap(`ln -sf ${VICTIM} ${at}/a.txt`) } })
      expect(r.error?.code).toBe('TRANSFER_SOURCE_INVALID')
      expect(existsSync(r.file)).toBe(false)
    })
  })

  describe('선언된 한계 (GOVERNANCE §2-2) — 열려 있다', () => {
    it('선언된 한계 — 판정한 뒤에 중간 폴더가 링크로 바뀌면 파일이 루트 밖에 생긴다', async () => {
      const at = fresh()
      sh(`mkdir ${at}/sub; rm -f /home/tester/outside/a.txt`)
      const r = await run('upload', `${at}/sub/a.txt`, {
        hooks: { afterContain: swap(`mv ${at}/sub ${at}/was; ln -s /home/tester/outside ${at}/sub`) },
      })
      expect(r.result?.outcome).toBe('renamed')
      expect([sumOf('/home/tester/outside/a.txt'), sh(`ls -A ${at}/was`)]).toEqual([sha256(APPROVED), ''])
    })

    it('선언된 한계 — 여는 순간에 링크로 바뀐 이름은 밖의 바이트를 준다', async () => {
      const at = fresh()
      sh(`printf in > ${at}/a.txt`)
      const r = await run('download', `${at}/a.txt`, { hooks: { beforeOpen: swap(`ln -sf ${VICTIM} ${at}/a.txt`) } })
      expect(r.result?.sha256).toBe(sha256(SECRET))
    })

    it('선언된 한계 — 임시 이름이 바뀌면 승인하지 않은 바이트가 놓이고 결과는 그것을 모른다', async () => {
      const at = fresh()
      const r = await run('upload', `${at}/a.txt`, {
        hooks: { beforeRename: swap(`rm ${at}/${tempNameOf(ID)}; printf other > ${at}/${tempNameOf(ID)}`) },
      })
      expect(r.result?.outcome).toBe('renamed')
      expect(r.records.at(-1)).toMatchObject({ type: 'transfer.end', outcome: 'renamed', sha256: sha256(APPROVED) })
      expect(sumOf(`${at}/a.txt`)).toBe(sha256('other'))
      // 「그 바이트가 그 경로에 있다」 고 말하는 필드가 없다. 늘어나면 여기서 다시 묻는다.
      expect(Object.keys(r.result ?? {}).sort()).toEqual([
        'auditIncomplete', 'bytes', 'direction', 'hostId', 'localPath', 'localResolved', 'outcome', 'remotePath', 'sha256', 'transferId',
      ])
    })

    it('선언된 한계 — 미리 놓인 하드 링크로는 밖의 바이트를 읽는다', async () => {
      const at = fresh()
      sh(`ln ${VICTIM} ${at}/a.txt`)
      expect((await run('download', `${at}/a.txt`)).result?.sha256).toBe(sha256(SECRET))
    })

    it('선언된 한계 — 여는 순간에 FIFO 로 바뀌면 시한에 끝나고 원격 세션이 남는다', async () => {
      const at = fresh()
      sh(`printf in > ${at}/a.txt`)
      const r = await run('download', `${at}/a.txt`, {
        hooks: { beforeOpen: swap(`rm ${at}/a.txt; mkfifo ${at}/a.txt`) },
        host: { defaultTimeoutMs: 4_000 },
      })
      expect(r.error?.code).toBe('TIMEOUT')
      // 끊긴 것을 sshd 가 알 시간을 준다. 멀쩡한 세션은 그 안에 끝난다(바로 위 FIFO 시험).
      await new Promise((ok) => setTimeout(ok, 3_000))
      expect(sessions()).toBeGreaterThan(0)
      // 쓰는 쪽이 한 번 열어 주면 풀린다.
      sh(`: > ${at}/a.txt`)
      await until('풀어 준 세션이 끝난다', () => sessions() === 0)
    })
  })

  /** 부품은 위에서 봤다. 여기는 이음매다 — 실물 서버 · 승인 화면 · 등록된 툴 · 파일 감사. */
  it('실물 CLI — ssh_upload 가 승인을 묻고 올리고, ssh_download 가 도로 받는다', async () => {
    const at = fresh()
    const home = path.join(base, 'cli')
    mkdirSync(path.join(home, 'state'), { recursive: true })
    writeFileSync(
      path.join(home, 'config.json'),
      JSON.stringify({ tenantId: 'local', hosts: [hostOf(box)], policy: { autoAllow: [] }, transfer: { localRoot: local, remoteRoots: [ROOT] } }),
    )
    writeFileSync(path.join(home, 'state', 'local.json'), JSON.stringify([trusted(box)]), { mode: 0o600 })
    const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../packages/mcp-server/dist/cli.js')
    const p = spawn(process.execPath, [cli], {
      env: { ...process.env, SENTINEL_SSH_CONFIG: path.join(home, 'config.json'), HOME: home, USERPROFILE: home },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const gone = new Promise<void>((ok) => p.once('exit', () => ok()))
    try {
      type Msg = { id?: unknown; method?: string; params?: { message?: string }; result?: { structuredContent?: object; isError?: boolean } }
      const screens: string[] = []
      const answers = new Map<unknown, Msg>()
      let err = ''
      let buf = ''
      const send = (m: object): void => void p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`)
      p.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')))
      p.stdout.setEncoding('utf8').on('data', (d: string) => {
        const lines = (buf + d).split('\n')
        buf = lines.pop() ?? ''
        for (const line of lines) {
          const m = JSON.parse(line) as Msg
          if (m.method === 'elicitation/create') {
            screens.push(m.params?.message ?? '')
            send({ id: m.id, result: { action: 'accept', content: {} } })
          } else if (m.method === undefined) answers.set(m.id, m)
        }
      })
      const ask = async (id: number, method: string, params: object): Promise<Msg> => {
        send({ id, method, params })
        await until(`${method} 의 답\n${err}`, () => answers.has(id), 30_000)
        return answers.get(id) as Msg
      }
      await ask(1, 'initialize', {
        protocolVersion: '2025-06-18', capabilities: { elicitation: {} }, clientInfo: { name: 'it', version: '0' },
      })
      send({ method: 'notifications/initialized' })

      const up = await ask(2, 'tools/call', { name: 'ssh_upload', arguments: { host: 'box', localPath: 'a.txt', remotePath: `${at}/a.txt` } })
      expect(up.result).toMatchObject({ isError: false, structuredContent: { outcome: 'renamed', sha256: sha256(APPROVED) } })
      expect(sumOf(`${at}/a.txt`)).toBe(sha256(APPROVED))

      const down = await ask(3, 'tools/call', { name: 'ssh_download', arguments: { host: 'box', localPath: 'back.txt', remotePath: `${at}/a.txt` } })
      expect(down.result).toMatchObject({ isError: false, structuredContent: { outcome: 'created', sha256: sha256(APPROVED) } })
      expect(readFileSync(path.join(local, 'back.txt'), 'utf8')).toBe(APPROVED)

      expect(screens).toHaveLength(2)
      expect(screens[0]).toContain(sha256(APPROVED))
      const events = readFileSync(path.join(home, 'state', 'audit', 'local.jsonl'), 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as AuditRecord).type)
      expect(events).toEqual(['transfer.begin', 'transfer.end', 'transfer.begin', 'transfer.end'])
    } finally {
      p.stdin.end()
      const timer = setTimeout(() => p.kill('SIGKILL'), 5_000)
      await gone
      clearTimeout(timer)
    }
  })

  /** 마지막에 둔다 — 서버의 설정을 바꾼다. */
  it('서버의 umask 가 027 이어도 새 파일의 모드는 그 umask 로 만든 파일과 같다', async () => {
    const at = fresh()
    const starts = (): number => (sshdLogs(box.id).match(/Server listening on 0\.0\.0\.0/g) ?? []).length
    const before = starts()
    inContainer(box.id, 'sh', '-c', "sed -i 's/^Subsystem.*/Subsystem sftp internal-sftp -u 0027/' /etc/ssh/sshd_config && kill -HUP 1")
    await until('sshd 가 다시 듣는다', () => starts() > before)
    sh(`umask 027; touch ${at}/made`)
    expect((await run('upload', `${at}/a.txt`)).error).toBeUndefined()
    expect(modeOf(`${at}/a.txt`)).toBe('640')
    expect([modeOf(`${at}/a.txt`), leftovers()]).toEqual([modeOf(`${at}/made`), ''])
  })
})
