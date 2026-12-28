import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { TRANSFER_ABORTED_CLEANUP_MS } from '../src/transfer/limits.js'
import { collect, PACKAGES, tsFilesUnder } from './helpers/source-walk.js'
import { lineOf, parse, reads, refersTo, type Src, stringTexts, takes, walk } from './helpers/ts-ast.js'

/**
 * **구조 메타테스트 — 스펙 §10-1 T4 의 빈칸 넷 ([B-157]).**
 *
 * T4 여섯 줄 중 폐쇄 유니온(`register.test.ts`)과 stdout(린트 + `cli-smoke`)만 있었다.
 * 여기가 나머지 넷이다: 불변조건 7(core 의 MCP 의존) · `resolve()` 호출 사이트 ·
 * 어댑터 실행 사이트 · `Vetted` 위조 캐스트. 1-C 가 **전송의 문**을 더했고(전송 설계 §11), 그 뒤에 터널의 문 · 인용기 ·
 * 비밀번호 인증이 붙었다(B-180).
 *
 * **정규식이 아니라 TypeScript AST 를 걷는다.** 주석과 문자열이 저절로 빠지고,
 * `Promise<Vetted>` 같은 정상 제네릭과 `<Vetted>op` 단언을 가를 수 있다. `typescript` 는
 * 이미 루트 devDependency 다 — 스펙이 적은 `dependency-cruiser` 를 들이지 않는다(라운드96 Part B).
 *
 * **탐지기는 "호출" 이 아니라 "꺼냄" 을 센다**(라운드99 G1·G2). 초판은 `a.b(…)` 꼴의 직접 호출만
 * 봐서 `a!.b()` · `(0, a.b)()` · `a['b']()` · `.call`/`.bind` · `const { b } = a` · `core.f()` 가 전부
 * 지나갔다. 그 우회들은 하나같이 **멤버 접근이나 구조 분해를 한 번 지난다** — 그래서 접근을 세면
 * 한꺼번에 닫힌다. 이름을 보기 전에 괄호 · `!` · 단언 · 쉼표식을 벗긴다. 단언 대상 타입은 **부분트리
 * 전체**를 보고(`Readonly<Vetted>` · `Vetted & X` · `[Vetted]` · `(any)` · `{ v: any }` — G3), 별칭은
 * 타입 별칭 표와 파일별 import 별칭으로 따라간다.
 *
 * **이건 봉인이 아니라 마찰이다.** `resolver-singleton.test.ts` 와 같은 정직함을 적용한다 — 다음은
 * 이 가드를 지난다: 조립한 지정자(`'@model' + 'contextprotocol/server'`) · 제네릭 세탁
 * (`function f<T>(x: unknown): T { return x as T }`) · **`as never` 세탁**(`const v: Vetted = op as never` —
 * `server.ts` 가 SDK 스키마 타입에 `as never` 를 정당하게 쓰므로 막지 않는다) · `typeof v` 타입 질의 ·
 * 계산된 구조 분해 키(`{ ['adapter']: a }`) · 조립한 속성 이름(`{ ['pass' + 'word']: x }`). 진짜 경계는 런타임이다 — `Vetted` 는 모듈 private WeakMap,
 * 실행은 파이프라인 단일 진입점. 이 파일은 **그 경계를 우회하는 가장 싼 길**을 빨갛게 만든다.
 */

const SELF = fileURLToPath(import.meta.url)

const load = (sub: 'src' | 'test'): Src[] =>
  collect(sub, [SELF]).map((f) => parse(f.rel, readFileSync(f.full, 'utf8')))

/** 이름이 나오는 자리 전부. 꺼내든 객체에 싣든 문자열 열쇠로 적든 센다. 주석과 글 속의 낱말은 세지 않는다. */
function names(s: Src, name: string): ts.Node[] {
  const out: ts.Node[] = []
  walk(s.sf, (n) => {
    if ((ts.isIdentifier(n) || ts.isStringLiteralLike(n)) && n.text === name) out.push(n)
  })
  return out
}

/** 식별자 `name` 이 나오는 자리를 종류로 가른다 — 정의 · import · export · 그 밖의 쓰임. */
function identifierUses(s: Src, name: string): string[] {
  const out: string[] = []
  walk(s.sf, (n) => {
    if (!ts.isIdentifier(n) || n.text !== name) return
    const p = n.parent
    const kind =
      ts.isFunctionDeclaration(p) && p.name === n
        ? 'def'
        : ts.isImportSpecifier(p)
          ? 'import'
          : ts.isExportSpecifier(p)
            ? 'export'
            : 'use'
    out.push(`${s.rel} ${kind}`)
  })
  return out
}

/** 노드를 감싼 이름 있는 함수들 — 안쪽부터. */
function enclosingFunctions(n: ts.Node): string[] {
  const out: string[] = []
  for (let p: ts.Node | undefined = n.parent; p !== undefined; p = p.parent) {
    if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) && p.name !== undefined) out.push(p.name.getText())
    else if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isVariableDeclaration(p.parent)) {
      out.push(p.parent.name.getText())
    }
  }
  return out
}

/**
 * 사이트의 이름. **감싼 함수 중 하나라도 허용 집합에 있으면 그 이름**이다 — 허용 함수 안의 내부
 * 헬퍼가 오탐이 되지 않게(라운드99 FP1). 없으면 가장 안쪽 이름, 최상위면 `<top>`.
 */
function siteOf(rel: string, n: ts.Node, allowed: ReadonlySet<string>): string {
  const chain = enclosingFunctions(n)
  const hit = chain.find((f) => allowed.has(`${rel} ${f}`))
  return `${rel} ${hit ?? chain[0] ?? '<top>'}`
}

/**
 * **모듈 지정자 전부** — 정적 `import`/`export … from` · `import type` · 부수효과 `import 'x'` ·
 * `import()` · `require()` · `import x = require()` · 타입 위치의 `import('x').T`.
 * 하나라도 빠지면 그 형태로 우회된다.
 */
