import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { collect, PACKAGES } from './helpers/source-walk.js'

/**
 * **구조 메타테스트 — 스펙 §10-1 T4 의 빈칸 넷 ([B-157]).**
 *
 * T4 여섯 줄 중 폐쇄 유니온(`register.test.ts`)과 stdout(린트 + `cli-smoke`)만 있었다.
 * 여기가 나머지 넷이다: 불변조건 7(core 의 MCP 의존) · `resolve()` 호출 사이트 ·
 * 어댑터 실행 사이트 · `Vetted` 위조 캐스트.
 *
 * **정규식이 아니라 TypeScript AST 를 걷는다.** 주석과 문자열이 저절로 빠지고(정규식은
 * `stripComments` 로 흉내 낼 뿐이다), `Promise<Vetted>` 같은 정상 제네릭과 `<Vetted>op`
 * 단언을 가를 수 있다. `typescript` 는 이미 루트 devDependency 다 — 스펙이 적은
 * `dependency-cruiser` 를 들이지 않는다(라운드96 Part B).
 *
 * **이건 봉인이 아니라 마찰이다.** `resolver-singleton.test.ts` 와 같은 정직함을 적용한다 —
 * 동적으로 조립한 지정자(`'@model' + 'contextprotocol/server'`), 이름만 다른 변수
 * (`const a = deps.adapter; a.exec()`), 제네릭 우회(`function f<T>(x: unknown): T { return x as T }`)는
 * 이 가드를 지난다. 진짜 경계는 런타임이다 — `Vetted` 는 모듈 private WeakMap, 실행은
 * 파이프라인 단일 진입점. 이 파일은 **그 경계를 우회하는 가장 싼 길**을 빨갛게 만든다.
 */

const SELF = fileURLToPath(import.meta.url)

type Src = { readonly rel: string; readonly sf: ts.SourceFile }

const parse = (rel: string, text: string): Src => ({
  rel,
  sf: ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS),
})

const load = (sub: 'src' | 'test'): Src[] =>
  collect(sub, [SELF]).map((f) => parse(f.rel, readFileSync(f.full, 'utf8')))

const lineOf = (s: Src, n: ts.Node): number => s.sf.getLineAndCharacterOfPosition(n.getStart(s.sf)).line + 1

/** 노드를 전부 걷는다. */
function walk(n: ts.Node, visit: (n: ts.Node) => void): void {
  visit(n)
  ts.forEachChild(n, (c) => walk(c, visit))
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

/** 코드 안의 문자열 리터럴 전부. 주석은 AST 에 없다. */
function stringLiterals(s: Src): { text: string; line: number }[] {
  const out: { text: string; line: number }[] = []
  walk(s.sf, (n) => {
    if (ts.isStringLiteralLike(n)) out.push({ text: n.text, line: lineOf(s, n) })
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

const namesType = (t: ts.TypeNode, name: string): boolean =>
  ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) && t.typeName.text === name

/** `<recv>.<method>(…)` 호출에서 받는 쪽이 `name` 이거나 `….name` 인 것. */
function callsOn(s: Src, recv: string, method: string): number[] {
  const out: number[] = []
  walk(s.sf, (n) => {
    if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return
    if (n.expression.name.text !== method) return
    const r = n.expression.expression
    const named = (ts.isIdentifier(r) && r.text === recv) || (ts.isPropertyAccessExpression(r) && r.name.text === recv)
    if (named) out.push(lineOf(s, n))
  })
  return out
}

/** 이름으로 부르는 함수 호출(`name(…)`). */
function callsTo(s: Src, name: string): number[] {
  const out: number[] = []
  walk(s.sf, (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name) out.push(lineOf(s, n))
  })
  return out
}

/** 노드를 감싼 가장 가까운 이름 있는 함수. 최상위면 `<top>`. */
function enclosingFunction(n: ts.Node): string {
  for (let p: ts.Node | undefined = n.parent; p !== undefined; p = p.parent) {
    if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) && p.name !== undefined) return p.name.getText()
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isVariableDeclaration(p.parent)) {
      return p.parent.name.getText()
    }
  }
  return '<top>'
}

