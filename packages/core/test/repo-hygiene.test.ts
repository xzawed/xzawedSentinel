import { execFileSync, spawnSync } from 'node:child_process'
import { ESLint, Linter } from 'eslint'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 저장소 위생 메타테스트 — **원시 NUL 바이트를 소스에 두지 않는다.**
 *
 * 왜 테스트로 강제하는가. `git` 은 blob 앞 8000바이트에서 NUL 을 보면 그 파일을
 * 바이너리로 판정하고 diff 를 렌더하지 않는다(`git show --numstat` 이 `-  -`). GNU grep
 * 도 `Binary file … matches` 만 찍고 매칭 줄을 숨긴다. 즉 NUL 이 한 바이트라도 들어간
 * 파일은 **적대적 디프 검토(`/grok-round`)와 grep 게이트 양쪽의 사각지대**가 된다.
 *
 * 실제로 그렇게 됐다: 커밋 914b110 의 `packages/core/test/config.test.ts` 는 부팅 게이트
 * `pathUnderIssue` 를 잠그는 테스트 파일인데, 150행에 리터럴 NUL 이 들어가 그 커밋의
 * 디프가 통째로 보이지 않았다(교차검증 HID-3). 같은 파일 154행은 같은 목적을
 * `'\uD800'` 이스케이프로 쓰고 있었다 — 표기가 갈렸다는 신호가 파일 안에 이미 있었다.
 *
 * 규칙: NUL 이 필요하면 **백슬래시 + `u0000` 이스케이프로 적는다.** 런타임 문자열은
 * 동일하고 소스는 순수 ASCII 로 남는다. 이 주석이 그 이스케이프를 리터럴로 적지 않는
 * 이유는, 편집 도구가 그것을 실제 NUL 로 접는 일이 실제로 일어나기 때문이다 — 이 테스트를
 * 쓰는 첫 시도가 바로 이 줄에서 스스로 걸렸다.
 *
 * 이 검사는 텍스트 확장자만 본다 — 픽스처 바이너리(`.png` 등)를 금지하지 않는다.
 *
 * **열거는 파일시스템 walk 가 아니라 `git ls-files` 다.** 저장소 위생은 "저장소에 있는
 * 것"에 대한 주장이고, git 이 추적하지 않는 파일은 저장소에 있지 않다. 이 워크트리와
 * 같은 디스크 위치에 무관한 외부 프로젝트(예: 다른 언어의 빌드 산출물)가 추적되지 않은
 * 채로 놓이면, 예전의 filesystem walk 는 그것까지 주워 담아 이 게이트를 이 저장소와
 * 무관한 이유로 빨갛게 만들었다 — 실측: `.playwright` 번들 안의 원시 제어문자. `git
 * ls-files` 로 바꾸면 같은 바이트를 같은 이유(git·grep 실명)로 여전히 막으면서, 이
 * 저장소가 아닌 것은 정의역에서 빠진다.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '../../..')

const TEXT_EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.md', '.yml', '.yaml'])

/** git 이 추적하는 텍스트 확장자 파일만, 절대 경로로 돌려준다. */
function trackedTextFiles(root: string): string[] {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
  return out
    .split('\0')
    .filter(Boolean)
    .filter((rel) => TEXT_EXT.has(path.extname(rel)))
    .map((rel) => path.join(root, rel))
}

/** 원시 NUL 을 가진 파일만 남긴다. 입력이 절대 경로면 출력도 절대 경로다. */
function filesWithRawNul(files: readonly string[]): string[] {
  return files.filter((f) => readFileSync(f).includes(0))
}

/**
 * 금지 바이트 = **C0 제어문자에서 탭·개행·CR 만 뺀 것** + DEL.
 *
 * NUL 은 이 집합의 부분이다. `filesWithRawNul` 을 지우지 않고 남기는 이유는 그쪽이
 * 막는 것이 **git·grep 실명**이라는 서로 다른 근거를 갖기 때문이다 — 같은 바이트를
 * 두 이유로 막고 있고, 어느 한쪽 근거가 사라져도 다른 쪽이 남는다.
 *
 * UTF-8 에서 0x00–0x7F 바이트는 그 코드포인트로만 나타나므로 바이트 단위 검사가 안전하다.
 */
const FORBIDDEN_CONTROL_BYTES: ReadonlySet<number> = new Set([
  ...Array.from({ length: 0x09 }, (_, i) => i), // 00-08
  0x0b, // VT
  0x0c, // FF
  ...Array.from({ length: 0x12 }, (_, i) => 0x0e + i), // 0E-1F (ESC 0x1B 포함)
  0x7f, // DEL
])

/**
 * **보이지 않는 포맷 문자 (B-129 · 라운드82).**
 *
 * 위 바이트 검사는 `Cc` 만 본다 — UTF-8 에서 `Cf`(BiDi 제어 · zero-width · BOM ·
 * soft hyphen)와 줄 구분자는 **멀티바이트**라 바이트 집합에 잡히지 않는다. 실측
 * (2026-09-16): 그 공백 아래에 **세 파일**이 살아 있었다 — `register.ts` 의 주석에
 * U+202E, `inventory.test.ts` 픽스처에 U+200B·U+FEFF, 그리고 라운드82 가 그날 만든
 * `deceptive.ts` 주석에 U+2028·U+2029.
 *
 * ⚠ **소스의 BiDi 는 트로이 소스 표면이다** — 리뷰어가 보는 순서와 컴파일러가 읽는
 * 순서가 갈린다. 이 저장소는 그 위협을 **설정**(B-129)과 **승인 화면**(B-39)에서는
 * 막으면서 **자기 소스**에서는 못 보고 있었다.
 *
 * ⚠ **이스케이프 표기는 통과한다** — `'a\\u200bb'` 는 텍스트이고 읽는 사람이 볼 수
 * 있다. 막는 것은 **보이지 않는 실물**이다. 그래서 고치는 법은 "지운다" 가 아니라
 * "이스케이프로 적는다" 이고, 픽스처의 의도는 그대로 산다.
 *
 * ⚠ **`src/text/deceptive.ts` 의 술어를 부르지 않는다.** 저장소 위생은 그 술어가
 * 옳다는 것을 **전제하지 않아야** 한다 — 술어가 좁아지면 이 게이트도 같이 눈이 먼다.
 * 대신 아래 자기 검사가 탐지기를 직접 흔든다(기존 `FORBIDDEN_CONTROL_BYTES` 와 같은 규율).
 */
const INVISIBLE_FORMAT = /[\p{Cf}\u2028\u2029]/u

/** 보이지 않는 포맷 문자를 가진 파일만 남긴다. */
function filesWithInvisibleFormat(files: readonly string[]): string[] {
  return files.filter((f) => INVISIBLE_FORMAT.test(readFileSync(f, 'utf8')))
}

/** C0 제어문자를 가진 파일만 남긴다. */
function filesWithRawControlChars(files: readonly string[]): string[] {
  return files.filter((f) => readFileSync(f).some((b) => FORBIDDEN_CONTROL_BYTES.has(b)))
}