function moduleSpecifiers(s: Src): { spec: string; line: number }[] {
  const out: { spec: string; line: number }[] = []
  walk(s.sf, (n) => {
    let lit: ts.Node | undefined
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier !== undefined) {
      lit = n.moduleSpecifier
    } else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference)) {
      lit = n.moduleReference.expression
    } else if (
      ts.isCallExpression(n) &&
      (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(n.expression) && n.expression.text === 'require'))
    ) {
      lit = n.arguments[0]
    } else if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument)) {
      lit = n.argument.literal
    }
    if (lit !== undefined && ts.isStringLiteralLike(lit)) out.push({ spec: lit.text, line: lineOf(s, lit) })
  })
  return out
}

/** `x as T` 와 `<T>x` 의 대상 타입. */
function assertionTypes(s: Src): { type: ts.TypeNode; line: number }[] {
  const out: { type: ts.TypeNode; line: number }[] = []
  walk(s.sf, (n) => {
    if (ts.isAsExpression(n) || ts.isTypeAssertionExpression(n)) out.push({ type: n.type, line: lineOf(s, n) })
  })
  return out
}

/** 타입 부분트리가 부르는 이름 전부 — 오른쪽 끝 이름이다(`Vetted` · `vet.Vetted` · `import('x').Vetted`). */
function typeNames(t: ts.Node): string[] {
  const out: string[] = []
  const right = (q: ts.EntityName): string => (ts.isIdentifier(q) ? q.text : q.right.text)
  walk(t, (n) => {
    if (ts.isTypeReferenceNode(n)) out.push(right(n.typeName))
    else if (ts.isImportTypeNode(n) && n.qualifier !== undefined) out.push(right(n.qualifier))
    else if (ts.isExpressionWithTypeArguments(n)) {
      const e = n.expression
      if (ts.isIdentifier(e)) out.push(e.text)
      else if (ts.isPropertyAccessExpression(e)) out.push(e.name.text)
    }
  })
  return out
}

/**
 * `Vetted` 를 담는 타입 이름의 닫힘 — `type W = Vetted` · `interface X extends Vetted {}` 를 따라간다.
 * 그 이름으로의 단언도 위조다.
 */
function vettedNames(files: readonly Src[]): Set<string> {
  const names = new Set(['Vetted'])
  for (let grew = true; grew; ) {
    grew = false
    for (const f of files) {
      walk(f.sf, (n) => {
        const name =
          ts.isTypeAliasDeclaration(n) && typeNames(n.type).some((x) => names.has(x))
            ? n.name.text
            : ts.isInterfaceDeclaration(n) &&
                (n.heritageClauses ?? []).some((h) => typeNames(h).some((x) => names.has(x)))
              ? n.name.text
              : undefined
        if (name !== undefined && !names.has(name)) {
          names.add(name)
          grew = true
        }
      })
    }
  }
  return names
}

/** 이 파일이 그 이름들을 **다른 이름으로** 들여왔는가(`import type { Vetted as V }`). */
function importAliases(s: Src, names: ReadonlySet<string>): Set<string> {
  const out = new Set<string>()
  walk(s.sf, (n) => {
    if (ts.isImportSpecifier(n) && names.has((n.propertyName ?? n.name).text)) out.add(n.name.text)
  })
  return out
}

function vettedAssertions(s: Src, names: ReadonlySet<string>): number[] {
  const local = new Set([...names, ...importAliases(s, names)])
  return assertionTypes(s)
    .filter((a) => typeNames(a.type).some((x) => local.has(x)))
    .map((a) => a.line)
}

function anyAssertions(s: Src): number[] {
  return assertionTypes(s)
    .filter((a) => {
      let hit = false
      walk(a.type, (n) => {
        if (n.kind === ts.SyntaxKind.AnyKeyword) hit = true
      })
      return hit
    })
    .map((a) => a.line)
}

const SRC = load('src')
const TEST = load('test')
const CORE_SRC = SRC.filter((f) => f.rel.startsWith('core/'))
const CORE_ALL = [...CORE_SRC, ...TEST.filter((f) => f.rel.startsWith('core/'))]
const VETTED_NAMES = vettedNames(SRC)

/** `@sentinel-ssh/mcp-server` 거나, 상대 경로로 그 패키지 안을 가리키는가. */
const MCP_SERVER_DIR = path.join(PACKAGES, 'mcp-server')
const isForbiddenForCore = (fromRel: string, spec: string): boolean => {
  if (spec.startsWith('@modelcontextprotocol/')) return true
  if (spec === '@sentinel-ssh/mcp-server' || spec.startsWith('@sentinel-ssh/mcp-server/')) return true
  if (spec.startsWith('.')) {
    const target = path.resolve(PACKAGES, path.dirname(fromRel), spec)
    return target === MCP_SERVER_DIR || target.startsWith(MCP_SERVER_DIR + path.sep)
  }
  return false
}

