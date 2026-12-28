import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { collect as collectAll, stripComments } from './helpers/source-walk.js'
import { lineOf, member, parse, reads, type Src, stringTexts, takes, unwrap, walk } from './helpers/ts-ast.js'

/**
 * **C1 구조 가드 — 호스트 이름을 해석하는 곳이 하나뿐이어야 한다.**
 *
 * 레퍼런스 C1 의 본질은 해석 함수가 **둘**이고 규칙이 갈린 것이었다: 정책용은 정확 일치,
 * 연결용은 부분 매칭. 그래서 정책이 "그런 서버 없음 → 허용" 을 반환하는 동안 연결은
 * 성공했다. 입력을 아무리 전수해도(라운드12 에서 102건 했다) **두 번째 해석기가 생기는
 * 순간 전부 무의미**해진다 — 그 경로는 첫 번째 해석기를 안 타기 때문이다.
 *
 * 스펙 §10-1 T4 는 이 검사를 C단계 메타테스트로 미뤘지만, 그때까지 이 속성이 무방비라
 * `vet` 비export 회귀 테스트를 Task 11 에 미리 넣은 것과 같은 이유로 여기서 잠갔다.
 * ⚠ **이 파일은 해석기 *구현*이 하나인지를 본다 — `resolve()` *호출 사이트*는 세지 않는다.**
 * 그 줄과 나머지 T4 는 `structure-gates.test.ts` 가 갖는다([B-157] — 둘을 혼동한 것이
 * 라운드96 브리핑의 거짓 전제였다).
 *
 * **이건 봉인이 아니라 마찰이다.** 우회하면 리뷰에서 잡는다 — 과장하지 않는 것이 이 프로젝트의 서술 규칙이다.
 * 아래를 지나는 것: 비교 앞에 다른 이름으로 옮긴 id(`const x = h.id; x === want`) · `===` 가 아닌 비교
 * (`[h.id].includes(want)` · `switch`) · 조립한 정규화 이름(`'NF' + 'KC'`) · 정규식이 아닌 제어문자 판정
 * (`c.charCodeAt(0) < 32`) · 인쇄 가능한 범위의 부정(`[^ -~]`).
 *
 * **범위 = 워크스페이스 전체다 (B-41 착지).** 초판은 `../src` 와 이 디렉터리로
 * 하드코딩돼 `packages/core` 만 봤다. `packages/mcp-server/` 가 생긴 뒤로는 그 안의
 * 제2 해석기가 **파일 열거 단계에서** 보이지 않아 아래 검사 넷이 그 패키지에 대해
 * 통째로 공허했다. 지금은 모든 패키지의 `src` 와 `test` 를 전부 센다 —
 * **전수 열거 원칙**이다. 새 패키지가 추가되면 자동으로 범위에 들어온다.
 */

/**
 * **테스트 디렉터리도 훑는다.** `src` 만 보면 `test/helpers/` 에 부분 매칭 해석 헬퍼를
 * 두는 것으로 가드가 통째로 우회된다(Grok 라운드13 M2). 테스트 헬퍼는 프로덕션이
 * 아니지만, 거기서 만든 "편한 해석기" 가 나중에 `src` 로 옮겨 가는 것이 흔한 경로다.
 *
 * 이 파일 자신은 제외한다 — 금지 패턴을 문자열로 들고 있기 때문이다.
 */
const SELF = fileURLToPath(import.meta.url)

/** 열거는 `helpers/source-walk.ts` 가 갖는다 — T4 가드와 같은 범위를 본다(사본을 두지 않는다). */
const collect = (sub: 'src' | 'test'): { rel: string; full: string }[] => collectAll(sub, [SELF])

/** 호스트 이름 → 설정 매핑을 하는 **유일한** 파일. 경로는 패키지 이름부터 적는다. */
const THE_RESOLVER = ['core', 'src', 'inventory', 'file-inventory.ts'].join('/')

/** 기만 코드포인트 집합을 정의하는 **유일한** 파일 (B-129 · 라운드82). */
const THE_PREDICATE = ['core', 'src', 'text', 'deceptive.ts'].join('/')

/**
 * 제어문자 · 보이지 않는 문자의 클래스를 적은 줄. 정규식 리터럴과 **모든 문자열**을 본다 — `new RegExp('…')` 의 재료는 변수를
 * 거쳐 올 수 있다. 정의의 표기는 여럿이라(속성의 긴 이름 · `\x00-` 로 여는 범위) 한 가지만 찾으면 나머지가 지나간다(F139).
 * 주석이 집합을 *인용*하는 것은 정상이고, 구문 트리에는 주석이 없다.
 */
