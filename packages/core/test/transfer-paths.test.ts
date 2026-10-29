import { describe, expect, it } from 'vitest'
import { canonicalAbsPathIssue, localRootIssue, type PathPlatform } from '../src/config/schema.js'
import { MAX_TRANSFER_PATH_CHARS } from '../src/transfer/limits.js'
import {
  containingRemoteRoot,
  isSameOrUnder,
  localPathIssue,
  localRootBootIssue,
  remoteUnder,
  requestedRemoteIssue,
} from '../src/transfer/paths.js'

/**
 * **전송 경로 술어 (설계 §4-1 · §4-2 · §4-3 · B-155 · B-40).**
 *
 * 전부 순수 문자열 판정이다 — 파일시스템도 네트워크도 건드리지 않는다. 그래서 두 가지가 가능하다.
 *
 * 1. **플랫폼 분기는 인자로 받는다.** 호스트가 분기를 고르면 윈도우 개발기가 초록인 채로 리눅스 CI 가 win32
 *    분기를 못 보고(또는 그 반대), 그 틈이 곧 "로컬이 초록인데 CI 가 빨갛다" 다. 아래 표는 어느 호스트에서나
 *    두 분기를 다 돈다.
 * 2. **보이지 않는 문자는 소스에 실물로 쓰지 않는다.** `String.fromCharCode` 로 만든다 — 그 선언은 ASCII 로 남는다.
 *
 * 거부 표는 **사유까지** 본다. `toBeDefined()` 만으로는 규칙 하나를 지워도 다른 규칙이 같은 입력을 받아 초록이다
 * (`".."` 는 끝이 점이기도 하다). 입력마다 **그 규칙의 말**이 사유에 있는지 단언해 규칙을 하나씩 지울 수 있게 한다.
 */

const LF = String.fromCharCode(0x0a)
const ESC = String.fromCharCode(0x1b)
const NUL = String.fromCharCode(0x00)
const RLO = String.fromCharCode(0x202e) // U+202E RIGHT-TO-LEFT OVERRIDE — BiDi
const ZWSP = String.fromCharCode(0x200b) // U+200B ZERO WIDTH SPACE
const LS = String.fromCharCode(0x2028) // U+2028 LINE SEPARATOR — Cf 가 아니라 Zl
const SUP1 = String.fromCharCode(0xb9) // U+00B9 — Windows 가 COM 뒤의 위첨자 1 도 장치로 읽는다
const SUP2 = String.fromCharCode(0xb2) // U+00B2 — 위첨자 2
const SUP3 = String.fromCharCode(0xb3) // U+00B3 — 위첨자 3
const LONE_HIGH = String.fromCharCode(0xd800) // 짝 없는 높은 서로게이트 — Cs, Cc/Cf 가 아니라서 hasDeceptive 가 못 문다
const LONE_LOW = String.fromCharCode(0xdc00) // 짝 없는 낮은 서로게이트
const EMOJI = String.fromCodePoint(0x1f600) // 짝이 맞는 서로게이트 한 쌍 — 고립이 아니다

/** 기만 코드포인트 표본. 사람이 읽는 경로와 실제 경로가 갈리게 하는 것들이다. */
const DECEPTIVE: [string, string][] = [
  ['LF', LF],
  ['ESC', ESC],
  ['NUL', NUL],
  ['RLO(BiDi)', RLO],
  ['ZWSP(zero-width)', ZWSP],
  ['U+2028(줄 구분자)', LS],
]