describe('저장소 위생 — 원시 NUL 바이트', () => {
  const files = trackedTextFiles(REPO_ROOT)

  it('열거가 공허하지 않다', () => {
    // 이 전제가 깨지면 아래 검사는 항상 통과한다 — 초록으로 위장하지 않도록 고정한다.
    expect(files.length).toBeGreaterThan(20)
    expect(files.some((f) => f.endsWith('config.test.ts'))).toBe(true)
    expect(files.some((f) => f.endsWith(path.join('src', 'wire', 'assemble.ts')))).toBe(true)
  })

  it('텍스트 소스에 원시 NUL 바이트가 없다 — git·grep 이 파일을 통째로 숨긴다', () => {
    expect(filesWithRawNul(files).map((f) => path.relative(REPO_ROOT, f))).toEqual([])
  })

  it('탐지기가 실제로 문다 — NUL 을 넣은 파일은 걸린다', () => {
    // 자기 검사: 위 테스트가 "읽기가 조용히 실패해서" 초록인 경우를 배제한다.
    const dir = mkdtempSync(path.join(tmpdir(), 'sentinel-nul-'))
    const probe = path.join(dir, 'probe.ts')
    try {
      writeFileSync(probe, `export const x = 'a${String.fromCharCode(0)}b'\n`)
      expect(filesWithRawNul([probe])).toEqual([probe])
      writeFileSync(probe, "export const x = 'a\\u0000b'\n")
      expect(filesWithRawNul([probe])).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  /**
   * **NUL 만 보는 것은 사례를 막고 클래스를 놓친 것이다 (R19-A).**
   *
   * 라운드19 의 검증 부록을 커밋 트리에 넣자 이 파일의 NUL 검사가 걸렸다 — 에이전트들이
   * 해시 입력(`sourceKind + NUL + wire.text`)을 실측하며 증거에 리터럴 NUL 을 실었기
   * 때문이다. 게이트가 제 값을 했다. **그런데 같은 파일에 있던 ESC(U+001B) 2개는 통과했다.**
   *
   * ESC 는 ANSI 시퀀스의 시작 문자다. 이 저장소는 **B-39(승인 화면 위조 — 개행·ANSI·마크업)**
   * 를 이미 등재해 두었다. 문서 위생 게이트와 승인 화면 위생 규칙이 같은 위협을 보면서
   * 서로를 모르는 상태였다. 정의가 두 군데로 갈리면 한쪽만 고쳐진다 — 이 저장소가 반복해서
   * 잡고 있는 결함 클래스다.
   *
   * 탭(U+0009)·개행(U+000A)·CR(U+000D)은 통과시킨다. 그 셋을 막으면 모든 소스가 걸려
   * 게이트가 죽는다.
   */
  it('탐지기가 ESC 도 문다 — ANSI 위조는 승인 화면을 노린다 (B-39)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sentinel-c0-'))
    const probe = path.join(dir, 'probe.ts')
    try {
      writeFileSync(probe, `export const x = 'a${String.fromCharCode(27)}[31mb'\n`)
      expect(filesWithRawControlChars([probe])).toEqual([probe])
      writeFileSync(probe, "export const x = 'a\\u001b[31mb'\n")
      expect(filesWithRawControlChars([probe])).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('탭·개행·CR 은 통과시킨다 — 그 셋을 막으면 모든 소스가 걸려 게이트가 죽는다', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sentinel-ws-'))
    const probe = path.join(dir, 'probe.ts')
    try {
      writeFileSync(probe, "const a = 1\r\n\tconst b = 2\n")
      expect(filesWithRawControlChars([probe])).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('탐지기가 보이지 않는 포맷 문자를 문다 (자기 검사)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sentinel-cf-'))
    const probe = path.join(dir, 'probe.ts')
    try {
      for (const cp of [0x202e, 0x200b, 0xfeff, 0x00ad, 0x2028]) {
        writeFileSync(probe, `export const x = 'a${String.fromCharCode(cp)}b'\n`)
        expect(filesWithInvisibleFormat([probe]), `U+${cp.toString(16)} 를 놓친다`).toEqual([
          probe,
        ])
      }
      // 이스케이프 표기는 통과한다 — 읽는 사람이 볼 수 있다.
      writeFileSync(probe, "export const x = 'a\\u202eb'\n")
      expect(filesWithInvisibleFormat([probe])).toEqual([])
      // 평범한 비ASCII 도 통과한다 — 이 게이트가 국제화를 막으면 안 된다.
      writeFileSync(probe, "export const x = '한글-π-😀'\n")
      expect(filesWithInvisibleFormat([probe])).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('텍스트 소스에 보이지 않는 포맷 문자가 없다 — 저장소 전체', () => {
    expect(filesWithInvisibleFormat(files).map((f) => path.relative(REPO_ROOT, f))).toEqual([])
  })

  it('텍스트 소스에 C0 제어문자가 없다 — 저장소 전체', () => {
    expect(filesWithRawControlChars(files).map((f) => path.relative(REPO_ROOT, f))).toEqual([])
  })

  /**
   * **git 이 추적하지 않으면 이 워크트리 안에 있어도 정의역 밖이다.**
   *
   * 같은 디스크 위치에 무관한 외부 프로젝트의 빌드 산출물이 추적되지 않은 채로 놓이는
   * 것이 실제로 관측된 형태다 — 이 저장소와 이름이 겹치는 `src/`·`tests/` 아래 수백 개의
   * 파일. 위 테스트들이 `trackedTextFiles` 로 옮겨간 이유가 바로 이것이므로, 그 경계를
   * 직접 증명한다: 저장소 루트 밑에 제어문자를 가진 파일을 만들어도 git 에 추가하지
   * 않으면 열거에 잡히지 않는다.
   */
  it('추적되지 않은 파일은 워크트리 안에 있어도 걸리지 않는다 — 무관한 외부 프로젝트 보호', () => {
    const probe = path.join(REPO_ROOT, `untracked-c0-probe-${process.pid}.ts`)
    try {
      writeFileSync(probe, `export const x = 'a${String.fromCharCode(27)}[31mb'\n`)
      const tracked = trackedTextFiles(REPO_ROOT)
      expect(tracked).not.toContain(probe)
      expect(filesWithRawControlChars(tracked)).toEqual([])
    } finally {
      rmSync(probe, { force: true })
    }
  })
})

/**
 * **공급망 규칙을 기계가 집행한다 (라운드69 P1-1).**
 *
 * `CLAUDE.md`·`README`·`HANDOFF`·운영자 가이드가 전부 `npm install --ignore-scripts` 를
 * 적고 CI 도 그렇게 부르는데, **`.npmrc` 가 없어 맨손 `npm install` 은 스크립트를 돌렸다.**
 * 실측(npm 10.9.3, 임시 디렉터리에 postinstall 을 가진 의존 하나):
 *
 *     npm install (맨손)                      → 스크립트 실행됨
 *     npm install --ignore-scripts            → 안 됨
 *     .npmrc ignore-scripts=true + 맨손       → 안 됨
 *     npm exec (맨손, npx 캐시 비우고)        → lifecycle 실행됨
 *     .npmrc ignore-scripts=true + npm exec   → lifecycle 안 됨 (bin 은 돈다 — npx 의 본질)
 *
 * 즉 규칙은 **사람이 매번 플래그를 기억하는 것**이었다. 이 저장소가 반복해서 잡는
 * 결함 클래스 그대로다 — 문서가 성질을 주장하고 집행자는 없다. 2026-08-10 거버넌스
 * 리뷰가 이미 "가능하면 ignore-scripts 기본" 을 권고했고, 그대로 남아 있었다.
 *
 * ⚠ **`.npmrc` 가 지워지는 것을 막는 자리가 여기다.** 파일 하나로 닫은 구멍은 파일
 * 하나가 사라지면 다시 열리고, 그때 아무것도 빨개지지 않으면 아무도 모른다.
 *
 * ⚠ `ignore-scripts` 는 **lifecycle 만** 끈다. `npm run check` 처럼 명시적으로 부른
 * 스크립트는 그대로 돈다(pre/post 만 안 돈다 — 이 저장소엔 그것이 없다).
 */
describe('공급망 — `--ignore-scripts` 를 기계가 집행한다 (라운드69)', () => {
  const NPMRC = path.join(REPO_ROOT, '.npmrc')

  /** 주석·빈 줄을 걷어내고 **설정으로서** 켜져 있는지만 본다. */
  const ignoreScriptsOn = (body: string): boolean =>
    body
      .split(String.fromCharCode(10))
      .map((l) => l.trim())
      .filter((l) => l !== '' && !l.startsWith(';') && !l.startsWith('#'))
      .some((l) => /^ignore-scripts[ \t]*=[ \t]*true$/.test(l))

  it('.npmrc 가 추적되고 있다 — 로컬에만 있으면 clone 한 사람은 무방비다', () => {
    const tracked = execFileSync('git', ['ls-files', '.npmrc'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim()
    expect(tracked, '.npmrc 가 git 에 없다').toBe('.npmrc')
  })

  it('.npmrc 가 ignore-scripts=true 를 켠다', () => {
    expect(ignoreScriptsOn(readFileSync(NPMRC, 'utf8')), '.npmrc 에 ignore-scripts=true 가 없다').toBe(true)
  })

  /**
   * **자기 검사** — 위 술어가 실제로 무는지. 없으면 정규식이 조용히 아무것도 안 잡아도
   * 초록이다(그 형태로 이 저장소가 이미 무너진 적이 있다).
   */
  it('탐지기가 실제로 문다 — 주석 처리된 설정은 통과시키지 않는다', () => {
    expect(ignoreScriptsOn('ignore-scripts=true'), '참인 경우를 못 잡는다').toBe(true)
    expect(ignoreScriptsOn('ignore-scripts = true'), '공백이 있으면 못 잡는다').toBe(true)
    expect(ignoreScriptsOn('# ignore-scripts=true'), '주석을 설정으로 읽는다').toBe(false)
    expect(ignoreScriptsOn('; ignore-scripts=true'), '세미콜론 주석을 설정으로 읽는다').toBe(false)
    expect(ignoreScriptsOn('ignore-scripts=false'), 'false 를 true 로 읽는다').toBe(false)
    expect(ignoreScriptsOn(''), '빈 파일을 통과시킨다').toBe(false)
  })

  /**
   * **우리 쪽 lifecycle 스크립트가 없어야 `.npmrc` 가 안전하다.** 누가 `prepare` 를
   * 하나 더하면 그것은 조용히 안 돌게 되고, 빌드가 절반만 된 채로 초록이 된다.
   */
  it('워크스페이스에 lifecycle 스크립트가 없다 — 있으면 .npmrc 가 그것도 끈다', () => {
    const manifests = ['package.json', 'packages/core/package.json', 'packages/mcp-server/package.json']
    const offenders: string[] = []
    for (const m of manifests) {
      const parsed = JSON.parse(readFileSync(path.join(REPO_ROOT, m), 'utf8')) as {
        scripts?: Record<string, unknown>
      }
      for (const k of Object.keys(parsed.scripts ?? {})) {
        if (/^(pre|post)?(install|prepare|prepack|publish)/.test(k)) offenders.push(`${m}:${k}`)
      }
    }
    expect(offenders, 'lifecycle 스크립트가 생겼다 — .npmrc 가 그것을 조용히 끈다').toEqual([])
  })
})

/**
 * **저장소 규칙이 이름으로 요구하는 검사가 실제로 나오는가 (B-179 · 소유자 결정 2026-12-27).**
 *
 * `main` 의 규칙은 아래 일곱 이름이 초록이어야 병합하게 한다. 규칙은 GitHub 에 있어 여기서 읽지 못한다. 잡의 이름이나 매트릭스
 * 값이 바뀌면 옛 이름은 영원히 보고되지 않아 **모든 PR 이 막히고**, 새 이름은 아무도 요구하지 않는다.
 */
describe('CI — 필수 검사의 이름 (B-179)', () => {
  const REQUIRED = [
    'audit (deps)',
    'audit lock (macos-latest)',
    'audit lock (windows-latest)',
    'check (node 20.19)',
    'check (node 22.12)',
    'check (node 24)',
    'integration (real sshd)',
  ]

  /**
   * 이 파일이 쓰는 모양만 읽는다. 모르는 모양은 던진다 — 조용히 건너뛰면 이름이 바뀐 것을 못 본다. 잡의 열쇠도 그렇다: `uses` 는
   * 다른 이름을 내고, `if` 와 `needs` 는 건너뛴 잡을 초록으로 세게 한다.
   */
  const JOB_KEYS: readonly string[] = ['name', 'runs-on', 'timeout-minutes', 'strategy', 'steps']
  const checkNamesOf = (yaml: string): string[] => {
    const lines = yaml.split(/\r?\n/).filter((l) => !/^\s*(#|$)/.test(l))
    const from = lines.indexOf('jobs:')
    if (from < 0) throw new Error('jobs: 가 없다')
    const names: string[] = []
    const jobs: { id: string; body: string[] }[] = []
    for (const line of lines.slice(from + 1)) {
      if (!line.startsWith(' ')) break
      const id = /^ {2}(\S.*):$/.exec(line)?.[1]
      if (id !== undefined) jobs.push({ id, body: [] })
      else if (/^ {4}/.test(line) && jobs.length > 0) jobs.at(-1)?.body.push(line)
      else throw new Error(`읽을 수 없는 줄이다: ${line}`)
    }
    for (const { id, body } of jobs) {
      for (const line of body) {
        const key = /^ {4}([^ :][^:]*)/.exec(line)?.[1]
        if (key !== undefined && !JOB_KEYS.includes(key)) throw new Error(`${id}: 모르는 열쇠다: ${line}`)
      }
      const name = body.map((l) => /^ {4}name: (.+)$/.exec(l)?.[1]).find((n) => n !== undefined)
      const at = body.findIndex((l) => /^ {6}matrix:/.test(l))
      const axes: [string, string[]][] = []
      for (const line of at < 0 ? [] : body.slice(at + 1)) {
        if (!line.startsWith('        ')) break
        const [, key, list] = /^ {8}([\w-]+): \[([^\]]+)\]$/.exec(line) ?? []
        if (key === undefined || list === undefined) throw new Error(`${id}: 읽을 수 없는 매트릭스다: ${line}`)
        axes.push([key, list.split(',').map((v) => v.trim().replace(/^(['"])(.*)\1$/, '$2'))])
      }
      if (at >= 0 && (axes.length === 0 || name === undefined)) throw new Error(`${id}: 매트릭스의 이름을 정할 수 없다`)
      let made = [name ?? id]
      for (const [key, values] of axes) {
        const slot = `\${{ matrix.${key} }}`
        if (!made.every((n) => n.includes(slot))) throw new Error(`${id}: 이름이 ${key} 를 쓰지 않는다`)
        made = made.flatMap((n) => values.map((v) => n.replaceAll(slot, v)))
      }
      if (made.some((n) => n.includes('${{') || /^['"]/.test(n) || / #/.test(n))) throw new Error(`${id}: 이름을 읽을 수 없다: ${made.join()}`)
      names.push(...made)
    }
    return names.sort()
  }
  const ci = (): string => readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8')

  it('ci.yml 이 내는 검사가 정확히 그 일곱이다', () => {
    expect(
      checkNamesOf(ci()),
      'CI 검사의 이름이 저장소 규칙(ruleset)이 요구하는 이름과 갈렸다 — 규칙이 옛 이름을 기다려 모든 PR 의 병합이 막힌다. 소유자가 규칙을 같이 바꾸고 이 목록도 고친다',
    ).toEqual(REQUIRED)
  })

  it.each<[string, string, string]>([
    ['잡의 이름', 'name: integration (real sshd)', 'name: integration'],
    ['매트릭스 값', "'22.12', '24']", "'22.13', '24']"],
    ['매트릭스 값을 뺀다', "['20.19', ", '['],
    ['매트릭스 이름의 틀', 'name: audit lock (', 'name: lock ('],
    ['새 잡', 'jobs:\n', 'jobs:\n  extra:\n    runs-on: ubuntu-latest\n'],
  ])('탐지기가 문다 — %s', (_n, from, to) => {
    const yaml = ci().replaceAll('\r\n', '\n')
    expect(yaml.split(from), '바꿀 자리가 하나가 아니다').toHaveLength(2)
    expect(checkNamesOf(yaml.replace(from, to))).not.toEqual(REQUIRED)
  })

  it.each<[string, string]>([
    ['include', "jobs:\n  a:\n    name: a (${{ matrix.x }})\n    strategy:\n      matrix:\n        x: [1]\n        include:\n          - x: 2\n"],
    ['쓰지 않는 축', "jobs:\n  a:\n    name: a\n    strategy:\n      matrix:\n        x: [1, 2]\n"],
    ['이름 없는 매트릭스', "jobs:\n  a:\n    strategy:\n      matrix:\n        x: [1, 2]\n"],
    ['다른 식', "jobs:\n  a:\n    name: a ${{ github.ref }}\n"],
    ['jobs 가 없다', 'name: CI\n'],
    // 이름은 그대로 읽히는데 GitHub 이 다른 이름을 내거나, 돌지 않고도 초록으로 센다.
    ['다른 워크플로를 부르는 잡', 'jobs:\n  a:\n    name: a\n    uses: ./.github/workflows/b.yml\n'],
    ['조건이 붙은 잡', 'jobs:\n  a:\n    name: a\n    if: false\n    runs-on: x\n'],
    ['다른 잡에 매인 잡', 'jobs:\n  a:\n    name: a\n    needs: b\n    runs-on: x\n'],
    ['따옴표 친 열쇠', 'jobs:\n  a:\n    name: a\n    "uses": ./b.yml\n'],
  ])('모르는 모양은 던진다 — %s', (_n, yaml) => {
    expect(() => checkNamesOf(yaml)).toThrow()
  })
})

/**
 * **CI 게이트의 범위를 기계가 센다 (라운드69 Q5 — 생존한 변이).**
 *
 * 공급망 작업을 끝내고 mutation 을 돌렸더니 **CI 의 dev 축 audit 줄을 지워도 전부
 * 초록**이었다. `ci.yml` 을 읽는 테스트가 하나도 없었기 때문이다.
 *
 * 그 줄은 지금 **백로그와 커밋 메시지가 "넓혔다" 고 주장하는 대상**이다. 주장하는
 * 성질에 집행자가 없으면 조용히 거짓이 된다 — 이 저장소가 세 번 당한 형태이고
 * `CLAUDE.md` 의 다섯째 규칙이 그것이다.
 *
 * ⚠ **좁게 잡는다.** YAML 모양 전반을 고정하면 워크플로를 못 고치게 된다. 여기서
 * 세는 것은 **audit 잡이 두 범위를 다 도는가** 하나다.
 */
describe('CI — audit 게이트가 좁아지지 않는다 (라운드69)', () => {
  const ci = (): string => readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8')

  /** `npm audit` 을 부르는 줄만 모은다. */
  const auditSteps = (): string[] =>
    ci()
      .split(String.fromCharCode(10))
      .map((l) => l.trim())
      .filter((l) => l.includes('npm audit'))

  it('열거가 공허하지 않다 — audit 줄을 못 찾으면 아래가 전부 무의미하다', () => {
    expect(auditSteps().length, 'ci.yml 에서 npm audit 줄을 못 찾았다').toBeGreaterThan(0)
  })

  /** 출하되는 것 — 가장 엄격한 자리. 이것이 빠지면 런타임 취약점이 통과한다. */
  it('런타임 의존을 high 에서 문다', () => {
    const hit = auditSteps().filter((l) => l.includes('--omit=dev') && l.includes('--audit-level=high'))
    expect(hit, '런타임 audit 줄이 없다').toHaveLength(1)
  })

  /**
   * **dev 축 (B-74 잔여의 답).** `--omit=dev` 가 **없는** audit 줄이 있어야 빌드
   * 머신에서 도는 코드까지 센다. 이 줄을 지우는 변이가 실제로 살아남았었다.
   */
  it('dev 를 포함한 전체를 moderate 에서 문다 — 좁히면 빨개진다', () => {
    const hit = auditSteps().filter((l) => !l.includes('--omit=dev') && l.includes('--audit-level=moderate'))
    expect(hit, 'dev 축 audit 줄이 사라졌다 — B-74 가 되돌려졌다').toHaveLength(1)
  })

  /** 자기 검사 — 유도기가 실제로 무는지. 없으면 필터가 조용히 0건이어도 초록이다. */
  it('탐지기가 실제로 문다 — 좁힌 형태를 구분한다', () => {
    const narrowed = ['- run: npm audit --omit=dev --audit-level=high']
    const dev = narrowed.filter((l) => !l.includes('--omit=dev') && l.includes('--audit-level=moderate'))
    expect(dev, '좁힌 워크플로를 넓은 것으로 읽는다').toHaveLength(0)
  })

  /** 설치 경로가 전부 같은 규칙을 타는가 — 한 잡만 빠져도 그 잡은 무방비다. */
  it('모든 설치 단계가 --ignore-scripts 를 붙인다', () => {
    const installs = ci()
      .split(String.fromCharCode(10))
      .map((l) => l.trim())
      .filter((l) => /^-\s*run:\s*npm (ci|install)\b/.test(l))
    expect(installs.length, '설치 단계를 못 찾았다').toBeGreaterThan(0)
    const bare = installs.filter((l) => !l.includes('--ignore-scripts'))
    expect(bare, `--ignore-scripts 없는 설치 단계: ${bare.join(' | ')}`).toEqual([])
  })
})

/**
 * **CI 러너 쪽에도 같은 공급망 규율을 건다 (B-135, 소유자 결정 2026-09-13).**
 *
 * 의존 설치는 `--ignore-scripts` 로 못박아 두고 **워크플로가 부르는 액션은 떠 있는
 * 태그**였다(`actions/checkout@v5`). 태그는 옮길 수 있으므로 같은 워크플로가 어느 날
 * 다른 코드를 돈다 — 그리고 그 코드는 **저장소 전체와 `GITHUB_TOKEN` 을 본다.**
 *
 * 그래서 `uses:` 는 **40자 커밋 SHA** 여야 한다. 버전은 그 옆 주석이 말하고, dependabot
 * 이 그 주석을 읽어 SHA 를 갱신한다([B-134] 가 그것을 켰다) — 핀의 유지 부담이
 * 거기서 사라진다.
 *
 * ⚠ **좁게 잡는다.** 액션의 신뢰성 자체(누가 만들었나)는 여기서 못 센다. 세는 것은
 * **불변성**뿐이다 — 어제 돈 것과 오늘 돌 것이 같은 바이트인가.
 */
describe('CI — 액션이 SHA 로 핀돼 있다 (B-135)', () => {
  const WORKFLOW_DIR = path.join(REPO_ROOT, '.github/workflows')

  const usesLines = (): { file: string; line: number; ref: string }[] => {
    const out: { file: string; line: number; ref: string }[] = []
    for (const f of readdirSync(WORKFLOW_DIR)) {
      if (!f.endsWith('.yml') && !f.endsWith('.yaml')) continue
      readFileSync(path.join(WORKFLOW_DIR, f), 'utf8')
        .split(String.fromCharCode(10))
        .forEach((l, i) => {
          const m = /^[-\s]*uses:\s*(\S+)/.exec(l)
          if (m?.[1] !== undefined) out.push({ file: f, line: i + 1, ref: m[1] })
        })
    }
    return out
  }

  it('열거가 공허하지 않다 — uses 를 못 찾으면 아래가 무의미하다', () => {
    expect(usesLines().length, '워크플로에서 uses: 를 못 찾았다').toBeGreaterThan(0)
  })

  it('모든 uses 가 40자 커밋 SHA 다 — 떠 있는 태그 금지', () => {
    const floating = usesLines()
      .filter(({ ref }) => !/@[0-9a-f]{40}$/.test(ref))
      .map(({ file, line, ref }) => `${file}:${String(line)} ${ref}`)
    expect(floating, `SHA 로 핀되지 않은 액션: ${floating.join(' | ')}`).toEqual([])
  })

  /** 자기 검사 — 탐지기가 실제로 무는지. 없으면 정규식이 조용히 0건이어도 초록이다. */
  it('탐지기가 실제로 문다 — 태그와 SHA 를 구분한다', () => {
    const bad = /@[0-9a-f]{40}$/.test('actions/checkout@v5')
    const short = /@[0-9a-f]{40}$/.test('actions/checkout@fbc6f39')
    const good = /@[0-9a-f]{40}$/.test('actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09')
    expect(bad, '태그를 SHA 로 읽는다').toBe(false)
    expect(short, '짧은 SHA 를 통과시킨다').toBe(false)
    expect(good, '진짜 SHA 를 못 잡는다').toBe(true)
  })

  /**
   * **버전 주석이 있어야 dependabot 이 갱신한다.** SHA 만 있으면 사람도 봇도 그것이
   * 무슨 버전인지 모르고, 핀은 영원히 낡는다 — 그것이 [B-135] 가 저울질한 비용이다.
   */
  it('핀마다 버전 주석이 붙어 있다 — 없으면 핀이 영원히 낡는다', () => {
    const missing: string[] = []
    for (const f of readdirSync(WORKFLOW_DIR)) {
      if (!f.endsWith('.yml') && !f.endsWith('.yaml')) continue
      readFileSync(path.join(WORKFLOW_DIR, f), 'utf8')
        .split(String.fromCharCode(10))
        .forEach((l, i) => {
          if (!/^[-\s]*uses:/.test(l)) return
          if (!/#\s*v?\d+\.\d+\.\d+/.test(l)) missing.push(`${f}:${String(i + 1)}`)
        })
    }
    expect(missing, `버전 주석 없는 핀: ${missing.join(' | ')}`).toEqual([])
  })
})

/**
 * **의존 자동 상향 PR 을 켰다 (B-134, 소유자 결정 2026-09-13).**
 *
 * 켜기 전에는 **경보만** 있었고, 이번 상향은 푸시할 때 GitHub 이 알려 준 것을 사람이
 * 눈치채서 시작됐다. 그 지연 자체가 위험이다 — 보안 도구에서 패치가 늦는 것은
 * 그 자체로 결함이다.
 *
 * **자동 병합은 켜지 않았다.** 리뷰 없이 병합되는 의존 변경은 공급망 그 자체이고,
 * 이 저장소가 `--ignore-scripts` 로 막으려는 것과 같은 종류다. dependabot 은 PR 을
 * **열어 주기만** 하고 CI 다섯 잡이 거기 그대로 걸린다.
 *
 * 여기서 세는 것은 **설정이 존재하고 두 생태계를 덮는가** 하나다 — 켜 놓고 npm 만
 * 보면 [B-135] 의 SHA 핀이 갱신되지 않아 조용히 낡는다.
 */
describe('의존 자동 상향 PR 설정 (B-134)', () => {
  const cfg = (): string => readFileSync(path.join(REPO_ROOT, '.github/dependabot.yml'), 'utf8')

  it('dependabot.yml 이 추적되고 있다', () => {
    const tracked = execFileSync('git', ['ls-files', '.github/dependabot.yml'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim()
    expect(tracked, 'dependabot.yml 이 git 에 없다').toBe('.github/dependabot.yml')
  })

  it('npm 과 github-actions 를 모두 덮는다 — 한쪽만 보면 핀이 조용히 낡는다', () => {
    const body = cfg()
    expect(body, 'npm 생태계가 없다').toMatch(/package-ecosystem:\s*["\']?npm/)
    expect(body, 'github-actions 생태계가 없다').toMatch(/package-ecosystem:\s*["\']?github-actions/)
  })

  /**
   * **자동 병합을 켜지 않았다는 것을 여기서 못 센다** — 그것은 저장소 설정이거나 별도
   * 워크플로다. 셀 수 있는 것만 센다: **병합을 자동화하는 워크플로가 없다.**
   */
  it('자동 병합 워크플로가 없다 — 리뷰 없는 의존 병합을 만들지 않는다', () => {
    const offenders: string[] = []
    for (const f of readdirSync(path.join(REPO_ROOT, '.github/workflows'))) {
      const body = readFileSync(path.join(REPO_ROOT, '.github/workflows', f), 'utf8')
      if (/gh pr merge|pull-request-merge|automerge|auto-merge/i.test(body)) offenders.push(f)
    }
    expect(offenders, `자동 병합을 하는 워크플로: ${offenders.join(', ')}`).toEqual([])
  })
})

/** 그 경로에 실제로 걸리는 규칙들. 없는 규칙은 빠진다 — 꺼진 것과 함께 `verify` 가 드러낸다. */
const rulesAt = async (rel: string, ids: readonly string[]): Promise<Linter.RulesRecord> => {
  const cfg = (await new ESLint({ cwd: REPO_ROOT }).calculateConfigForFile(path.join(REPO_ROOT, rel))) as {
    rules?: Linter.RulesRecord
  }
  return Object.fromEntries(ids.flatMap((id) => (cfg.rules?.[id] === undefined ? [] : [[id, cfg.rules[id]]])))
}

/** 뽑아 온 옵션 그대로 가상 코드를 린트한다. 걸린 규칙의 이름을 준다(문법 오류는 `null`). */
const verify = (code: string, rules: Linter.RulesRecord): (string | null)[] =>
  new Linter()
    .verify(code, {
      languageOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
        globals: { console: 'readonly', process: 'readonly', globalThis: 'readonly', global: 'readonly' },
      },
      rules,
    })
    .map((m) => m.ruleId)

/**
 * **stdout 을 막는 린트가 켜져 있고 실제로 문다 (F253 · 불변조건 10).**
 *
 * 규칙을 끄거나 일부 파일로 좁혀도 `npm run lint` 는 초록이다 — 위반이 없으니까. 그래서 모든 소스에 같은 규칙이 걸리는지 보고,
 * 그 옵션이 무는지는 가상 코드로 본다. 왜 `lintText` 가 아닌지는 아래 B-90 묶음이 적는다.
 */
describe('stdout 을 막는 린트가 모든 소스에 걸려 있다 (F253)', () => {
  const RULES = ['no-console', 'no-restricted-properties', 'no-restricted-imports', 'no-restricted-syntax']
  const PATHS = ['packages/core/src/index.ts', 'packages/mcp-server/src/server.ts', 'test/integration/client.ts']

  it('제품 코드 전부에 같은 규칙이 걸린다', async () => {
    const files = execFileSync('git', ['ls-files', 'packages'], { cwd: REPO_ROOT, encoding: 'utf8' })
      .split(String.fromCharCode(10))
      .filter((f) => /^packages\/[^/]+\/src\/.*\.ts$/u.test(f))
    expect(files.length, '열거가 공허하다').toBeGreaterThan(20)
    const want = await rulesAt(PATHS[0]!, RULES)
    expect(Object.keys(want).sort()).toEqual([...RULES].sort())
    for (const f of files) expect(await rulesAt(f, RULES), f).toEqual(want)
  }, 30_000)

  it.each([
    [`process.stdout.write('x')`, 'no-restricted-properties'],
    [`const { stdout } = process`, 'no-restricted-properties'],
    [`globalThis.process.stdout.write('x')`, 'no-restricted-properties'],
    [`global.process.stdout.write('x')`, 'no-restricted-properties'],
    [`globalThis.console.log('x')`, 'no-restricted-properties'],
    [`global['console'].log('x')`, 'no-restricted-properties'],
    [`console.log('x')`, 'no-console'],
    [`console.info('x')`, 'no-console'],
    [`import { stdout } from 'node:process'`, 'no-restricted-imports'],
    [`import p from 'process'`, 'no-restricted-imports'],
    [`export { stdout } from 'node:process'`, 'no-restricted-imports'],
    [`import { log } from 'node:console'`, 'no-restricted-imports'],
    [`import c from 'console'`, 'no-restricted-imports'],
    [`fs['writeSync'](1, 'x')`, 'no-restricted-syntax'],
    [`fs.createWriteStream('', { 'fd': 1 })`, 'no-restricted-syntax'],
    [`fs.writeSync(1, 'x')`, 'no-restricted-syntax'],
    [`writeSync(1, 'x')`, 'no-restricted-syntax'],
    [`fs.write(1, 'x', cb)`, 'no-restricted-syntax'],
    [`fs.writeFileSync(1, 'x')`, 'no-restricted-syntax'],
    [`fs.createWriteStream('', { fd: 1 })`, 'no-restricted-syntax'],
  ])('%s 를 문다', async (code, rule) => {
    for (const p of PATHS) expect(verify(code, await rulesAt(p, RULES)), p).toEqual([rule])
  })

  it.each([
    `console.error('x')`,
    `process.stderr.write('x')`,
    `fs.writeSync(fd, 'x')`,
    `fs.writeSync(2, 'x')`,
    `globalThis.setTimeout(f, 1)`,
    `import fs from 'node:fs'`,
    `import { Console } from 'node:console'`,
  ])('오탐 가드 — %s 는 통과한다', async (code) => {
    for (const p of PATHS) expect(verify(code, await rulesAt(p, RULES)), p).toEqual([])
  })
})

/**
 * **통합 테스트는 `dist` 와 `src` 를 섞으면 안 된다** ([B-90] · 라운드41 실측).
 *
 * `@sentinel-ssh/core`(dist)에서 `createSsh2Adapter` 를, `packages/core/src` 에서 `vet` 을
 * 가져오면 **서로 다른 모듈 인스턴스**가 된다 — `Vetted` 를 지키는 WeakMap 이 갈리고
 * `SentinelError` 의 클래스도 갈려 `vetRecordOf` 가 `NOT_VETTED` 를 던지고 `instanceof` 가
 * 거짓이 된다. 실측: 그 상태로 통합 테스트 40개가 **통째로 죽었다.**
 *
 * **경계가 설계대로 작동한 것이지 결함이 아니다.** 그래서 이 게이트가 막는 것은 취약점이
 * 아니라 **다음 사람이 잃을 반나절**이다. 그때까지 유일한 방어는 `client.ts` 의 주석이었고,
 * 주석은 새 파일을 쓰는 사람에게 도달하지 않는다.
 *
 * **주장은 "설정 파일에 그 줄이 있다" 가 아니다** — ESLint 에게 *이 경로에 무슨 규칙이
 * 걸리는가* 를 묻는다. 그래야 glob 이 틀린 mutant 가 죽는다: `**\/test\/**` 로 쓰면
 * `packages/mcp-server/test` 까지 물어 **정당한 사용자 4개 파일**이 빨개진다. 그쪽은
 * 공개 표면을 시험하는 것이 일이므로 패키지로 들어가는 것이 옳다.
 */
describe('통합 테스트가 dist 와 src 를 섞지 않는다 (B-90)', () => {
  const PKG = '@sentinel-ssh/core'

  /** 그 경로에서 import 가 금지된 모듈 이름들. 규칙이 없으면 빈 배열. */
  const restrictedAt = async (rel: string): Promise<string[]> => {
    const cfg = (await new ESLint({ cwd: REPO_ROOT }).calculateConfigForFile(
      path.join(REPO_ROOT, rel),
    )) as { rules?: Record<string, unknown> }
    const entry = cfg.rules?.['no-restricted-imports']
    if (!Array.isArray(entry)) return []
    const opts = entry[1] as { paths?: { name?: string }[] } | undefined
    return (opts?.paths ?? []).map((p) => p.name ?? '')
  }

  const rootIntegrationFiles = (): string[] =>
    execFileSync('git', ['ls-files', 'test'], { cwd: REPO_ROOT, encoding: 'utf8' })
      .split(String.fromCharCode(10))
      .filter((f) => f.endsWith('.ts'))

  it('열거가 공허하지 않다 — 루트 test/ 에 파일이 없으면 아래가 전부 무의미하다', () => {
    expect(rootIntegrationFiles().length, '루트 test/ 에서 .ts 를 못 찾았다').toBeGreaterThan(0)
  })

  it('루트 test/** 에서 패키지 import 가 금지된다', async () => {
    expect(
      await restrictedAt('test/integration/client.ts'),
      '루트 통합 테스트에 no-restricted-imports 가 안 걸렸다',
    ).toContain(PKG)
  })

  /**
   * **오탐 가드.** 이것이 없으면 `**\/test\/**` 라고 쓴 게이트가 초록인 채로 통과하고,
   * 정당한 사용자를 막는 규칙이 남는다. 이 저장소는 그 형태로 한 번 데었다
   * (정규식 집합을 문자열로 적어 정상 설정 261건을 거부했다).
   */
  it('패키지 테스트는 막지 않는다 — 거기는 공개 표면을 시험하는 것이 일이다', async () => {
    expect(
      await restrictedAt('packages/mcp-server/test/boot.test.ts'),
      '정당한 사용자까지 막고 있다 — glob 이 너무 넓다',
    ).not.toContain(PKG)
  })

  it('제품 코드도 막지 않는다 — 패키지 경계를 넘는 정상 경로다', async () => {
    expect(await restrictedAt('packages/mcp-server/src/server.ts')).not.toContain(PKG)
  })

  /**
   * 자기 검사 — **설정된 옵션이 실제로 무는가.** 설정에 있어도 안 물면 게이트가 아니다.
   *
   * ⚠ **`ESLint.lintText` 를 쓰지 않는다 — `CI=true` 에서 조용히 거짓 초록이 된다.**
   * `@typescript-eslint` 의 `inferSingleRun` 은 `process.env.CI === 'true'` 면
   * **single-run 모드**로 바꾸고(`parseSettings/inferSingleRun.js`), 그 모드의 타입
   * 인지 경로는 **디스크의 파일**로 프로그램을 만든다. 그래서 `lintText` 에 넘긴
   * 가상 코드가 린트되지 않고 **메시지 0개**가 돌아온다.
   *
   * 실측(리눅스 컨테이너, `node:22`):
   *
   *     CI=true  npm run check   → 이 단언 실패 3/3   (messages: [])
   *     CI 미설정 npm run check   → 통과 3/3
   *     풀(forks·threads)은 무관 — 갈리는 것은 **환경변수 하나**다
   *
   * **호스트에서는 영원히 초록이고 CI 에서만 빨갛다** — 실제로 그렇게 됐다.
   * 그래서 판정을 둘로 가른다:
   *
   *     경로 → 규칙 매핑   `calculateConfigForFile` (위) — 환경 무관
   *     옵션 → 거부        `Linter.verify` (여기)      — 파일시스템·타입 프로그램 없음
   *
   * `Linter` 는 설정에서 **뽑아 온 옵션 그대로**를 쓴다. 옵션을 망가뜨린 mutant 는
   * 여전히 여기서 죽고, 환경에 따라 답이 갈리지 않는다.
   */
  const verifyWith = async (code: string): Promise<(string | null)[]> => {
    const rules = await rulesAt('test/integration/client.ts', ['no-restricted-imports', 'no-restricted-syntax'])
    return verify(code, rules)
  }

  it('탐지기가 실제로 문다 — 설정된 옵션이 그 import 를 거부한다', async () => {
    expect(
      await verifyWith(`import { vet } from '${PKG}'\nexport const x = vet\n`),
      '금지된 import 인데 오류가 안 났다',
    ).toContain('no-restricted-imports')
  })

  it('하위 경로도 문다 — 패키지 안쪽으로 들어가는 우회로', async () => {
    expect(
      await verifyWith(`import { vet } from '${PKG}/dist/index.js'\nexport const x = vet\n`),
      '패키지 하위 경로가 우회로로 남아 있다',
    ).toContain('no-restricted-imports')
  })

  it.each([
    ['dist 로 가는 상대 경로', `import { vet } from '../../packages/core/dist/index.js'`, 'no-restricted-imports'],
    ['dist 의 재수출', `export { vet } from '../../packages/core/dist/index.js'`, 'no-restricted-imports'],
    ['패키지의 동적 import', `await import('${PKG}')`, 'no-restricted-syntax'],
    ['dist 의 동적 import', `await import('../../packages/core/dist/index.js')`, 'no-restricted-syntax'],
    ['변수로 준 동적 import', `const at = '${PKG}'\nawait import(at)`, 'no-restricted-syntax'],
  ])('%s 도 문다 (F254)', async (_, code, rule) => {
    expect(await verifyWith(code)).toEqual([rule])
  })

  it('오탐 가드 — 상대 src 경로는 통과한다', async () => {
    expect(
      await verifyWith(
        `import { vet } from '../../packages/core/src/policy/vet.js'\nexport const x = vet\n`,
      ),
      '정상 경로를 막고 있다',
    ).not.toContain('no-restricted-imports')
  })
})

/**
 * **취약점 신고 경로가 실재한다** ([B-76] · 소유자 결정 2026-09-19).
 *
 * 불변조건을 열 개 세운 보안 도구가 "이걸 뚫었을 때 어디로 알리나" 에 답을 갖고 있지
 * 않았다. 채널은 **GitHub 비공개 취약점 신고**로 정해졌다.
 *
 * ⚠ **셀 수 있는 것만 센다.** 그 기능을 켜는 것은 **저장소 설정이고 이 저장소 밖**이다
 * (게다가 GitHub 은 공개 저장소에만 제공한다 — 비공개일 때 실측:
 * `GET /repos/…/private-vulnerability-reporting` → 404). [B-134] 가 자동 병합에서
 * 내린 것과 같은 결정이다: 밖에 있는 스위치는 단언하지 않고, **파일이 그 문을 정확히
 * 가리키는지**만 전수로 센다.
 */
describe('취약점 신고 경로 (B-76)', () => {
  const SECURITY = 'SECURITY.md'

  const securityText = (): string =>
    readFileSync(path.join(REPO_ROOT, SECURITY), 'utf8')

  it('SECURITY.md 가 추적되고 있다 — 로컬에만 있으면 신고자는 그것을 못 본다', () => {
    const tracked = execFileSync('git', ['ls-files', SECURITY], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim()
    expect(tracked, 'SECURITY.md 가 git 에 없다').toBe(SECURITY)
  })

  it('채널을 명명한다 — "신고하세요" 만 적힌 파일은 목적지가 없다', () => {
    expect(securityText()).toMatch(/private vulnerability reporting/i)
  })

  it('공개 이슈를 막는다 — 신고 경로 문서의 첫 일이다', () => {
    expect(securityText()).toMatch(/Do not open a public issue/i)
  })

  it('영문과 한국어를 한 파일에 담는다 — 쌍으로 가르면 한쪽만 낡는다', () => {
    const t = securityText()
    expect(t, '영문 절이 없다').toMatch(/## Reporting a vulnerability/)
    expect(t, '한국어 절이 없다').toMatch(/보안 정책/)
  })

  /** 신고자가 도달하는 입구는 README 다. 둘 중 하나만 가리키면 한쪽 독자가 못 찾는다. */
  it.each(['README.md', 'README.ko.md'])('%s 가 신고 경로를 가리킨다', (f) => {
    expect(readFileSync(path.join(REPO_ROOT, f), 'utf8')).toContain('(SECURITY.md)')
  })

  /** 자기 검사 — 탐지기가 빈 파일을 통과시키지 않는다. */
  it('탐지기가 실제로 문다 — 목적지 없는 문안은 걸린다', () => {
    const theatre = '# Security Policy\n\n보안 문제를 발견하면 알려 주세요.\n'
    expect(/private vulnerability reporting/i.test(theatre)).toBe(false)
    expect(/Do not open a public issue/i.test(theatre)).toBe(false)
  })
})

/**
 * **eslint 는 git 이 무시하는 미추적 경로를 린트하지 않는다** ([B-57] 잔여 · 라운드85).
 *
 * `untrackedTopLevelIgnores()` 는 **최상위**만 본다. 추적되는 최상위(`packages/` ·
 * `test/`) 아래의 무시 경로에 `.ts` 가 생기면 `git status` 는 깨끗한데 `npm run check` 가
 * 빨갰다(라운드80 실측: `test/docker/.keys/probe.ts` → EXIT=1). 처방은 gitignore 패턴을
 * 글롭으로 옮겨 적는 것이 아니라 **git 에게 묻는 것**이다 — 옮겨 적으면 gitignore 의
 * 두 번째 해석기가 생긴다(`compilePattern` 이 데인 자리 · 라운드85 에서 Grok 과 합의).
 *
 * ⚠ **실제 설정의 판정은 같은 프로세스에서 재면 안 된다.** ESLint 는 설정 모듈을
 * `?mtime=` 쿼리로 import 하므로 설정 파일이 안 바뀌면 **처음 계산한 무시 목록을 계속
 * 쓴다**(`eslint/lib/config/config-loader.js` · 실측). 위 B-90 블록이 이미 설정을
 * 읽었으므로, 프로브를 만든 뒤의 판정은 **새 node 프로세스**에서 한다.
 */
describe('eslint 가 git 이 무시하는 미추적 경로를 린트하지 않는다 (B-57)', () => {
  type GlobFn = (cwd: string) => string[]

  const loadHelper = async (): Promise<GlobFn> =>
    (
      (await import(pathToFileURL(path.join(REPO_ROOT, 'eslint.config.js')).href)) as {
        gitIgnoredGlobs: GlobFn
      }
    ).gitIgnoredGlobs

  const BACKSLASH = String.fromCharCode(92)

  /** 임시 git 저장소 — 무시 판정을 git 이 하는지 그 자리에서 본다. */
  const fixtureRepo = (): string => {
    const dir = mkdtempSync(path.join(tmpdir(), 'b57-'))
    const g = (...args: string[]): string =>
      execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
    g('init', '-q')
    // gitignore 는 맨 앞 `!` 를 부정으로 읽으므로 글자 `!` 는 역슬래시로 적는다.
    writeFileSync(path.join(dir, '.gitignore'), `nest/\n*.gen.ts\n${BACKSLASH}!gen/\n`)
    mkdirSync(path.join(dir, 'nest'))
    writeFileSync(path.join(dir, 'nest', 'x.ts'), '')
    writeFileSync(path.join(dir, 'a[b].gen.ts'), '') // 무시됨 · 글롭 특수문자
    writeFileSync(path.join(dir, '#c.gen.ts'), '') // 무시됨 · 맨 앞 `#` 는 글롭 주석이다
    mkdirSync(path.join(dir, '!gen'))
    writeFileSync(path.join(dir, '!gen', 'y.ts'), '') // 무시됨 · 맨 앞 `!` 는 글롭 부정이다
    mkdirSync(path.join(dir, 'gen'))
    writeFileSync(path.join(dir, 'gen', 'x.ts'), '') // 미추적 · git 은 무시하지 않는다
    mkdirSync(path.join(dir, 'agen'))
    writeFileSync(path.join(dir, 'agen', 'z.ts'), '') // 추적됨 · `!gen/` 과 한 글자 다르다
    writeFileSync(path.join(dir, ' ab.gen.ts'), '') // 무시됨 · 맨 앞 공백은 글롭에서 잘린다
    // POSIX 에서만 만들 수 있다 — 거기서 `a\b` 는 글롭 이스케이프로 읽혀 `ab` 를 물고,
    // 꼬리 공백은 잘려 `ac` 를 문다(Windows 는 꼬리 공백 이름을 만들지 않는다).
    if (process.platform !== 'win32') {
      writeFileSync(path.join(dir, `a${BACKSLASH}b.gen.ts`), '')
      writeFileSync(path.join(dir, 'ac.gen.ts '), '')
    }
    writeFileSync(path.join(dir, 'ab.gen.ts'), '') // 무시 패턴이지만 강제 추가로 추적됨
    writeFileSync(path.join(dir, 'ac.gen.ts'), '') // 같은 이유로 추적됨
    writeFileSync(path.join(dir, 'keep.ts'), '')
    g('add', '-f', '.gitignore', 'ab.gen.ts', 'ac.gen.ts', 'agen/z.ts', 'keep.ts')
    return dir
  }

  /**
   * ⚠ **`files` 설정을 같이 준다.** `isPathIgnored` 는 `calculateConfigForFile(…) ===
   * undefined` 다(`eslint/lib/eslint/eslint.js` · 실측) — **어느 설정에도 안 걸린 파일도
   * 참**이다. `ignores` 만 주면 `keep.ts` 까지 전부 "무시" 로 나와 판정이 공허해진다.
   */
  const ignoredIn = (dir: string, globs: string[], rel: string): Promise<boolean> =>
    new ESLint({
      cwd: dir,
      overrideConfigFile: true,
      overrideConfig: [{ ignores: globs }, { files: ['**/*.ts'] }],
    }).isPathIgnored(path.join(dir, rel))

  it('git 이 무시하는 경로는 빠지고 추적 파일은 남는다 — 임시 저장소', async () => {
    const gitIgnoredGlobs = await loadHelper()
    const dir = fixtureRepo()
    try {
      const globs = gitIgnoredGlobs(dir)
      expect(await ignoredIn(dir, globs, 'nest/x.ts'), '무시된 디렉터리 아래가 린트된다').toBe(true)
      expect(await ignoredIn(dir, globs, 'a[b].gen.ts'), '특수문자 무시 파일이 린트된다').toBe(true)
      expect(await ignoredIn(dir, globs, '#c.gen.ts'), '`#` 가 주석으로 읽혔다').toBe(true)
      expect(await ignoredIn(dir, globs, '!gen/y.ts'), '`!` 무시 경로가 린트된다').toBe(true)
      expect(await ignoredIn(dir, globs, ' ab.gen.ts'), '맨 앞 공백 경로가 린트된다').toBe(true)
      // 라운드86 G1 — `[!]` 는 글자가 아니라 **부정 클래스**라 아무 한 글자와 맞는다.
      expect(await ignoredIn(dir, globs, 'agen/z.ts'), '`!gen/` 이 닮은꼴을 가렸다').toBe(false)
      expect(await ignoredIn(dir, globs, 'ac.gen.ts'), '꼬리 공백 경로가 추적 파일을 가렸다').toBe(
        false,
      )
      // 맨 앞 `!` 가 부정으로 읽히면 **앞선 무시를 되살린다** — 실제 설정의 `**/dist/**` 자리.
      expect(
        await ignoredIn(dir, ['gen/**', ...globs], 'gen/x.ts'),
        '`!gen/` 이 앞선 무시를 풀었다',
      ).toBe(true)
      // 오탐 가드 — 이스케이프가 없으면 `a[b].gen.ts` 는 문자 클래스, `a\b.gen.ts` 는
      // 이스케이프가 되어 둘 다 이것을 가린다.
      expect(await ignoredIn(dir, globs, 'ab.gen.ts'), '강제 추가된 추적 파일이 빠졌다').toBe(false)
      expect(await ignoredIn(dir, globs, 'keep.ts'), '추적 파일이 빠졌다').toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('추적되는 소스는 하나도 빠지지 않는다 — 저장소 전체', async () => {
    const eslint = new ESLint({ cwd: REPO_ROOT })
    const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: REPO_ROOT, encoding: 'utf8' })
      .split(String.fromCharCode(0))
      .filter((f) => /\.(?:ts|tsx|js|mjs|cjs)$/.test(f))
    expect(tracked.length, '열거가 공허하다').toBeGreaterThan(50)
    const hidden: string[] = []
    for (const f of tracked) {
      if (await eslint.isPathIgnored(path.join(REPO_ROOT, f))) hidden.push(f)
    }
    expect(hidden, `린트에서 빠진 추적 파일: ${hidden.join(', ')}`).toEqual([])
  }, 30_000)

  it('추적되는 최상위 아래의 무시 경로가 실제 설정에서 빠진다 — 새 프로세스', () => {
    // `scratchpad/` 는 깊이와 무관하게 무시된다(`.gitignore`). `packages/` 는 추적되므로
    // 최상위 판정으로는 안 빠진다 — B-57 의 원래 증상과 같은 구조다.
    // ⚠ `src` · `test` 아래에 두지 않는다 — 구조 가드가 그 둘을 훑는 순간에 프로브가 사라지면 `ENOENT` 로
    // 파일이 통째로 빨강이 된다(CI 실측: `structure-gates.test.ts`).
    const dir = path.join(REPO_ROOT, 'packages', 'core', 'scratchpad')
    const made = !existsSync(dir)
    const probe = path.join(dir, `b57-probe-${String(process.pid)}.ts`)
    try {
      mkdirSync(dir, { recursive: true })
      writeFileSync(probe, 'export const x = 1\n')
      const script = [
        "import { ESLint } from 'eslint'",
        `const eslint = new ESLint({ cwd: ${JSON.stringify(REPO_ROOT)} })`,
        `process.exitCode = (await eslint.isPathIgnored(${JSON.stringify(probe)})) ? 0 : 3`,
      ].join('\n')
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      })
      expect(r.status, `프로브가 린트 대상으로 남았다 (exit 3 = 안 빠짐): ${r.stderr}`).toBe(0)
    } finally {
      rmSync(probe, { force: true })
      if (made) rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)
})