const SRC = load('src')
const TEST = load('test')
const CORE_SRC = SRC.filter((f) => f.rel.startsWith('core/'))
const CORE_ALL = [...CORE_SRC, ...TEST.filter((f) => f.rel.startsWith('core/'))]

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
   * 지정자 검사는 `createRequire(import.meta.url)('@modelcontextprotocol/server')` 같은
   * **간접 적재**를 못 본다 — 문자열이 `require`·`import` 의 인자가 아니기 때문이다.
   * core 의 **제품 코드**에는 그 이름이 문자열로 나올 이유가 없으므로 문자열 전부를 본다.
   * 테스트는 뺀다 — 문서 게이트가 다른 패키지의 매니페스트를 문자열로 다룰 수 있다.
   */
  it('core 의 제품 코드에 MCP 패키지 이름이 문자열로도 없다', () => {
    const hits = CORE_SRC.flatMap((f) =>
      stringLiterals(f)
        .filter((l) => l.text.includes('@modelcontextprotocol/'))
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
 * 밖의 전용 경로라 **설계상 정당하다**(1-T Task 7b). 그래서 허용 집합은 **함수 단위로** 둘이다.
 * 셋째가 생기면 여기가 빨개진다 — 그 자리가 C1 의 "두 번째 해석 경로" 가 자라는 곳이다.
 */
describe('resolve() 는 정해진 두 자리에서만 부른다', () => {
  const ALLOWED = ['core/src/pipeline.ts runPipeline', 'mcp-server/src/server.ts openTunnelOp']

  const sites = (): string[] =>
    SRC.flatMap((f) => {
      const out: string[] = []
      walk(f.sf, (n) => {
        if (
          ts.isCallExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          n.expression.name.text === 'resolve' &&
          ts.isPropertyAccessExpression(n.expression.expression) &&
          n.expression.expression.name.text === 'inventory'
        ) {
          out.push(`${f.rel} ${enclosingFunction(n)}`)
        }
      })
      return out
    })

  it('inventory.resolve 의 호출자가 허용 집합과 정확히 같다', () => {
    expect(sites().sort()).toEqual([...ALLOWED].sort())
  })
})

/**
 * **어댑터 실행 사이트 (T4 둘째 줄 · 불변조건 1).**
 *
 * T4 는 "핸들러 본문에 `adapter.*` 직접 호출 0건" 이라고 적었다. 이 코드에서 핸들러는 툴이
 * 들지 않는다 — `ToolDef` 에 `handler` 가 없고 등록기가 `policy` 로부터 만든다. 지켜야 할
 * 성질은 더 좁고 더 강하다: **`adapter.exec` 를 부르는 곳은 `pipeline.ts` 하나뿐이다.**
 * 거기서만 `audit.begin` 이 실행보다 앞선다(불변조건 1). 그리고 어댑터를 **만드는** 곳은
 * 부팅 배선(`server.ts`) 하나뿐이다.
 */
describe('어댑터는 파이프라인만 실행하고, 부팅만 만든다', () => {
  it('adapter.exec 는 core/src/pipeline.ts 에서 정확히 한 번 불린다', () => {
    const hits = SRC.flatMap((f) => callsOn(f, 'adapter', 'exec').map((l) => `${f.rel}:${String(l)}`))
    expect(hits.length, hits.join(' · ')).toBe(1)
    expect(hits[0]?.startsWith('core/src/pipeline.ts:')).toBe(true)
  })

  it('createSsh2Adapter 는 mcp-server/src/server.ts 에서 정확히 한 번 불린다', () => {
    const hits = SRC.flatMap((f) => callsTo(f, 'createSsh2Adapter').map((l) => `${f.rel}:${String(l)}`))
    expect(hits.length, hits.join(' · ')).toBe(1)
    expect(hits[0]?.startsWith('mcp-server/src/server.ts:')).toBe(true)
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

  it('Vetted 로의 단언은 vet.ts 에 정확히 하나다', () => {
    const hits = SRC.flatMap((f) =>
      assertionTypes(f)
        .filter((a) => namesType(a.type, 'Vetted'))
        .map((a) => `${f.rel}:${String(a.line)}`),
    )
    expect(hits.length, hits.join(' · ')).toBe(1)
    expect(hits[0]?.startsWith(`${VET}:`)).toBe(true)
  })

  it('src 어디에도 any 로의 단언이 없다', () => {
    const hits = SRC.flatMap((f) =>
      assertionTypes(f)
        .filter((a) => a.type.kind === ts.SyntaxKind.AnyKeyword)
        .map((a) => `${f.rel}:${String(a.line)}`),
    )
    expect(hits).toEqual([])
  })
})

/** **탐지기 자기 검사.** 위 가드가 아무것도 못 무는 무딘 탐지기면 전부 공허하게 초록이다. */
describe('탐지기가 실제로 문다 (자기 검사)', () => {
  const fake = (text: string): Src => parse('core/src/fake.ts', text)

  it('모듈 지정자 일곱 형태를 전부 읽는다', () => {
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
      ].join('\n'),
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
  })

  it('단언 탐지가 as · 이중 as · 꺾쇠를 물고, 제네릭과 주석은 안 문다', () => {
    const s = fake(
      [
        'const a = op as Vetted',
        'const b = op as unknown as Vetted',
        'const c = <Vetted>op',
        'const d = x as any',
        'let p: Promise<Vetted> | undefined',
        'const q = new Map<string, Vetted>()',
        '/* const r = op as Vetted */',
      ].join('\n'),
    )
    const types = assertionTypes(s)
    expect(types.filter((a) => namesType(a.type, 'Vetted')).map((a) => a.line)).toEqual([1, 2, 3])
    expect(types.filter((a) => a.type.kind === ts.SyntaxKind.AnyKeyword).map((a) => a.line)).toEqual([4])
  })

  it('호출 탐지가 adapter.exec 와 deps.adapter.exec 를 물고, 다른 exec 와 주석은 안 문다', () => {
    const s = fake(
      [
        'adapter.exec(h, v, s, o)',
        'deps.adapter.exec(h, v, s, o)',
        'client.exec(cmd, cb)',
        '// adapter.exec(h)',
        'createSsh2Adapter({ store, tenantId })',
      ].join('\n'),
    )
    expect(callsOn(s, 'adapter', 'exec')).toEqual([1, 2])
    expect(callsTo(s, 'createSsh2Adapter')).toEqual([5])
  })

  it('감싼 함수 이름을 함수 선언 · 화살표 변수 · 최상위에서 읽는다', () => {
    const s = fake(
      [
        'function runPipeline() { deps.inventory.resolve(p, h) }',
        'const openTunnelOp = async () => { ctx.deps.inventory.resolve(p, h) }',
        'deps.inventory.resolve(p, h)',
      ].join('\n'),
    )
    const names: string[] = []
    walk(s.sf, (n) => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'resolve') {
        names.push(enclosingFunction(n))
      }
    })
    expect(names).toEqual(['runPipeline', 'openTunnelOp', '<top>'])
  })
})