describe('localPathIssue — 조각마다 같은 규칙, 모든 플랫폼에서 (설계 §4-2)', () => {
  // [이름, 입력, 사유에 들어 있어야 하는 말]
  const REJECT: [string, string, string][] = [
    ['빈 문자열', '', '비어 있는'],
    ['절대 경로', '/a', '기준 상대 경로'],
    ['연속 구분자', 'a//b', '비어 있는'],
    ['끝 구분자', 'a/', '비어 있는'],
    ['./ 로 시작', './a', '".."'],
    ['가운데 ..', 'a/../b', '".."'],
    ['..', '..', '".."'],
    ['역슬래시', 'a\\b', '기준 상대 경로'],
    ['드라이브 상대', 'C:x', '기준 상대 경로'],
    ['대체 데이터 스트림', 'a:b', '기준 상대 경로'],
    ['LF', `a${LF}b`, '제어문자'],
    ['RLO(BiDi)', `a${RLO}b`, '제어문자'],
    ['끝이 점', 'a.', '공백이나'],
    ['끝이 공백', 'a ', '공백이나'],
    // 규칙은 **조각마다**다 — 마지막 조각에만 걸면 위 두 줄은 초록인 채로 아래 셋이 통과한다.
    ['가운데 조각이 점으로 끝난다', 'a./b', '공백이나'],
    ['가운데 조각이 공백으로 끝난다', 'a /b', '공백이나'],
    ['가운데 조각이 .', 'a/./b', '".."'],
    ['첫 조각이 장치', 'con/b.txt', '장치 이름'],
    ['장치 CON', 'CON', '장치 이름'],
    ['장치 + 확장자', 'con.txt', '장치 이름'],
    ['가운데 조각이 장치', 'sub/nul.txt', '장치 이름'],
    ['장치 COM1', 'COM1', '장치 이름'],
    ['장치 COM0', 'COM0', '장치 이름'],
    ['장치 LPT9 + 확장자', 'LPT9.log', '장치 이름'],
    ['장치 COM + 위첨자 1', `COM${SUP1}`, '장치 이름'],
    // 정규식의 갈래마다 한 줄 — 갈래 하나를 지운 mutant(prn|aux 제거 · lpt[0-9] → lpt[1-9] · 위첨자 2·3 제거)가 여기서 죽는다.
    ['장치 PRN', 'PRN', '장치 이름'],
    ['장치 AUX + 확장자(소문자)', 'aux.log', '장치 이름'],
    ['장치 LPT0', 'LPT0', '장치 이름'],
    ['장치 COM + 위첨자 2', `COM${SUP2}`, '장치 이름'],
    ['장치 LPT + 위첨자 3', `LPT${SUP3}`, '장치 이름'],
    ['길이 상한 + 1', 'a'.repeat(MAX_TRANSFER_PATH_CHARS + 1), String(MAX_TRANSFER_PATH_CHARS)],
    // 와이어 정의역 — 짝 없는 서로게이트. 판정은 `wireEncodableIssue` 의 것이고(`hasDeceptive` 는 Cs 를 못 문다) 위치마다 본다.
    ['고립 높은 서로게이트 — 첫 조각', `a${LONE_HIGH}b/c`, '서로게이트'],
    ['고립 높은 서로게이트 — 가운데 조각', `x/a${LONE_HIGH}b/c`, '서로게이트'],
    ['고립 높은 서로게이트 — 마지막 조각', `x/a${LONE_HIGH}b`, '서로게이트'],
    ['고립 낮은 서로게이트 — 첫 조각', `${LONE_LOW}.txt/c`, '서로게이트'],
    ['고립 낮은 서로게이트 — 가운데 조각', `x/${LONE_LOW}.txt/c`, '서로게이트'],
    ['고립 낮은 서로게이트 — 마지막 조각', `x/${LONE_LOW}.txt`, '서로게이트'],
    ['낮은 서로게이트가 높은 서로게이트 앞에 오면 쌍이 아니다', `a${LONE_LOW}${LONE_HIGH}b`, '서로게이트'],
  ]

  it.each(REJECT)('%s — 거부한다', (_name, rel, keyword) => {
    const why = localPathIssue(rel)
    expect(why).toBeDefined()
    expect(why).toContain(keyword)
  })

  /**
   * **오탐 가드 (검토 초점 2).** 거부를 넓히는 날 이 표가 먼저 빨개져야 한다 — 없으면 다음 사람이 정상 파일명을
   * 하나씩 막아 가며 "더 안전하다" 고 믿는다. `COM10` · `CONSOLE.txt` 는 장치 이름의 **접두**일 뿐 장치가 아니다.
   */
  const PASS: [string, string][] = [
    ['확장자', 'a.txt'],
    ['한글 + 공백', 'reports/보고서 2026.pdf'],
    ['점으로 시작', '.env'],
    ['점이 여럿', 'a.b.c'],
    ['COM10 은 장치가 아니다', 'COM10'],
    ['CONSOLE.txt 는 장치가 아니다', 'CONSOLE.txt'],
    ['장치 이름 접두 + 디렉터리', 'dir/nulls.txt'],
    ['가운데 조각이 장치 이름 뒤에 숫자가 이어진 이름', 'conf/aux2/x.txt'],
    ['조각 중간의 점', 'v1.2/notes.txt'],
    ['조각 안의 연속 점', 'a..b'],
    ['점 셋으로 시작하지만 이름이다', '...x'],
    ['조각 안의 공백', 'a b/c d'],
    ['점 디렉터리', '.config/app.json'],
    ['짝이 맞는 서로게이트(이모지)는 고립이 아니다', `a${EMOJI}b.txt`],
    ['이모지 디렉터리 + 이모지 파일', `${EMOJI}/${EMOJI}${EMOJI}.txt`],
    ['길이 상한 그대로', 'a'.repeat(MAX_TRANSFER_PATH_CHARS)],
  ]

  it.each(PASS)('%s — 통과한다 (오탐 가드)', (_name, rel) => {
    expect(localPathIssue(rel)).toBeUndefined()
  })

  /** 검토 초점 5 — 사유가 **고칠 형태**를 말한다. 모델이 이 문장만 보고 다시 부른다. */
  it.each(['C:\\work\\a.txt', '/home/u/a.txt', 'sub\\a.txt'])('%s — 문장이 고칠 형태를 말한다', (p) => {
    const why = localPathIssue(p) ?? ''
    expect(why).toContain('transfer.localRoot 기준 상대 경로')
    expect(why).toContain('"/"')
  })

  it.each(DECEPTIVE)('기만 코드포인트 %s 를 조각 어디서든 거부하고 사유가 그 문자를 되풀이하지 않는다', (_name, c) => {
    for (const rel of [`a${c}b`, `${c}a`, `a${c}`, `dir/a${c}b/c`]) {
      const why = localPathIssue(rel)
      expect(why).toBeDefined()
      expect(why).toContain('제어문자')
      expect(why).not.toContain(c)
    }
  })

  it.each([
    ['높은', LONE_HIGH],
    ['낮은', LONE_LOW],
  ])('고립 %s 서로게이트를 어느 위치에서든 거부하고 사유가 그 문자를 되풀이하지 않는다', (_name, c) => {
    for (const rel of [`a${c}b`, `${c}a`, `a${c}`, `dir/a${c}b/c`, c]) {
      const why = localPathIssue(rel)
      expect(why, JSON.stringify(rel)).toBeDefined()
      expect(why).toContain('서로게이트')
      expect(why).not.toContain(c)
    }
  })

  /**
   * **왜 거부하는가 — 승인 화면의 이름과 실제로 만들어지는 이름이 갈린다 (특성화).** 고립 서로게이트는 UTF-8 로
   * 인코딩할 수 없어 U+FFFD 로 바뀐다. Node 의 `fs` 는 경로 문자열을 그렇게 넘겨 이름을 만든다. 아직 없는 다운로드
   * 대상의 마지막 조각은 `realpath` 가 풀어 주지도 않으므로 화면에 오른 이름이 그대로 `fs` 로 간다 —
   * **"화면 ≠ 실제"**. 원격 경로는 같은 정의역을 `wireEncodableIssue` 로 이미 거부한다.
   *
   * 실측(같은 스크립트, node v22.18.0 win32 · node v22.23.3 linux 컨테이너): `writeFileSync(join(dir, 'a' + U+D800 + 'b'))`
   * 뒤 `readdirSync(dir, { encoding: 'buffer' })` 의 이름은 두 호스트 모두 `61efbfbd62` 였고 `readdirSync(dir)[0]` 은 요청한
   * 이름과 같지 않았다. 아래 단언은 그 메커니즘(인코딩)을 호스트와 무관하게 남긴다 — fs 를 건드리지 않는다.
   */
  it('근거: UTF-8 인코딩은 고립 서로게이트를 U+FFFD 로 바꾼다 — 그래서 이름이 갈린다', () => {
    expect(Buffer.from(`a${LONE_HIGH}b`, 'utf8').toString('hex')).toBe('61efbfbd62')
    expect(Buffer.from(`a${LONE_LOW}b`, 'utf8').toString('hex')).toBe('61efbfbd62')
    // 짝이 맞는 쌍은 바뀌지 않는다 — 오탐 가드의 근거다.
    expect(Buffer.from(`a${EMOJI}b`, 'utf8').toString('hex')).toBe('61f09f988062')
  })

  it('사유는 입력 경로를 싣지 않는다 — 사람이 읽는 표면으로 간다', () => {
    const rel = 'unique-segment-marker/..'
    expect(localPathIssue(rel)).not.toContain('unique-segment-marker')
  })
})

