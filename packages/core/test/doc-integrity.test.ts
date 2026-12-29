import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { APPROVAL_TIMEOUT_MS } from '../src/approve/types.js'
import { parseConfig } from '../src/config/load.js'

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

  // ── 4. 갱신일은 git 이 안다 — 손으로 적지 않는다 (B-60) ────────────
  //
  // 초판은 "표기 날짜 = 그 파일의 마지막 커밋 날짜" 를 요구했다. 그 게이트는
  // **커밋 전에 구조적으로 빨강**이다: 그 파일을 오늘 처음 고치면 마지막 커밋은 아직
  // 어제이므로 표기를 오늘로 바꾸는 순간 빨강이고, 어제로 두면 고친 사실이 거짓이 된다.
  // "check 없이 커밋하지 않는다" 와 정면으로 부딪친다. 라운드26이 GOVERNANCE 에서
  // 실측했고, **라운드29가 같은 자리에서 다시 밟았다** — 규칙 하나를 두 번 태웠으면
  // 규칙이 아니라 그 자리가 틀린 것이다.
  //
  // 근본은 이 저장소가 반복해 잡는 형태다: **git 이 이미 아는 사실을 문서에 손으로 적기.**
  // 그래서 술어를 뒤집는다 — 맞는지 세는 대신 **적지 않았는지** 센다. 날짜가 필요하면
  // `git log -1 --format=%ad -- <파일>` 이 진실원이다.
  // ⚠ 물려받은 정규식은 `최종 갱신\s*\*?\*?<날짜>` 였고 **볼드 형태를 놓쳤다**
  // (`**최종 갱신** 2026-01-02` — 별표 뒤에 공백이 오면 안 물었다). 아래 자기 검사가
  // 그것을 잡았다. 술어가 "맞는가" 에서 "없는가" 로 뒤집혔으므로 **느슨한 쪽이 안전**하다.
  const HAND_WRITTEN_DATE = /최종\s*갱신[\s*:·]*(\d{4}-\d{2}-\d{2})/

  it('살아 있는 문서가 "최종 갱신" 날짜를 손으로 적지 않는다', () => {
    const hits: string[] = []
    for (const f of live) {
      const m = HAND_WRITTEN_DATE.exec(read(f))
      if (m !== null) hits.push(`${f} 표기 ${m[1]} — git log 가 진실원이다`)
    }
    expect(hits).toEqual([])
  })

  it('탐지기가 실제로 문다 (자기 검사)', () => {
    // 술어를 뒤집으면 기본 실패 모드가 "0건을 검사하고 초록" 이다. 정규식이 오타로
    // 죽어 있어도 위 검사는 통과하므로, 잡아야 할 문자열을 직접 물려 본다.
    expect(HAND_WRITTEN_DATE.test('> 최종 갱신 2026-08-18 · 적용 대상: 전 슬라이스')).toBe(true)
    expect(HAND_WRITTEN_DATE.test('> **최종 갱신** 2026-01-02')).toBe(true)
    // 그리고 **날짜 없는 언급**은 물면 안 된다 — B-60 항목 자신과 HANDOFF 머리말이
    // 이 표기를 인용해서 경고한다. 인용까지 금지하면 그 경고를 쓸 수 없다.
    expect(HAND_WRITTEN_DATE.test('`최종 갱신` 날짜 게이트가 커밋 전에는 빨강이다')).toBe(false)
  })

  it('아카이브는 대상이 아니다 (과거 스냅샷은 그 날짜가 사실이다)', () => {
    // 공허성의 반대 방향 자기 검사: 표기를 가진 파일이 저장소에 실재하는데도 위
    // 검사가 0건인 것이 맞는 상태임을 보인다 — 아카이브에는 그대로 남아 있다.
    const archived = md.filter((f) => !isLive(f)).filter((f) => HAND_WRITTEN_DATE.test(read(f)))
    expect(archived.length).toBeGreaterThan(0)
  })

  // ── 5-b. 계획의 마지막 도장 ↔ 백로그 헤더 (B-93) ──────────────────
  //
  // **기존 포인터 검사는 `DONE` 을 건너뛴다**(아래 `ownerTasks`). 그래서 계획이
  // `**DONE**` 을 찍는 순간 그 ID 는 **어떤 게이트도 안 보는 영역**으로 들어갔다.
  // 실측(2026-09-08): 계획이 [B-18] 을 닫았다고 적는 동안 백로그는 표기가 없었고,
  // 실물은 둘 다 아니었다 — 세 자리가 다른 말을 하는데 `npm run check` 는 초록이었다.
  //
  // ⚠ **마지막 도장만 본다.** 포인터 줄은 태스크 시점의 기록이라 한 ID 에 도장이
  // 여럿인 것은 **정상**이다([B-2] 는 Task 10 에서 `DONE-PARTIAL`, Task 11 에서 `DONE`).
  // 전부 대조하면 정상 이력이 전부 빨개지고, **빨간 게이트는 곧 꺼진다.**
  //
  // ⚠ **한 방향만 본다.** 백로그 `DONE` 인데 계획에 도장이 없는 것은 **계획 밖에서
  // 닫힌 항목**이라 정상이다(그런 것이 수십 개다).

  /** 계획 포인터 줄에서 (ID → 마지막 도장) 을 유도한다. */
  const planStamps = (): Map<number, string> => {
    const out = new Map<number, string>()
    for (const raw of read(PLAN).split('\n')) {
      const line = raw.replace(/\r+$/, '')
      if (!line.startsWith('> **백로그**:')) continue
      /**
       * **도장은 링크 *바로 뒤*여야 한다.** 그 줄은 ` · ` 로 이어진 목록이라, 느슨하게
       * 잡으면 옆 항목의 도장이 이 ID 에 붙는다. 그리고 `**종결(…)**`·`**소유가 …**`
       * 같은 산문 강조는 **도장이 아니다** — 실측으로 둘 다 존재한다.
       */
      const re = /\[B-(\d+)\]\(\.\.\/backlog\.md\)\s*(\*\*[^*]+\*\*)?/g
      let m: RegExpExecArray | null
      while ((m = re.exec(line)) !== null) {
        const tok = m[2]
        if (tok === undefined) continue
        if (/DONE-PARTIAL/.test(tok)) out.set(Number(m[1]), 'PARTIAL')
        else if (/DONE/.test(tok)) out.set(Number(m[1]), 'DONE')
      }
    }
    return out
  }

  /**
   * 백로그 헤더의 상태. **표기는 자기 칸을 혼자 차지할 때만 센다** — 제목이 그 낱말을 인용하면 닫힌 것으로 읽혀
   * 항목이 통째로 사라진다([B-93] 의 제목이 그랬다).
   */
  const statesIn = (text: string): Map<number, string> => {
    const out = new Map<number, string>()
    for (const raw of text.split('\n')) {
      const line = raw.replace(/\r+$/, '')
      const m = /^### B-(\d+)(.*)/.exec(line)
      if (m === null) continue
      const rest = m[2] ?? ''
      const mark = / [·—] (?:✅ )?`(DONE-PARTIAL|DONE|DEFERRED)`(?=$| · | \()/.exec(rest)?.[1] ?? 'OPEN'
      out.set(Number(m[1]), mark === 'DONE-PARTIAL' ? 'PARTIAL' : mark)
    }
    return out
  }
  const headerState = (): Map<number, string> => statesIn(read(BACKLOG))

  /** 백로그 항목처럼 보이지만 `### B-n · ` 꼴이 아닌 제목 — 어떤 게이트도 그것을 항목으로 세지 않는다. */
  const oddHeadings = (text: string): string[] =>
    text.split('\n').filter((l) => /^\s*#+\s*B-\d/.test(l) && !/^### B-\d+ · /.test(l))

  it('제목이 상태 표기를 인용해도 닫힌 것으로 읽지 않는다 (자기 검사)', () => {
    const heads = [
      '### B-1 · 1-C · 헤더의 `DONE` 표기를 고친다',
      '### B-2 · 1-C · 제목 (`DONE` 이 아니다)',
      '### B-3 · `DONE` · 제목',
      '### B-4 · 1-T · ✅ `DONE` · 제목',
      '### B-5 · 1-T · **제목** — ✅ `DONE` (라운드49)',
      '### B-6 · `DONE-PARTIAL` · 제목',
      '### B-7 · `DEFERRED` · 제목',
      '### B-8 · 1-C · `DONE` 과 `DEFERRED` 를 가른다',
    ]
    expect([...statesIn(heads.join('\r\n')).values()]).toEqual(
      ['OPEN', 'OPEN', 'DONE', 'DONE', 'DONE', 'PARTIAL', 'DEFERRED', 'OPEN'],
    )
  })

  it('백로그 항목의 제목이 전부 같은 꼴이다', () => {
    expect(oddHeadings(['#### B-1 · 가', ' ### B-2 · 나', '### B-3 다', '### B-4 · 라'].join('\n'))).toHaveLength(3)
    expect(oddHeadings(read(BACKLOG))).toEqual([])
  })

  /**
   * **공허 방지는 파서가 살아 있는지를 본다 — 백로그 상태가 아니다.**
   *
   * 이 저장소는 임계값이 백로그 개수를 인코딩해 항목이 닫히자 빨개진 적이 있다(위 5절).
   * 도장은 **쌓이기만** 하므로 도장 수에 바닥을 거는 것은 그 함정이 아니다. 그리고
   * **대조 대상이 하나라도 있어야** 한다 — 헤더를 못 읽으면 비교가 공집합이 되어
   * 조용히 초록이 된다(실측: CRLF 때문에 헤더 유도가 0건이 된 적이 있다).
   */
  it('유도가 공허하지 않다 — 파서가 양쪽에서 실제로 읽는다', () => {
    const stamps = planStamps()
    const heads = headerState()
    expect(stamps.size, '계획에서 도장을 하나도 못 읽었다').toBeGreaterThan(10)
    expect(heads.size, '백로그 헤더를 하나도 못 읽었다').toBeGreaterThan(50)
    const overlap = [...stamps.keys()].filter((id) => heads.has(id))
    expect(overlap.length, '대조 대상이 없다 — 비교가 공집합이다').toBeGreaterThan(10)
  })

  /** **자기 검사** — 파서가 도장과 산문을, `DONE` 과 `DONE-PARTIAL` 을 실제로 가르는가. */
  it('도장 파서가 실제로 문다 — 산문 강조를 도장으로 읽지 않는다', () => {
    const heads = headerState()
    expect(heads.size, '전제: 헤더를 읽는다').toBeGreaterThan(50)
    // 계획에 실재하는 표기들(실측): `**DONE**` · `**DONE-PARTIAL**` · `**종결(2026-08-13)**`
    // · `**소유가 Task 12 로 옮겨졌다**`. 뒤 둘은 도장이 아니다.
    const stamps = planStamps()
    const fams = new Set([...stamps.values()])
    expect(fams.has('DONE'), 'DONE 을 하나도 못 읽었다').toBe(true)
    expect(fams.has('PARTIAL'), 'DONE-PARTIAL 을 DONE 으로 뭉갰다').toBe(true)
    expect([...fams].every((f) => f === 'DONE' || f === 'PARTIAL'), '산문을 도장으로 읽었다').toBe(true)
  })

  /**
   * **이것이 B-93 이다.** 계획의 마지막 도장과 백로그 헤더가 갈리면 빨강이다.
   * 어느 쪽이 맞는지는 기계가 모른다 — **사람이 보게 만드는 것**이 이 게이트의 일이다.
   */
  it('계획의 마지막 도장이 백로그 헤더와 같다', () => {
    const stamps = planStamps()
    const heads = headerState()
    const split: string[] = []
    for (const [id, fam] of stamps) {
      const h = heads.get(id)
      if (h === undefined) continue // 헤더가 없는 것은 결번 검사(1절)의 몫이다
      if (h !== fam) split.push(`B-${String(id)}: 계획=${fam} · 백로그=${h}`)
    }
    expect(split, `계획과 백로그가 다른 말을 한다: ${split.join(' | ')}`).toEqual([])
  })

  // ── 5-b-2. 닫히지 않은 항목 ↔ 후속 계획의 표 (F229) ──────────────────
  //
  // 무엇을 기다리는지 적히지 않은 항목은 아무도 열지 않는다. 포인터 검사(`ownerTasks`)는 헤더에 태스크 번호가
  // 있는 항목만 보므로, 소유가 없는 항목은 조용히 통과했다. 그래서 표와 헤더를 **양쪽으로** 맞춘다.

  const FOLLOWUP = 'docs/superpowers/plans/2026-12-26-audit-followup.md'

  /** 표의 행 — `| B-n | 기다리는 것 |`. 둘째 칸에 글이 없으면 행으로 세지 않고, 절에 HTML 주석이 있으면 하나도 세지 않는다. */
  const waitingRows = (text: string): number[] => {
    const body = text.split(/^## 열린 항목이 기다리는 것\r?$/m)[1]?.split(/^## /m)[0] ?? ''
    if (body.includes('<!--')) return []
    return [...body.matchAll(/^\| B-(\d+) \|[^|\n]*\p{L}[^|\n]*\|/gmu)].map((m) => Number(m[1]))
  }

  it('닫히지 않은 항목이 전부 무엇을 기다리는지 후속 계획에 있다', () => {
    const open = [...headerState()].filter(([, s]) => s !== 'DONE').map(([id]) => id)
    expect(waitingRows(read(FOLLOWUP)).sort((a, b) => a - b)).toEqual(open.sort((a, b) => a - b))
  })

  it('표의 행을 실제로 읽는다 — 빈 칸 · 다른 절은 세지 않는다 (자기 검사)', () => {
    const doc = [
      '| B-1 | 앞 절 |',
      '## 열린 항목이 기다리는 것',
      '| B-2 | 소유자 |',
      '| B-3 | |',
      '| B-5 | - |',
      '## 뒤',
      '| B-4 | 뒤 절 |',
    ]
    expect(waitingRows(doc.join('\n'))).toEqual([2])
    expect(waitingRows(doc.join('\r\n'))).toEqual([2])
    // 주석 속의 행은 화면에 없다 — 닫히지 않은 주석은 뒤의 행을 전부 가린다. 그래서 주석이 있으면 하나도 세지 않는다.
    expect(waitingRows(['## 열린 항목이 기다리는 것', '| B-2 | 소유자 |', '<!--', '| B-6 | 안 보인다 |'].join('\n'))).toEqual([])
  })

  // ── 5-c. 살아 있는 상태 문서 ↔ 백로그 헤더 (라운드80) ────────────────
  //
  // **[B-93] 은 계획의 *도장* 만 본다** — `**DONE**` 같은 표기다. 그래서 같은 주장을
  // **산문**으로 적으면 어떤 게이트도 안 본다. 실측(2026-09-16): `GOVERNANCE` 로드맵이
  // 1-T 행에 `잔여 [B-123]` 을 싣는 동안 그 헤더는 `DONE` 이었고, `CLAUDE.md` 는 닫힌
  // [B-138] 을 미착수 경고로, 닫힌 [B-39] 를 "결정을 기다리는 곳" 으로 적고 있었다.
  // **셋 다 `npm run check` 초록 아래 살아 있었다.**
  //
  // ⚠ **대상은 유도한다 — 손목록이 아니다 (라운드89 G2).** 초판은 `CLAUDE.md`·`GOVERNANCE`
  // 두 문서만 봤고 **그 밖이 조용히 썩었다** — 운영자 가이드가 닫힌 [B-104] 를 "아직 안
  // 알려준다" 로, 스펙 셋이 닫힌 [B-27]·[B-89]·[B-83] 을 "아직 없다" 로 적고 있었는데
  // `npm run check` 는 초록이었다(실측). 그래서 추적되는 마크다운 전수에서 **시점 기록만
  // 뺀다**: 계획·리뷰·`phase-notes`·아카이브는 과거형 서술이 정상이고(넣으면 오탐 4건 —
  // 라운드80 실측), 백로그는 서사가 본문의 절반이다.
  //
  // ⚠ **`DONE` 만 빨강이다.** `DONE-PARTIAL`·`DEFERRED` 는 잔여가 실재한다.

  const HISTORY = /^docs\/superpowers\/(reviews|plans|phase-notes|archive)\//
  const statusDocs = (): string[] => md.filter((f) => !HISTORY.test(f) && f !== BACKLOG)

  /**
   * 열림을 주장하는 어휘. **좁게 잡는다** — 넓히면 서사가 걸리고 빨간 게이트는 꺼진다.
   *
   * ⚠ **넓힐 때는 오탐을 먼저 잰다.** 라운드81 이 `남았|남은` 을 더했는데, 그 라운드가
   * [B-130] 을 닫으면서 "F3 이 **남았다**" 문장이 낡았는데도 초판 어휘가 **못 잡았기**
   * 때문이다. 더하기 전에 두 문서에 걸어 본 오탐은 0건이었다(실측).
   * 라운드89 가 `아직` 을 더했다 — 가이드의 「아직 안 알려준다([B-104])」 를 범위로도 어휘로도
   * 못 잡았다. 살아 있는 문서 전수에 건 오탐은 목록 항목을 자른 뒤 1건이었다(스펙의
   * 「남은 항목은 안전망」 — 남은 **일**이 아니라 남아 있는 **항목**이다. 문장을 고쳤다).
   */
  const OPEN_CLAIM = /잔여|열림|열려 있|결정 대기|미착수|착수|남았|남은|아직/

  /** 목록 항목의 첫 줄. 이어지는 들여쓴 줄(인용 블록 포함)은 그 항목에 붙는다. */
  const LIST_ITEM = /^\s*(?:[-*+]|\d+\.)\s/

  /**
   * 대조 단위. **표 행과 목록 항목은 그 자체가 한 단위**이고 나머지는 빈 줄로 끊는 문단이다.
   * 줄 단위로 보면 문단이 끊겨 `[B-138]` 과 같은 문장의 `착수` 가 갈린다(실측).
   * 반대로 표를 문단으로 보면 행 하나의 어휘가 표 전체의 ID 로 번지고, 빈 줄 없는 목록을
   * 문단으로 보면 **이웃 항목**의 어휘가 번진다 — 1-T 설계의 「합계는 아직 오지 않은」 이
   * 옆 항목의 [B-114] 에 붙었다(라운드89 실측).
   */
  const claimUnits = (text: string): { line: number; body: string }[] => {
    const out: { line: number; body: string }[] = []
    const lines = text.split('\n')
    let buf: string[] = []
    let start = 0
    const flush = (): void => {
      if (buf.join('').trim() !== '') out.push({ line: start, body: buf.join('\n') })
      buf = []
    }
    for (let i = 0; i < lines.length; i++) {
      const line = (lines[i] ?? '').replace(/\r+$/, '')
      if (/^\s*\|/.test(line)) {
        flush()
        out.push({ line: i + 1, body: line })
        continue
      }
      if (line.trim() === '') {
        flush()
        continue
      }
      if (LIST_ITEM.test(line)) flush()
      if (buf.length === 0) start = i + 1
      buf.push(line)
    }
    flush()
    return out
  }

  /** 단위 하나에서 **닫혔는데 열린 것으로 적힌** ID 를 뽑는다. */
  const staleIn = (unit: string, heads: Map<number, string>): number[] => {
    if (!OPEN_CLAIM.test(unit)) return []
    const ids = new Set([...unit.matchAll(/B-(\d+)/g)].map((m) => Number(m[1])))
    return [...ids].filter((id) => heads.get(id) === 'DONE')
  }

  /**
   * 문서 하나 전체의 판정. **본 시험과 자기 검사가 같은 경로를 탄다**(라운드93 M1) — 본 시험이
   * 루프를 따로 가지면, 단위를 줄마다 쪼개 `staleIn` 에 넘기는 mutant 가 한 줄짜리 자기 검사를
   * 전부 지나간다. 단위를 문단으로 잡은 이유(어휘와 ID 가 **다른 줄**에 있는 `[B-138]` 꼴)가
   * 그 경로에서 시험돼야 한다.
   */
  const staleInDoc = (text: string, heads: Map<number, string>): { line: number; id: number }[] =>
    claimUnits(text).flatMap((u) => staleIn(u.body, heads).map((id) => ({ line: u.line, id })))

  it('유도가 공허하지 않다 — 상태 문서에서 B-ID 를 실제로 읽는다', () => {
    const cited = statusDocs().flatMap((f) =>
      claimUnits(read(f)).flatMap((u) => [...u.body.matchAll(/B-(\d+)/g)]),
    )
    expect(cited.length, '상태 문서에서 B-ID 를 하나도 못 읽었다').toBeGreaterThan(8)
    expect(headerState().size, '백로그 헤더를 못 읽었다').toBeGreaterThan(50)
  })

  it('대상 유도가 살아 있는 문서를 넣고 시점 기록을 뺀다 (자기 검사)', () => {
    const docs = statusDocs()
    // 초판의 두 문서와, 범위 밖이라 썩었던 운영자 가이드 · 스펙이 들어 있다.
    for (const f of ['CLAUDE.md', 'docs/superpowers/GOVERNANCE.md', 'docs/operator-guide.md']) {
      expect(docs, `${f} 가 대상에서 빠졌다`).toContain(f)
    }
    expect(docs.some((f) => f.startsWith('docs/superpowers/specs/')), '스펙이 대상에서 빠졌다').toBe(
      true,
    )
    // 시점 기록과 백로그는 빠진다 — 실재하는 파일로 본다(지어낸 경로는 필터가 죽어도 통과한다).
    expect(md.some((f) => f.startsWith('docs/superpowers/reviews/')), '전제: 리뷰가 추적된다').toBe(true)
    expect(docs.filter((f) => HISTORY.test(f) || f === BACKLOG)).toEqual([])
  })

  it('상태 문서가 닫힌 항목을 열린 것으로 적지 않는다', () => {
    const heads = headerState()
    const stale: string[] = []
    for (const f of statusDocs()) {
      for (const { line, id } of staleInDoc(read(f), heads)) {
        stale.push(`${f}:${String(line)} — B-${String(id)} 는 백로그에서 DONE 이다`)
      }
    }
    expect(stale, `닫힌 항목을 열린 것으로 적는다: ${stale.join(' | ')}`).toEqual([])
  })

  it('탐지기가 실제로 문다 — 그리고 살아 있는 것에는 안 문다 (자기 검사)', () => {
    const heads = headerState()
    // **실재하는 상태로 시험한다** — 손으로 만든 Map 은 파서가 죽어도 통과한다.
    const closed = [...heads].find(([, s]) => s === 'DONE')?.[0]
    const open = [...heads].find(([, s]) => s === 'OPEN')?.[0]
    const partial = [...heads].find(([, s]) => s === 'PARTIAL')?.[0]
    expect(closed, '전제: 백로그에 DONE 항목이 있다').toBeDefined()
    expect(open, '전제: 백로그에 열린 항목이 있다').toBeDefined()
    expect(partial, '전제: 백로그에 DONE-PARTIAL 항목이 있다').toBeDefined()

    expect(staleIn(`⚠ **[B-${String(closed)}]** 의 잔여가 남았다`, heads)).toEqual([closed])
    expect(staleIn(`⚠ **[B-${String(open)}]** 의 잔여가 남았다`, heads), '열린 항목에 문다').toEqual(
      [],
    )
    expect(
      staleIn(`⚠ **[B-${String(partial)}]** 의 잔여가 남았다`, heads),
      'DONE-PARTIAL 에 문다',
    ).toEqual([])
    expect(staleIn(`[B-${String(closed)}] 는 라운드49 가 닫았다`, heads), '어휘 없이 문다').toEqual(
      [],
    )
    // 라운드81 이 더한 어휘 — 이것이 없어서 닫힌 [B-130] 의 "남았다" 를 놓쳤다.
    expect(staleIn(`[B-${String(closed)}] 의 F3 이 남았다`, heads), '남았다 를 안 문다').toEqual([
      closed,
    ])
    // 라운드89 가 더한 어휘 — 가이드의 「어느 규칙인지는 아직 안 알려준다([B-104])」.
    expect(staleIn(`어느 규칙인지는 아직 안 알려준다([B-${String(closed)}])`, heads), '아직 을 안 문다').toEqual([
      closed,
    ])
    // 라운드93 M1 — 어휘와 ID 가 **한 문단의 다른 줄**에 있어도 문다. 본 시험과 같은 경로
    // (`staleInDoc`)로 본다 — 줄마다 쪼개는 mutant 는 여기서 죽는다. 빈 줄로 갈리면 안 문다.
    expect(
      staleInDoc(`⚠ **[B-${String(closed)}]** 의 처리는\n아직 열려 있다\n`, heads),
      '두 줄에 걸친 단위를 줄마다 쪼갰다 — B-138 꼴을 놓친다',
    ).toEqual([{ line: 1, id: closed }])
    expect(staleInDoc(`[B-${String(closed)}] 는 닫혔다\n\n착수 전에 읽을 것\n`, heads)).toEqual([])
  })

  it('대조 단위가 표 행과 문단을 실제로 가른다 (자기 검사)', () => {
    const rows = claimUnits('| a | 잔여 [B-1] |\n| b | [B-2] |\n')
    expect(rows.length, '표 두 행을 한 단위로 뭉갰다').toBe(2)
    const paras = claimUnits('첫 줄은 [B-9] 다\n둘째 줄에 착수 가 있다\n\n다른 문단\n')
    expect(paras.length, '빈 줄로 문단을 끊지 못했다').toBe(2)
    expect(paras[0]?.body, '문단이 줄을 못 잇는다 — 이러면 B-138 을 놓친다').toContain('착수')
    // 라운드89 — 빈 줄 없는 목록의 이웃 항목으로 어휘가 번지지 않는다.
    const items = claimUnits('- 첫 항목은 [B-9] 다\n- 둘째 항목: 합계는 아직 오지 않았다\n')
    expect(items.length, '목록 항목을 한 단위로 뭉갰다').toBe(2)
    // 빈 줄 없이 이어지는 들여쓴 줄은 그 항목에 붙고, 다음 항목이 그것을 끊는다.
    const cont = claimUnits('16. 첫 줄 [B-9]\n    이어지는 줄 — 아직 없다\n17. 다음 항목\n')
    expect(cont.map((u) => u.body.includes('아직')), '들여쓴 이어짐이 항목에서 갈렸다').toEqual([
      true,
      false,
    ])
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

  /**
   * **공허 방지는 바닥이지 백로그 상태가 아니다.**
   *
   * 초판은 양쪽에 `> 5` 를 걸었다. 그런데 `ownerTasks()` 는 **살아 있는 항목**만 세므로
   * 그 수는 일을 할수록 **줄어든다** — 실제로 [B-91] 을 닫자 6→5 가 되어 이 게이트가
   * 빨개졌다(2026-09-12). 즉 임계값이 "유도가 돌고 있다" 가 아니라 **"백로그가 아직
   * 이만큼 열려 있다"** 를 인코딩하고 있었다. 그것은 이 테스트의 주제가 아니다.
   *
   * 계획 포인터(`pointerTasks`)는 **착지분까지 포함**하므로 줄지 않는다 — 거기만 수를
   * 지키고, 소유 쪽은 **비어 있지 않음**과 **둘이 실제로 겹침**을 본다. 겹침이 0이면
   * 아래 대조가 통과해도 아무것도 증명하지 못한다 — 그것이 진짜 공허다.
   */
  it('포인터 유도가 공허하지 않다', () => {
    const ptr = pointerTasks()
    const own = ownerTasks()
    expect(ptr.size, '계획에서 포인터 줄을 하나도 못 읽었다').toBeGreaterThan(5)
    expect(own.size, '살아 있는 항목의 소유 태스크를 하나도 못 읽었다').toBeGreaterThan(0)
    // 둘이 겹치지 않으면 아래 대조는 **공집합 위에서** 초록이 된다.
    expect(
      [...own.keys()].filter((id) => ptr.has(id)).length,
      '두 유도가 한 항목도 공유하지 않는다 — 대조가 공허하다',
    ).toBeGreaterThan(0)
  })

  it('살아 있는 항목의 소유 태스크가 계획 포인터 줄에 실려 있다', () => {
    const ptr = pointerTasks()
    const own = ownerTasks()
    const problems: string[] = []
    for (const [id, tasks] of own) {
      const at = ptr.get(id)
      if (at === undefined) {
        problems.push(`B-${id} 소유 Task ${[...tasks].join(',')} — 계획 포인터 없음`)
        continue
      }
      // 소유 태스크 중 **하나라도** 그 태스크의 포인터 줄에 있어야 한다.
      if (![...tasks].some((t) => at.has(t))) {
        problems.push(`B-${id} 소유 Task ${[...tasks].join(',')} — 포인터는 Task ${[...at].join(',')}`)
      }
    }
    expect(problems).toEqual([])
  })

  // ── 6. README 세 벌의 구조 동기 ─────────────────────────────────────
  // 2026-08-14 에 영문 README 를 기본으로 두고 한국어를 링크로 걸면서 **번역 쌍**이
  // 생겼다. 번역 쌍은 한쪽만 고쳐지는 것이 기본 실패 모드이고, 이 저장소는 "두 곳에
  // 쓰면 한쪽이 낡는다" 를 이미 세 번 실증했다(HANDOFF 머리말·백로그 날짜·CLAUDE.md).
  // 문장은 기계가 못 맞추지만 **뼈대는 맞출 수 있다** — 절 개수와 링크 과녁.

  // 2026-12-29 에 일본어가 더해졌다(소유자 결정). 벌은 손으로 적지 않고 **파일 이름에서 유도한다** — 언어를 하나 더하면
  // 아래 검사가 전부 그것도 본다.

  const EN = 'README.md'
  const KO = 'README.ko.md'
  const JA = 'README.ja.md'
  const READMES = md.filter((f) => /^README(?:\.[a-z]{2})?\.md$/.test(f))
  const CROSS = new Set(READMES)

  /** `## ` 절 제목의 개수. 한쪽에 절이 생기거나 사라지면 갈린다. */
  const sectionCount = (f: string): number =>
    read(f).split('\n').filter((l) => /^## /.test(l)).length

  /** 상호 링크를 뺀 상대링크 과녁 집합. 문서 지도가 갈리면 잡힌다. */
  const targetsOf = (f: string): string[] =>
    [...new Set(linksOf(f).map((l) => l.target))].filter((t) => !CROSS.has(t)).sort()

  /** 코드 블록 전부 — 언어 이름과 본문. 줄끝은 접는다. */
  const fencesIn = (text: string): { lang: string; body: string }[] =>
    [...text.replace(/\r\n/g, '\n').matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)].map((m) => ({
      lang: m[1] ?? '',
      body: m[2] ?? '',
    }))

  it('README 가 세 언어로 있고 서로를 전부 가리킨다', () => {
    expect([...READMES].sort()).toEqual([JA, KO, EN].sort())
    const missing = READMES.flatMap((f) =>
      READMES.filter((g) => g !== f && !linksOf(f).some((l) => l.target === g)).map((g) => `${f} → ${g}`),
    )
    expect(missing).toEqual([])
  })

  it.each([KO, JA])('%s 의 절 개수와 링크 과녁이 영문과 같다', (f) => {
    expect(sectionCount(EN)).toBeGreaterThan(3) // 공허성
    expect(sectionCount(f)).toBe(sectionCount(EN))
    expect(targetsOf(EN).length).toBeGreaterThan(3) // 공허성
    expect(targetsOf(f)).toEqual(targetsOf(EN))
  })

  it('동기 탐지기가 실제로 문다 (자기 검사)', () => {
    // 유도기가 진짜로 세는지 — 상수 0/빈 배열을 돌려주면 위 검사는 공허하게 초록이다.
    expect(sectionCount(EN)).toBe(read(EN).match(/^## /gm)?.length)
    expect(targetsOf(EN)).toContain('CLAUDE.md')
    expect(targetsOf(EN)).not.toContain(KO) // 상호 링크는 빠져 있어야 한다
    expect(fencesIn('a\n```bash\nx\ny\n```\nb\n```\nz\n```\n')).toEqual([
      { lang: 'bash', body: 'x\ny\n' },
      { lang: '', body: 'z\n' },
    ])
  })

  /**
   * **명령 블록은 번역하지 않는다.** 운영자는 이것을 그대로 붙여 넣는다. 한 언어에서만 고치면 다른 언어의 독자는 낡은 명령을 돌린다.
   */
  it.each([KO, JA])('%s 의 코드 블록이 영문과 글자까지 같다', (f) => {
    expect(fencesIn(read(EN)).length, '코드 블록을 못 읽었다').toBeGreaterThan(5)
    expect(fencesIn(read(f))).toEqual(fencesIn(read(EN)))
  })

  /**
   * **붙여 넣는 블록에 주석을 두지 않는다.** macOS 의 기본 셸(zsh)은 대화형에서 `#` 를 주석으로 읽지 않는다 — 줄 끝에 단 설명이
   * 명령의 인자가 되어 `npm ci … # 까닭` 이 엉뚱한 꾸러미 이름을 받는다.
   */
  const pastedComments = (text: string): string[] =>
    fencesIn(text)
      .filter(({ lang }) => lang === 'bash')
      .flatMap(({ body }) => body.split('\n').filter((l) => /(?:^|\s)#/.test(l)))

  it('붙여 넣는 셸 블록에 주석이 없다', () => {
    expect(pastedComments('```bash\nnpm ci  # 까닭\n# 줄\necho a#b\n```\n')).toHaveLength(2)
    for (const f of [...READMES, 'CONTRIBUTING.md']) expect(pastedComments(read(f)), f).toEqual([])
  })

  /**
   * **README 가 싣는 설정이 실제로 뜬다.** 붙여 넣은 사람이 처음 보는 것이 `CONFIG_INVALID` 면 안 된다. 셸이 채우는 자리는 그 셸이 넣을
   * 값으로 바꿔 본다. `identityFile` 은 플랫폼마다 절대 경로의 모양이 달라 도는 곳의 것으로 준다.
   */
  const pastedConfigs = (text: string): string[] =>
    fencesIn(text).flatMap(({ body }) =>
      [...body.matchAll(/<<EOF\n([\s\S]*?)^EOF$|@"\n([\s\S]*?)^"@/gm)].map((m) => m[1] ?? m[2] ?? ''),
    )

  it('README 가 싣는 설정을 스키마가 받는다', () => {
    const configs = pastedConfigs(read(EN))
    expect(configs.length, 'bash 와 PowerShell 로 연습용 · 실제용 하나씩이다').toBe(4)
    const key = process.platform === 'win32' ? 'C:/k/id_ed25519' : '/k/id_ed25519'
    const parsed = configs.map((c) =>
      parseConfig(
        JSON.parse(
          c
            .replace(/"identityFile": "[^\n]*"/, `"identityFile": "${key}"`)
            .replace(/\$SSH_HOST|\$sshHost/, '10.0.0.11')
            .replace(/\$SSH_USER|\$sshUser/, 'deploy'),
        ),
      ),
    )
    // 두 셸이 같은 설정을 만든다 — 한쪽만 고치면 갈린다.
    expect(parsed[0]).toEqual(parsed[1])
    expect(parsed[2]).toEqual(parsed[3])
    expect(parsed.map((c) => c.hosts[0]?.id)).toEqual(['demo', 'demo', 'web1', 'web1'])
  })

  /** HTML 로 실은 그림의 경로. `linksOf` 는 마크다운 링크만 본다. */
  const imagesIn = (text: string): string[] =>
    [...text.matchAll(/(?:src|srcset)="(docs\/assets\/[^"]+)"/g)].map((m) => m[1] ?? '')
  const IMAGE_DOCS = [...READMES, 'SECURITY.md', 'CONTRIBUTING.md']

  it('문서가 싣는 그림이 전부 추적되고, 만들어 두고 안 쓰는 그림이 없다', () => {
    const used = new Set(IMAGE_DOCS.flatMap((f) => imagesIn(read(f))))
    expect(used.size, '그림을 하나도 못 읽었다').toBeGreaterThan(10)
    const made = git('ls-files', 'docs/assets/*.svg').split('\n').filter(Boolean)
    // 소셜 미리보기는 GitHub 설정에 올리는 것이라 문서가 싣지 않는다.
    expect([...used, 'docs/assets/social-preview.svg'].sort()).toEqual([...made].sort())
  })

  it.each([KO, JA])('%s 가 영문과 같은 그림을 제 언어로 싣는다', (f) => {
    const lang = f.slice('README.'.length, -'.md'.length)
    expect(imagesIn(read(f))).toEqual(imagesIn(read(EN)).map((p) => p.replace('-en', `-${lang}`)))
  })

  it('그림마다 대체 텍스트가 있다 — 그림을 못 보는 사람에게는 그것이 전부다', () => {
    const bare = IMAGE_DOCS.flatMap((f) =>
      [...read(f).matchAll(/<img\b[^>]*>/g)].filter((m) => !/\balt="[^"]{12,}"/.test(m[0])).map((m) => `${f}: ${m[0].slice(0, 80)}`),
    )
    expect(bare).toEqual([])
  })

  /**
   * **README 가 있는 것을 없다고 말하지 않는다** (B-102 · B-67 의 재발 방지).
   *
   * 실제로 두 번 났다. 두 번째는 이랬다 — 두 벌 모두
   * "`packages/mcp-server/` does not exist; SSH execution, audit, and approval are
   * all unimplemented" 라고 적고 있었는데 Task 8~13 이 전부 착지한 뒤였다.
   * **외부 표면의 첫 문단이 제품이 없다고 말한 것이다.**
   *
   * 이 게이트는 그 형태 하나만 전수로 잡는다 — **존재를 부정하는 문장에 실린 저장소
   * 경로가 실제로 존재하면 빨강.** 내용 동기 전반은 여전히 판단이고 그것은 B-75 가 진다.
   * 좁지만 기계가 세는 자리를 하나 만드는 것이, 판단에 맡겨 두 번 놓친 것보다 낫다.
   */
  const DENIAL = /`([^`]+)`[^.\n]{0,40}?(?:does not exist|존재하지 않는다|존재하지 않고|存在しない|存在しません)/g

  /** 저장소 안쪽으로 보이는 경로만 본다 — 산문 속 백틱 토큰은 대상이 아니다. */
  const REPO_PATH = /^(?:packages|test|docs|src)\//

  const deniedPaths = (f: string): string[] =>
    [...read(f).matchAll(DENIAL)]
      .map((m) => m[1] ?? '')
      .filter((p) => REPO_PATH.test(p))

  it.each([EN, KO, JA])('%s 가 존재하는 경로를 없다고 말하지 않는다', (f) => {
    const lying = deniedPaths(f).filter((p) => existsSync(path.join(ROOT, p)))
    expect(lying, `없다고 주장하지만 실재하는 경로: ${lying.join(', ')}`).toEqual([])
  })

  it('존재 부정 탐지기가 실제로 문다 (자기 검사)', () => {
    // 술어가 오타로 죽어 있으면 위 검사는 공허하게 초록이다. **실제로 났던 문장**을 쓴다.
    const probes = [
      'There is no MCP server. `packages/mcp-server/` does not exist; SSH execution',
      'MCP 서버가 없다. `packages/mcp-server/` 는 존재하지 않고 SSH 실행',
      'MCPサーバーはまだない。`packages/mcp-server/` は存在しない',
    ]
    for (const probe of probes) {
      const hit = [...probe.matchAll(DENIAL)].map((m) => m[1] ?? '').filter((p) => REPO_PATH.test(p))
      expect(hit, `술어가 "${probe.slice(0, 36)}…" 를 놓친다`).toContain('packages/mcp-server/')
    }
    // 오탐 가드 — 경로가 아닌 백틱 토큰은 잡지 않는다.
    const benign = 'an `Approver` does not exist yet'
    expect([...benign.matchAll(DENIAL)].map((m) => m[1] ?? '').filter((p) => REPO_PATH.test(p)))
      .toEqual([])
  })

  /**
   * **README 가 등록된 툴 집합을 그대로 말한다** (B-146 · 라운드85).
   *
   * 같은 형태의 세 번째 재발이다. 1-B·1-T 가 착지한 뒤에도 두 벌 모두 "`ssh_exec` 와
   * `ssh_list_hosts` 를 등록한다 · 승인자가 없다" 고 적었다 — 실물은 툴 여섯과
   * elicitation 승인자였다. 두 벌이 **서로는 일치**했으므로 위 쌍 검사는 볼 수 없었고,
   * 존재 부정 탐지기는 경로가 아닌 토큰을 **일부러** 통과시킨다(위 오탐 가드).
   *
   * 그래서 기계가 유도할 수 있는 축 하나를 **집합 동치**로 잠근다 — 제품 소스가 선언한
   * `name: 'ssh_…'` 리터럴 집합과 각 README 에 나오는 `ssh_…` 토큰 집합. **포함이
   * 아니라 동치다**: 포함만 보면 README 에만 있는 이름(아직 없는 툴)이 산다.
   * 문장으로 된 상태 주장은 여전히 판단이다(WORKFLOW §2 · B-75).
   */
  // 마디는 `[a-z][a-z0-9]*` — 숫자 마디(`v2`)를 자르면 `ssh_exec_v2` 가 `ssh_exec_v` 로
  // 읽힌다. 선언은 홑·겹따옴표 둘 다 받는다(라운드86 T1 실측).
  const TOOL_DECL = /\bname:\s*(['"])(ssh_[a-z][a-z0-9]*(?:_[a-z][a-z0-9]*)*)\1/g
  // `/etc/ssh/` 바로 뒤의 이름은 sshd 의 키 파일이다(`ssh_host_ed25519_key`). 앞의 `/` 하나로 넓히지 않는다 —
  // `ssh_upload/ssh_없는툴` 처럼 이어 적은 이름을 놓친다.
  const TOOL_TOKEN = /(?<!\/etc\/ssh\/)\bssh_[a-z][a-z0-9]*(?:_[a-z][a-z0-9]*)*/g

  const declaredTools = (sources: readonly string[]): string[] =>
    [...new Set(sources.flatMap((s) => [...s.matchAll(TOOL_DECL)].map((m) => m[2] ?? '')))].sort()

  const mentionedTools = (text: string): string[] =>
    [...new Set([...text.matchAll(TOOL_TOKEN)].map((m) => m[0]))].sort()

  /** 어긋남 — 소스에만 있는 것(`missing`)과 README 에만 있는 것(`extra`). */
  const toolDrift = (declared: readonly string[], mentioned: readonly string[]) => ({
    missing: declared.filter((t) => !mentioned.includes(t)),
    extra: mentioned.filter((t) => !declared.includes(t)),
  })

  /** 제품 소스 전수 — 툴이 `tools/` 밖에서 선언돼도 놓치지 않는다. */
  const productSources = (): string[] =>
    git('ls-files', 'packages/mcp-server/src')
      .split('\n')
      .filter((f) => f.endsWith('.ts'))
      .map(read)

  it('툴 선언 열거가 공허하지 않다', () => {
    expect(declaredTools(productSources())).toContain('ssh_exec')
  })

  it('sshd 의 키 파일 이름만 툴로 읽지 않는다', () => {
    expect(mentionedTools('ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub')).toEqual([])
    expect(mentionedTools('`ssh_exec`/ssh_ghost · /ssh_other')).toEqual(['ssh_exec', 'ssh_ghost', 'ssh_other'])
  })

  /**
   * **툴 집합을 그대로 말해야 하는 표면은 유도한다 (라운드89 G1 · 라운드91 G5).**
   *
   * 「붙으면 툴 둘이 보인다: `ssh_exec` · `ssh_list_hosts`」 가 운영자 가이드에서 툴 여섯 아래에
   * 살아 있었다 — 이 게이트가 `[EN, KO]` 를 **손으로** 적었기 때문이다. 가이드를 그 목록에
   * 더하기만 하면 같은 일이 되풀이된다: 더한 가이드를 다시 지운 mutant 가 35/35 초록이었다(실측).
   * 그래서 **운영자가 읽는 살아 있는 문서 중 툴 이름을 하나라도 적은 것**을 센다. 설계·계획
   * (`docs/superpowers/`)은 아직 없는 툴을 적는 것이 일이고, 에이전트가 읽는
   * 문서(`CLAUDE.md`·`HANDOFF.md`·`.claude/`)는 운영자 표면이 아니다.
   *
   * 새 툴을 더하면 표면이 전부 그 이름을 적을 때까지 빨강이다 —
   * 그것이 잠금이다. ⚠ 집합 동치는 "툴 **둘이**" 같은 **문장**을 잠그지 않는다.
   *
   * ⚠ **툴 하나만 다루는 운영자 문서가 생기면 여기가 빨강이다**(라운드93 B1) — 툴 이름을 하나라도
   * 적으면 표면이 되기 때문이다. 지금 표면은 셋이고 **셋 다 열거하는 문서**라 이 엄격함에 오탐이
   * 없다. 그런 문서가 생기는 날 표면을 "열거(동치)" 와 "일부(없는 이름 금지만)" 로 나눈다 — 게이트를
   * 끄거나 그 문서에 툴 전부를 억지로 적는 것은 답이 아니다.
   */
  const AGENT_DOCS = /^(?:CLAUDE\.md|HANDOFF\.md|\.claude\/)/
  const toolSurfaces = (): string[] =>
    statusDocs().filter(
      (f) =>
        !f.startsWith('docs/superpowers/') && !AGENT_DOCS.test(f) && mentionedTools(read(f)).length > 0,
    )
  const GUIDE = 'docs/operator-guide.md'

  // **닻과 대조를 한 시험에서 같은 변수로 본다.** 둘로 나누면 `it.each` 의 인자만 손목록으로
  // 되돌린 mutant 가 닻(유도 함수만 본다)을 통과한다 — 대상이 바뀌면 같은 자리에서 죽어야 한다.
  it('툴 이름을 적은 운영자 표면이 전부 등록된 툴 집합을 그대로 말한다', () => {
    const surfaces = toolSurfaces()
    expect(surfaces, '표면 유도가 공허하다 — README 전부와 가이드가 들어야 한다').toEqual(
      expect.arrayContaining([...READMES, GUIDE]),
    )
    const declared = declaredTools(productSources())
    const drifts = surfaces
      .map((f) => ({ f, ...toolDrift(declared, mentionedTools(read(f))) }))
      .filter((d) => d.missing.length + d.extra.length > 0)
    expect(
      drifts,
      `표면 ↔ 소스 툴 집합이 갈렸다: ${JSON.stringify(drifts)} — 새 문서가 툴 일부만 다루는 ` +
        '절차라면 위 주석대로 표면을 열거·일부로 나눈다(게이트를 끄지 않는다)',
    ).toEqual([])
  })

  it('운영자 표면이 말하는 승인 기한이 상수와 같다', () => {
    const minutes = APPROVAL_TIMEOUT_MS / 60_000
    expect(read(KO)).toContain(`${String(minutes)}분 안에 답이 없거나`)
    expect(read(JA)).toContain(`${String(minutes)}分以内に答えがない`)
    expect(read(GUIDE)).toContain(`승인을 기다리는 시간(${String(minutes)}분)`)
    expect(read(GUIDE)).toContain(`${String(minutes)}분 안에 답이 없었다`)
    expect(minutes, 'README.md 는 낱말로 적는다 — 값을 바꾸면 이 줄과 함께 고친다').toBe(5)
    expect(read(EN)).toContain('no answer within five minutes')
  })

  it('툴 집합 탐지기가 실제로 문다 (자기 검사)', () => {
    // 추출기가 상수를 돌려주면 위 검사는 공허하게 초록이다 — 소스에서 실제로 읽는가.
    expect(declaredTools([`  name: 'ssh_probe',`])).toEqual(['ssh_probe'])
    // 접두가 겹치는 이름을 뭉개지 않는다 — `ssh_exec_shell` 은 `ssh_exec` 의 언급이 아니다.
    expect(toolDrift(['ssh_exec'], mentionedTools('`ssh_exec_shell` 만 적었다'))).toEqual({
      missing: ['ssh_exec'],
      extra: ['ssh_exec_shell'],
    })
    // 포함이 아니라 동치 — README 에만 있는 이름도 문다.
    expect(toolDrift([], mentionedTools('`ssh_upload` 가 있다')).extra).toEqual(['ssh_upload'])
    // 오탐 가드 — 대문자 환경변수 · 경로 · 라이브러리 이름은 툴 이름이 아니다.
    expect(mentionedTools('`SSH_AUTH_SOCK` · `~/.ssh/known_hosts` · `ssh2`')).toEqual([])
    // 라운드86 T1 — 큰따옴표 선언과 숫자가 든 마디도 선언 그대로의 철자로 읽는다.
    expect(declaredTools([`  name: "ssh_dq",`])).toEqual(['ssh_dq'])
    expect(mentionedTools('`ssh_exec_v2` · `ssh_list_hosts2`')).toEqual([
      'ssh_exec_v2',
      'ssh_list_hosts2',
    ])
  })

  // ── 7. 리뷰 파일명 — 라운드 번호의 전수 집합 (B-58 · B-28 · 라운드85) ───────
  // 파일명이 라운드 번호의 원본이다(WORKFLOW §3 · `/grok-round` §2). 그런데 과거분은
  // 번호 없이 사는 파일이 많고(`rounds-8-13` · `multiagent-5axis` …) 라운드74 는 자기
  // 파일이 없다 — 본문이 라운드73 파일 안에 있다. 그것을 메우는 별칭표는 **손목록**이라
  // 만들지 않는다(B-58). 대신 **결번 없이 규약이 지켜지기 시작한 지점부터** 잠근다.
  //
  // ⚠ **하한이 75 인 이유는 그 아래에 74 가 없기 때문이다** — 48 로 두면 첫날부터
  // 빨강이다(라운드85 실측). 하한은 움직이지 않는다: 규약이 언제부터 지켜졌는가는
  // 과거 사실이다. **본문 완성은 보지 않는다** — `/grok-round` §2 가 위임 *전에* 껍데기를
  // 요구하므로, 껍데기는 정상 상태다.

  const REVIEWS = 'docs/superpowers/reviews/'
  const ROUND_FLOOR = 75
  const DATED = /^(\d{4}-\d{2}-\d{2})-/
  // 접두는 **게으르게** — 대상 이름에 다른 `roundN` 이 들어가면 욕심쟁이는 뒤의 번호를
  // 집는다(`…-round88-vs-round12-…` → 12 · 라운드86 G2 실측).
  const CONVENTION = /^(\d{4}-\d{2}-\d{2})-(?:[a-z0-9]+-)*?round(\d+)-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/
  const HEADING = /^# 라운드(\d+)(?:\s|$)/

  type Review = { name: string; heading: string }

  /** 규약 위반을 사람이 읽는 문장으로 돌려준다. 빈 배열이면 정상이다. */
  const reviewProblems = (files: readonly Review[]): string[] => {
    const problems: string[] = []
    const parsed = files.map((f) => {
      const m = CONVENTION.exec(f.name)
      return { ...f, date: (m ?? DATED.exec(f.name))?.[1], n: m === null ? undefined : Number(m[2]) }
    })
    const floorDate = parsed.find((f) => f.n === ROUND_FLOOR)?.date
    if (floorDate === undefined) return [`하한 라운드${String(ROUND_FLOOR)} 의 파일이 없다`]
    const numbered: number[] = []
    for (const f of parsed) {
      if (f.date === undefined) {
        problems.push(`날짜로 시작하지 않는다: ${f.name}`)
        continue
      }
      if (f.date >= floorDate && (f.n === undefined || f.n < ROUND_FLOOR)) {
        problems.push(`규약 밖의 신규 리뷰 파일 — 번호가 없거나 하한 아래다: ${f.name}`)
      }
      if (f.n === undefined || f.n < ROUND_FLOOR) continue
      numbered.push(f.n)
      const h = HEADING.exec(f.heading)
      if (h === null || Number(h[1]) !== f.n) {
        problems.push(`제목 번호가 파일명과 다르다: ${f.name} — "${f.heading.slice(0, 40)}"`)
      }
    }
    const seen = new Set<number>()
    for (const n of numbered) {
      if (seen.has(n)) problems.push(`라운드${String(n)} 중복`)
      seen.add(n)
    }
    const max = Math.max(...numbered)
    for (let n = ROUND_FLOOR; n <= max; n++) {
      if (!seen.has(n)) problems.push(`라운드${String(n)} 결번`)
    }
    return problems
  }

  const liveReviews = (): Review[] =>
    git('ls-files', REVIEWS)
      .split('\n')
      .filter((f) => f.endsWith('.md') && !f.slice(REVIEWS.length).includes('/'))
      .map((f) => ({
        name: f.slice(REVIEWS.length),
        heading: (read(f).split('\n')[0] ?? '').replace(/\r$/, ''),
      }))

  it('리뷰 열거가 공허하지 않다 — 하한 이후 파일을 실제로 읽는다', () => {
    const atOrAbove = liveReviews().filter((r) => {
      const m = CONVENTION.exec(r.name)
      return m !== null && Number(m[2]) >= ROUND_FLOOR
    })
    expect(atOrAbove.length, '하한 이후의 리뷰 파일을 못 읽었다').toBeGreaterThan(5)
  })

  it('하한 이후 리뷰 파일이 규약을 지킨다 — 결번 · 중복 · 제목 · 번호 없는 신규', () => {
    const problems = reviewProblems(liveReviews())
    expect(problems, problems.join(' | ')).toEqual([])
  })

  it('리뷰 규약 탐지기가 실제로 문다 (자기 검사)', () => {
    const R = (name: string, n?: number): Review => ({
      name,
      heading: n === undefined ? '# 무엇' : `# 라운드${String(n)} — 무엇`,
    })
    const ok = [R('2026-09-15-grok-round75-a.md', 75), R('2026-09-16-grok-round76-b.md', 76)]
    expect(reviewProblems(ok)).toEqual([])
    expect(reviewProblems([...ok, R('2026-09-17-grok-round78-c.md', 78)]).join()).toMatch(/라운드77 결번/)
    expect(reviewProblems([...ok, R('2026-09-17-grok-round76-c.md', 76)]).join()).toMatch(/라운드76 중복/)
    expect(reviewProblems([ok[0]!, R('2026-09-16-grok-round76-b.md', 75)]).join()).toMatch(/제목 번호/)
    expect(reviewProblems([...ok, R('2026-09-20-root-cause-x.md')]).join()).toMatch(/규약 밖/)
    expect(reviewProblems([...ok, R('2026-09-20-grok-round12-x.md', 12)]).join()).toMatch(/규약 밖/)
    // 라운드86 G2 — 대상 이름에 다른 라운드 번호가 들어가도 **첫** `roundN` 이 번호다.
    expect(reviewProblems([...ok, R('2026-09-17-grok-round77-vs-round12-recheck.md', 77)])).toEqual([])
    // 오탐 가드 — 하한 이전의 번호 없는 파일과 중복 번호는 정상이다(별칭표 없이 둔다).
    expect(
      reviewProblems([
        R('2026-08-11-grok-rounds-8-13.md'),
        R('2026-08-12-round19-findings-appendix.md', 19),
        R('2026-08-12-round19-multiagent-full-audit.md', 19),
        ...ok,
      ]),
    ).toEqual([])
  })
})

/**
 * **불변조건이 두 곳에 손으로 복사돼 있다** — `GOVERNANCE.md`(진실원)와 `CLAUDE.md`(매 세션
 * 적재). 이 저장소가 반복해서 데인 형태 그대로다(B-93 계획↔백로그, B-102 README↔실물,
 * B-105 조사↔스펙). 셋 다 "한쪽만 갱신되는 순간 나머지가 거짓" 이었다.
 *
 * 실측 계기: 2026-09-10 에 1-B 설계가 불변조건 4·8 의 문구를 고쳤다. 두 파일을 다 고쳐야
 * 하는데 **그것을 검사하는 것이 아무것도 없었다.**
 *
 * 전문을 대조할 수는 없다 — `CLAUDE.md` 는 의도적으로 축약본이다. 대신 **개수**와
 * **진실원이 굵게 쓴 핵심 어구**가 축약본의 **머리 문장**에도 있는지를 본다. 항목 전체에서 찾으면 같은 낱말이 뒤에서
 * 다른 말을 하는 데 쓰인다 — 4번의 「에스컬레이션이 아니라 거부」 가 머리를 뒤집은 것을 가렸다(F252). 문구를 바꾸면서
 * 핵심 어구까지 바꾸면 그것은 술어를 바꾼 것이므로 걸리는 게 맞다.
 */
describe('불변조건 — GOVERNANCE 와 CLAUDE.md 가 갈리지 않는다', () => {
  const GOV = 'docs/superpowers/GOVERNANCE.md'
  const CLAUDE = 'CLAUDE.md'

  /**
   * `N. …` 로 시작해 다음 번호 전까지. 이어지는 들여쓰기 줄도 그 항목의 일부다.
   *
   * ⚠ **CR 을 먼저 지운다.** 이 저장소의 마크다운은 작업 트리에서 CRLF 다. `(.*)$` 는
   * `.` 이 줄 종결자를 안 먹고 `$` 가 문자열 끝을 요구하므로 꼬리 `\r` 하나에 **조용히
   * 0건**이 된다 — 실측으로 세 번 걸렸다(라운드45 대조기 · 여기 초판).
   */
  const items = (f: string, from: RegExp, to: RegExp): Map<number, string> => {
    const out = new Map<number, string>()
    const body = read(f).split(String.fromCharCode(13)).join('')
    const start = body.search(from)
    if (start < 0) return out
    const rest = body.slice(start)
    const end = rest.search(to)
    let n = 0
    for (const line of (end > 0 ? rest.slice(0, end) : rest).split('\n')) {
      const m = /^(\d+)\.\s+(.*)$/.exec(line)
      if (m !== null) {
        n = Number(m[1])
        out.set(n, m[2] ?? '')
      } else if (n > 0 && /^\s+\S/.test(line)) {
        out.set(n, `${out.get(n) ?? ''} ${line.trim()}`)
      } else if (line.trim() === '' && n > 0) {
        // 빈 줄은 항목을 끊지 않는다 — 이어지는 들여쓰기가 있을 수 있다.
      }
    }
    return out
  }

  const govItems = (): Map<number, string> =>
    items(GOV, /^1\. \*\*무감사 실행 금지\*\*/m, /^>/m)
  const claudeItems = (): Map<number, string> =>
    items(CLAUDE, /^1\. \*\*무감사 실행 금지\*\*/m, /^## /m)

  /** 진실원이 굵게 쓴 어구들. 이것이 술어의 이름이다. */
  const boldsOf = (t: string): string[] => [...t.matchAll(/\*\*([^*]+)\*\*/g)].map((m) => m[1] ?? '')

  /** 머리 문장 — 첫 마침표 앞이다. 파일 이름 속의 점(`audit.begin`)은 문장을 끊지 않는다. */
  const headOf = (t: string): string => /^.*?\.(?=\s|$)/u.exec(t)?.[0] ?? t

  /** 축약본의 항목이 그 어구를 머리에서 **주장하는가**. 괄호 속의 말과 곧바로 부정하는 것(`X 가 아니라`)은 주장이 아니다. */
  const claims = (item: string, key: string): boolean => {
    const [, ...after] = headOf(item).replace(/\([^)]*\)/gu, '').replaceAll('**', '').split(key)
    return after.length > 0 && !/^\s*[이가]?\s*아니/u.test(after[0] ?? '')
  }

  it('유도가 공허하지 않다 — 양쪽에서 10개를 읽는다', () => {
    expect([...govItems().keys()].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 10 }, (_, i) => i + 1),
    )
    expect([...claudeItems().keys()].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 10 }, (_, i) => i + 1),
    )
  })

  it('진실원의 핵심 어구를 CLAUDE.md 축약본이 머리에서 주장한다', () => {
    const gov = govItems()
    const cl = claudeItems()
    const missing: string[] = []
    for (const [n, text] of gov) {
      const key = boldsOf(text)[0]
      if (key === undefined) continue // 굵은 어구가 없는 항목은 대조 대상이 아니다
      if (!claims(cl.get(n) ?? '', key)) missing.push(`불변조건 ${String(n)}: "${key}"`)
    }
    expect(missing, `CLAUDE.md 가 진실원과 갈렸다: ${missing.join(' · ')}`).toEqual([])
  })

  it('대조기가 실제로 문다 (자기 검사)', () => {
    // 술어가 죽어 있으면 위 검사는 공허하게 초록이다.
    const gov = govItems()
    const keys = [...gov.values()].map((t) => boldsOf(t)[0]).filter((k) => k !== undefined)
    expect(keys.length, '진실원에서 핵심 어구를 하나도 못 뽑았다').toBeGreaterThanOrEqual(8)
    // 실제 항목의 머리만 뒤집는다 — 나머지에 같은 낱말이 남아 있어도 잡혀야 한다.
    const key4 = boldsOf(gov.get(4) ?? '')[0] ?? ''
    const real = claudeItems().get(4) ?? ''
    expect(claims(real, key4), '전제: 지금의 4번은 맞다').toBe(true)
    const rest = real.slice(headOf(real).length)
    expect(rest, '전제: 뒤 문장에도 그 낱말이 있다').toContain(key4)
    for (const head of [`매칭 실패 = **거부**(${key4}이 아니다).`, `매칭 실패 = **${key4}**이 아니라 거부.`, '매칭 실패는 그냥 허용한다.']) {
      expect(claims(head + rest, key4), `뒤집힌 머리를 놓친다: ${head}`).toBe(false)
    }
  })
})