const CONTROL_CLASS =
  /\\p\{(?:(?:gc|General_Category)=)?(?:C|Other|Cc|Control|cntrl|Cf|Format)\}|\\p\{(?:Default_Ignorable_Code_Point|DI)\}|(?:\\(?:0|x(?:[01][0-9a-f]|7f|[89][0-9a-f])|u00(?:[01][0-9a-f]|7f|[89][0-9a-f])|u\{0*(?:1?[0-9a-f]|7f|[89][0-9a-f])\}))-|\p{Cc}-\p{Cc}/iu

function controlClasses(s: Src): number[] {
  const out = stringTexts(s)
    .filter((t) => CONTROL_CLASS.test(t.text))
    .map((t) => t.line)
  walk(s.sf, (n) => {
    if (ts.isRegularExpressionLiteral(n) && CONTROL_CLASS.test(n.text)) out.push(lineOf(s, n))
  })
  return out.sort((a, b) => a - b)
}

/**
 * 문자열의 `normalize` 를 꺼내는 자리. 인자가 무엇이든 센다. 경로의 정규화(`path.posix.normalize`)는 다른 일이다 —
 * 이름이 `path` 여도 정규화 형식을 주면 문자열이다. 형식을 변수로 주면 못 가른다.
 */
const normalizes = (s: Src): ts.Node[] =>
  reads(s, 'normalize').filter((n) => {
    const m = member(n)
    if (m === undefined || !/^path(?:\.(?:posix|win32))?$/u.test(unwrap(m.recv).getText(s.sf))) return true
    const arg = ts.isCallExpression(n.parent) ? n.parent.arguments[0] : undefined
    return arg !== undefined && ts.isStringLiteralLike(arg) && arg.text.startsWith('NF')
  })

/** `id` · `hostId` 를 `===` 로 견주는 자리. 있는지만 묻는 것(`hostId === undefined`)은 뺀다. */
function idComparisons(s: Src): ts.Node[] {
  const EQ = new Set([
    ts.SyntaxKind.EqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ])
  const nameOf = (e: ts.Expression): string | undefined => {
    const u = unwrap(e)
    return ts.isIdentifier(u) ? u.text : member(u)?.name
  }
  const absent = (e: ts.Expression): boolean => nameOf(e) === 'undefined' || unwrap(e).kind === ts.SyntaxKind.NullKeyword
  const isId = (e: ts.Expression): boolean => nameOf(e) === 'id' || nameOf(e) === 'hostId'
  const out: ts.Node[] = []
  walk(s.sf, (n) => {
    if (!ts.isBinaryExpression(n) || !EQ.has(n.operatorToken.kind)) return
    if (absent(n.left) || absent(n.right)) return
    if (isId(n.left) || isId(n.right)) out.push(n)
  })
  return out
}

/** 설정 로드 시 id 중복을 보는 곳. 해석기가 아니라 게이트다. */
const CONFIG_GATE = ['core', 'src', 'config', 'schema.ts'].join('/')