describe('원격 어휘 포함 (설계 §4-1)', () => {
  describe('remoteUnder — 루트 + 구분자 접두, 루트 자체는 아니다', () => {
    const CASES: [string, string, string, boolean][] = [
      ['루트 아래', '/srv/app/x', '/srv/app', true],
      ['깊은 아래', '/srv/app/a/b/c', '/srv/app', true],
      ['루트 자체', '/srv/app', '/srv/app', false],
      ['형제 접두 — /srv/app 은 /srv/application 을 담지 않는다', '/srv/application/x', '/srv/app', false],
      ['부모', '/srv', '/srv/app', false],
      ['루트 "/" 아래', '/etc/x', '/', true],
      ['루트 "/" 자체', '/', '/', false],
      ['상대 경로는 어느 루트 아래도 아니다 — "/" 라도', 'etc/x', '/', false],
    ]

    it.each(CASES)('%s', (_name, p, root, expected) => {
      expect(remoteUnder(p, root)).toBe(expected)
    })
  })

  describe('containingRemoteRoot — 가장 긴 루트', () => {
    const ROOTS = ['/srv/app', '/srv/app/releases']

    it('가장 긴 루트를 고른다 — 루트 순서와 무관하게', () => {
      expect(containingRemoteRoot('/srv/app/releases/x', ROOTS)).toBe('/srv/app/releases')
      expect(containingRemoteRoot('/srv/app/releases/x', [...ROOTS].reverse())).toBe('/srv/app/releases')
    })

    it('짧은 루트만 담는 경로는 그 루트다', () => {
      expect(containingRemoteRoot('/srv/app/current/x', ROOTS)).toBe('/srv/app')
    })

    it('형제 접두는 담기지 않는다 — allowlist.test.ts 의 사례', () => {
      expect(containingRemoteRoot('/srv/application/x', ROOTS)).toBeUndefined()
    })

    it('루트 자체는 담기지 않는다', () => {
      expect(containingRemoteRoot('/srv/app', ROOTS)).toBeUndefined()
      expect(containingRemoteRoot('/srv/app/releases', ROOTS)).toBe('/srv/app')
    })

    it('루트 "/" 는 루트 자체를 뺀 모든 경로를 담는다 — 넓이는 판정하지 않는다 (B-40)', () => {
      expect(containingRemoteRoot('/etc/x', ['/'])).toBe('/')
      expect(containingRemoteRoot('/', ['/'])).toBeUndefined()
    })

    it('"/" 와 더 좁은 루트가 같이 있으면 좁은 쪽이다', () => {
      expect(containingRemoteRoot('/srv/app/x', ['/', '/srv/app'])).toBe('/srv/app')
      expect(containingRemoteRoot('/etc/x', ['/', '/srv/app'])).toBe('/')
    })

    it('루트가 없으면 아무것도 담기지 않는다', () => {
      expect(containingRemoteRoot('/srv/app/x', [])).toBeUndefined()
    })
  })

  describe('requestedRemoteIssue — remoteRoots 와 같은 술어를 호출한다', () => {
    // config.test.ts 의 SHAPE_BAD 다섯과 같은 값이다.
    const SHAPE_BAD = ['/srv/app/../..', '/srv/app/..', '/srv//app', '/srv/app/.', '/srv/app/']

    /**
     * **술어는 복사하지 않고 호출한다.** 같은 모양 결함에 부팅 표면(`remoteRoots`)과 요청 표면(`remotePath`)이
     * **같은 문장**을 내야 한다 — 한쪽에 사본을 만들면 여기서 죽는다.
     */
    it.each(SHAPE_BAD)('%s — canonicalAbsPathIssue 와 같은 문장', (bad) => {
      expect(canonicalAbsPathIssue(bad)).toBeDefined()
      expect(requestedRemoteIssue(bad)).toBe(canonicalAbsPathIssue(bad))
    })

    it('상대 경로를 거부한다', () => {
      expect(requestedRemoteIssue('srv/app/x')).toBe(canonicalAbsPathIssue('srv/app/x'))
      expect(requestedRemoteIssue('srv/app/x')).toBeDefined()
    })

    it('한글 · 공백 경로는 통과한다 (오탐 가드)', () => {
      expect(requestedRemoteIssue('/srv/app/보고서 2026.pdf')).toBeUndefined()
    })

    /**
     * 원격 경로는 POSIX 다 — 로컬 조각 규칙(역슬래시 · 콜론 · 끝 점 · 장치 이름)을 **걸지 않는다.** 이 값들은 리눅스
     * 서버에서 정상 파일명이고, 로컬 규칙이 원격으로 새면 정상 전송이 막힌다.
     */
    it.each([
      ['역슬래시', '/srv/app/a\\b'],
      ['콜론', '/srv/app/a:b'],
      ['끝 점', '/srv/app/a.'],
      ['장치 이름', '/srv/app/con.txt'],
    ])('원격 POSIX 에서 정상인 이름은 통과한다 — %s', (_name, p) => {
      expect(requestedRemoteIssue(p)).toBeUndefined()
    })

    it('길이 상한 그대로는 통과하고 하나 넘으면 거부한다', () => {
      expect(requestedRemoteIssue(`/${'a'.repeat(MAX_TRANSFER_PATH_CHARS - 1)}`)).toBeUndefined()
      const why = requestedRemoteIssue(`/${'a'.repeat(MAX_TRANSFER_PATH_CHARS)}`)
      expect(why).toBeDefined()
      expect(why).toContain(String(MAX_TRANSFER_PATH_CHARS))
    })

    it('길이를 먼저 본다 — 상한을 넘는 상대 경로도 길이 사유다', () => {
      expect(requestedRemoteIssue('a'.repeat(MAX_TRANSFER_PATH_CHARS + 1))).toContain(
        String(MAX_TRANSFER_PATH_CHARS),
      )
    })

    it.each(DECEPTIVE)('기만 코드포인트 %s 를 거부하고 사유가 그 문자를 되풀이하지 않는다', (_name, c) => {
      const why = requestedRemoteIssue(`/srv/app/a${c}b`)
      expect(why).toBeDefined()
      expect(why).not.toContain(c)
    })

    it('BiDi 사유는 제어문자 계열을 말한다 — 와이어 사유와 구분된다', () => {
      expect(requestedRemoteIssue(`/srv/app/${RLO}x`)).toContain('제어문자')
    })

    it('와이어 정의역은 그대로 막는다 — NUL 과 고립 서로게이트', () => {
      expect(requestedRemoteIssue(`/srv/app${NUL}x`)).toContain('NUL')
      expect(requestedRemoteIssue(`/srv/app/${LONE_HIGH}`)).toContain('서로게이트')
    })

    it('"/" 는 모양으로는 통과한다 — 루트 밖이라는 판정은 포함 판정의 몫이다 (B-40)', () => {
      expect(requestedRemoteIssue('/')).toBeUndefined()
    })
  })
})

