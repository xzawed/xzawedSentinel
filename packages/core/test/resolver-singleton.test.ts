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
 * **범위 한계 — 이 가드는 `packages/core` 만 본다.** 열거 대상이 `../src` 와 이 디렉터리로
 * 하드코딩돼 있다. Task 12 가 `packages/mcp-server/` 를 만드는 순간 그 안의 제2 해석기는
 * **파일 열거 단계에서** 보이지 않고, 아래 공허성 전제(`files.length > 5`)도 core 만 세므로
 * 새 패키지가 통째로 빠져도 초록이다. 스펙 §5-3 이 `pipeline.ts` 에 `resolve()` 유일 호출
 * 권한을 두므로 그 패키지가 생길 때 열거 범위를 워크스페이스 전체로 넓혀야 한다
 * (백로그 B-41).
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(HERE, '../src')

/**
 * **테스트 디렉터리도 훑는다.** `src` 만 보면 `test/helpers/` 에 부분 매칭 해석 헬퍼를
 * 두는 것으로 가드가 통째로 우회된다(Grok 라운드13 M2). 테스트 헬퍼는 프로덕션이
 * 아니지만, 거기서 만든 "편한 해석기" 가 나중에 `src` 로 옮겨 가는 것이 흔한 경로다.
 *
 * 이 파일 자신은 제외한다 — 금지 패턴을 문자열로 들고 있기 때문이다.
 */
const TEST_DIR = HERE
const SELF = path.basename(fileURLToPath(import.meta.url))

/** 호스트 이름 → 설정 매핑을 하는 **유일한** 파일. */
const THE_RESOLVER = path.join('inventory', 'file-inventory.ts')

/** 설정 로드 시 id 중복을 보는 곳. 해석기가 아니라 게이트다. */
const CONFIG_GATE = path.join('config', 'schema.ts')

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
  const srcFiles = tsFilesUnder(SRC).map((f) => read(path.relative(SRC, f), f))

  /**
   * **해석기 모양(부분 매칭·대소문자 폴딩)은 테스트까지 본다.** `src` 만 보면
   * `test/helpers/` 에 "편한 해석기" 를 두는 것으로 우회되고, 그렇게 만든 헬퍼가
   * 나중에 `src` 로 옮겨 가는 것이 흔한 경로다(Grok 라운드13 M2).
   */
  const allFiles = [
    ...srcFiles,
    ...tsFilesUnder(TEST_DIR)
      .filter((f) => path.basename(f) !== SELF)
      .map((f) => read(`test/${path.relative(TEST_DIR, f)}`, f)),
  ]

  const files = srcFiles

  it('src 에 파일이 실제로 있다 (이 테스트가 공허하지 않다는 전제)', () => {
    expect(files.length).toBeGreaterThan(5)
  })

  it('id 를 NFC 정규화하는 곳은 해석기와 설정 게이트뿐이다', () => {
    const offenders = files
      .filter((f) => /normalize\(\s*['"]NF/.test(f.text))
      .map((f) => f.rel)
      .filter((rel) => rel !== THE_RESOLVER && rel !== CONFIG_GATE)
    expect(offenders).toEqual([])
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
    expect(String.fromCharCode(cp as number).normalize('NFC')).toBe(target)
  })

  it('호환 분해만 있는 것은 NFC 에서 접히지 않는다 — NFKC 를 쓰지 않는 이유', () => {
    const ligature = String.fromCharCode(0xfb00) // ﬀ
    expect(ligature.normalize('NFC')).not.toBe('ff')
    expect(ligature.normalize('NFKC')).toBe('ff')
  })
})
