import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * **C1 구조 가드 — 호스트 이름을 해석하는 곳이 하나뿐이어야 한다.**
 *
 * 레퍼런스 C1 의 본질은 해석 함수가 **둘**이고 규칙이 갈린 것이었다: 정책용은 정확 일치,
 * 연결용은 부분 매칭. 그래서 정책이 "그런 서버 없음 → 허용" 을 반환하는 동안 연결은
 * 성공했다. 입력을 아무리 전수해도(라운드12 에서 102건 했다) **두 번째 해석기가 생기는
 * 순간 전부 무의미**해진다 — 그 경로는 첫 번째 해석기를 안 타기 때문이다.
 *
 * 스펙 §10-1 T4 는 이 검사를 C단계 메타테스트로 미루지만, 그때까지 이 속성이 무방비다.
 * `vet` 비export 회귀 테스트를 Task 11 에 미리 넣은 것과 같은 이유로 여기서 잠근다.
 *
 * **이건 봉인이 아니라 마찰이다.** 동적 접근이나 이름만 다른 복제 함수는 이 grep 을
 * 우회한다. 우회하면 리뷰에서 잡는다 — 과장하지 않는 것이 이 프로젝트의 서술 규칙이다.
 *
 * **범위 = 워크스페이스 전체다 (B-41 착지).** 초판은 `../src` 와 이 디렉터리로
 * 하드코딩돼 `packages/core` 만 봤다. `packages/mcp-server/` 가 생긴 뒤로는 그 안의
 * 제2 해석기가 **파일 열거 단계에서** 보이지 않아 아래 검사 넷이 그 패키지에 대해
 * 통째로 공허했다. 지금은 모든 패키지의 `src` 와 `test` 를 전부 센다 —
 * **전수 열거 원칙**이다. 새 패키지가 추가되면 자동으로 범위에 들어온다.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
/** `packages/` — 이 파일은 `packages/core/test/` 에 산다. */
const PACKAGES = path.resolve(HERE, '../..')

/** 워크스페이스의 패키지 이름 전부. 손목록이 아니라 디렉터리에서 유도한다. */
const PACKAGE_NAMES = readdirSync(PACKAGES).filter((n) =>
  statSync(path.join(PACKAGES, n)).isDirectory(),
)

/**
 * **테스트 디렉터리도 훑는다.** `src` 만 보면 `test/helpers/` 에 부분 매칭 해석 헬퍼를
 * 두는 것으로 가드가 통째로 우회된다(Grok 라운드13 M2). 테스트 헬퍼는 프로덕션이
 * 아니지만, 거기서 만든 "편한 해석기" 가 나중에 `src` 로 옮겨 가는 것이 흔한 경로다.
 *
 * 이 파일 자신은 제외한다 — 금지 패턴을 문자열로 들고 있기 때문이다.
 */
const SELF = fileURLToPath(import.meta.url)

/**
 * 한 패키지의 `src`(또는 `test`) 아래 `.ts` 전부를 `<pkg>/<sub>/<...>` 상대경로로 준다.
 * 디렉터리가 없으면 빈 배열이다 — 패키지마다 둘 다 있으리라 가정하지 않는다.
 */
function collect(sub: 'src' | 'test'): { rel: string; full: string }[] {
  const out: { rel: string; full: string }[] = []
  for (const pkg of PACKAGE_NAMES) {
    const root = path.join(PACKAGES, pkg, sub)
    let isDir = false
    try {
      isDir = statSync(root).isDirectory()
    } catch {
      isDir = false
    }
    if (!isDir) continue
    for (const full of tsFilesUnder(root)) {
      if (path.resolve(full) === path.resolve(SELF)) continue
      out.push({ rel: [pkg, sub, path.relative(root, full).split(path.sep).join('/')].join('/'), full })
    }
  }
  return out
}

/** 호스트 이름 → 설정 매핑을 하는 **유일한** 파일. 경로는 패키지 이름부터 적는다. */
const THE_RESOLVER = ['core', 'src', 'inventory', 'file-inventory.ts'].join('/')

/** 기만 코드포인트 집합을 정의하는 **유일한** 파일 (B-129 · 라운드82). */
const THE_PREDICATE = ['core', 'src', 'text', 'deceptive.ts'].join('/')

/**
 * 정규식 **리터럴 안의** 제어문자 클래스만 잡는다 — 주석이 집합을 *인용*하는 것은
 * 정상이고(`display.ts` 가 라운드28 의 근거를 적는다), 인용까지 막으면 그 주석을
 * 쓸 수 없다. `doc-integrity` 의 행번호 앵커 검사가 백틱을 벗기는 것과 같은 자리다.
 */
const RE_CLASS = /\/\[[^\n/]*\\p\{C[cf]\}/

/** 설정 로드 시 id 중복을 보는 곳. 해석기가 아니라 게이트다. */
const CONFIG_GATE = ['core', 'src', 'config', 'schema.ts'].join('/')

function tsFilesUnder(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...tsFilesUnder(full))
    else if (entry.endsWith('.ts')) out.push(full)
  }
  return out
}