describe('localRootIssue — 플랫폼별 정규 절대 경로 (설계 §4-3 · B-155)', () => {
  const run = (platform: PathPlatform, p: string): string | undefined => localRootIssue(p, platform)

  describe('posix', () => {
    const BAD: [string, string, string][] = [
      ['상대 경로', 'rel', '절대 경로여야'],
      ['.. 가 있다', '/a/../b', '정규형이 아니다'],
      ['. 가 있다', '/a/./b', '정규형이 아니다'],
      ['끝 구분자', '/a/', '끝에 구분자'],
      ['연속 구분자', '//a', '정규형이 아니다'],
      ['윈도우 드라이브 경로', 'C:/w', '절대 경로여야'],
      // 와이어 정의역 — 짝 없는 서로게이트는 `fs` 가 U+FFFD 이름으로 바꿔 열어 적은 이름과 갈린다. 쓸 수 없는 루트는 죽은 설정이다.
      ['고립 높은 서로게이트(와이어 정의역)', `/srv/a${LONE_HIGH}b`, '서로게이트'],
      ['고립 낮은 서로게이트(와이어 정의역)', `/srv/${LONE_LOW}`, '서로게이트'],
    ]

    it.each(BAD)('%s — 거부한다', (_name, p, keyword) => {
      const why = run('posix', p)
      expect(why).toBeDefined()
      expect(why).toContain(keyword)
    })

    /** 오탐 가드 + [B-40] — 넓이는 판정하지 않는다: `/` 도 통과한다. */
    const OK: [string, string][] = [
      ['일반 절대 경로', '/srv/x'],
      ['루트 "/"', '/'],
      ['공백이 있는 이름', '/srv/x y/z'],
      ['역슬래시는 posix 의 구분자가 아니다', '/srv/a\\b'],
      ['짝이 맞는 서로게이트(이모지)는 고립이 아니다', `/srv/${EMOJI}`],
      // win32 의 조각 규칙(끝 점·공백 · 스트림 · 장치 이름)은 posix 로 새지 않는다 — posix 에서는 정상 이름이다.
      ['끝이 점인 이름', '/srv/w.'],
      ['끝이 공백인 이름', '/srv/w '],
      ['콜론이 있는 이름', '/srv/a:b'],
      ['장치 이름과 같은 이름', '/srv/CON'],
      ['NTFS 가 금지하는 문자가 있는 이름', '/srv/a?b*c<d>e|f"g'],
    ]

    it.each(OK)('%s — 통과한다', (_name, p) => {
      expect(run('posix', p)).toBeUndefined()
    })

    /**
     * **posix 모양 규칙은 `canonicalAbsPathIssue` 와 같은 판정이다** (Task 2 검토 M3 · 컨트롤러 판정). 결정 3 이 그 함수를
     * 부르지 못하게 해서(`C:/w` 를 거부한다) posix 분기는 같은 규칙을 따로 갖는다 — 그래서 둘이 갈리지 않는지 같은 줄에서 같이
     * 본다. 어느 쪽이든 모양 규칙 하나를 바꾼 mutant 가 여기서 죽는다. 사유 **문장**은 다르다(루트는 루트의 말을 한다) — 같아야
     * 하는 것은 판정이다.
     */
    it.each([
      ['/srv/x', true],
      ['/', true],
      ['rel', false],
      ['/a/../b', false],
      ['/a/', false],
      ['//a', false],
      ['/a/./b', false],
      ['/a//b', false],
      ['/..', false],
    ] as const)('%s — posix 루트 판정과 canonicalAbsPathIssue 가 같은 답이다 (통과: %s)', (p, ok) => {
      expect(run('posix', p) === undefined, 'localRootIssue(posix)').toBe(ok)
      expect(canonicalAbsPathIssue(p) === undefined, 'canonicalAbsPathIssue').toBe(ok)
    })
  })

  describe('win32', () => {
    const BAD: [string, string, string][] = [
      ['상대 경로', 'rel', '드라이브 절대 경로여야'],
      ['드라이브만', 'C:', '드라이브 절대 경로여야'],
      ['드라이브 상대', 'C:x', '드라이브 절대 경로여야'],
      ['드라이브 없는 루트', '\\w', '드라이브 절대 경로여야'],
      ['posix 절대 경로', '/srv/x', '드라이브 절대 경로여야'],
      ['슬래시로 쓴 UNC 는 드라이브가 없다', '//server/share', '드라이브 절대 경로여야'],
      ['.. 가 있다', 'C:\\a\\..\\b', '정규형이 아니다'],
      ['슬래시로 쓴 ..', 'C:/a/../b', '정규형이 아니다'],
      ['. 가 있다', 'C:\\a\\.', '정규형이 아니다'],
      ['연속 구분자', 'C:\\a\\\\b', '정규형이 아니다'],
      ['끝 구분자', 'C:\\a\\', '끝에 구분자'],
      ['끝 슬래시', 'C:/a/', '끝에 구분자'],
      ['UNC', '\\\\server\\share', 'UNC'],
      ['장치 경로 \\\\?\\', '\\\\?\\C:\\a', 'UNC'],
      ['장치 경로 \\\\.\\', '\\\\.\\C:\\a', 'UNC'],
      ['고립 높은 서로게이트(와이어 정의역)', `C:/w/a${LONE_HIGH}b`, '서로게이트'],
      ['고립 낮은 서로게이트(와이어 정의역)', `D:/${LONE_LOW}`, '서로게이트'],
      // 드라이브 뒤의 **조각마다** — Windows 가 다른 것을 여는 이름이면 그 루트는 적은 이름으로 영원히 풀리지 않는다.
      // 전송마다 CONFIG_INVALID 로 실패하는 죽은 설정이라 부팅이 거부한다(불변조건 9 · 최종 검토 m4). 마지막 조각에만 걸면
      // 아래의 "가운데" 줄들이 통과한다.
      ['끝이 점인 조각', 'C:\\w.', '공백이나'],
      ['끝이 공백인 조각', 'C:\\w ', '공백이나'],
      ['가운데 조각이 점으로 끝난다', 'C:\\a.\\b', '공백이나'],
      ['스트림 조각 ":"', 'C:\\w:s', '스트림'],
      ['가운데 조각의 스트림(슬래시)', 'C:/a:s/b', '스트림'],
      ['장치 이름 조각', 'C:\\CON', '장치 이름'],
      ['장치 이름 + 확장자 — 깊은 조각', 'C:\\a\\nul.txt', '장치 이름'],
      ['가운데 조각이 장치 이름(슬래시)', 'C:/com1/b', '장치 이름'],
      // NTFS 가 이름에 쓰지 못하게 하는 문자 — 그 루트도 영원히 풀리지 않는다(같은 죽은 설정 · 후속 판정 F2).
      ['물음표', 'C:\\w?', '쓰지 못하게'],
      ['별표', 'C:\\w*', '쓰지 못하게'],
      ['꺾쇠 <', 'C:\\w<', '쓰지 못하게'],
      ['꺾쇠 >', 'C:\\w>', '쓰지 못하게'],
      ['세로 막대', 'C:\\w|', '쓰지 못하게'],
      ['큰따옴표', 'C:\\w"', '쓰지 못하게'],
      ['가운데 조각의 금지 문자(슬래시)', 'C:/a?b/c', '쓰지 못하게'],
    ]

    it.each(BAD)('%s — 거부한다', (_name, p, keyword) => {
      const why = run('win32', p)
      expect(why).toBeDefined()
      expect(why).toContain(keyword)
    })

    /**
     * **술어는 복사하지 않고 호출한다** — 끝 점·공백과 장치 이름은 로컬 조각 규칙(`localPathIssue`)과 같은 잎 술어
     * (`transfer/win32-names.ts`)를 부른다. 그래서 같은 조각을 두 표면이 같이 거부한다 — 한쪽에 사본을 두면 여기서 갈린다.
     */
    it.each(['w.', 'w ', 'CON', 'nul.txt', 'LPT9.log', `COM${SUP1}`])(
      '조각 %j — 루트(win32)와 로컬 조각 규칙이 같이 거부한다',
      (segment) => {
        expect(run('win32', `C:\\${segment}`), 'localRootIssue').toBeDefined()
        expect(localPathIssue(segment), 'localPathIssue').toBeDefined()
      },
    )

    /**
     * **NTFS 금지 문자는 루트만 거부한다** (후속 판정 F2). 로컬 조각 규칙은 설계 §4-2 의 목록이 정하고 그 목록에 이 문자들은
     * 없다 — 리눅스에서는 정상 이름이고, Windows 에서 그런 이름은 전송 시점에 열리지 않아 닫힌 쪽으로 실패한다. 루트는 그 실패가
     * 모든 전송에 되풀이되는 죽은 설정이라 부팅이 막는다.
     */
    it.each(['?', '*', '<', '>', '|', '"'])('문자 %j — 루트(win32)는 거부하고 로컬 조각 규칙은 그대로 받는다', (ch) => {
      expect(run('win32', `C:\\a${ch}b`), 'localRootIssue').toContain('쓰지 못하게')
      expect(localPathIssue(`a${ch}b`), 'localPathIssue').toBeUndefined()
    })

    /**
     * 오탐 가드. **`C:/w` 는 통과한다** — JSON 에 백슬래시를 이스케이프해 적게 만들지 않는다 (B-155).
     * 드라이브 루트(`C:\` · `D:/`)는 끝 구분자가 있는 유일한 정규형이고, 넓이는 판정하지 않는다 (B-40).
     */
    const OK: [string, string][] = [
      ['역슬래시 경로', 'C:\\w'],
      ['슬래시 경로', 'C:/w'],
      ['드라이브 루트(역슬래시)', 'C:\\'],
      ['드라이브 루트(슬래시)', 'D:/'],
      ['소문자 드라이브 + 깊은 경로', 'c:/w/x'],
      ['구분자가 섞인 정규형', 'C:\\a/b'],
      ['공백이 있는 이름', 'C:\\Users\\me\\work dir'],
      ['짝이 맞는 서로게이트(이모지)는 고립이 아니다', `C:/${EMOJI}/w`],
      ['점이 가운데 있는 조각', 'C:\\w.x\\v1.2'],
      ['점으로 시작하는 조각', 'C:\\Users\\me\\.config'],
      ['장치 이름의 접두일 뿐인 조각', 'C:\\CONSOLE\\COM10'],
    ]

    it.each(OK)('%s — 통과한다', (_name, p) => {
      expect(run('win32', p)).toBeUndefined()
    })
  })

  describe('두 플랫폼 공통', () => {
    it('기만 코드포인트는 둘 다 거부하고 사유가 그 문자를 되풀이하지 않는다 (계획이 정한 것 4)', () => {
      for (const [, c] of DECEPTIVE) {
        for (const [platform, p] of [
          ['posix', `/srv/x${c}`],
          ['win32', `C:/w${c}`],
        ] as const) {
          const why = run(platform, p)
          expect(why, `${platform} ${JSON.stringify(p)}`).toBeDefined()
          expect(why).toContain('제어문자')
          expect(why).not.toContain(c)
        }
      }
    })

    /**
     * 와이어 정의역은 두 플랫폼 **모두** 거부한다 — 호출 한 줄이 플랫폼 분기 뒤에 있으므로 한 분기에만 걸려도 위 표 하나가
     * 초록인 채 다른 쪽이 뚫린다. 사유는 `wireEncodableIssue` 의 문장이고 입력을 되풀이하지 않는다(`localPathIssue` 와 같다).
     */
    it('고립 서로게이트는 둘 다 거부하고 사유가 그 문자를 되풀이하지 않는다 — 화면 ≠ 실제', () => {
      for (const c of [LONE_HIGH, LONE_LOW]) {
        for (const [platform, p] of [
          ['posix', `/srv/x${c}`],
          ['win32', `C:/w${c}`],
        ] as const) {
          const why = run(platform, p)
          expect(why, `${platform} ${JSON.stringify(p)}`).toBeDefined()
          expect(why).toContain('서로게이트')
          expect(why).not.toContain(c)
        }
      }
    })

    it('한 플랫폼의 정상 값이 다른 플랫폼에서는 거부된다 — 분기가 정말로 갈린다', () => {
      expect(run('posix', 'C:/w')).toBeDefined()
      expect(run('win32', '/srv/x')).toBeDefined()
      expect(run('posix', '/srv/x')).toBeUndefined()
      expect(run('win32', 'C:/w')).toBeUndefined()
    })
  })
})

