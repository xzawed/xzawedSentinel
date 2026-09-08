import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * WBS 상태 게이트 — **진행 상태의 진실원을 하나로 만든다.**
 *
 * 왜 이 파일이 존재하는가. 진행 상태가 **네 곳**에 손으로 복사돼 있었다:
 * 계획의 태스크 절 · `CLAUDE.md` 「지금」 · `HANDOFF.md` 현재 상태표 ·
 * `GOVERNANCE.md` 로드맵표. 이 저장소는 그 형태로 이미 한 번 무너졌다 —
 * HANDOFF 가 최신 갱신일을 달고 "Task 4 완료 · 380 tests" 라고 말하는 동안
 * 실제로는 6 완료 · 592 tests 였다.
 *
 * 라운드26 이 실측한 것: **착지 여부는 이미 완전히 유도 가능하다.**
 * 계획의 각 `## Task N:` 절이 산출물 경로를 선언하고 있고, 그 경로를 파일시스템과
 * 대조하면 13개 태스크 전부가 판정된다(경로 3~7개, 분모 0 인 태스크 없음).
 *
 *     Task 1~6  선언 경로 전부 존재  → 착지
 *     Task 7~13 선언 경로 전부 부재  → 미착수
 *
 * 그러므로 **진실원은 계획 ∩ 파일시스템 하나뿐**이고, 나머지 자리는 둘 중 하나여야 한다:
 * 삭제하거나, 여기서 유도값과 대조하거나. 손으로 복사한 채 검사받지 않는 자리는 없다.
 *
 * `doc-integrity.test.ts` 의 설계 규칙 넷을 그대로 따른다 — 대상 하드코딩 금지 ·
 * 공허성 자기검사 · 탐지기 자기검증 · 예외를 코드 배열에 넣지 않기.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../../..')

const git = (...args: string[]): string =>
  execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()

const read = (f: string): string => readFileSync(path.join(ROOT, f), 'utf8')

const PLAN = 'docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md'
const WORKFLOW = 'docs/superpowers/WORKFLOW.md'
const CLAUDE = 'CLAUDE.md'
const HANDOFF = 'HANDOFF.md'
const GOVERNANCE = 'docs/superpowers/GOVERNANCE.md'

/**
 * 계획에서 태스크별 **선언된 산출물 경로**를 유도한다.
 *
 * 착지분은 `**실물:**`, 미착수분은 `**Files:**` 로 블록을 연다. 두 형식 모두
 * 뒤따르는 `- ` 목록에 백틱 경로를 싣는다. 블록 밖의 스니펫 본문은 보지 않는다 —
 * 스니펫 안의 import 경로까지 세면 분모가 오염된다.
 */
const ARTIFACT_ROOT = /^(?:packages|test)\//

/**
 * 산출물 블록의 백틱 토큰을 **전부** 거둔다. 걸러내지 않는다 —
 * 거르면 조용히 분모가 깎인다. 규격 밖 토큰은 `rejected` 로 나가서 게이트가 운다.
 *
 * 라운드27이 실측한 자리: Task 12 가
 * `- Create: `packages/mcp-server/src/register.ts`, `src/tools/exec.ts`, …` 처럼
 * 첫 항목만 전체 경로를 쓰고 나머지는 패키지 상대경로를 썼다. 초판 유도기는 그 넷을
 * **말없이 버렸고** 분모가 8 중 4가 됐다 — 공허성 단언은 "0건" 만 잡지 "절반" 은 못 잡는다.
 */
const scanArtifacts = (): { declared: Map<number, string[]>; rejected: string[] } => {
  const declared = new Map<number, string[]>()
  const rejected: string[] = []
  let task = 0
  let collecting = false
  for (const line of read(PLAN).split('\n')) {
    const t = /^## Task (\d+):/.exec(line)
    if (t !== null) {
      task = Number(t[1])
      collecting = false
      continue
    }
    if (task === 0) continue
    if (/^\*\*(?:실물|Files):\*\*/.test(line)) {
      collecting = true
      continue
    }
    if (!collecting) continue
    if (line.trim() === '') continue
    if (!line.startsWith('- ')) {
      collecting = false
      continue
    }
    const tokens = [...line.matchAll(/`([^`]+)`/g)]
      .map((m) => m[1])
      .filter((p): p is string => p !== undefined)
    for (const p of tokens) {
      if (ARTIFACT_ROOT.test(p)) declared.set(task, [...(declared.get(task) ?? []), p])
      else rejected.push(`Task ${task}: \`${p}\``)
    }
  }
  return { declared, rejected }
}

const declaredArtifacts = (): Map<number, string[]> => scanArtifacts().declared