/**
 * 주석을 지운 뒤 검사한다.
 *
 * 이 파일들은 "NFKC 를 쓰면 안 된다" 를 **주석으로 설명**한다. 주석까지 훑으면 그 설명이
 * 위반으로 잡히고, **문서를 잡는 가드는 결국 지워진다.** 그래서 코드만 본다.
 *
 * 문자열 리터럴 안의 `//` 는 구분하지 않는다 — 이 가드는 린트 수준의 마찰이지 파서가
 * 아니다. 그 한계 때문에 놓치는 것이 있으면 리뷰가 잡는다.
 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ')
}

describe('C1 구조 가드 — 해석기는 하나뿐이다', () => {
  const read = (rel: string, full: string) => ({
    rel,
    text: stripComments(readFileSync(full, 'utf8')),
  })

  /**
   * **정규화 규칙은 `src` 에만 적용한다.** 테스트는 "NFKC 였다면 전각이 접힌다" 같은
   * *사실*을 단언하는데, 그것은 우리가 원하는 문서다. 프로덕션이 무엇으로 정규화하는가와
   * 테스트가 무엇을 단언하는가는 다른 질문이다.
   */
  const srcFiles = collect('src').map((f) => read(f.rel, f.full))

  /**
   * **해석기 모양(부분 매칭·대소문자 폴딩)은 테스트까지 본다.** `src` 만 보면
   * `test/helpers/` 에 "편한 해석기" 를 두는 것으로 우회되고, 그렇게 만든 헬퍼가
   * 나중에 `src` 로 옮겨 가는 것이 흔한 경로다(Grok 라운드13 M2).
   */
  const allFiles = [...srcFiles, ...collect('test').map((f) => read(f.rel, f.full))]

  const files = srcFiles

  it('src 에 파일이 실제로 있다 (이 테스트가 공허하지 않다는 전제)', () => {
    expect(files.length).toBeGreaterThan(5)
  })

  /**
   * **B-41 — 열거 범위가 워크스페이스 전체여야 한다.**
   *
   * 초판은 `../src` 와 이 디렉터리로 하드코딩돼 있었다. `packages/mcp-server/` 가
   * 생긴 지금, 그 안의 제2 해석기는 **파일 열거 단계에서** 보이지 않으므로 위의 검사
   * 넷이 전부 그 패키지에 대해 공허하다. 1-T 가 포트 매처를 거기 넣기 전에 닫는다 —
   * 나중에 넓히면 오라클이 새 파서를 **"정상" 으로 고정한 뒤**가 된다.
   */
  it('열거 범위가 워크스페이스 전체다 — mcp-server 도 센다 (B-41)', () => {
    const pkgs = new Set(allFiles.map((f) => f.rel.split('/')[0]))
    expect([...pkgs].sort()).toContain('mcp-server')
    expect([...pkgs].sort()).toContain('core')
  })

  it('id 를 NFC 정규화하는 곳은 해석기와 설정 게이트뿐이다', () => {
    const offenders = files
      .filter((f) => /normalize\(\s*['"]NF/.test(f.text))
      .map((f) => f.rel)
      .filter((rel) => rel !== THE_RESOLVER && rel !== CONFIG_GATE)
    expect(offenders).toEqual([])
  })

  it('기만 코드포인트 집합을 정의하는 곳은 술어 모듈뿐이다 (B-129)', () => {
    // 라운드80 이 세 복제를 찾았다 — `file-inventory` · `envelope` · `display`.
    // 셋의 **이스케이프 표기는 다르지만 집합은 같아야** 한다. 갈리면 한쪽만 고쳐진다.
    const offenders = srcFiles
      .filter((f) => RE_CLASS.test(f.text))
      .map((f) => f.rel)
      .filter((rel) => rel !== THE_PREDICATE)
    expect(offenders).toEqual([])
  })

  it('그 탐지기가 정의와 인용을 가른다 (자기 검사)', () => {
    // 정의는 문다.
    expect(RE_CLASS.test(String.raw`const D = /[\p{Cc}\p{Cf}]/gu`)).toBe(true)
    // 주석의 인용은 안 문다 — 정규식 리터럴이 아니다.
    expect(RE_CLASS.test(String.raw` * 라운드28 이 세운 \p{Cc}\p{Cf} 집합`)).toBe(false)
  })

  it('호스트 이름에 부분 일치를 쓰는 곳이 없다 (src + test)', () => {
    // `includes`/`startsWith`/`endsWith`/`indexOf` 를 **호스트 이름 변수**에 쓰는 형태.
    // cwd·NUL 검사 같은 다른 용도는 잡지 않도록 식별자에 host/name 이 붙은 것만 본다.
    const pattern = /\b(host\w*|name)\s*\.\s*(includes|startsWith|endsWith|indexOf)\s*\(/i
    const offenders = allFiles.filter((f) => pattern.test(f.text)).map((f) => f.rel)
    expect(offenders).toEqual([])
  })

  it('호스트 이름에 대소문자 폴딩을 쓰는 곳이 없다 (src + test)', () => {
    const pattern = /\b(host\w*|name)\s*\.\s*(toLowerCase|toUpperCase|localeCompare)\s*\(/i
    const offenders = allFiles.filter((f) => pattern.test(f.text)).map((f) => f.rel)
    expect(offenders).toEqual([])
  })

  it('프로덕션 코드에 NFKC 가 없다 — 전각·원문자·합자가 접히면 C1 이 부활한다', () => {
    // `srcFiles` 다. 테스트는 "NFKC 였다면 접힌다" 를 **단언**하는데 그건 원하는 문서다.
    const offenders = srcFiles
      .filter((f) => /normalize\(\s*['"]NFK/.test(f.text))
      .map((f) => f.rel)
    expect(offenders).toEqual([])
  })

  it('가드가 실제로 문다 (탐지기 자기 검사)', () => {
    // 위 검사들이 어떤 문자열에도 반응하지 않는 무딘 정규식이면 전부 공허하다.
    const fake = "const host = 'x'; if (hostRef.startsWith(prefix)) {}"
    expect(/\b(host\w*|name)\s*\.\s*(includes|startsWith|endsWith|indexOf)\s*\(/i.test(fake)).toBe(true)
    expect(/normalize\(\s*['"]NFK/.test("s.normalize('NFKC')")).toBe(true)
  })
})

describe('NFC 정준 동치는 계약이다 (스펙 §5-5)', () => {
  // NFKC 만 접는다고 생각하기 쉽지만 NFC 에도 singleton 정준 분해가 있다.
  // 이 사실을 모르면 나중에 "버그" 로 오인해 NFC 를 빼거나 다른 정규화로 바꾼다.
  it.each([
    [0x212a, 'K', 'KELVIN SIGN'],
    [0x2126, String.fromCharCode(0x3a9), 'OHM SIGN'],
    [0x212b, String.fromCharCode(0xc5), 'ANGSTROM SIGN'],
  ])('U+%s 는 NFC 에서 접힌다 (%s · %s)', (cp, target) => {
    expect(String.fromCharCode(cp).normalize('NFC')).toBe(target)
  })

  it('호환 분해만 있는 것은 NFC 에서 접히지 않는다 — NFKC 를 쓰지 않는 이유', () => {
    const ligature = String.fromCharCode(0xfb00) // ﬀ
    expect(ligature.normalize('NFC')).not.toBe('ff')
    expect(ligature.normalize('NFKC')).toBe('ff')
  })
})

/**
 * **검증만 되고 집행되지 않는 설정을 막는다 (라운드54 A3).**
 *
 * `tunnels.allowOpen` 은 Task 2 가 스키마로 먼저 놓았고, 그것을 **읽는 코드는 아직 없다**.
 * 슬라이스 중간이라 정상이지만, 이 저장소에서 **스키마 통과는 운영 계약**이다 —
 * 운영자가 `tunnels` 절을 써 넣고 **게이트되었다고 믿을 수 있다.**
 *
 * 그래서 **커플링을 기계가 집행한다**: 터널을 여는 코드(`forwardOut`)가 생기면
 * **같은 스위트에서 `allowOpen` 을 읽는 코드도 있어야 한다.** 한쪽만 먼저 착지하면
 * 여기가 빨간다.
 */
describe('터널 커플링 — 여는 코드와 allowlist 를 읽는 코드는 같이 온다 (A3)', () => {
  const srcFiles = collect('src').map((f) => ({
    rel: f.rel,
    text: stripComments(readFileSync(f.full, 'utf8')),
  }))
  const opensTunnel = srcFiles.some((f) => /\bforwardOut\s*\(/.test(f.text))

  /**
   * ⚠ **스키마 선언은 소비자가 아니다.** 초판은 `allowOpen` 을 `src` 전체에서 찾았는데
   * `config/schema.ts` 가 그 필드를 **정의**하므로 항상 참이었다 — 프로브로 확인했다
   * (`forwardOut` 을 심어도 초록이었다). 그것이 바로 이 가드가 막으려던 상태다.
   * 그래서 **정의 파일을 뺀 나머지**에서 소비자를 찾는다.
   */
  const SCHEMA = ['core', 'src', 'config', 'schema.ts'].join('/')
  const readsAllowOpen = srcFiles.some((f) => f.rel !== SCHEMA && /allowOpen/.test(f.text))

  it('forwardOut 이 있으면 allowOpen 을 읽는 코드도 있다', () => {
    if (!opensTunnel) {
      // 아직 터널 코드가 없다. 공허하지 않다는 것은 아래 자기 검사가 보인다.
      expect(opensTunnel).toBe(false)
      return
    }
    expect(readsAllowOpen, 'forwardOut 은 있는데 allowOpen 을 읽는 곳이 없다 — 무승인 개방이다').toBe(true)
  })

  it('탐지기가 실제로 문다 (자기 검사)', () => {
    expect(/\bforwardOut\s*\(/.test('client.forwardOut(a, 0, b, c, cb)')).toBe(true)
    expect(/allowOpen/.test('cfg.tunnels.allowOpen')).toBe(true)
  })
})