describe('열거가 공허하지 않다', () => {
  it('src 와 core 를 실제로 읽는다', () => {
    expect(SRC.length).toBeGreaterThan(20)
    expect(CORE_SRC.length).toBeGreaterThan(10)
    expect(new Set(SRC.map((f) => f.rel.split('/')[0]))).toEqual(new Set(['core', 'mcp-server']))
  })

  /** **라운드99 G4.** `.ts` 만 세면 `.mts` 하나로 모든 구조 가드가 눈먼다 — tsc 는 넷을 다 컴파일한다. */
  it('열거가 tsc 가 컴파일하는 확장자 넷을 전부 본다', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sentinel-walk-'))
    try {
      for (const f of ['a.ts', 'b.mts', 'c.cts', 'd.tsx', 'e.js', 'f.d.ts', 'g.json']) writeFileSync(path.join(dir, f), '')
      expect(tsFilesUnder(dir).map((f) => path.basename(f)).sort()).toEqual(['a.ts', 'b.mts', 'c.cts', 'd.tsx', 'f.d.ts'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

/**
 * **불변조건 7 — `packages/core` 는 MCP 에 의존하지 않는다.**
 *
 * 이 게이트가 없을 때 그것을 막는 것은 **아무것도 없었다** — npm workspaces 가 의존을 루트로
 * 끌어올려서 `packages/core` 에서도 `require.resolve('@modelcontextprotocol/server')` 가
 * **해석된다**(라운드96 실측). `package.json` 에 적지 않아도 import 한 줄이 돈다.
 */
describe('불변조건 7 — core 는 MCP 를 모른다', () => {
  it('core 의 src·test 어디에도 MCP 나 mcp-server 를 가리키는 모듈 지정자가 없다', () => {
    const hits = CORE_ALL.flatMap((f) =>
      moduleSpecifiers(f)
        .filter((m) => isForbiddenForCore(f.rel, m.spec))
        .map((m) => `${f.rel}:${String(m.line)} ${m.spec}`),
    )
    expect(hits).toEqual([])
  })

  /**
   * 지정자 검사는 `createRequire(import.meta.url)('@sentinel-ssh/mcp-server')` 같은 **간접 적재**를
   * 못 본다 — 문자열이 `require`·`import` 의 인자가 아니기 때문이다(라운드99 G5). core 의 **제품
   * 코드**에는 그 이름들이 문자열로 나올 이유가 없으므로 문자열 조각 전부를 본다. 테스트는 뺀다 —
   * 문서 게이트가 다른 패키지의 경로를 문자열로 다룬다.
   */
  it('core 의 제품 코드에 MCP · mcp-server 를 가리키는 문자열이 없다', () => {
    const hits = CORE_SRC.flatMap((f) =>
      stringTexts(f)
        .filter((l) => l.text.includes('@modelcontextprotocol/') || isForbiddenForCore(f.rel, l.text))
        .map((l) => `${f.rel}:${String(l.line)}`),
    )
    expect(hits).toEqual([])
  })

  it('core 의 package.json 이 MCP 나 mcp-server 에 의존하지 않는다', () => {
    const pkg = JSON.parse(readFileSync(path.join(PACKAGES, 'core', 'package.json'), 'utf8')) as Record<
      string,
      unknown
    >
    const deps = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap((k) =>
      Object.keys((pkg[k] ?? {}) as Record<string, unknown>),
    )
    expect(deps.length, 'core 의 의존을 하나도 못 읽었다 — 유도가 공허하다').toBeGreaterThan(0)
    expect(deps.filter((d) => isForbiddenForCore('core/package.json', d))).toEqual([])
  })
})

/**
 * **`resolve()` 호출 사이트 (스펙 §5-5 · T4 셋째 줄).**
 *
 * 스펙은 "`pipeline.ts` 에서만 호출된다(메타테스트)" 라고 적었지만 **그 메타테스트는 없었고**,
 * 1-T 가 둘째 사이트를 더했다 — 터널 열기(`server.ts` 의 `openTunnelOp`)다. 터널은 파이프라인
 * 밖의 전용 경로라 **설계상 정당하다**(1-T Task 7b). 1-C 의 전송(`runTransfer`)이 셋째이고 까닭이 같다.
 * 허용 집합은 **함수 단위**다. 넷째가 생기면 여기가 빨개진다 — 그 자리가 C1 의 "두 번째 해석 경로" 가
 * 자라는 곳이다.
 */
describe('resolve() 는 정해진 세 자리에서만 부른다', () => {
  const ALLOWED = new Set([
    'core/src/pipeline.ts runInSlot',
    'core/src/transfer/run.ts runTransfer',
    'mcp-server/src/server.ts openTunnelOp',
  ])

  it('inventory.resolve 를 꺼내는 자리가 허용 집합과 정확히 같다', () => {
    const sites = SRC.flatMap((f) => takes(f, 'inventory', 'resolve').map((n) => siteOf(f.rel, n, ALLOWED)))
    expect(sites.sort()).toEqual([...ALLOWED].sort())
  })
})

/**
 * **어댑터 실행 사이트 (T4 둘째 줄 · 불변조건 1).**
 *
 * T4 는 "핸들러 본문에 `adapter.*` 직접 호출 0건" 이라고 적었다. 이 코드에서 핸들러는 툴이
 * 들지 않는다 — `ToolDef` 에 `handler` 가 없고 등록기가 `policy` 로부터 만든다. 지켜야 할
 * 성질은 더 좁고 더 강하다: **어댑터를 꺼내 실행하는 곳은 `pipeline.ts` 하나뿐이다.** 거기서만
 * `audit.begin` 이 실행보다 앞선다(불변조건 1). 그리고 어댑터를 **만드는** 곳은 부팅 배선
 * (`server.ts`) 하나뿐이다.
 *
 * `.adapter` 를 꺼내는 자리를 따로 센다 — 그래서 `const a = deps.adapter; a.exec()` 같은 별칭도
 * 닫힌다(꺼냄이 하나 더 생긴다).
 */
describe('어댑터는 파이프라인만 꺼내 실행하고, 부팅만 만든다', () => {
  const at = (f: Src, n: ts.Node): string => `${f.rel}:${String(lineOf(f, n))}`

  it('.adapter 를 꺼내는 자리는 core/src/pipeline.ts 에 정확히 하나다', () => {
    const hits = SRC.flatMap((f) => reads(f, 'adapter').map((n) => at(f, n)))
    expect(hits.length, hits.join(' · ')).toBe(1)
    expect(hits[0]?.startsWith('core/src/pipeline.ts:')).toBe(true)
  })

  it('어댑터의 exec 를 꺼내는 자리는 core/src/pipeline.ts 에 정확히 하나다', () => {
    const hits = SRC.flatMap((f) => takes(f, 'adapter', 'exec').map((n) => at(f, n)))
    expect(hits.length, hits.join(' · ')).toBe(1)
    expect(hits[0]?.startsWith('core/src/pipeline.ts:')).toBe(true)
  })

  /**
   * 호출이 아니라 **식별자**를 센다 — `core.createSsh2Adapter()` · `(createSsh2Adapter)()` ·
   * `import { createSsh2Adapter as mk }` 가 전부 그 이름을 한 번 지난다(라운드99 G2).
   */
  it('createSsh2Adapter 는 정의 · 재수출 · 부팅의 import 와 한 번의 쓰임에만 나온다', () => {
    const uses = SRC.flatMap((f) => identifierUses(f, 'createSsh2Adapter'))
    expect(uses.sort()).toEqual([
      'core/src/index.ts export',
      'core/src/ssh/exec.ts def',
      'mcp-server/src/server.ts import',
      'mcp-server/src/server.ts use',
    ])
  })
})

/** `export * from` · `export * as ns from` — 이름을 적지 않고 전부 내보낸다. */
function starExports(s: Src): number[] {
  const out: number[] = []
  walk(s.sf, (n) => {
    if (ts.isExportDeclaration(n) && (n.exportClause === undefined || ts.isNamespaceExport(n.exportClause))) out.push(lineOf(s, n))
  })
  return out
}

/** 지정자가 ssh2 를 가리키는가 — 깊은 경로(`ssh2/lib/…`)도 같은 문이다. */
const isSsh2 = (spec: string): boolean => spec === 'ssh2' || spec.startsWith('ssh2/')
/** 로컬 파일을 직접 만질 수 있는 내장 모듈인가. */
const isFs = (spec: string): boolean => /^(?:node:)?fs(?:\/promises)?$/u.test(spec)
/** 소켓을 직접 열 수 있는 내장 모듈인가. */
const isNetwork = (spec: string): boolean => /^(?:node:)?(?:net|tls|dgram|http|https|http2)$/u.test(spec)
const filesImporting = (files: readonly Src[], pred: (spec: string) => boolean): string[] =>
  files.filter((f) => moduleSpecifiers(f).some((m) => pred(m.spec))).map((f) => f.rel)

/**
 * **전송의 문 (설계 §11 · 불변조건 1 · 8).**
 *
 * `.sftp` 만 세면 `client.subsys('sftp')` 가 같은 서브시스템을 연다. 그래서 ssh2 를 쓸 수 있는 파일을 먼저 가두고, 채널을 여는
 * 다른 문과 경로로 읽고 쓰는 편의 메서드를 센다 — `fastPut` 은 승인한 버퍼 대신 로컬 파일을 다시 읽고, `writeFile` 은 임시 이름을
 * 거치지 않는다. **순서는 여기서 보지 않는다** — `transfer-loopback.test.ts` 가 서버 쪽에서 센다.
 */
describe('전송은 정해진 문으로만 원격에 닿는다', () => {
  const RUN = 'core/src/transfer/run.ts runTransfer'
  const ONLY_RUN = new Set([RUN])
  const SFTP = 'core/src/ssh/sftp.ts'
  const SSH2_FILES = ['core/src/ssh/client.ts', 'core/src/ssh/exec.ts', 'mcp-server/src/cli.ts']
  const inTransfer = (rel: string): boolean => rel.startsWith('core/src/transfer/')
  /** ssh2 클라이언트를 손에 쥐는 파일들. 연결 배선은 ssh2 를 가리키지 않고도 클라이언트를 받는다. */
  const HOLDS_CLIENT = new Set([...SSH2_FILES, 'core/src/ssh/connect.ts', 'core/src/ssh/tunnel-connect.ts', SFTP])
  const at = (files: readonly Src[], prop: string): string[] => files.flatMap((f) => reads(f, prop).map(() => f.rel))

  it('아래에서 이름으로 부르는 파일이 전부 있다 — 옮겨 가면 「0」 이 공허해진다', () => {
    const rels = SRC.map((f) => f.rel)
    expect(rels).toEqual(expect.arrayContaining([...HOLDS_CLIENT]))
    expect(rels.filter(inTransfer).length).toBeGreaterThan(3)
  })

  it('ssh2 를 가리키는 파일은 셋이다', () => {
    expect(filesImporting(SRC, isSsh2).sort()).toEqual(SSH2_FILES)
  })

  /** 원시 소켓은 `transfer.begin` 도 호스트키 검증도 지나지 않는다. `import type` 도 센다. */
  it('네트워크 모듈을 가리키는 파일은 여섯이고 전송은 없다', () => {
    expect(filesImporting(SRC, isNetwork).sort()).toEqual([
      'core/src/config/schema.ts',
      'core/src/ssh/client.ts',
      'core/src/ssh/tunnel-connect.ts',
      'core/src/tunnel/net-server.ts',
      'core/src/tunnel/open.ts',
      'mcp-server/src/trust-cli.ts',
    ])
  })

  it('.sftp 를 꺼내는 자리는 어댑터에 하나다', () => {
    expect(at(SRC, 'sftp')).toEqual([SFTP])
  })

  it.each([
    'subsys',
    'shell',
    'forwardIn',
    'openssh_forwardInStreamLocal',
    'openssh_forwardOutStreamLocal',
    'fastPut',
    'fastGet',
    'createReadStream',
    'createWriteStream',
    'appendFile',
  ])('%s 는 src 어디에서도 꺼내지 않는다', (door) => {
    expect(at(SRC, door)).toEqual([])
  })

  it.each(['readFile', 'writeFile'])('%s 는 클라이언트를 쥔 파일과 전송에서 꺼내지 않는다', (door) => {
    expect(at(SRC.filter((f) => HOLDS_CLIENT.has(f.rel) || inTransfer(f.rel)), door)).toEqual([])
  })

  /**
   * 로컬 파일은 주입된 `LocalFs` 로만 만진다 — 판정한 fd 와 다른 파일을 경로로 다시 여는 길을 없앤다. 전송은 동기 함수를 쓰므로
   * 위의 두 이름만으로는 `*Sync` 가 지나간다. 그래서 이름보다 먼저 모듈을 가둔다.
   */
  it('전송에서 fs 를 가리키는 파일은 local.ts 하나다', () => {
    expect(filesImporting(SRC.filter((f) => inTransfer(f.rel) || f.rel === SFTP), isFs)).toEqual(['core/src/transfer/local.ts'])
  })

  /** `local.ts` 안에서는 이름으로 센다. 이름만 들여와 부르는 것은 꺼냄이 아니므로 식별자로 센다. */
  it.each(['readFile', 'writeFile', 'appendFile', 'copyFile', 'cp'].flatMap((n) => [n, `${n}Sync`]).concat('openAsBlob'))(
    '%s 는 전송에 나오지 않는다',
    (name) => {
      expect(SRC.filter((f) => inTransfer(f.rel)).flatMap((f) => [...identifierUses(f, name), ...at([f], name)])).toEqual([])
    },
  )

  /** `takes(f, 'adapter', 'exec')` 는 `client.exec` 를 일부러 세지 않는다. 전송이 곁에 여는 명령 채널은 여기서 걸린다. */
  it('클라이언트를 쥔 파일과 전송에서 .exec 를 꺼내는 자리는 exec.ts 에 하나다', () => {
    expect(at(SRC.filter((f) => HOLDS_CLIENT.has(f.rel) || inTransfer(f.rel)), 'exec')).toEqual(['core/src/ssh/exec.ts'])
  })

  it('createSsh2TransferAdapter 는 정의 · 재수출 · 부팅의 조립에만 나온다', () => {
    expect(SRC.flatMap((f) => identifierUses(f, 'createSsh2TransferAdapter')).sort()).toEqual([
      'core/src/index.ts export',
      `${SFTP} def`,
      'mcp-server/src/server.ts import',
      'mcp-server/src/server.ts use',
    ])
  })

  it('전송 어댑터는 runTransfer 가 한 번 꺼내고, 두 방향도 거기서 한 번씩이다', () => {
    const sites = (find: (f: Src) => ts.Node[]): string[] => SRC.flatMap((f) => find(f).map((n) => siteOf(f.rel, n, ONLY_RUN)))
    expect(sites((f) => reads(f, 'transferAdapter'))).toEqual([RUN])
    expect(sites((f) => takes(f, 'transferAdapter', 'upload'))).toEqual([RUN])
    expect(sites((f) => takes(f, 'transferAdapter', 'download'))).toEqual([RUN])
  })

  /** 이름을 적지 않는 재수출은 위아래의 식별자 셈을 전부 비켜 간다. */
  it('src 에 export * 가 없다', () => {
    expect(SRC.flatMap((f) => starExports(f).map((l) => `${f.rel}:${String(l)}`))).toEqual([])
  })

  /** 표가 하나 더 나오면 `transfer.begin` 하나에 원격 전송이 둘이 된다. 재수출하면 기록 없이도 표가 생긴다. */
  it('issueTicket 은 정의 하나 · import 하나 · 호출 하나다', () => {
    expect(SRC.flatMap((f) => identifierUses(f, 'issueTicket')).sort()).toEqual([
      'core/src/transfer/run.ts import',
      'core/src/transfer/run.ts use',
      'core/src/transfer/ticket.ts def',
    ])
  })

  /** 표를 바꾸는 쪽도 나가지 않는다. 쓰임 둘은 어댑터의 두 방향이다. */
  it('redeemTicket 은 정의 하나 · 어댑터의 import 하나와 쓰임 둘이다', () => {
    expect(SRC.flatMap((f) => identifierUses(f, 'redeemTicket')).sort()).toEqual([
      `${SFTP} import`,
      `${SFTP} use`,
      `${SFTP} use`,
      'core/src/transfer/ticket.ts def',
    ])
  })

  /** 두 패키지에 있는 두 수다. 뒤집히면 멈추는 서버가 결말을 적기 전에 끝난다. 0.5초는 기록할 시간이다. */
  it('취소된 전송의 정리는 멈추는 서버의 시한 안에 끝난다', () => {
    const cli = SRC.find((f) => f.rel === 'mcp-server/src/cli.ts')?.sf.text ?? ''
    const shutdown = Number(/^const SHUTDOWN_MS = ([\d_]+)\r?$/mu.exec(cli)?.[1]?.replaceAll('_', ''))
    expect(TRANSFER_ABORTED_CLEANUP_MS + 500).toBeLessThanOrEqual(shutdown)
  })
})

/**
 * **터널의 문 (F108 · F317).** 터널에는 `begin` 도 `execute` 도 없어서 위의 셈이 하나도 걸리지 않는다. 감사 없는 `forwardOut` 과
 * `allowOpen` 을 거치지 않은 목적지는 여기서만 빨갛다. `openTunnel` 은 받은 튜플을 그대로 믿으므로(타입은 구조일 뿐이다) 부르는
 * 자리를 하나로 묶고, 그 자리가 튜플을 얻는 함수도 센다.
 *
 * `allowOpen` 은 **읽는 코드**를 센다. 이름을 글로 찾던 셈은 거부 문장과 툴 설명에 그 낱말이 있어, 읽는 줄을 지워도 초록이었다.
 */
describe('터널은 정해진 문으로만 열린다', () => {
  const OPEN = 'core/src/tunnel/open.ts'
  const RESOLVE = 'core/src/tunnel/resolve.ts'

  it('forwardOut 을 꺼내는 자리는 open.ts 에 하나다', () => {
    expect(SRC.flatMap((f) => reads(f, 'forwardOut').map(() => f.rel))).toEqual([OPEN])
  })

  it.each([
    ['openTunnel', OPEN],
    ['resolveAllowedResource', RESOLVE],
  ])('%s 는 정의 · 재수출 · 배선의 import 와 한 번의 쓰임에만 나온다', (name, def) => {
    expect(SRC.flatMap((f) => identifierUses(f, name)).sort()).toEqual([
      'core/src/index.ts export',
      `${def} def`,
      'mcp-server/src/server.ts import',
      'mcp-server/src/server.ts use',
    ])
  })

  it('allowOpen 을 읽는 자리는 스키마 말고는 resolve.ts 에 하나다', () => {
    const readers = SRC.filter((f) => f.rel !== 'core/src/config/schema.ts').flatMap((f) => reads(f, 'allowOpen').map(() => f.rel))
    expect(readers).toEqual([RESOLVE])
  })
})

/** `new Client()` · `new ssh2.Client()`. 이름을 바꿔 들여온 것은 못 본다 — ssh2 를 가리키는 파일의 집합이 그 바깥을 막는다. */
function newClients(s: Src): string[] {
  const out: string[] = []
  walk(s.sf, (n) => {
    if (ts.isNewExpression(n) && refersTo(n.expression, 'Client')) out.push(s.rel)
  })
  return out
}

it('ssh2 의 Client 는 제품 배선과 호스트키 수집에서 하나씩만 만든다 (F108)', () => {
  expect(SRC.flatMap(newClients).sort()).toEqual(['core/src/ssh/client.ts', 'mcp-server/src/cli.ts'])
})

/**
 * 셸 작은따옴표 인용으로 보이는 줄 — 값을 `'` 로 감싼 템플릿 · 홀로 선 `'` · 닫고 다시 여는 이스케이프.
 * 사람이 읽는 글에서 이름을 `'` 로 감싸도 문다. 그 자리는 `forMessage` 가 할 일이다.
 */
function singleQuoters(s: Src): number[] {
  const out = new Set<number>()
  for (const { text, line } of stringTexts(s)) if (text === "'" || /'(?:\\'|"'")'/u.test(text)) out.add(line)
  walk(s.sf, (n) => {
    if (!ts.isTemplateExpression(n)) return
    let before = n.head.text
    for (const { literal } of n.templateSpans) {
      if (before.endsWith("'") && literal.text.startsWith("'")) out.add(lineOf(s, n))
      before = literal.text
    }
  })
  return [...out].sort((a, b) => a - b)
}

/** **불변조건 8.** 와이어를 만드는 인용이 둘이면 한쪽만 고쳐진다. */
it('작은따옴표로 인용하는 코드는 quote.ts 에만 있다 (F108)', () => {
  expect(SRC.filter((f) => singleQuoters(f).length > 0).map((f) => f.rel)).toEqual(['core/src/wire/quote.ts'])
})

/**
 * **불변조건 6 — 비밀번호 인증의 코드 경로가 없다 (F109).** 스키마는 설정에 적힌 비밀번호를 거부할 뿐이라, 연결 코드가 다른 곳에서
 * 얻은 값을 ssh2 에 넘기는 것은 보지 못한다. ssh2 가 비밀번호를 받는 이름을 센다.
 */
describe('불변조건 6 — 비밀번호를 받는 이름이 제품 코드에 없다', () => {
  /** 감사 기록에서 가릴 이름의 목록이다. 인증이 아니다. */
  const REDACT = 'core/src/audit/redact.ts'

  it.each(['password', 'passphrase', 'tryKeyboard', 'keyboard-interactive', 'authHandler'])('%s', (name) => {
    expect(SRC.filter((f) => f.rel !== REDACT).flatMap((f) => names(f, name).map((n) => `${f.rel}:${String(lineOf(f, n))}`))).toEqual([])
  })

  it('그 셈이 실제로 읽는다 — 뺀 파일에는 있다', () => {
    expect(SRC.filter((f) => names(f, 'password').length > 0).map((f) => f.rel)).toEqual([REDACT])
  })
})

/**
 * **승인의 답이 드나드는 문 (B-164).** 다시 온 요청의 답을 툴 핸들러가 직접 읽으면 묻지 않은 명령이 돈다 — SDK 는 다시 온 인자가 물었던 것인지
 * 견주지 않는다.
 */
describe('승인의 질문과 답은 정해진 문으로만 드나든다', () => {
  const PARKING = 'mcp-server/src/parking.ts'

  it.each(['requestState', 'inputResponses'])('%s 를 아는 파일은 parking.ts 하나다', (name) => {
    expect(SRC.filter((f) => names(f, name).length > 0).map((f) => f.rel)).toEqual([PARKING])
  })

  it('elicitInput 을 꺼내는 자리는 승인자 셋에 하나씩이다', () => {
    expect(SRC.flatMap((f) => reads(f, 'elicitInput').map(() => f.rel)).sort()).toEqual(
      ['elicit', 'transfer-elicit', 'tunnel-elicit'].map((f) => `mcp-server/src/approver/${f}.ts`),
    )
  })
})

/**
 * **`Vetted` 위조 캐스트 (T4 넷째 줄).**
 *
 * `Vetted` 를 만드는 곳은 `vet()` 하나다(`policy/vet.ts` — WeakMap 에 등록하고 단언으로
 * 브랜드를 붙인다). 그 밖의 `as Vetted` 는 런타임 토큰이 없어 어댑터에서 걸리지만, **타입
 * 검사기를 속여 그 경로까지 가는 코드**가 커밋되는 것을 여기서 막는다.
 *
 * `as any` 는 린트(`@typescript-eslint/no-explicit-any`)도 막지만 `eslint-disable` 한 줄이면
 * 지난다 — 여기는 지시문이 통하지 않는다. 테스트는 뺀다: 위조가 런타임에서 걸리는지를
 * 시험하려면 위조를 써야 한다.
 */
describe('Vetted 는 vet.ts 만 만든다 — as Vetted · as any', () => {
  const VET = 'core/src/policy/vet.ts'

  it('Vetted 를 담는 타입으로의 단언은 vet.ts 에 정확히 하나다', () => {
    const hits = SRC.flatMap((f) => vettedAssertions(f, VETTED_NAMES).map((l) => `${f.rel}:${String(l)}`))
    expect(hits.length, hits.join(' · ')).toBe(1)
    expect(hits[0]?.startsWith(`${VET}:`)).toBe(true)
  })

  it('src 어디에도 any 를 담는 단언이 없다', () => {
    const hits = SRC.flatMap((f) => anyAssertions(f).map((l) => `${f.rel}:${String(l)}`))
    expect(hits).toEqual([])
  })
})

/**
 * **탐지기 자기 검사.** 위 가드가 아무것도 못 무는 무딘 탐지기면 전부 공허하게 초록이다.
 * 라운드99 가 놓쳤다고 보고한 형태가 **전부 여기 한 줄씩** 있다 — 탐지기를 고치는 사람이 그 목록을
 * 지우지 않는 한 회귀가 보인다.
 */
describe('탐지기가 실제로 문다 (자기 검사)', () => {
  /**
   * ⚠ **가짜 소스는 `;\n` 으로 잇는다.** `\n` 만 쓰면 `(` 로 시작하는 줄이 앞줄 호출의 **연장**으로
   * 파싱된다(자동 세미콜론 삽입은 `(` 앞에 끼지 않는다) — 이 파일 초판의 G1 사례가 그렇게 조용히
   * 다른 식을 시험하고 있었다.
   */
  const fake = (text: string): Src => parse('core/src/fake.ts', text)
  const lines = (nodes: ts.Node[], s: Src): number[] => nodes.map((n) => lineOf(s, n))

  it('모듈 지정자 여덟 형태를 전부 읽는다', () => {
    const s = fake(
      [
        "import { a } from 'm1'",
        "import type { B } from 'm2'",
        "import 'm3'",
        "export { c } from 'm4'",
        "const d = await import('m5')",
        "const e = require('m6')",
        "import f = require('m7')",
        "type G = import('m8').G",
        "// import { z } from 'commented'",
      ].join(';\n'),
    )
    expect(moduleSpecifiers(s).map((m) => m.spec)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'])
  })

  it('core 금지 판정이 패키지 이름 · 하위 경로 · 상대 경로를 물고, 정상 지정자는 통과시킨다', () => {
    expect(isForbiddenForCore('core/src/x.ts', '@modelcontextprotocol/server')).toBe(true)
    expect(isForbiddenForCore('core/src/x.ts', '@sentinel-ssh/mcp-server')).toBe(true)
    expect(isForbiddenForCore('core/src/x.ts', '@sentinel-ssh/mcp-server/dist/server.js')).toBe(true)
    expect(isForbiddenForCore('core/src/policy/x.ts', '../../../mcp-server/src/server.js')).toBe(true)
    // 오탐 가드 — core 가 실제로 쓰는 것들.
    expect(isForbiddenForCore('core/src/x.ts', 'ssh2')).toBe(false)
    expect(isForbiddenForCore('core/src/policy/x.ts', '../errors.js')).toBe(false)
    expect(isForbiddenForCore('core/src/x.ts', 'node:path')).toBe(false)
    expect(isForbiddenForCore('core/src/config/x.ts', '..')).toBe(false)
  })

  it('문자열 조각이 간접 적재와 템플릿을 읽는다 (G5)', () => {
    const s = fake(
      [
        "const r = createRequire(import.meta.url)('@sentinel-ssh/mcp-server')",
        "const t = `@modelcontextprotocol/${'server'}`",
        "const p = '../../mcp-server/src/server.js'",
      ].join(';\n'),
    )
    const bad = stringTexts(s).filter((l) => l.text.includes('@modelcontextprotocol/') || isForbiddenForCore('core/src/fake.ts', l.text))
    expect(bad.map((l) => l.line)).toEqual([1, 2, 3])
  })

  it('단언 탐지가 부분트리 · 별칭 · 한정 이름을 물고, 제네릭과 주석은 안 문다 (G3)', () => {
    const s = fake(
      [
        "import type { Vetted as V } from './policy/vet.js'",
        'const a = op as Vetted',
        'const b = op as unknown as Vetted',
        'const c = <Vetted>op',
        'const d = op as (Vetted)',
        'const e = op as V',
        'const f = op as vet.Vetted',
        "const g = op as import('../policy/vet.js').Vetted",
        'const h = op as Vetted & { trace?: string }',
        'const i = op as Readonly<Vetted>',
        'const j = op as [Vetted]',
        'let p: Promise<Vetted> | undefined',
        'const q = new Map<string, Vetted>()',
        '/* const r = op as Vetted */',
        'const s1 = x as any',
        'const s2 = x as (any)',
        'const s3 = x as { v: any }',
        'const s4 = x as any[]',
        'const ok = x as unknown',
      ].join(';\n'),
    )
    expect(vettedAssertions(s, new Set(['Vetted']))).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
    expect(anyAssertions(s)).toEqual([15, 16, 17, 18])
  })

  it('타입 별칭과 interface 가 Vetted 를 담으면 그 이름으로의 단언도 문다', () => {
    const decl = fake(['type W = Vetted', 'interface X extends Vetted { t: 1 }', 'type Y = { v: W }'].join('\n'))
    const names = vettedNames([decl])
    expect([...names].sort()).toEqual(['Vetted', 'W', 'X', 'Y'])
    const use = fake(['const a = op as W', 'const b = op as X', 'const c = op as Y', 'const d = op as Z'].join('\n'))
    expect(vettedAssertions(use, names)).toEqual([1, 2, 3])
  })

  it('꺼냄 탐지가 어댑터 exec 의 우회 형태를 전부 문다 (G2)', () => {
    const s = fake(
      [
        'adapter.exec(h, v, s, o)',
        'deps.adapter.exec(h, v, s, o)',
        'deps.adapter?.exec(h, v, s, o)',
        'adapter!.exec(h)',
        '(adapter.exec)(h)',
        '(0, adapter.exec)(h)',
        "adapter['exec'](h)",
        "deps['adapter'].exec(h)",
        'adapter.exec.call(a, h)',
        'adapter.exec.bind(a)(h)',
        'const { exec } = adapter',
        'const { exec: run } = deps.adapter',
        'client.exec(cmd, cb)',
        '// adapter.exec(h)',
      ].join(';\n'),
    )
    expect(lines(takes(s, 'adapter', 'exec'), s)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  })

  it('.adapter 꺼냄 탐지가 별칭과 구조 분해를 문다 — 둘째 꺼냄이 생긴다', () => {
    const s = fake(
      [
        'const a = deps.adapter',
        'const { adapter } = deps',
        "const b = deps['adapter']",
        'function f({ adapter: x }: D) { return x }',
        'const c = { adapter: createSsh2Adapter(o) }',
        'type T = PipelineDeps["adapter"]',
      ].join(';\n'),
    )
    expect(lines(reads(s, 'adapter'), s)).toEqual([1, 2, 3, 4])
  })

  it('ssh2 와 네트워크 모듈의 지정자를 형태와 무관하게 읽는다', () => {
    const importing = (line: string, pred: (spec: string) => boolean): boolean => filesImporting([fake(line)], pred).length === 1
    for (const line of [
      "import { Client } from 'ssh2'",
      "import type { SFTPWrapper } from 'ssh2'",
      "import 'ssh2'",
      "const { SFTP } = require('ssh2/lib/protocol/SFTP.js')",
      "type C = import('ssh2').Client",
    ]) {
      expect(importing(line, isSsh2), line).toBe(true)
      expect(importing(line, isNetwork), line).toBe(false)
    }
    for (const line of ["import net from 'node:net'", "const n = await import('net')", "require('tls')", "import type { Socket } from 'node:net'", "import 'node:http2'"]) {
      expect(importing(line, isNetwork), line).toBe(true)
    }
    // 오탐 가드.
    for (const line of ["import path from 'node:path'", "import x from './net.js'", "import y from './ssh2.js'", "import z from 'ssh2-streams'"]) {
      expect([importing(line, isSsh2), importing(line, isNetwork)], line).toEqual([false, false])
    }
  })

  it('문의 꺼냄이 직접 호출 · 대괄호 · 구조 분해를 물고, 이름이 다른 것은 안 문다', () => {
    const s = fake(
      [
        "client.subsys('sftp', cb)",
        "c['fastPut'](a, b, cb)",
        'const { fastGet } = sftp',
        'sftp.readFile(p, cb)',
        'const { writeFile } = sftp',
        "c.exec('id', cb)",
        'client.sftp(cb)',
        'fs.appendFileSync(p, b)',
        'fs.readFileSync(p)',
        "const stages = { sftp: true, shell: 'x' }",
        '// client.shell(cb)',
      ].join(';\n'),
    )
    const found = ['subsys', 'fastPut', 'fastGet', 'readFile', 'writeFile', 'exec', 'sftp', 'appendFile', 'shell'].map((p) => lines(reads(s, p), s))
    expect(found).toEqual([[1], [2], [3], [4], [5], [6], [7], [], []])
  })

  it('fs 의 지정자를 형태와 무관하게 읽는다', () => {
    for (const line of ["import fs from 'node:fs'", "import { writeFileSync } from 'fs'", "await import('node:fs/promises')", "require('fs')"]) {
      expect(filesImporting([fake(line)], isFs), line).toHaveLength(1)
    }
    // 오탐 가드.
    for (const line of ["import type { LocalFs } from './local.js'", "import x from './fs.js'"]) expect(filesImporting([fake(line)], isFs), line).toEqual([])
  })

  it('이름을 적지 않는 재수출 둘만 문다', () => {
    const s = fake(["export * from './a.js'", "export * as t from './b.js'", "export { c } from './c.js'", 'export const d = 1'].join(';\n'))
    expect(starExports(s)).toEqual([1, 2])
  })

  it('전송 어댑터의 두 방향을 별칭과 구조 분해까지 문다', () => {
    const s = fake(
      [
        'built.transferAdapter.upload(h, t)',
        'const { transferAdapter } = deps',
        'transferAdapter.upload(h, t)',
        'const { upload } = deps.transferAdapter',
        'other.upload(h, t)',
      ].join(';\n'),
    )
    expect(lines(reads(s, 'transferAdapter'), s)).toEqual([1, 2, 4])
    expect(lines(takes(s, 'transferAdapter', 'upload'), s)).toEqual([1, 3, 4])
  })

  it('식별자 쓰임이 네임스페이스 호출 · 괄호 · 별칭 import 를 가른다 (G2)', () => {
    const s = fake(
      [
        "import { createSsh2Adapter as mk } from '@sentinel-ssh/core'",
        'core.createSsh2Adapter(o)',
        '(createSsh2Adapter)(o)',
        'export function createSsh2Adapter() {}',
        "export { createSsh2Adapter } from './ssh/exec.js'",
      ].join(';\n'),
    )
    expect(identifierUses(s, 'createSsh2Adapter')).toEqual([
      'core/src/fake.ts import',
      'core/src/fake.ts use',
      'core/src/fake.ts use',
      'core/src/fake.ts def',
      'core/src/fake.ts export',
    ])
  })

  it('resolve 꺼냄이 구조 분해 · 괄호 · ! · 대괄호 · .call 을 문다 (G1)', () => {
    const s = fake(
      [
        'deps.inventory.resolve(p, h)',
        'const { inventory } = deps; inventory.resolve(p, h)',
        '(deps.inventory).resolve(p, h)',
        'deps.inventory!.resolve(p, h)',
        "deps['inventory'].resolve(p, h)",
        'deps.inventory.resolve.call(null, p, h)',
        'deps.inventory?.resolve(p, h)',
        'const { resolve } = deps.inventory',
        'new Promise((resolve) => resolve(1))',
        'path.resolve(a, b)',
      ].join(';\n'),
    )
    expect(lines(takes(s, 'inventory', 'resolve'), s)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })

  it('이름은 꺼내든 싣든 문자열 열쇠든 물고, 글과 주석은 안 문다 (B-164)', () => {
    const s = fake(
      [
        'c.mcpReq.requestState()',
        'const { requestState } = c.mcpReq',
        "c.mcpReq['requestState']",
        'f({ requestState: t })',
        "'requestState 를 말하는 글'",
        '/* requestState */ 0',
      ].join(';\n'),
    )
    expect(lines(names(s, 'requestState'), s)).toEqual([1, 2, 3, 4])
  })

  it('인용기 탐지가 감싸기 · 이어 붙이기 · 이스케이프를 물고, 다른 따옴표는 안 문다 (F108)', () => {
    const s = fake(
      [
        "const a = `'${x}'`",
        'const b = "\'" + x + "\'"',
        "const c = x.replaceAll(q, `'\\\\''`)",
        'const d = x.replaceAll(q, `\'"\'"\'`)',
        'const e = `"${x}"`',
        'const f = `${a}\' ${b}`',
        "// `'${x}'`",
        "const g = 'plain'",
      ].join(';\n'),
    )
    expect(singleQuoters(s)).toEqual([1, 2, 3, 4])
  })

  it('Client 를 만드는 두 형태를 물고, 다른 이름은 안 문다', () => {
    const s = fake(['new Client()', 'new ssh2.Client()', 'new Map()', 'Client()'].join(';\n'))
    expect(newClients(s)).toHaveLength(2)
  })

  it('비밀번호의 이름을 속성 · 축약 · 문자열 열쇠 · 이벤트로 물고, 글은 안 문다 (F109)', () => {
    const s = fake(
      [
        "connect({ password: 'x' })",
        'connect({ password })',
        "cfg['password'] = x",
        "client.on('keyboard-interactive', cb)",
        "warn('password 를 받지 않는다')",
        '/* password */ 0',
      ].join(';\n'),
    )
    expect([lines(names(s, 'password'), s), lines(names(s, 'keyboard-interactive'), s)]).toEqual([[1, 2, 3], [4]])
  })

  it('사이트 이름이 허용 함수 안의 내부 헬퍼를 허용 함수로 본다 (FP1)', () => {
    const s = fake(
      [
        'export async function runPipeline() {',
        '  const resolveHost = () => deps.inventory.resolve(p, h)',
        '  function inner() { return deps.inventory.resolve(p, h) }',
        '}',
        'const openTunnelOp = async () => { ctx.deps.inventory.resolve(p, h) }',
        'function other() { deps.inventory.resolve(p, h) }',
        'deps.inventory.resolve(p, h)',
      ].join(';\n'),
    )
    const allowed = new Set(['core/src/fake.ts runPipeline', 'core/src/fake.ts openTunnelOp'])
    expect(takes(s, 'inventory', 'resolve').map((n) => siteOf(s.rel, n, allowed))).toEqual([
      'core/src/fake.ts runPipeline',
      'core/src/fake.ts runPipeline',
      'core/src/fake.ts openTunnelOp',
      'core/src/fake.ts other',
      'core/src/fake.ts <top>',
    ])
  })
})