/** 선언 경로가 **전부** 존재하는 태스크 = 착지. */
const landedTasks = (): number[] => {
  const done: number[] = []
  for (const [task, paths] of declaredArtifacts()) {
    if (paths.every((p) => existsSync(path.join(ROOT, p)))) done.push(task)
  }
  return done.sort((a, b) => a - b)
}

/**
 * 착지하지 않은 최소 태스크 번호 = 다음 한 걸음. **전부 착지했으면 `null`.**
 *
 * 초판은 여기서 던졌고 메시지가 `'미착수 태스크가 없다 — A단계 완료?'` 였다.
 * 그 순간이 실제로 왔다(Task 13 착지). 던지는 대신 **완료를 값으로 표현한다** —
 * 던지면 게이트가 빨간 이유가 "단계가 끝났다" 인지 "파서가 깨졌다" 인지 구별되지 않는다.
 */
const nextTask = (): number | null => {
  const all = [...declaredArtifacts().keys()].sort((a, b) => a - b)
  const done = new Set(landedTasks())
  return all.find((t) => !done.has(t)) ?? null
}

describe('WBS 상태 — 계획 ∩ 파일시스템이 유일한 진실원', () => {
  const declared = declaredArtifacts()

  // ── 1. 유도가 공허하지 않다 ────────────────────────────────────────
  // 파싱 게이트의 기본 실패 모드는 "뚫림" 이 아니라 **조용한 초록**이다.

  it('계획이 13개 태스크 전부에 산출물을 선언한다', () => {
    const tasks = [...declared.keys()].sort((a, b) => a - b)
    expect(tasks).toEqual(Array.from({ length: 13 }, (_, i) => i + 1))
    for (const [task, paths] of declared) {
      expect(paths.length, `Task ${task} 의 선언 경로가 0개 — 유도 분모가 비었다`)
        .toBeGreaterThan(0)
    }
  })

  it('산출물 블록에 규격 밖 경로가 없다 (조용한 분모 삭감 방지)', () => {
    // 라운드27 B3. 버리는 대신 **운다.** 계획이 패키지 상대경로를 쓰면 여기서 잡힌다.
    expect(scanArtifacts().rejected).toEqual([])
  })

  it('유도기가 `packages/` 밖도 본다 (Task 13 함정)', () => {
    // 라운드26 이 지목한 함정: 파서가 `packages/` 만 보면 Task 13 의
    // `test/docker/` · `test/integration/` 이 분모에서 빠져 **조용히 착지**가 된다.
    const all = [...declared.values()].flat()
    expect(all.some((p) => p.startsWith('test/'))).toBe(true)
  })

  it('착지 판정이 실제로 갈린다 (탐지기 자기검증)', () => {
    // 초판은 `done.length < declared.size` 로 판별력을 주장했다. **A단계가 끝나면서
    // 그 전제가 거짓이 됐다** — 전부 착지한 것은 정상이지 탐지기 고장이 아니다.
    // 판별력은 "아직 안 끝났다" 가 아니라 **뒤집힘**으로 증명해야 한다.
    const done = landedTasks()
    expect(done.length).toBeGreaterThan(0)

    // 존재하는 경로 하나를 가짜로 바꾸면 그 태스크가 미착지로 뒤집혀야 한다.
    const [task, paths] = [...declared].find(([t]) => done.includes(t)) ?? []
    expect(task).toBeDefined()
    expect(paths?.every((p) => existsSync(path.join(ROOT, p)))).toBe(true)
    expect(existsSync(path.join(ROOT, `${paths?.[0] ?? ''}.없는파일`))).toBe(false)
    // 없는 경로를 섞은 선언은 **반드시** 미착지로 판정돼야 한다.
    expect([...(paths ?? []), 'test/없는디렉터리/없는파일.ts'].every((p) =>
      existsSync(path.join(ROOT, p)),
    )).toBe(false)
  })

  // ── 2. 「지금」 이 유도값과 같다 ────────────────────────────────────
  // `CLAUDE.md` 는 매 세션 적재되는 유일한 채널이다. 여기가 틀리면 전 세션이 틀린다.

  it('CLAUDE.md 「지금」 의 완료 범위와 다음 태스크가 유도값과 같다', () => {
    const body = read(CLAUDE)
    const range = /\*\*(\d+)~(\d+) 완료\*\*/.exec(body)
    expect(range, 'CLAUDE.md 「지금」 에서 완료 범위를 못 읽었다').not.toBeNull()
    const from = Number(range?.[1])
    const to = Number(range?.[2])
    expect(landedTasks()).toEqual(
      Array.from({ length: to - from + 1 }, (_, i) => from + i),
    )

    const next = nextTask()
    const nxt = /다음은 \*\*Task (\d+)\*\*/.exec(body)
    if (next === null) {
      // **전부 착지했다.** 있지도 않은 다음 태스크를 가리키면 안 된다 — 그 한 줄이
      // 매 세션 적재되므로, 틀리면 전 세션이 없는 일을 하러 간다.
      expect(nxt, '전부 착지했는데 「지금」 이 다음 태스크를 주장한다').toBeNull()
      expect(body, '완료를 명시해야 한다').toMatch(/A단계[^\n]*완료/)
    } else {
      expect(nxt, 'CLAUDE.md 「지금」 에서 다음 태스크를 못 읽었다').not.toBeNull()
      expect(Number(nxt?.[1])).toBe(next)
    }
  })

  it('GOVERNANCE 로드맵의 착지 주장이 유도값과 정확히 같다', () => {
    // 라운드27 B2b: 초판은 **단방향**이었다 — 주장 범위 ⊆ 착지만 봤으므로
    // 범위를 **줄여 적으면 초록**이었다. 낡은 로드맵이 조용히 산다.
    // 그러므로 주장 범위가 착지 접두사와 **정확히** 같은지 본다:
    // 범위 안은 전부 착지 ∧ 범위 바로 다음은 미착지.
    //
    // ⚠ 라벨이 `A0` 로 박혀 있었고, **A0 를 지나는 순간 참을 쓸 수 없게 됐다**(라운드29):
    // 착지는 1~7 인데 A0 는 1~6 이라 "A0 완료(Task 1~7)" 은 거짓이고 "1~6" 은 게이트가 문다.
    // B-78 이 단계와 순서를 분리한 뒤로 단계 라벨을 완료 주장에 쓰는 것 자체가 틀렸다.
    // **술어는 그대로 두고 라벨만 단계 독립으로 바꿨다** — 위장이 아니라 정의역 수정이다.
    const m = /착지 완료\*?\*?\(Task (\d+)~(\d+)\)/.exec(read(GOVERNANCE))
    expect(m, 'GOVERNANCE 로드맵에서 착지 범위를 못 읽었다').not.toBeNull()
    const done = new Set(landedTasks())
    const to = Number(m?.[2])
    for (let t = Number(m?.[1]); t <= to; t++) {
      expect(done.has(t), `GOVERNANCE 가 Task ${t} 착지라고 하는데 산출물이 없다`).toBe(true)
    }
    expect(done.has(to + 1), `Task ${to + 1} 이 착지했는데 로드맵이 ~${to} 에 머물러 있다`)
      .toBe(false)
  })

  // ── 3. HANDOFF 는 상태를 복사하지 않는다 ───────────────────────────
  // 이 문서가 "Task 4 완료 · 380 tests" 로 6커밋을 버틴 자리다. 환경 재현만 남긴다.

  /**
   * 인용은 허용하고 **주장**만 잡는다 — 백틱 스팬과 따옴표 스팬을 지운다.
   * `doc-integrity` 의 "안티패턴을 인용하는 것은 허용한다" 와 같은 처리다.
   * HANDOFF 머리말은 과거의 거짓말을 **인용**해서 경고하므로 여기 걸리면 안 된다.
   */
  const claimsOf = (f: string): string[] =>
    read(f)
      .replace(/```[\s\S]*?```/g, '')
      .split('\n')
      .map((l) => l.replace(/`[^`\n]*`/g, '').replace(/["“][^"”\n]*["”]/g, ''))

  it('HANDOFF 가 진행 상태를 주장하지 않는다', () => {
    // 라운드27 B2a. 초판은 `\d+~\d+ 완료` **하나만** 막는 블랙리스트였고,
    // 이 저장소를 실제로 태운 문장 — "Task 4 완료 · 380 tests" — 이 그대로 통과했다.
    // 실측으로 확인했다(HANDOFF 에 삽입 후 12/12 초록).
    //
    // 그래서 형태를 세지 않고 **태스크 번호 자체를 금지**한다. 이제 HANDOFF 에
    // 특정 태스크를 지목할 이유가 없다 — Task 7 본문은 계획으로 옮겼다.
    // 이것이 이 클래스에서 유일하게 전수인 술어다. 나머지 셋(범위·테스트 수·라운드 수)은
    // 번호 없이도 상태를 말할 수 있는 알려진 표현이라 함께 막는다.
    const BANNED: [RegExp, string][] = [
      [/Task\s*\d+/, '특정 태스크 지목'],
      [/\d+\s*~\s*\d+\s*(?:완료|미착수)/, '태스크 범위 완료 주장'],
      [/\d+\s*(?:tests?|개\s*테스트)/, '테스트 개수 주장'],
      [/라운드\s*\*{0,2}\d+/, '적대 검증 라운드 수 주장'],
    ]
    const hits: string[] = []
    claimsOf(HANDOFF).forEach((line, i) => {
      for (const [re, why] of BANNED) {
        if (re.test(line)) hits.push(`${HANDOFF} 행 ${i + 1} (${why}): ${line.trim()}`)
      }
    })
    expect(hits).toEqual([])
  })

  it('상태 금지 술어가 실제로 문다 (탐지기 자기검증)', () => {
    // 술어가 오타로 죽어 있으면 위 검사는 공허하게 초록이다.
    const probe = ['현재 Task 4 완료 · 380 tests', '13개 중 1~6 완료', 'Grok 라운드 24까지']
    const BANNED = [/Task\s*\d+/, /\d+\s*~\s*\d+\s*(?:완료|미착수)/, /\d+\s*(?:tests?|개\s*테스트)/, /라운드\s*\*{0,2}\d+/]
    for (const p of probe) {
      expect(BANNED.some((re) => re.test(p)), `술어가 "${p}" 를 놓친다`).toBe(true)
    }
    // 그리고 인용 제거가 실제로 동작하는지 — 머리말의 인용은 살아 있어야 한다.
    expect(read(HANDOFF)).toMatch(/Task 4 완료/)
  })

  it('HANDOFF 가 상태의 진실원을 가리킨다', () => {
    expect(read(HANDOFF)).toMatch(/CLAUDE\.md/)
  })

  // ── 4. 워크플로 문서가 실재하고 단계마다 집행 주체를 밝힌다 ────────
  // 판단을 기계 게이트로 **위장**한 것이 `error-codes` 초판의 실패였다.
  // 그러므로 단계마다 "기계냐 판단이냐" 를 문서가 말하게 하고, 그것을 여기서 센다.

  const stageRows = (): string[][] =>
    read(WORKFLOW)
      .split('\n')
      .filter((l) => /^\|\s*[1-9]\s*\|/.test(l))
      .map((l) => l.split('|').map((c) => c.trim()))

  it('워크플로 문서가 추적되고 있다', () => {
    // 라운드24 가 겪은 것: 새 문서가 `git ls-files` 에 없어 링크 게이트 대상에서
    // 통째로 빠졌다. 추적되지 않는 문서는 어떤 게이트도 보지 않는다.
    expect(git('ls-files', WORKFLOW)).toBe(WORKFLOW)
  })

  it('워크플로가 5단계를 정의하고 각 단계에 집행 주체가 있다', () => {
    const rows = stageRows()
    expect(rows.length, '단계 표를 못 읽었거나 5단계가 아니다').toBe(5)
    for (const cells of rows) {
      const exec = cells[cells.length - 2] ?? ''
      expect(exec, `단계 행에 집행 주체가 없다: ${cells.join(' | ')}`)
        .toMatch(/기계|판단/)
    }
  })

  it('판단인 단계를 판단이라고 적는다', () => {
    // 라운드26 이 단계별로 술어를 찾아본 결과: **기획과 실측 확인은 유도 술어가 없다.**
    // 나머지 셋은 기계와 판단이 섞인다(존재는 세지만 내용은 못 센다).
    // 그러므로 **기계 주장이 전혀 없는 단계가 둘 이상** 남아 있어야 한다 —
    // 그 자리를 "기계" 로 바꿔 적는 것이 `error-codes` 초판의 위장이다.
    const exec = (cells: string[]): string => cells[cells.length - 2] ?? ''
    const rows = stageRows()
    const pure = rows.filter((c) => /판단/.test(exec(c)) && !/기계/.test(exec(c)))
    // **정확히 3.** 라운드26·27이 잰 집행 지도다 — 기획 · 검증 · 실측 셋은 술어가 없다.
    // `>= 2` 로 두면 셋 중 하나를 "기계" 로 바꿔도 통과한다(라운드27 M5 가 실제로 생존했다).
    // 이 숫자가 바뀌는 경우는 둘뿐이다: 없던 게이트를 만들었거나(B-61), 과잉주장을 했거나.
    // 둘 다 **diff 에 드러나야 하는 결정**이므로 등호로 못 박는다.
    expect(pure.length, '순수 판단 단계 수가 바뀌었다 — 게이트가 생겼는가, 위장했는가')
      .toBe(3)
    // 그리고 기계가 실제로 무는 단계도 있어야 한다. 전부 판단이면 게이트가 없는 것이다.
    expect(rows.filter((c) => /기계/.test(exec(c))).length).toBeGreaterThan(0)
  })

  it('CLAUDE.md 가 워크플로 문서를 가리킨다', () => {
    expect(read(CLAUDE)).toContain('WORKFLOW.md')
  })
})
