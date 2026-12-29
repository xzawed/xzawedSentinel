import { execFileSync, spawnSync } from 'node:child_process'
import { ESLint, Linter } from 'eslint'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { dockerAvailable } from '../../../test/docker/harness.js'
import vitestConfig from '../../../vitest.config.js'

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
 * 추적되는 파일 전부를 본다. 바이너리를 처음 들여오는 날 빨개지고, 그때 그 파일만 이름으로 뺀다.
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

/** git 이 추적하는 파일 **전부**를 절대 경로로 돌려준다. 확장자로 고르지 않는다 — `Dockerfile.sshd` · `.npmrc` 가 빠져 있었다(B-179). */
function trackedTextFiles(root: string): string[] {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
  return out
    .split('\0')
    .filter(Boolean)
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
 * C1 제어문자(U+009B 는 터미널에서 ESC 의 짝이다) · 그려지지 않는 글자(한글 채움 U+3164) · 개행 없는 CR 도 같이 본다 — 전부 화면과
 * 실물을 가른다(B-179). U+FE0F 는 이모지 바로 뒤에서만 놓아준다: 옛 리뷰가 그렇게 쓴다.
 *
 * ⚠ **이스케이프 표기는 통과한다** — `'a\\u200bb'` 는 텍스트이고 읽는 사람이 볼 수
 * 있다. 막는 것은 **보이지 않는 실물**이다. 그래서 고치는 법은 "지운다" 가 아니라
 * "이스케이프로 적는다" 이고, 픽스처의 의도는 그대로 산다.
 *
 * ⚠ **`src/text/deceptive.ts` 의 술어를 부르지 않는다.** 저장소 위생은 그 술어가
 * 옳다는 것을 **전제하지 않아야** 한다 — 술어가 좁아지면 이 게이트도 같이 눈이 먼다.
 * 대신 아래 자기 검사가 탐지기를 직접 흔든다(기존 `FORBIDDEN_CONTROL_BYTES` 와 같은 규율).
 */
const INVISIBLE_FORMAT = /[\u0080-\u009f\p{Cf}\u2028\u2029\u2800]|(?!\ufe0f)\p{Default_Ignorable_Code_Point}|(?<!\p{Extended_Pictographic})\ufe0f|\r(?!\n)/u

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
      for (const cp of [0x202e, 0x200b, 0xfeff, 0x00ad, 0x2028, 0x9b, 0x3164, 0x2800, 0xfe0e, 0x0d]) {
        writeFileSync(probe, `export const x = 'a${String.fromCharCode(cp)}b'\n`)
        expect(filesWithInvisibleFormat([probe]), `U+${cp.toString(16)} 를 놓친다`).toEqual([
          probe,
        ])
      }
      // 글자 뒤의 U+FE0F 는 이름의 일부가 될 수 있다 — 화면에서 같은 두 변수가 된다.
      writeFileSync(probe, `const ok${String.fromCharCode(0xfe0f)} = 1\n`)
      expect(filesWithInvisibleFormat([probe])).toEqual([probe])
      // 이스케이프 표기는 통과한다 — 읽는 사람이 볼 수 있다.
      writeFileSync(probe, "export const x = 'a\\u202eb'\n")
      expect(filesWithInvisibleFormat([probe])).toEqual([])
      // 평범한 비ASCII 도 통과한다 — 이 게이트가 국제화를 막으면 안 된다.
      writeFileSync(probe, "export const x = '한글-π-😀-❤\ufe0f'\r\n")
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

  /** `-diff` 나 `binary` 가 붙은 파일은 디프에서 사라진다 — 검토자는 바뀐 줄을 못 본다(B-179). 지금 하나도 쓰지 않으므로 파일째 막는다. */
  it('.gitattributes 가 없다 — 디프를 숨길 수 있다', () => {
    const at = files.filter((f) => path.basename(f) === '.gitattributes').map((f) => path.relative(REPO_ROOT, f))
    expect(at, '필요해졌으면 디프를 숨기는 속성(-diff · binary · -text · linguist-generated)이 없는지 세는 시험으로 바꾼다').toEqual([])
  })

  /** GitHub 의 비밀 스캔은 올라간 뒤에 말한다. 공개 저장소에서 그때는 늦다. 시험이 키가 필요하면 그 자리에서 만든다. */
  const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY( BLOCK)?-----|PuTTY-User-Key-File-\d|b3BlbnNzaC1rZXktd[j]E/

  it('추적되는 파일에 개인키가 없다 (B-179)', () => {
    expect(files.filter((f) => PRIVATE_KEY.test(readFileSync(f, 'utf8'))).map((f) => path.relative(REPO_ROOT, f))).toEqual([])
  })

  it.each(['', 'RSA ', 'EC ', 'OPENSSH ', 'ENCRYPTED '])('탐지기가 개인키의 머리말을 문다 — "%s"', (kind) => {
    expect(PRIVATE_KEY.test(`x\n-----BEGIN ${kind}PRIVATE${' '}KEY-----\n`)).toBe(true)
    expect(PRIVATE_KEY.test(Buffer.from('openssh-key-v1\0').toString('base64'))).toBe(true)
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
 * `CLAUDE.md`·`README`·`HANDOFF`·운영자 가이드가 전부 `--ignore-scripts` 를
 * 적고 CI 도 그렇게 부르는데, **그때는 `.npmrc` 가 없어 맨손 `npm install` 은 스크립트를 돌렸다.**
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

  /** 주석과 빈 줄을 걷어낸 나머지. npm 은 같은 열쇠가 둘이면 **뒤의 것**을 쓴다. */
  const settings = (body: string): string[] =>
    body
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l !== '' && !/^[;#]/.test(l))

  it('.npmrc 가 하나 추적되고 있다 — 로컬에만 있으면 clone 한 사람은 무방비다', () => {
    const tracked = execFileSync('git', ['ls-files', '.npmrc', '**/.npmrc'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim()
    expect(tracked, '.npmrc 가 git 에 없거나 둘 이상이다').toBe('.npmrc')
  })

  /** 다른 설정이 하나라도 들어오면 빨갛다 — `registry` 한 줄이면 의존이 다른 곳에서 온다(B-179). */
  it('.npmrc 가 ignore-scripts=true 하나만 켠다', () => {
    expect(settings(readFileSync(NPMRC, 'utf8'))).toEqual(['ignore-scripts=true'])
  })

  it.each(['# ignore-scripts=true', '; ignore-scripts=true', 'ignore-scripts=true\nignore-scripts=false', 'ignore-scripts=true\r\nregistry=https://x.example', ''])(
    '탐지기가 실제로 문다 — %j',
    (body) => {
      expect(settings(body)).not.toEqual(['ignore-scripts=true'])
    },
  )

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

/** 주석과 줄 모양이 아니라 **읽힌 값**을 본다 — `includes` 와 정규식은 주석 처리한 줄도, 뒤에 `=false` 를 붙인 줄도 통과시켰다. */
const { load: readYaml } = createRequire(import.meta.url)('js-yaml') as { load: (text: string) => unknown }
const repoText = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8').replaceAll('\r\n', '\n')
const trackedUnder = (...paths: string[]): string[] =>
  execFileSync('git', ['ls-files', '-z', ...paths], { cwd: REPO_ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)

/** 한 자리만 바꾼다. 바꿀 글자가 없어지면 변이가 헛돌아 초록이 되므로 던진다. */
const swap = (text: string, from: string, to: string): string => {
  if (text.split(from).length !== 2) throw new Error(`바꿀 자리가 하나가 아니다: ${from}`)
  return text.replace(from, () => to)
}

/**
 * **CI 가 하는 일을 통째로 잠근다 (B-179 · B-135 · B-74).**
 *
 * 관문을 비우는 길은 셀 수 없다 — 단계를 지운다 · `if: false` 를 단다 · `continue-on-error` 로 삼킨다 · `shell` 을 바꿔 종료코드를
 * 버린다 · 경로 필터로 아예 안 돌린다 · 권한을 넓힌다. 하나씩 막으면 다음 것이 샌다. 그래서 막을 것을 세지 않고 **있어야 할 것
 * 전부**를 적고, 읽힌 값이 그것과 정확히 같은지 본다. 모르는 열쇠가 하나라도 있으면 빨갛다.
 *
 * ⚠ **CI 를 고치면 이 표도 고쳐야 한다. 그것이 요점이다** — 관문이 바뀐 것이 디프에 두 번 나온다. 표에서 뺀 것은 바꿔도 관문이
 * 약해지지 않는 것뿐이다: 액션의 SHA(dependabot 이 올린다 — 꼴은 따로 본다) · 단계의 이름 · 잡의 시한 · `concurrency`.
 */
describe('CI — 워크플로가 하는 일 전부 (B-179)', () => {
  const CI = '.github/workflows/ci.yml'
  const PINNED = /^([\w.-]+\/[\w./-]+)@[0-9a-f]{40}$/

  const setup = (node: string): unknown[] => [
    { uses: 'actions/checkout' },
    { uses: 'actions/setup-node', with: { 'node-version': node, cache: 'npm' } },
    { run: 'npm ci --ignore-scripts' },
  ]
  const EXPECTED = {
    name: 'CI',
    on: { push: { branches: ['main'] }, pull_request: null },
    permissions: { contents: 'read' },
    jobs: {
      check: {
        name: 'check (node ${{ matrix.node }})',
        'runs-on': 'ubuntu-latest',
        strategy: { 'fail-fast': false, matrix: { node: ['22.12', '24', '26'] } },
        steps: [...setup('${{ matrix.node }}'), { run: 'npm run check' }],
      },
      'audit-lock': {
        name: 'audit lock (${{ matrix.os }})',
        'runs-on': '${{ matrix.os }}',
        strategy: { 'fail-fast': false, matrix: { os: ['macos-latest', 'windows-latest'] } },
        steps: [
          ...setup('22.12'),
          { run: 'npm run typecheck' },
          {
            run: 'npx vitest run --project unit packages/core/test/audit-lock.test.ts packages/core/test/audit.test.ts packages/core/test/trust-store-edges.test.ts',
          },
        ],
      },
      integration: {
        name: 'integration (real sshd)',
        'runs-on': 'ubuntu-latest',
        steps: [
          ...setup('22.12'),
          { run: "docker version --format '{{.Server.Version}}'" },
          { run: 'npm run typecheck' },
          { run: 'npm run test:integration' },
        ],
      },
      audit: {
        name: 'audit (deps)',
        'runs-on': 'ubuntu-latest',
        steps: [
          ...setup('22.12'),
          // 출하되는 것과 빌드 머신에서 도는 것을 다른 등급으로 문다. 한 줄로 합치면 뒤쪽을 끌 때 앞쪽도 같이 꺼진다.
          { run: 'npm audit --omit=dev --audit-level=high' },
          { run: 'npm audit --audit-level=moderate' },
        ],
      },
    },
  }

  type Step = Record<string, unknown>
  type Job = Record<string, unknown> & { steps?: Step[] }
  const without = (o: Record<string, unknown>, ...keys: string[]): Record<string, unknown> =>
    Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)))

  /** 표에서 뺀다고 적은 것만 걷어낸다. SHA 가 아닌 `uses` 는 그대로 남아 표와 갈린다. */
  const shapeOf = (yaml: string): Record<string, unknown> => {
    const doc = readYaml(yaml) as Record<string, unknown> & { jobs: Record<string, Job> }
    const jobs = Object.entries(doc.jobs).map(([id, job]) => [
      id,
      {
        ...without(job, 'timeout-minutes'),
        steps: (job.steps ?? []).map((s) => ({
          ...without(s, 'name'),
          ...(typeof s['uses'] === 'string' ? { uses: s['uses'].replace(PINNED, '$1') } : {}),
        })),
      },
    ])
    return { ...without(doc, 'concurrency'), jobs: Object.fromEntries(jobs) as unknown }
  }

  it('ci.yml 이 표와 정확히 같다', () => {
    expect(shapeOf(repoText(CI)), 'CI 가 하는 일이 바뀌었다 — 관문을 약하게 한 것이 아닌지 보고 표를 같이 고친다').toStrictEqual(EXPECTED)
  })

  /** 표 밖에서 도는 것이 없어야 표가 전부다. 자동 병합 워크플로도 여기서 걸린다(B-134). */
  it('.github 에 다른 워크플로나 액션이 없다', () => {
    expect(trackedUnder('.github').sort()).toEqual(['.github/dependabot.yml', CI])
  })

  it.each<[string, string, string]>([
    ['PR 에서 안 돈다', '  pull_request:\n', ''],
    ['PR 의 경로를 거른다', '  pull_request:\n', "  pull_request:\n    paths-ignore: ['packages/**']\n"],
    ['PR 의 대상 가지를 거른다', '  pull_request:\n', '  pull_request:\n    branches: [release]\n'],
    ['비밀을 쥐고 도는 트리거', '  pull_request:\n', '  pull_request_target:\n'],
    ['권한을 넓힌다', 'permissions:\n  contents: read\n', 'permissions: write-all\n'],
    ['잡의 권한을 넓힌다', '    name: audit (deps)\n', '    name: audit (deps)\n    permissions: write-all\n'],
    ['워크플로의 환경이 설치 스크립트를 켠다', '\njobs:\n', '\nenv:\n  npm_config_ignore_scripts: "false"\njobs:\n'],
    ['기본 셸이 종료코드를 버린다', '\njobs:\n', '\ndefaults:\n  run:\n    shell: bash {0} || true\njobs:\n'],
    ['단계의 셸이 종료코드를 버린다', '      - run: npm run check\n', '      - run: npm run check\n        shell: bash {0} || true\n'],
    ['검사 단계를 지운다', '      - run: npm run check\n', ''],
    ['검사 단계를 주석 처리한다', '      - run: npm run check\n', '      # - run: npm run check\n'],
    ['검사 단계를 비운다', '      - run: npm run check\n', '      - run: "true"\n'],
    ['검사의 실패를 삼킨다', '      - run: npm run check\n', '      - run: npm run check || true\n'],
    ['검사 단계에 조건을 단다', '      - run: npm run check\n', '      - run: npm run check\n        if: false\n'],
    ['검사 단계의 폴더를 옮긴다', '      - run: npm run check\n', '      - run: npm run check\n        working-directory: docs\n'],
    ['단계의 실패를 넘긴다', '      - run: npm run test:integration\n', '      - run: npm run test:integration\n        continue-on-error: true\n'],
    ['잡의 실패를 넘긴다', '    name: audit (deps)\n', '    name: audit (deps)\n    continue-on-error: true\n'],
    ['잡에 조건을 단다', '    name: audit (deps)\n', '    name: audit (deps)\n    if: false\n'],
    ['잡을 다른 잡에 맨다', '    name: audit (deps)\n', '    name: audit (deps)\n    needs: check\n'],
    ['잡을 컨테이너로 옮긴다', '    name: audit (deps)\n', '    name: audit (deps)\n    container: evil/image\n'],
    ['docker 가 있는지 안 본다', "        run: docker version --format '{{.Server.Version}}'\n", '        run: "true"\n'],
    ['런타임 권고의 등급을 낮춘다', '--omit=dev --audit-level=high', '--omit=dev --audit-level=critical'],
    ['개발 의존의 권고를 안 본다', '      - run: npm audit --audit-level=moderate\n', '      # - run: npm audit --audit-level=moderate\n'],
    ['매트릭스에서 하나를 뺀다', '        node: [', "        exclude: [{ node: '24' }]\n        node: ["],
    ['매트릭스 값을 바꾼다', "['22.12', ", "['22.13', "],
    ['잡의 이름을 바꾼다', 'name: integration (real sshd)', 'name: integration'],
    ['잡을 더한다', '\njobs:\n', '\njobs:\n  extra:\n    runs-on: ubuntu-latest\n    steps: []\n'],
  ])('표가 문다 — %s', (_n, from, to) => {
    expect(shapeOf(swap(repoText(CI), from, to))).not.toStrictEqual(EXPECTED)
  })

  it.each<[string, (s: string) => string]>([
    ['설치 스크립트를 켠다', (s) => s.replace('npm ci --ignore-scripts\n', 'npm ci --ignore-scripts=false\n')],
    ['이름 붙인 단계로 하나 더 설치한다', (s) => s.replace('      - run: npm run check\n', '      - name: 도구\n        run: npm i -g x\n      - run: npm run check\n')],
    ['떠 있는 태그', (s) => s.replace(/uses: actions\/checkout@\S+/, 'uses: actions/checkout@v7')],
    ['따옴표 친 열쇠의 떠 있는 태그', (s) => s.replace(/uses: actions\/checkout@\S+/, '"uses": actions/checkout@v7')],
    ['짧은 SHA', (s) => s.replace(/(uses: actions\/checkout@\w{7})\w+/, '$1')],
    ['다른 주인의 액션', (s) => s.replace('actions/checkout@', 'acti0ns/checkout@')],
    ['다른 커밋을 받는다', (s) => s.replace(/(uses: actions\/checkout@.*\n)/, '$1        with:\n          ref: main\n')],
  ])('표가 문다 — %s', (_n, change) => {
    const before = repoText(CI)
    expect(change(before)).not.toBe(before)
    expect(shapeOf(change(before))).not.toStrictEqual(EXPECTED)
  })

  /** SHA 만 있으면 사람도 봇도 무슨 버전인지 모른다. dependabot 이 이 주석을 읽어 핀을 올린다. */
  it('핀마다 버전 주석이 붙어 있다 — 없으면 핀이 영원히 낡는다', () => {
    const doc = readYaml(repoText(CI)) as { jobs: Record<string, { steps: Step[] }> }
    const uses = Object.values(doc.jobs).flatMap((j) => j.steps.flatMap((s) => (typeof s['uses'] === 'string' ? [s['uses']] : [])))
    const noted = [...repoText(CI).matchAll(/^ +- uses: (\S+) # v\d+\.\d+\.\d+$/gm)].map((m) => m[1])
    expect(uses.length).toBeGreaterThan(0)
    expect(noted).toEqual(uses)
  })

  /**
   * **저장소 규칙(ruleset)이 요구하는 이름이다 (소유자 결정 2026-12-27).** 규칙은 GitHub 에 있어 여기서 읽지 못한다. 이름이 바뀌면
   * 규칙이 옛 이름을 영영 기다려 **모든 PR 의 병합이 막히고**, 새 이름은 아무도 요구하지 않는다. 위의 표와 이 목록을 고칠 때는
   * 소유자가 규칙도 같이 바꾼다.
   */
  it('검사의 이름이 저장소 규칙이 요구하는 일곱이다', () => {
    const names = Object.values(EXPECTED.jobs).flatMap((j) => {
      const [axis, values] = Object.entries('strategy' in j ? j.strategy.matrix : {})[0] ?? []
      return values === undefined ? [j.name] : values.map((v: string) => j.name.replace(`\${{ matrix.${String(axis)} }}`, v))
    })
    expect(names.sort()).toEqual([
      'audit (deps)',
      'audit lock (macos-latest)',
      'audit lock (windows-latest)',
      'check (node 22.12)',
      'check (node 24)',
      'check (node 26)',
      'integration (real sshd)',
    ])
  })

  /** 재지 않는 판을 된다고 적지 않는다 — 하한을 내리면서 행렬을 그대로 두면 아무도 울지 않았다([B-56]). */
  it('적어 둔 Node 의 하한이 CI 가 돌리는 가장 낮은 판이다', () => {
    const lowest = EXPECTED.jobs.check.strategy.matrix.node[0]
    const root = JSON.parse(repoText('package.json')) as { engines: unknown }
    const lock = JSON.parse(repoText('package-lock.json')) as { packages: { '': { engines: unknown } } }
    expect([root.engines, lock.packages[''].engines]).toEqual([{ node: `>=${lowest}.0` }, { node: `>=${lowest}.0` }])
    for (const f of ['README.md', 'README.ko.md', 'README.ja.md']) expect(repoText(f), f).toContain(`badge/node-%3E%3D${lowest}-`)
  })

  /**
   * CI 가 부르는 이름의 속이다. 여기가 비면 위의 표는 그대로인데 아무것도 검사하지 않는다.
   *
   * 린트의 `--config` 를 빼지 않는다 — ESLint 10 은 설정을 **린트할 파일의 폴더부터** 찾는다. 없으면 하위 폴더의 `eslint.config.js`
   * 하나가 거기서 규칙을 끄고, 위반이 있어도 린트가 초록이다(실측 10.17.0 — `no-floating-promises` 만 끄면 이 파일의 시험도 전부 초록이었다).
   */
  it('CI 가 부르는 스크립트의 속이 그대로다', () => {
    expect((JSON.parse(repoText('package.json')) as { scripts: unknown }).scripts).toStrictEqual({
      typecheck: 'tsc -b --pretty false && tsc -p tsconfig.test.json --pretty false',
      lint: 'eslint . --config eslint.config.js --max-warnings 0',
      test: 'vitest run --project unit',
      'test:integration': 'vitest run --project integration',
      check: 'npm run typecheck && npm run lint && npm run test',
    })
  })

  /**
   * ESLint 는 이 이름의 파일을 시키지 않아도 읽고, 거기 적힌 위반을 세지 않는다 — 린트도 다른 시험도 초록이다(실측 10.17.0). 폴더여도 그 안의
   * `suppressions_<해시>` 를 읽으므로 경로의 어느 칸에도 없어야 한다.
   */
  it('린트의 위반을 덮는 억제 파일이 없다', () => {
    expect(trackedUnder().filter((f) => f.split('/').includes('eslint-suppressions.json'))).toEqual([])
  })

  /** 맨 앞 주석 뒤의 `...` 를 js-yaml 5 는 받고 다른 해석기(libyaml)는 거부한다 — 못 읽는 설정이 여기서는 초록이 된다. */
  it('읽는 설정에 문서 끝 표시(`...`)가 없다', () => {
    expect([CI, '.github/dependabot.yml'].filter((f) => /^\.\.\./m.test(repoText(f)))).toEqual([])
  })

  /** 프로젝트가 안 무는 시험 파일은 조용히 안 돈다. 거르는 설정(`exclude` · `passWithNoTests` · 이름 필터)도 같다. */
  it('추적되는 시험 파일이 전부 어느 프로젝트에 든다', () => {
    const projects = (vitestConfig.test?.projects ?? []) as { test: { name: string; include: string[]; taskTitleValueFormatTruncate?: number } }[]
    // `test` 옆의 열쇠도 본다 — `define` 이나 `plugins` 하나로 시험의 속을 통째로 바꿀 수 있다.
    expect(Object.keys(vitestConfig)).toEqual(['test'])
    expect(Object.keys(vitestConfig.test ?? {})).toEqual(['projects'])
    expect(projects.map((p) => Object.keys(p).sort())).toEqual([['resolve', 'test'], ['test']])
    expect((projects[0] as { resolve?: unknown }).resolve).toEqual({
      alias: [{ find: /^@sentinel-ssh\/core$/, replacement: path.join(REPO_ROOT, 'packages/core/src/index.ts') }],
    })
    expect(projects.map((p) => [p.test.name, p.test.include])).toEqual([
      ['unit', ['packages/*/test/**/*.test.ts']],
      ['integration', ['test/integration/**/*.test.ts']],
    ])
    const allowed = ['name', 'include', 'testTimeout', 'hookTimeout', 'fileParallelism', 'taskTitleValueFormatTruncate']
    // 0 은 자르지 않는 것이다. 자르면 다른 시험이 같은 이름이 된다.
    expect(projects.map((p) => p.test.taskTitleValueFormatTruncate)).toEqual([0, 0])
    expect(projects.flatMap((p) => Object.keys(p.test)).filter((k) => !allowed.includes(k))).toEqual([])
    const tests = trackedUnder().filter((f) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f))
    expect(tests.length).toBeGreaterThan(50)
    expect(tests.filter((f) => !/^(packages\/[^/]+\/test|test\/integration)\/(.+\/)?[^/]+\.test\.ts$/.test(f))).toEqual([])
    expect(trackedUnder().filter((f) => /(^|\/)(vite|vitest)\.(config|workspace|projects)\./.test(f))).toEqual(['vitest.config.ts'])
  })

  /** vitest 는 준 이름 가운데 하나만 맞아도 초록이다 — 시험 파일의 이름을 바꾸면 그 플랫폼에서 조용히 안 돈다. */
  it('CI 가 이름으로 부르는 시험 파일이 있다', () => {
    const named = EXPECTED.jobs['audit-lock'].steps.flatMap((s) => ('run' in (s as Step) ? String((s as Step)['run']).match(/\S+\.test\.ts/g) ?? [] : []))
    expect(named).toHaveLength(3)
    expect(named.filter((f) => !trackedUnder().includes(f))).toEqual([])
  })

  /** `noCheck` 한 줄이면 타입 검사가 아무것도 보지 않고 초록이다. */
  it('타입 검사의 설정이 그대로다', () => {
    const read = (f: string): unknown => {
      const all = JSON.parse(repoText(f)) as Record<string, unknown>
      return Object.fromEntries(Object.entries(all).filter(([k]) => k !== '//'))
    }
    expect(read('tsconfig.base.json')).toStrictEqual({
      compilerOptions: {
        target: 'ES2023',
        lib: ['ES2023'],
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        strict: true,
        noUncheckedIndexedAccess: true,
        exactOptionalPropertyTypes: true,
        noImplicitOverride: true,
        isolatedModules: true,
        declaration: true,
        composite: true,
        sourceMap: true,
        skipLibCheck: true,
      },
    })
    expect(read('tsconfig.json')).toStrictEqual({ files: [], references: [{ path: 'packages/core' }, { path: 'packages/mcp-server' }] })
    expect(read('tsconfig.test.json')).toStrictEqual({
      extends: './tsconfig.base.json',
      compilerOptions: { noEmit: true, composite: false, declaration: false, sourceMap: false, types: ['node'] },
      include: ['packages/*/test/**/*.ts', 'test/**/*.ts', 'vitest.config.ts'],
    })
    const pkg = {
      extends: '../../tsconfig.base.json',
      compilerOptions: { rootDir: 'src', outDir: 'dist', tsBuildInfoFile: 'dist/.tsbuildinfo' },
      include: ['src'],
    }
    expect(read('packages/core/tsconfig.json')).toStrictEqual(pkg)
    expect(read('packages/mcp-server/tsconfig.json')).toStrictEqual({ ...pkg, references: [{ path: '../core' }] })
  })

  /** docker 가 없으면 컨테이너 시험은 건너뛴다. CI 에서 그러면 초록인데 아무것도 시험하지 않은 것이다. */
  it('CI 에서 docker 가 없으면 건너뛰지 않고 던진다', () => {
    const missing = { status: 1, stdout: '' }
    expect(dockerAvailable({ status: 0, stdout: '29.7.2\n' }, 'true')).toBe(true)
    // `undefined` 를 주면 기본값(진짜 `CI`)이 들어가 CI 에서만 빨갛다.
    expect(dockerAvailable(missing, '')).toBe(false)
    expect(() => dockerAvailable(missing, 'true')).toThrow(/docker/)
    expect(() => dockerAvailable({ status: 0, stdout: '\n' }, 'true')).toThrow(/docker/)
  })
})

/**
 * **받아 오는 것이 어디서 온 무엇인지 (B-179 · B-134).**
 *
 * 잠금 파일은 눈으로 안 읽힌다. 한 줄의 주소가 다른 레지스트리로 바뀌거나 무결성이 빠져도 `npm ci` 는 받아 온다.
 */
describe('의존이 오는 곳 (B-179)', () => {
  type Entry = { name?: string; version?: string; resolved?: string; integrity?: string; link?: boolean; hasInstallScript?: boolean }
  const offenders = (lock: string): string[] =>
    Object.entries((JSON.parse(lock) as { packages: Record<string, Entry> }).packages).flatMap(([at, e]) => {
      if (at === '' || /^packages\/[^/]+$/.test(at)) return []
      if (e.link === true) return /^packages\/[^/]+$/.test(e.resolved ?? '') ? [] : [`${at}: 저장소 밖의 링크`]
      // 주소가 **그 이름 · 그 판**의 것이어야 한다. 출처만 보면 zod 자리에 다른 꾸러미나 옛 판을 넣어도 초록이고, `npm audit` 도 못 본다.
      const name = at.split('node_modules/').at(-1) ?? ''
      const want = `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1) ?? ''}-${e.version ?? ''}.tgz`
      return [
        ...(e.resolved === want && e.name === undefined ? [] : [`${at}: 온 것이 다르다`]),
        ...(e.integrity !== undefined && /^sha512-[\w+/]+=*$/.test(e.integrity) ? [] : [`${at}: 무결성이 없다`]),
      ]
    })
  const LOCK = 'package-lock.json'

  /** `npm-shrinkwrap.json` 이 있으면 npm 은 `package-lock.json` 을 보지 않는다 — 아래의 시험이 안 쓰는 파일을 세게 된다. */
  it('잠금 파일이 하나다', () => {
    const locks = trackedUnder().filter((f) => /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/.test(f))
    expect(locks).toEqual([LOCK])
  })

  it('전부 npm 레지스트리에서 적힌 이름 · 적힌 판으로 오고 무결성이 있다', () => {
    expect(offenders(repoText(LOCK))).toEqual([])
    expect(Object.keys((JSON.parse(repoText(LOCK)) as { packages: object }).packages).length).toBeGreaterThan(100)
  })

  it.each<[string, (s: string) => string]>([
    ['다른 레지스트리', (s) => s.replace('https://registry.npmjs.org/ssh2/', 'https://registry.npmjs.org.evil.example/ssh2/')],
    ['git 주소', (s) => s.replace(/"https:\/\/registry\.npmjs\.org\/zod\/[^"]+"/, '"git+ssh://git@example.com/zod.git"')],
    ['무결성을 뺀다', (s) => s.replace(/,\n\s+"integrity": "[^"]+"/, '')],
    ['약한 무결성', (s) => s.replace('"integrity": "sha512-', '"integrity": "sha1-')],
    ['주소를 뺀다', (s) => s.replace(/\n\s+"resolved": "https:[^\n]+/, '')],
    // 적힌 판과 받는 것이 갈리면 `npm audit` 은 적힌 판을 보고 초록이다.
    ['같은 꾸러미의 다른 판', (s) => s.replace(/(\/zod\/-\/zod-)[\d.]+\.tgz/, '$13.22.2.tgz')],
    ['다른 꾸러미', (s) => s.replace(/\/zod\/-\/zod-/, '/is-odd/-/is-odd-')],
    ['다른 이름을 빌린 꾸러미', (s) => s.replace('"node_modules/zod": {', '"node_modules/zod": {\n      "name": "is-odd",')],
  ])('탐지기가 문다 — %s', (_n, change) => {
    const before = repoText(LOCK)
    expect(change(before)).not.toBe(before)
    expect(offenders(change(before))).toHaveLength(1)
  })

  /** 셋 다 선택적인 네이티브 가속이라 스크립트를 건너뛰어도 돈다(`.npmrc`). 넷째가 생기면 그렇지 않을 수 있다. */
  it('설치 스크립트를 가진 의존이 아는 셋뿐이다', () => {
    const all = Object.entries((JSON.parse(repoText(LOCK)) as { packages: Record<string, Entry> }).packages)
    expect(all.filter(([, e]) => e.hasInstallScript === true).map(([at]) => at).sort()).toEqual([
      'node_modules/cpu-features',
      'node_modules/fsevents',
      'node_modules/ssh2',
    ])
  })

  /**
   * **상향 PR 을 여는 설정 (B-134 · 소유자 결정 2026-09-13).** 셋 중 하나가 빠지면 그 핀이 조용히 낡는다. `cooldown` 은 게시한 지 두 주가
   * 안 된 버전의 PR 을 열지 않는다(소유자 결정 2026-10-27) — PR 이 열리면 CI 가 그 코드를 바로 돌린다. 보안 권고의 PR 은 GitHub 이
   * 기다리지 않고 연다. 메이저를 묻지 않는 것은 둘이다 — TypeScript([B-217])와 `@types/node`(아래 시험). 둘 다 보안 권고의 PR 은 열린다.
   */
  it('dependabot 이 세 생태계를 매주 보고, 갓 나온 버전은 기다린다', () => {
    const weekly = { schedule: { interval: 'weekly' }, cooldown: { 'default-days': 14 }, 'open-pull-requests-limit': 5 }
    expect(readYaml(repoText('.github/dependabot.yml'))).toStrictEqual({
      version: 2,
      updates: [
        {
          'package-ecosystem': 'npm',
          directory: '/',
          ...weekly,
          groups: { 'dev-toolchain': { 'dependency-type': 'development', 'update-types': ['minor', 'patch'] } },
          ignore: ['typescript', '@types/node'].map((name) => ({ 'dependency-name': name, 'update-types': ['version-update:semver-major'] })),
        },
        { 'package-ecosystem': 'github-actions', directory: '/', ...weekly },
        { 'package-ecosystem': 'docker', directory: '/test/docker', ...weekly },
      ],
    })
  })

  /**
   * 타입이 하한보다 새 판이면 하한의 Node 에 없는 API 를 써도 타입 검사가 초록이다. 그래서 하한을 올릴 때 같이 올린다 — dependabot 은
   * 이 메이저를 묻지 않는다. 메이저만 맞춘다: 22 안에서 나중에 생긴 API 는 타입이 막지 못하고, 하한 판으로 시험을 도는 CI 가 부른 것만 본다.
   */
  it('`@types/node` 의 메이저가 Node 하한의 메이저와 같다', () => {
    const root = JSON.parse(repoText('package.json')) as { engines: { node: string }; devDependencies: Record<string, string> }
    const lock = JSON.parse(repoText('package-lock.json')) as { packages: Record<string, { version?: string }> }
    const floor = /^>=(\d+)\./.exec(root.engines.node)?.[1]
    expect(floor).toBeDefined()
    expect(root.devDependencies['@types/node']).toMatch(new RegExp(`^\\^${floor ?? ''}\\.`))
    expect(lock.packages['node_modules/@types/node']?.version?.split('.')[0]).toBe(floor)
  })

  /** 태그만 적으면 같은 시험이 어느 날 다른 바닥 위에서 돈다 — `alpine:3` 이 넘어가며 이미지 빌드가 멈춘 적이 있다. */
  it('통합 시험의 바닥 이미지가 버전과 digest 로 핀돼 있다', () => {
    const files = trackedUnder().filter((f) => /(docker|container)file/i.test(path.basename(f)) && !f.endsWith('.dockerignore'))
    expect(files).toEqual(['test/docker/Dockerfile.sshd'])
    const froms = files.flatMap((f) => repoText(f).split('\n').filter((l) => /^\s*FROM\b/i.test(l)))
    expect(froms).toHaveLength(1)
    expect(froms[0]).toMatch(/^FROM alpine:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/)
    // 다른 이미지에서 베껴 오는 것과 빌드 문법을 바꾸는 것도 핀 밖에서 들어온다. 지금은 아무것도 복사하지 않는다.
    expect(files.flatMap((f) => repoText(f).split('\n').filter((l) => /^\s*(COPY|ADD)\b|--from=|^#\s*syntax\s*=/i.test(l)))).toEqual([])
  })
})

/** ESLint 를 처음 적재하는 시험이 그 값을 혼자 문다 — 바쁜 PC 에서 기본 5초를 넘겨 제품과 무관하게 빨갰다(B-179). */
const LINT = { timeout: 30_000 }

/** 저장소의 린트가 쓰는 설정을 그대로 쓴다 — 파일을 못 박지 않으면 하위 폴더의 설정을 읽어 `npm run lint` 와 다른 것을 잰다. */
const REPO_LINT: ESLint.Options = { cwd: REPO_ROOT, overrideConfigFile: path.join(REPO_ROOT, 'eslint.config.js') }

/** 그 경로에 실제로 걸리는 규칙들. 없는 규칙은 빠진다 — 꺼진 것과 함께 `verify` 가 드러낸다. */
const rulesAt = async (rel: string, ids: readonly string[]): Promise<Linter.RulesRecord> => {
  const cfg = (await new ESLint(REPO_LINT).calculateConfigForFile(path.join(REPO_ROOT, rel))) as {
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
describe('stdout 을 막는 린트가 모든 소스에 걸려 있다 (F253)', LINT, () => {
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
  })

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
describe('통합 테스트가 dist 와 src 를 섞지 않는다 (B-90)', LINT, () => {
  const PKG = '@sentinel-ssh/core'

  /** 그 경로에서 import 가 금지된 모듈 이름들. 규칙이 없으면 빈 배열. */
  const restrictedAt = async (rel: string): Promise<string[]> => {
    const cfg = (await new ESLint(REPO_LINT).calculateConfigForFile(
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
    const c = readFileSync(path.join(REPO_ROOT, 'CONTRIBUTING.md'), 'utf8')
    expect(c, '기여 안내의 영문 절이 없다').toMatch(/^# Contributing/m)
    expect(c, '기여 안내의 한국어 절이 없다').toMatch(/^# 기여 안내/m)
  })

  /** 신고자가 도달하는 입구는 README 다. 둘 중 하나만 가리키면 한쪽 독자가 못 찾는다. */
  it.each(['README.md', 'README.ko.md', 'README.ja.md'])('%s 가 신고 경로를 가리킨다', (f) => {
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
describe('eslint 가 git 이 무시하는 미추적 경로를 린트하지 않는다 (B-57)', LINT, () => {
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
    writeFileSync(path.join(dir, ' ab.gen.ts'), '') // 무시됨 · ESLint 9 는 맨 앞 공백을 잘랐다
    // POSIX 에서만 만들 수 있다 — 거기서 `a\b` 는 글롭 이스케이프로 읽혀 `ab` 를 물고,
    // 꼬리 공백은 ESLint 9 에서 잘려 `ac` 를 물었다(Windows 는 꼬리 공백 이름을 만들지 않는다).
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
      // 라운드86 G1 — `!` 를 `[!]` 로 적으면 ESLint 9 는 부정 클래스로 읽어 이것을 가렸고, 10 은 `!gen` 을 놓친다(위의 단언).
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
    const eslint = new ESLint(REPO_LINT)
    const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: REPO_ROOT, encoding: 'utf8' })
      .split(String.fromCharCode(0))
      .filter((f) => /\.(?:ts|tsx|js|mjs|cjs)$/.test(f))
    expect(tracked.length, '열거가 공허하다').toBeGreaterThan(50)
    const hidden: string[] = []
    for (const f of tracked) {
      if (await eslint.isPathIgnored(path.join(REPO_ROOT, f))) hidden.push(f)
    }
    expect(hidden, `린트에서 빠진 추적 파일: ${hidden.join(', ')}`).toEqual([])
  })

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
        `const eslint = new ESLint(${JSON.stringify(REPO_LINT)})`,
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
  })
})