/*
 * 주석을 지운 뒤 검사한다(`stripComments`) — 이 파일들은 "NFKC 를 쓰면 안 된다" 를 **주석으로
 * 설명**하고, 주석까지 훑으면 그 설명이 위반으로 잡혀 문서를 잡는 가드는 결국 지워진다.
 */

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
  /** 같은 `src` 를 구문 트리로. */
  const trees = collect('src').map((f) => parse(f.rel, readFileSync(f.full, 'utf8')))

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

  it('문자열을 정규화하는 곳은 해석기와 설정 게이트뿐이다', () => {
    const sites = trees.filter((f) => normalizes(f).length > 0).map((f) => f.rel)
    expect(sites.sort()).toEqual([CONFIG_GATE, THE_RESOLVER].sort())
  })

  it('기만 코드포인트 집합을 정의하는 곳은 술어 모듈뿐이다 (B-129)', () => {
    // 라운드80 이 세 복제를 찾았다 — `file-inventory` · `envelope` · `display`.
    // 셋의 **이스케이프 표기는 다르지만 집합은 같아야** 한다. 갈리면 한쪽만 고쳐진다.
    expect(trees.filter((f) => controlClasses(f).length > 0).map((f) => f.rel)).toEqual([THE_PREDICATE])
  })

  /**
   * 셋은 이미 해석된 호스트끼리 맞는지 보는 자리다 — 승인 창 · `Vetted` · 전송 표. 여기에 하나가 더 생기면 요청의 이름으로
   * 호스트를 고르는 둘째 해석기인지부터 본다. 이름만 보므로 호스트가 아닌 `id` 를 견주어도 문다 — 그때는 목록에 더한다. 이름과 견주는 자리는 `sameHostId` 를 부른다.
   */
  it('인벤토리 밖에서 host id 를 === 로 견주는 자리는 셋이다 (F287)', () => {
    expect(trees.flatMap((f) => idComparisons(f).map(() => f.rel)).sort()).toEqual([
      'core/src/approve/grant.ts',
      'core/src/policy/vet.ts',
      'core/src/transfer/ticket.ts',
    ])
  })

  /** 색인은 모양이 여럿이라(`Map` · 객체 · `find`) 모양 대신 재료를 센다 — 호스트 목록이 없으면 색인도 못 만든다. */
  it('호스트 목록을 꺼내는 자리는 정해져 있다 (F287)', () => {
    const outside = trees.filter((f) => f.rel !== THE_RESOLVER && f.rel !== CONFIG_GATE)
    expect(outside.flatMap((f) => reads(f, 'hosts').map(() => f.rel)).sort()).toEqual([
      'core/src/config/load.ts',
      'core/src/transfer/local.ts',
      'mcp-server/src/server.ts',
      'mcp-server/src/trust-cli.ts',
      'mcp-server/src/trust-cli.ts',
    ])
    expect(trees.flatMap((f) => takes(f, 'inventory', 'list').map(() => f.rel))).toEqual([])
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
    // `src` 만이다. 테스트는 "NFKC 였다면 접힌다" 를 **단언**하는데 그건 원하는 문서다. 부르는 꼴이 아니라 이름을 찾는다 —
    // 이름을 변수에 담아 넘기면 `normalize('NFK…')` 는 어디에도 없다.
    const offenders = trees.filter((f) => stringTexts(f).some((t) => /^NFK[CD]$/u.test(t.text))).map((f) => f.rel)
    expect(offenders).toEqual([])
  })

  it('가드가 실제로 문다 (탐지기 자기 검사)', () => {
    // 위 검사들이 어떤 문자열에도 반응하지 않는 무딘 정규식이면 전부 공허하다.
    const fake = "const host = 'x'; if (hostRef.startsWith(prefix)) {}"
    expect(/\b(host\w*|name)\s*\.\s*(includes|startsWith|endsWith|indexOf)\s*\(/i.test(fake)).toBe(true)
  })

  const fake = (...rows: string[]): Src => parse('core/src/fake.ts', rows.join(';\n'))
  const lines = (nodes: ts.Node[], s: Src): number[] => nodes.map((n) => lineOf(s, n))

  it('제어문자 클래스의 여러 표기를 물고, 인용과 다른 클래스는 안 문다 (F139)', () => {
    const defs = [
      String.raw`const a = /[\p{Cc}\p{Cf}]/gu`,
      String.raw`const b = /\p{Cc}/u`,
      String.raw`const c = /[^\P{Control}]|\p{gc=Format}/u`,
      String.raw`const d = /[\x00-\x1f\x7f]/`,
      String.raw`const e = /[\u0000-\u001F]/`,
      String.raw`const f = /[\u{0}-\u{1f}]/u`,
      String.raw`const g = new RegExp('[\\p{Cc}]', 'u')`,
      String.raw`const h = RegExp("[\\x00-\\x1f]")`,
      String.raw`const i = '[\x00-\x1f]'`,
      String.raw`const j = /\p{Default_Ignorable_Code_Point}/u`,
      String.raw`const k = /[\x7f-\x9f]/`,
    ]
    const benign = [
      String.raw`/* 라운드28 이 세운 \p{Cc}\p{Cf} 집합 */ 0`,
      String.raw`const m = /[\p{Co}\p{Cn}]/u`,
      String.raw`const n = /\p{Surrogate}/u`,
      String.raw`const o = /[\u0590-\u08ff]/u`,
      String.raw`const p = /[a-z0-9]-\d/`,
      String.raw`const q = '줄\n- 항목'`,
    ]
    expect(controlClasses(fake(...defs, ...benign))).toEqual(defs.map((_, i) => i + 1))
  })

  it('정규화의 여러 꼴을 물고, 경로 정규화는 안 문다 (F139)', () => {
    const s = fake(
      "id.normalize('NFC')",
      'id.normalize(FORM)',
      'id.normalize()',
      "id['normalize']('NFC')",
      "String.prototype.normalize.call(id, 'NFC')",
      'const { normalize } = id',
      'path.posix.normalize(p)',
      'path.win32.normalize(p)',
      'path.normalize(p)',
      // 이름이 `path` 인 문자열을 정규화하는 꼴이다.
      "path.normalize('NFC')",
    )
    expect(lines(normalizes(s), s)).toEqual([1, 2, 3, 4, 5, 6, 10])
  })

  it('host id 비교를 물고, 있는지만 묻는 것과 술어 호출은 안 문다 (F287)', () => {
    const s = fake(
      'cfg.hosts.find((h) => h.id === name)',
      'want == host.config.id',
      "(h['id']) !== want",
      'hostId === other',
      'hostId === undefined',
      'null !== h.id',
      'sameHostId(h.id, name)',
      'h.port === port',
    )
    expect(lines(idComparisons(s), s)).toEqual([1, 2, 3, 4])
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
