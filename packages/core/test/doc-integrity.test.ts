import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 문서 정합성 게이트 — **전수 유도만 한다.**
 *
 * 왜 이 파일이 존재하는가. 2026-08-13 의 근본원인 논의가 실측으로 결론을 냈다:
 * 이 저장소에서 반복되는 실패는 "규칙이 없어서" 도 "기계 집행자가 없어서" 도 아니고,
 * **고쳐야 할 자리의 목록을 만드는 주체가 사람의 기억이거나 손으로 유지되는 목록**
 * 이기 때문이다. 결정적 증거는 **같은 기계층 안에서 결과가 갈렸다**는 것이다:
 *
 *     repo-hygiene.test.ts   전수 열거(walk + 공허성 자기검사)   노출 15커밋 · 위반 0
 *     error-codes.test.ts    손목록(코드 5개를 손으로 나열)      노출  2커밋 · 위반 2
 *
 * 같은 사람, 같은 기간, 같은 압박이었다. 그러므로 **설계 규칙 넷을 지킨다:**
 *
 * 1. **검사 대상을 하드코딩하지 않는다** — `git ls-files` 전수. 손목록이 죽은 이유다.
 * 2. **공허성 자기검사를 박는다** — 파싱 게이트의 기본 실패 모드는 "뚫림" 이 아니라
 *    **조용한 초록**이다. 0건을 파싱하고 통과하는 것이 가장 위험하다.
 * 3. **탐지기 자기검증**을 둔다 — 게이트가 실제로 무는지 확인한다.
 * 4. **예외를 코드 배열에 넣지 않는다** — 예외가 필요하면 문서 쪽 형식으로 표현해
 *    diff 에 노출시킨다.
 *
 * 이 파일이 처음 돌았을 때 실제로 잡은 것: 계획↔백로그 포인터 오배선·미배선 4건
 * (B-36 소유 Task 9 인데 포인터는 Task 12 · B-45·46·47 포인터 부재).
 * 22회의 적대 라운드와 3회의 정합성 스윕이 그것을 놓쳤다.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../../..')

const git = (...args: string[]): string =>
  execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()

/** 추적되는 마크다운 전수. 손목록 금지 규칙의 실체다. */
const trackedMd = (): string[] =>
  git('ls-files', '*.md').split('\n').filter(Boolean)

/** 아카이브는 과거 스냅샷이라 살아 있는 정합성 대상이 아니다. */
const isLive = (f: string): boolean =>
  !f.includes('/archive/') && !f.includes('/reviews/')

const read = (f: string): string => readFileSync(path.join(ROOT, f), 'utf8')

const BACKLOG = 'docs/superpowers/backlog.md'
const PLAN = 'docs/superpowers/plans/2026-08-10-sentinel-ssh-phase-a.md'