describe('isSameOrUnder — 같거나 그 아래 (설계 §4-3 · §4-4)', () => {
  // [이름, child, parent, platform, how, 기대]
  const CASES: [string, string, string, PathPlatform, 'exact' | 'fold', boolean][] = [
    ['posix 아래', '/a/b', '/a', 'posix', 'exact', true],
    ['posix 같음', '/a', '/a', 'posix', 'exact', true],
    ['posix 루트 "/" 는 모든 절대 경로를 담는다', '/x', '/', 'posix', 'exact', true],
    ['posix 루트 "/" 자체', '/', '/', 'posix', 'exact', true],
    ['posix 형제 접두는 아래가 아니다', '/ab', '/a', 'posix', 'exact', false],
    ['posix 부모는 자식 아래가 아니다', '/a', '/a/b', 'posix', 'exact', false],
    ['posix exact 는 대소문자를 가른다', '/A/b', '/a', 'posix', 'exact', false],
    ['posix fold 도 대소문자를 접지 않는다 — 접는 것은 win32 뿐이다', '/A/b', '/a', 'posix', 'fold', false],
    ['posix 에서 역슬래시는 구분자가 아니다', '/a\\b', '/a', 'posix', 'exact', false],
    ['win32 exact 아래', 'C:\\a\\b', 'C:\\a', 'win32', 'exact', true],
    ['win32 exact 는 대소문자를 가른다', 'C:\\A\\b', 'C:\\a', 'win32', 'exact', false],
    ['win32 fold 는 대소문자를 접는다', 'C:\\A\\b', 'C:\\a', 'win32', 'fold', true],
    ['win32 슬래시는 구분자다', 'C:/a/b', 'C:\\a', 'win32', 'exact', true],
    ['win32 fold + 슬래시', 'c:/A/B', 'C:\\a', 'win32', 'fold', true],
    ['win32 드라이브 루트는 이미 구분자로 끝난다', 'C:\\a', 'C:\\', 'win32', 'exact', true],
    ['win32 드라이브 루트(슬래시)', 'C:/a', 'C:/', 'win32', 'exact', true],
    ['win32 같음', 'C:\\a', 'C:\\a', 'win32', 'exact', true],
    ['win32 fold 같음', 'c:\\A', 'C:\\a', 'win32', 'fold', true],
    ['win32 형제 접두는 아래가 아니다', 'C:\\ab', 'C:\\a', 'win32', 'fold', false],
    ['win32 다른 드라이브', 'D:\\a', 'C:\\', 'win32', 'fold', false],
  ]

  it.each(CASES)('%s', (_name, child, parent, platform, how, expected) => {
    expect(isSameOrUnder(child, parent, platform, how)).toBe(expected)
  })
})

