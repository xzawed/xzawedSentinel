import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * **실 sshd 하네스.** 유닛 테스트는 인용기를 *우리가 만든 셸 모델*로 검증한다 —
 * 여기가 **실제 셸이 판정자**인 유일한 자리다(`.claude/rules/tdd-evidence.md`).
 *
 * 라운드41 사전 검증에서 실측한 것들이 이 파일의 모양을 정했다:
 *
 *   - **`MSYS_NO_PATHCONV=1` 이 필수다.** Git Bash 가 `/bin/ash` 를
 *     `C:/Program Files/Git/usr/bin/ash` 로 바꿔 `docker run` 이 죽는다.
 *   - **`docker logs` 는 sshd 출력을 stderr 로 낸다.** stdout 만 읽는 준비 대기는
 *     영원히 기다린다(첫 시도가 그렇게 죽었다).
 *   - **`docker restart` 는 `-P` 게시 포트를 재할당한다.** 그래서 회전 뒤에는 포트를
 *     **다시 읽어야** 한다. 안 그러면 "호스트키가 바뀌었다" 시험이 조용히
 *     "연결이 안 된다" 시험으로 바뀌고 `SSH_CONNECT_FAILED` 가 나온다.
 *   - **alpine 의 dash 는 `/usr/bin/dash`** 다. `/bin/dash` 는 없다.
 *   - 키쌍은 **컨테이너 안에서** 만든다 — 호스트에 `ssh-keygen` 이 없어도 되고,
 *     이미지에 굽지 않으므로 레지스트리로 새지 않는다 (B-25 · B-71).
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const KEYS = path.join(HERE, '.keys')
const IMAGE = 'sentinel-sshd:test'
const ENV = { ...process.env, MSYS_NO_PATHCONV: '1' }

export type Shell = 'dash' | 'bash' | 'ash' | 'zsh' | 'fish' | 'tcsh'

/** 셸 이름 → **실물 경로**. 실측으로 확정했다 — 추측하면 sed 가 조용히 빗나간다. */
export const SHELL_BIN: Readonly<Record<Shell, string>> = {
  dash: '/usr/bin/dash',
  bash: '/bin/bash',
  ash: '/bin/ash',
  zsh: '/bin/zsh',
  fish: '/usr/bin/fish',
  tcsh: '/bin/tcsh',
}

const docker = (...args: readonly string[]): string =>
  execFileSync('docker', [...args], { encoding: 'utf8', env: ENV, maxBuffer: 64 * 1024 * 1024 })

/** `docker logs` 는 stderr 로도 쓴다 — 둘 다 읽는다. */
const dockerLogs = (id: string): string => {
  const r = spawnSync('docker', ['logs', id], { encoding: 'utf8', env: ENV })
  return `${r.stdout ?? ''}${r.stderr ?? ''}`
}

const askDocker = (): { status: number | null; stdout: string | null } =>
  spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8', env: ENV })

/**
 * Docker 가 없으면 이 프로젝트만 스킵한다 — 유닛은 영향받지 않는다. **CI 에서는 던진다**: 건너뛰면 초록인데 인용기 · 호스트키 ·
 * 전송을 하나도 시험하지 않은 것이다(B-179).
 */
export function dockerAvailable(r = askDocker(), ci = process.env['CI']): boolean {
  const have = r.status === 0 && (r.stdout ?? '').trim() !== ''
  if (!have && ci === 'true') throw new Error('CI 인데 docker 가 없다 — 통합 시험을 건너뛰지 않는다')
  return have
}

let imageBuilt = false
function ensureImage(): void {
  if (imageBuilt) return
  docker('build', '-q', '-f', path.join(HERE, 'Dockerfile.sshd'), '-t', IMAGE, HERE)
  imageBuilt = true
}

function ensureKeypair(): { priv: string; pub: string } {
  const priv = path.join(KEYS, 'id_ed25519')
  const pub = `${priv}.pub`
  if (existsSync(priv) && existsSync(pub)) return { priv, pub }
  mkdirSync(KEYS, { recursive: true })
  ensureImage()
  // 컨테이너 안에서 만든다. `-N ""` 은 암호 없음 — 픽스처 전용이고 .gitignore 가 막는다.
  docker('run', '--rm', '-v', `${KEYS}:/out`, IMAGE, 'sh', '-c',
    'ssh-keygen -t ed25519 -N "" -C sentinel-fixture -f /out/id_ed25519 >/dev/null && chmod 644 /out/id_ed25519*')
  return { priv, pub }
}

export type Sshd = {
  readonly id: string
  readonly host: string
  /** **매번 다시 읽어라.** 재시작하면 바뀐다. */
  readonly port: number
  readonly hostKeyBlob: Buffer
  readonly hostKeyType: string
  readonly identityFile: string
  readonly shell: Shell
  /** 호스트키를 재생성하고 **재시작**한다. 새 포트·새 blob 을 돌려준다. */
  rotateKeys(): Sshd
  stop(): void
}

const readHostKey = (id: string): { blob: Buffer; type: string } => {
  const pub = docker('exec', id, 'cat', '/etc/ssh/ssh_host_ed25519_key.pub').trim()
  const [type, b64] = pub.split(/\s+/)
  if (type === undefined || b64 === undefined) throw new Error(`호스트키 형식이 아니다: ${pub}`)
  return { blob: Buffer.from(b64, 'base64'), type }
}