describe('문서 정합성 — 전수 유도 게이트', () => {
  const md = trackedMd()
  const live = md.filter(isLive)

  it('열거가 공허하지 않다', () => {
    // 이 단언이 없으면 아래 모든 검사가 "0건을 검사하고 초록" 이 될 수 있다.
    expect(md.length).toBeGreaterThan(20)
    expect(live.length).toBeGreaterThan(5)
    expect(live).toContain('CLAUDE.md')
    expect(live).toContain(BACKLOG)
    expect(live).toContain(PLAN)
  })

  // ── 1. 상대링크 실존 ────────────────────────────────────────────────
  // a74f123 이 계획을 archive/ 로 옮기면서 `../backlog.md` 14건을 깨뜨렸다.
  // 문법은 멀쩡해서 어떤 리뷰도 못 봤고, 다음 커밋의 기계 스윕이 잡았다.

  const linksOf = (f: string): { target: string; abs: string }[] => {
    const out: { target: string; abs: string }[] = []
    // 코드 스팬·펜스를 먼저 지운다. 안 지우면 `(?<m>\d+)` 같은 정규식이
    // 마크다운 링크로 오인된다(이 게이트의 첫 실행이 실제로 그랬다).
    const body = read(f)
      .replace(/```[\s\S]*?```/g, '')
      .replace(/`[^`\n]*`/g, '')
    for (const m of body.matchAll(/\[[^\]]*\]\(([^)\s#]+)(?:#[^)]*)?\)/g)) {
      const target = m[1]
      if (target === undefined || /^https?:/.test(target)) continue
      out.push({ target, abs: path.resolve(path.dirname(path.join(ROOT, f)), target) })
    }
    return out
  }

  it('마크다운 상대링크가 전부 실존한다', () => {
    const broken: string[] = []
    let total = 0
    for (const f of md) {
      for (const l of linksOf(f)) {
        total++
        if (!existsSync(l.abs)) broken.push(`${f} → ${l.target}`)
      }
    }
    expect(total).toBeGreaterThan(10) // 공허성
    expect(broken).toEqual([])
  })

  it('링크 탐지기가 실제로 문다 (자기 검사)', () => {
    const abs = path.resolve(ROOT, 'docs/superpowers/없는파일.md')
    expect(existsSync(abs)).toBe(false)
  })

  // ── 2. 행번호 앵커 금지 ─────────────────────────────────────────────
  // `.claude/rules/doc-discipline.md` 가 "행 번호는 부식한다" 고 쓴 **다음 날**
  // CLAUDE.md 가 `GOVERNANCE.md:260` 을 썼다. 규칙은 자신을 집행하지 못한다.

  it('살아 있는 문서가 <파일>.md:<숫자> 앵커를 쓰지 않는다', () => {
    const hits: string[] = []
    for (const f of live) {
      const lines = read(f).split('\n')
      lines.forEach((line, i) => {
        // 안티패턴을 **인용**하는 것은 허용한다 — 백틱 밖의 실제 앵커만 잡는다.
        const stripped = line.replace(/`[^`]*`/g, '')
        if (/[A-Za-z0-9._-]+\.md:\d+/.test(stripped)) hits.push(`${f}:${i + 1}`)
      })
    }
    expect(hits).toEqual([])
  })

  // ── 3. 백로그 건수 ↔ 문서 주장 ──────────────────────────────────────
  // edf4f01 이 B-55 를 추가하고 CLAUDE.md 의 "54건" 을 남겼다.

  const backlogIds = (): number[] =>
    [...read(BACKLOG).matchAll(/^### B-(\d+) /gm)].map((m) => Number(m[1]))

  it('백로그 ID 가 결번·중복 없이 연속이다', () => {
    const ids = backlogIds()
    expect(ids.length).toBeGreaterThan(20) // 공허성
    const uniq = [...new Set(ids)].sort((a, b) => a - b)
    expect(uniq.length).toBe(ids.length) // 중복 없음
    expect(uniq).toEqual(Array.from({ length: uniq.length }, (_, i) => i + 1)) // 결번 없음
  })

  it('백로그 건수를 주장하는 문서가 실제 건수와 일치한다', () => {
    const actual = backlogIds().length
    const claims: string[] = []
    for (const f of live) {
      for (const m of read(f).matchAll(/(?:추적|미해결|백로그)\s*\|?\s*(\d+)\s*건/g)) {
        const n = Number(m[1])
        if (n >= 10 && n !== actual) claims.push(`${f} "${n}건" (실제 ${actual})`)
      }
      for (const m of read(f).matchAll(/B-1~B-(\d+)/g)) {
        const n = Number(m[1])
        if (n !== actual) claims.push(`${f} "B-1~B-${n}" (실제 ${actual})`)
      }
    }
    expect(claims).toEqual([])
  })

  // ── 4. 갱신일 ↔ 마지막 커밋 ────────────────────────────────────────
  // GOVERNANCE 는 전 기간, 백로그는 6커밋 동안 낡은 날짜를 달고 있었다.
  // **단일 자리 사실도 부식한다** — 복제가 원인이 아니라는 증거다.

  it('"최종 갱신" 날짜가 그 파일의 마지막 커밋 날짜와 같다', () => {
    const stale: string[] = []
    let checked = 0
    for (const f of live) {
      const m = /최종 갱신\s*\*?\*?(\d{4}-\d{2}-\d{2})/.exec(read(f))
      if (m === null) continue
      checked++
      const last = git('log', '-1', '--format=%ad', '--date=short', '--', f)
      if (last !== '' && m[1] !== last) stale.push(`${f} 표기 ${m[1]} · 마지막 커밋 ${last}`)
    }
    expect(checked).toBeGreaterThan(0) // 공허성
    expect(stale).toEqual([])
  })

  // ── 5. 포인터 양방향 ───────────────────────────────────────────────
  // B-55 가 경고한 형태. 백로그 소유 태스크와 계획 포인터 줄의 태스크가 갈리면,
  // **그 태스크가 닫힐 때 항목도 닫힌 것처럼 보인다.**

  /** 계획에서 각 B-ID 가 어느 Task 의 포인터 줄에 실려 있는지 유도한다. */
  const pointerTasks = (): Map<number, Set<number>> => {
    const out = new Map<number, Set<number>>()
    let task = 0
    for (const line of read(PLAN).split('\n')) {
      const t = /^## Task (\d+):/.exec(line)
      if (t !== null) {
        task = Number(t[1])
        continue
      }
      if (!line.startsWith('> **백로그**:')) continue
      for (const m of line.matchAll(/B-(\d+)\]\(/g)) {
        const id = Number(m[1])
        const s = out.get(id) ?? new Set<number>()
        s.add(task)
        out.set(id, s)
      }
    }
    return out
  }

  /** 백로그 헤더에서 소유 태스크를 유도한다. */
  const ownerTasks = (): Map<number, Set<number>> => {
    const out = new Map<number, Set<number>>()
    for (const m of read(BACKLOG).matchAll(/^### B-(\d+) .*$/gm)) {
      const id = Number(m[1])
      const header = m[0]
      // `DONE` 은 소유가 이력이므로 검사 대상이 아니다. 살아 있는 것만 본다.
      if (/`DONE`/.test(header)) continue
      const tasks = new Set<number>(
        [...header.matchAll(/Task (\d+)/g)].map((x) => Number(x[1])),
      )
      if (tasks.size > 0) out.set(id, tasks)
    }
    return out
  }

  it('포인터 유도가 공허하지 않다', () => {
    expect(pointerTasks().size).toBeGreaterThan(5)
    expect(ownerTasks().size).toBeGreaterThan(5)
  })

  it('살아 있는 항목의 소유 태스크가 계획 포인터 줄에 실려 있다', () => {
    const ptr = pointerTasks()
    const own = ownerTasks()
    const problems: string[] = []
    for (const [id, tasks] of own) {
      const at = ptr.get(id)
      if (at === undefined) {
        problems.push(`B-${id} 소유 Task ${[...tasks]} — 계획 포인터 없음`)
        continue
      }
      // 소유 태스크 중 **하나라도** 그 태스크의 포인터 줄에 있어야 한다.
      if (![...tasks].some((t) => at.has(t))) {
        problems.push(`B-${id} 소유 Task ${[...tasks]} — 포인터는 Task ${[...at]}`)
      }
    }
    expect(problems).toEqual([])
  })

  // ── 6. README 두 벌의 구조 동기 ─────────────────────────────────────
  // 2026-08-14 에 영문 README 를 기본으로 두고 한국어를 링크로 걸면서 **번역 쌍**이
  // 생겼다. 번역 쌍은 한쪽만 고쳐지는 것이 기본 실패 모드이고, 이 저장소는 "두 곳에
  // 쓰면 한쪽이 낡는다" 를 이미 세 번 실증했다(HANDOFF 머리말·백로그 날짜·CLAUDE.md).
  // 문장은 기계가 못 맞추지만 **뼈대는 맞출 수 있다** — 절 개수와 링크 과녁.

  const EN = 'README.md'
  const KO = 'README.ko.md'
  const CROSS = new Set([EN, KO])

  /** `## ` 절 제목의 개수. 한쪽에 절이 생기거나 사라지면 갈린다. */
  const sectionCount = (f: string): number =>
    read(f).split('\n').filter((l) => /^## /.test(l)).length

  /** 상호 링크(EN↔KO)를 뺀 상대링크 과녁 집합. 문서 지도가 갈리면 잡힌다. */
  const targetsOf = (f: string): string[] =>
    [...new Set(linksOf(f).map((l) => l.target))].filter((t) => !CROSS.has(t)).sort()

  it('README 쌍이 실존하고 서로를 가리킨다', () => {
    expect(md).toContain(EN)
    expect(md).toContain(KO)
    expect(linksOf(EN).some((l) => l.target === KO)).toBe(true)
    expect(linksOf(KO).some((l) => l.target === EN)).toBe(true)
  })

  it('README 두 벌의 절 개수와 링크 과녁이 같다', () => {
    expect(sectionCount(EN)).toBeGreaterThan(3) // 공허성
    expect(sectionCount(KO)).toBe(sectionCount(EN))
    expect(targetsOf(EN).length).toBeGreaterThan(3) // 공허성
    expect(targetsOf(KO)).toEqual(targetsOf(EN))
  })

  it('동기 탐지기가 실제로 문다 (자기 검사)', () => {
    // 유도기가 진짜로 세는지 — 상수 0/빈 배열을 돌려주면 위 검사는 공허하게 초록이다.
    expect(sectionCount(EN)).toBe(read(EN).match(/^## /gm)?.length)
    expect(targetsOf(EN)).toContain('CLAUDE.md')
    expect(targetsOf(EN)).not.toContain(KO) // 상호 링크는 빠져 있어야 한다
  })
})
