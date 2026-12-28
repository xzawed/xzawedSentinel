import ts from 'typescript'

/**
 * **구조 가드가 같이 쓰는 구문 트리 도구.** `structure-gates.test.ts`(T4)와 `resolver-singleton.test.ts`(C1)가 부른다 —
 * 사본을 두면 한쪽이 우회 형태를 하나 더 배운 날 다른 쪽은 모른 채로 남는다(F139). 무엇을 못 세는지는 `structure-gates` 의
 * 머리말이 갖고, 우회 형태의 자기 검사도 거기 있다.
 */

export type Src = { readonly rel: string; readonly sf: ts.SourceFile }

export const parse = (rel: string, text: string): Src => ({
  rel,
  sf: ts.createSourceFile(
    rel,
    text,
    ts.ScriptTarget.Latest,
    true,
    rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  ),
})

export const lineOf = (s: Src, n: ts.Node): number => s.sf.getLineAndCharacterOfPosition(n.getStart(s.sf)).line + 1

/** 노드를 전부 걷는다. */
export function walk(n: ts.Node, visit: (n: ts.Node) => void): void {
  visit(n)
  ts.forEachChild(n, (c) => walk(c, visit))
}

/** 이름을 보기 전에 벗긴다 — 괄호 · `!` · `satisfies` · 단언 · 쉼표식의 오른쪽. */
export function unwrap(e: ts.Expression): ts.Expression {
  let cur = e
  for (;;) {
    if (
      ts.isParenthesizedExpression(cur) ||
      ts.isNonNullExpression(cur) ||
      ts.isSatisfiesExpression(cur) ||
      ts.isAsExpression(cur) ||
      ts.isTypeAssertionExpression(cur)
    ) {
      cur = cur.expression
    } else if (ts.isBinaryExpression(cur) && cur.operatorToken.kind === ts.SyntaxKind.CommaToken) {
      cur = cur.right
    } else {
      return cur
    }
  }
}

/** `a.b` · `a?.b` · `a['b']` 를 같은 멤버 접근으로 본다. */
export function member(n: ts.Node): { recv: ts.Expression; name: string } | undefined {
  if (ts.isPropertyAccessExpression(n)) return { recv: n.expression, name: n.name.text }
  if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression)) {
    return { recv: n.expression, name: n.argumentExpression.text }
  }
  return undefined
}

/** 식이 `name` 을 가리키는가 — 맨 식별자 `name` 이거나 `….name` · `…['name']`. */
export function refersTo(e: ts.Expression, name: string): boolean {
  const u = unwrap(e)
  if (ts.isIdentifier(u)) return u.text === name
  return member(u)?.name === name
}

/** 구조 분해 원소의 키(`{ key }` · `{ key: local }`). 계산된 키는 읽지 않는다 — 머리말의 한계다. */
export const bindingKey = (el: ts.BindingElement): string | undefined => {
  const k = el.propertyName ?? el.name
  return ts.isIdentifier(k) || ts.isStringLiteralLike(k) ? k.text : undefined
}

/** `prop` 을 **어디서든** 꺼내는 자리 — 받는 쪽과 무관하게. 객체 구조 분해(변수·매개변수)도 꺼냄이다. */
export function reads(s: Src, prop: string): ts.Node[] {
  const out: ts.Node[] = []
  walk(s.sf, (n) => {
    if (member(n)?.name === prop) out.push(n)
    if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent) && bindingKey(n) === prop) out.push(n)
  })
  return out
}

/**
 * `recv` 의 `prop` 을 꺼내는 자리 — 호출이든 아니든. `.call`·`.bind`·`(0, a.f)()` 는 전부 이 멤버
 * 접근 하나를 지난다. `const { prop } = recv` 도 꺼냄이다.
 */
export function takes(s: Src, recv: string, prop: string): ts.Node[] {
  const out: ts.Node[] = []
  walk(s.sf, (n) => {
    const m = member(n)
    if (m !== undefined && m.name === prop && refersTo(m.recv, recv)) out.push(n)
    if (
      ts.isBindingElement(n) &&
      ts.isObjectBindingPattern(n.parent) &&
      bindingKey(n) === prop &&
      ts.isVariableDeclaration(n.parent.parent) &&
      n.parent.parent.initializer !== undefined &&
      refersTo(n.parent.parent.initializer, recv)
    ) {
      out.push(n)
    }
  })
  return out
}

/** 코드 안의 문자열 조각 전부 — 리터럴과 템플릿의 머리·가운데·꼬리. 주석은 AST 에 없다. */
export function stringTexts(s: Src): { text: string; line: number }[] {
  const out: { text: string; line: number }[] = []
  walk(s.sf, (n) => {
    if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) {
      out.push({ text: n.text, line: lineOf(s, n) })
    }
  })
  return out
}