const readPort = (id: string): number => {
  const line = docker('port', id, '22').trim().split('\n')[0]
  const p = Number(line?.split(':').pop())
  if (!Number.isInteger(p) || p <= 0) throw new Error(`포트를 못 읽었다: ${String(line)}`)
  return p
}

const waitListening = (id: string, atLeast: number): void => {
  const t0 = Date.now()
  for (;;) {
    const seen = (dockerLogs(id).match(/Server listening on 0\.0\.0\.0/g) ?? []).length
    if (seen >= atLeast) return
    if (Date.now() - t0 > 60_000) {
      throw new Error(`sshd 가 안 뜬다 (${String(Date.now() - t0)}ms):\n${dockerLogs(id).slice(0, 500)}`)
    }
    // 동기 대기. 하네스는 테스트 setup 에서만 돌고, 여기서 await 를 쓰면
    // 호출부가 전부 async 가 되어 `beforeAll` 밖에서 못 쓰게 된다.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120)
  }
}

/**
 * sshd 컨테이너를 띄운다. **`docker run` 직후부터 정리 책임이 생긴다** — 이후 어떤
 * 단계가 던져도 컨테이너를 지우고 다시 던진다. 안 그러면 실패한 실행마다 컨테이너가
 * 남는다.
 */
export function startSshd(opts: { shell: Shell }): Sshd {
  ensureImage()
  const { priv, pub } = ensureKeypair()
  const bin = SHELL_BIN[opts.shell]
  const id = docker('run', '-d', '-P', IMAGE).trim()

  try {
    docker('cp', pub, `${id}:/home/tester/.ssh/authorized_keys`)
    docker('exec', id, 'chown', 'tester:tester', '/home/tester/.ssh/authorized_keys')
    docker('exec', id, 'chmod', '600', '/home/tester/.ssh/authorized_keys')

    // **로그인 셸을 바꾸고, 바뀌었는지 확인한다.** sed 가 아무것도 못 맞춰도 조용히
    // 성공하므로(실측), 확인하지 않으면 테스트가 어느 셸을 시험했는지 모른 채 초록이 된다.
    docker('exec', id, 'sed', '-i', `s#^tester:\\(.*\\):[^:]*$#tester:\\1:${bin}#`, '/etc/passwd')
    const line = docker('exec', id, 'sh', '-c', 'getent passwd tester').trim()
    if (!line.endsWith(`:${bin}`)) {
      throw new Error(`로그인 셸이 ${bin} 로 안 바뀌었다: ${line}`)
    }
    const exists = spawnSync('docker', ['exec', id, 'test', '-x', bin], { env: ENV })
    if (exists.status !== 0) throw new Error(`셸 바이너리가 없다: ${bin}`)

    waitListening(id, 1)
    const key = readHostKey(id)

    const make = (restarts: number): Sshd => ({
      id,
      host: '127.0.0.1',
      port: readPort(id),
      hostKeyBlob: readHostKey(id).blob,
      hostKeyType: readHostKey(id).type,
      identityFile: priv,
      shell: opts.shell,
      rotateKeys(): Sshd {
        // **재시작이 필수다.** 파일만 갈면 sshd 는 옛 키를 계속 들고 있다(실측: 재접속 성공).
        docker('exec', id, 'sh', '-c', 'rm -f /etc/ssh/ssh_host_* && ssh-keygen -A')
        docker('restart', id)
        waitListening(id, restarts + 2)
        return make(restarts + 1)
      },
      stop(): void {
        try {
          docker('rm', '-f', id)
        } catch {
          // 이미 지워졌으면 그만이다.
        }
      },
    })
    void key
    return make(0)
  } catch (e) {
    try {
      docker('rm', '-f', id)
    } catch {
      // 정리 실패가 원래 오류를 가리면 안 된다.
    }
    throw e
  }
}

/**
 * 컨테이너의 sshd 로그. 서버가 언제 듣기 시작했는지를 본다.
 *
 * ⚠ **받은 exec 명령은 여기 없다** — OpenSSH 10.3 은 `LogLevel DEBUG3` 로도 명령 글을 적지 않는다(`HANDOFF.md` 의 Docker 함정).
 * 서버가 무엇을 받았는지는 `remoteFileExists` 처럼 부작용으로 본다.
 */
export function sshdLogs(id: string): string {
  return dockerLogs(id)
}

/** 원격에 파일이 있는가 — T5 의 "실행되지 않았음" 을 **부작용 부재**로 증명한다. */
export function remoteFileExists(id: string, p: string): boolean {
  return spawnSync('docker', ['exec', id, 'test', '-e', p], { env: ENV }).status === 0
}

/** 컨테이너 안에서 임의 명령을 돌린다. 하네스 검증용. */
export function inContainer(id: string, ...cmd: readonly string[]): string {
  return docker('exec', id, ...cmd)
}

export const fixtureKeyPath = (): string => path.join(KEYS, 'id_ed25519')
export const readFixturePub = (): string => readFileSync(`${fixtureKeyPath()}.pub`, 'utf8')
