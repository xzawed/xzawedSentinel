/**
 * **`source` 는 자유 문자열이 아니라 구조체다 (R35-02, 라운드35).**
 *
 * Task 9 가 감사의 `begin` 에서 `wireText` 를 뺀 이유(B-33)가 여기서도 그대로다.
 * `wire.text` 는 `PGPASSWORD='hunter2' 'psql'` 을 담고, `redact()` 는 객체 키를 보므로
 * **문자열 안에 닿지 못한다.** 그리고 `taint.recent(3)` 은 **요청 경계를 넘어** 다음
 * 승인 화면에 그것을 다시 싣는다 — B-33 이 지목한 세 싱크 중 셋째가 정확히 여기다.
 *
 * 실측(계획 스니펫 전사): 자유 문자열이면 `hunter2` 가 그대로 들어가고 `recent(3)` 이
 * 그것을 되돌려준다.
 *
 * **브랜디드 문자열로는 부족하다** — `as` 캐스트 한 번으로 wire text 가 다시 들어온다.
 * 필드가 없으면 호출자가 넣을 구멍이 없다. 표시 문자열은 **싱크(승인 화면)에서 조립**한다.
 *
 * 남기는 집합은 Task 9 의 `begin` 과 같다: `hostId` · `sourceKind` ·
 * `argvCanonical`(exec) · `script`(shell). **env 값은 어디에도 없다.**
 */
export type TaintSource = {
  readonly hostId: string
  readonly sourceKind: 'exec' | 'shell'
  /** `exec` 의 인자. `shell` 이면 빈 배열이다. */
  readonly argvCanonical: readonly string[]
  /** `shell` 의 원문 스크립트. `exec` 이면 생략된다. */
  readonly script?: string
}

export type TaintRef = { readonly id: string; readonly source: TaintSource }

export interface TaintSession {
  next(source: TaintSource): TaintRef
  recent(n: number): readonly TaintRef[]
}

/**
 * `taintId` 는 사람이 승인 프롬프트에서 읽는 **라벨**이다 — 보안 토큰이 아니므로
 * 예측 가능해도 무방하고, 짧고 안정적인 편이 낫다. 세션 수명은 MCP 연결 수명과 같다.
 */
export function createTaintSession(): TaintSession {
  const refs: TaintRef[] = []

  /**
   * **R35-03 — 반환값이 내부 객체의 별칭이면 안 된다.**
   *
   * 실측: `recent(1)[0].source = 'MUTATED'` 와 `next(...).source = '…'` 가 **둘 다**
   * 세션에 남았다. `readonly` 는 타입 마찰일 뿐 런타임에 아무것도 막지 않는다 —
   * 라운드28부터 이 저장소가 반복해서 적는 문장이다.
   *
   * 호출자가 넘긴 객체도 그대로 붙잡지 않는다. 신뢰 저장소(Task 7)가 `frozenCopy` 로
   * 세운 선례와 같다.
   */
  const frozenSource = (s: TaintSource): TaintSource =>
    Object.freeze({
      hostId: s.hostId,
      sourceKind: s.sourceKind,
      argvCanonical: Object.freeze([...s.argvCanonical]),
      ...(s.script === undefined ? {} : { script: s.script }),
    })

  const session: TaintSession = {
    next(source) {
      const ref = Object.freeze({ id: `t${refs.length + 1}`, source: frozenSource(source) })
      refs.push(ref)
      return ref
    },
    /**
     * 최신부터 `n` 개. **`refs.reverse()` 를 쓰지 않는다** — 그것은 내부 배열을
     * 제자리에서 뒤집어 이후 `next` 의 id 순서를 망친다(라운드35 M3).
     */
    recent: (n) => refs.slice(Math.max(0, refs.length - n)).reverse(),
  }
  return Object.freeze(session)
}