describe('localRootBootIssue — 루트가 설정 디렉터리와 같거나 그 안이면 죽은 설정이다 (설계 §4-3)', () => {
  // [이름, localRoot, configDir, platform]
  const DEAD: [string, string, string, PathPlatform][] = [
    ['posix 안', '/cfg/out', '/cfg', 'posix'],
    ['posix 같음', '/cfg', '/cfg', 'posix'],
    ['posix — 설정 디렉터리 쪽의 끝 구분자', '/cfg/out', '/cfg/', 'posix'],
    ['posix — 설정 디렉터리 쪽의 ..', '/cfg/out', '/cfg/sub/..', 'posix'],
    ['win32 — 대소문자를 무시한다', 'C:\\CFG\\x', 'c:\\cfg', 'win32'],
    ['win32 — 슬래시로 쓴 루트', 'C:/cfg/out', 'C:\\cfg', 'win32'],
    ['win32 — 설정 디렉터리 쪽의 ..', 'C:\\cfg\\out', 'C:\\cfg\\sub\\..', 'win32'],
    ['win32 — 드라이브 루트를 설정 디렉터리로 둔 경우', 'C:\\anything', 'C:\\', 'win32'],
  ]

  it.each(DEAD)('%s — 사유를 낸다', (_name, localRoot, configDir, platform) => {
    const why = localRootBootIssue(localRoot, configDir, platform)
    expect(why).toBeDefined()
    expect(why).toContain('설정 디렉터리')
  })

  /**
   * 정상. **반대(설정 디렉터리가 루트 안)는 정상이다** — 그때를 위해 천장이 있다 (설계 §4-3). 그리고 접두가
   * 같을 뿐인 형제는 안이 아니다.
   */
  const FINE: [string, string, string, PathPlatform][] = [
    ['posix 밖', '/out', '/cfg', 'posix'],
    ['posix 형제 접두', '/cfgx', '/cfg', 'posix'],
    ['posix — 루트가 설정 디렉터리의 부모다', '/', '/cfg', 'posix'],
    ['posix — 대소문자는 가른다', '/CFG/x', '/cfg', 'posix'],
    ['win32 밖', 'C:\\out', 'C:\\cfg', 'win32'],
    ['win32 다른 드라이브', 'D:\\cfg', 'C:\\cfg', 'win32'],
    ['win32 — 루트가 설정 디렉터리의 부모다', 'C:\\', 'C:\\cfg', 'win32'],
  ]

  it.each(FINE)('%s — 사유가 없다', (_name, localRoot, configDir, platform) => {
    expect(localRootBootIssue(localRoot, configDir, platform)).toBeUndefined()
  })

  it('사유는 경로를 싣지 않는다', () => {
    expect(localRootBootIssue('/unique-root-marker/out', '/unique-root-marker', 'posix')).not.toContain(
      'unique-root-marker',
    )
  })
})
