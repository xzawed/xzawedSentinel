import { SCREEN_TOTAL_MAX, SCREEN_VALUE_MAX, deceptiveMatcher, type TaintRef } from '@sentinel-ssh/core'

/**
 * 승인 화면에 싣는 값의 위생과 크기.
 *
 * `core` 의 `forMessage` 를 쓰지 않는 까닭은 상한이다. 저쪽은 오류 문장 속 이름을 위해 64자에서 자르는데, 여기서 자르면
 * 사람이 **못 본 꼬리**를 승인한다. 그래서 자르지 않고, 다 못 실으면 묻지 않는다(`fitsScreen`).
 *
 * 이스케이퍼를 공용으로 두지 않는 까닭은 `core/src/text/deceptive.ts` 가 적는다. 집합은 거기 것을 쓴다.
 */
const DECEPTIVE = deceptiveMatcher()

/** 보통 공백이 아닌 공백 — U+00A0 · U+3000. 설정에서는 받지만 화면에서는 보통 공백과 구별되지 않는다. */
const ODD_SPACE = /[^\S ]/gu

/**
 * 빈칸으로 그려지거나 글꼴에 따라 아무것도 안 그려지는 글자 — 빈 음표 머리 · 거란 문자 채움 · 상형문자 빈칸, 사용자 정의
 * 영역, 배정되지 않은 자리. 공용 술어에 넣지 않는 까닭은 설정이다: 거기서는 이스케이프가 아니라 부팅 거부가 된다.
 */
const BLANK = /[\p{Co}\p{Cn}\u{1d159}\u{16fe4}\u{13441}\u{13442}]/gu

/** 네 칸 들여쓰기 네 단까지는 그대로 둔다. 그보다 길면 뒤의 명령을 화면 밖으로 미는 데 쓰인다. */
const LONG_SPACES = / {17,}/g

/**
 * 오른쪽에서 왼쪽으로 쓰는 글자의 블록. 이 글자 뒤의 숫자와 문장부호는 클라이언트가 순서를 바꿔 그린다. 배정되지 않은 자리도
 * 방향이 정해져 있어 블록째 적는다.
 */
const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefe\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/gu

const BRIEF_MAX = 100

const length = (s: string): number => [...s].length

function escapeCodePoint(c: string): string {
  const n = c.codePointAt(0) ?? 0
  return n > 0xffff ? `\\u{${n.toString(16)}}` : `\\u${n.toString(16).padStart(4, '0')}`
}

/**
 * 값 하나를 화면에 싣는 모양. 긴 공백은 따옴표를 **닫고** 개수로 적는다 — 값 안의 따옴표는 언제나 이스케이프되므로
 * 값이 우리 표시를 흉내 낼 수 없다.
 */
export function forApprovalDisplay(value: string): string {
  // 위생은 `JSON.stringify` 뒤다 — 앞에서 하면 우리가 넣은 백슬래시를 stringify 가 다시 이스케이프한다.
  return JSON.stringify(value)
    .replace(DECEPTIVE, escapeCodePoint)
    .replace(ODD_SPACE, escapeCodePoint)
    .replace(BLANK, escapeCodePoint)
    .replace(LONG_SPACES, (s) => `"[공백 ${String(s.length)}개]"`)
}

/**
 * 보이는 순서가 저장된 순서와 다를 수 있는 값이면, 순서가 바뀌지 않는 표기. 아니면 `undefined` 다. 글자를 읽을 사람이 있으므로
 * `forApprovalDisplay` 를 대신하지 않고 곁에 적는다.
 */
export function inStoredOrder(value: string): string | undefined {
  const shown = forApprovalDisplay(value)
  const fixed = shown.replace(RIGHT_TO_LEFT, escapeCodePoint)
  return fixed === shown ? undefined : fixed
}

/**
 * 요청이 화면에 다 실리는가. exec 과 셸이 같이 부른다. `values` 는 요청이 고른 값, `rendered` 는 그것들이 실제로
 * 그려진 글이다 — 짧은 값 여럿이나 이스케이프로 부푼 값은 값마다의 상한으로 안 잡힌다.
 */
export function fitsScreen(values: readonly string[], rendered: string): boolean {
  return values.every((v) => length(v) <= SCREEN_VALUE_MAX) && length(rendered) <= SCREEN_TOTAL_MAX
}

/** 지난 요청의 것이라 이 요청을 나눠도 줄지 않는다. 상한에 세지 않는 대신 스스로 짧다. */
function brief(value: string): string {
  const points = [...value]
  // 그려진 길이로 센다 — 글자 하나가 이스케이프로 아홉 자까지 부푼다.
  let n = Math.min(points.length, BRIEF_MAX)
  let shown = forApprovalDisplay(points.slice(0, n).join(''))
  while (length(shown) > BRIEF_MAX + 2) shown = forApprovalDisplay(points.slice(0, --n).join(''))
  return n === points.length ? shown : `${shown}…(뒤 ${String(points.length - n)}자 생략)`
}

/** 인자마다 따옴표를 친다 — 이어 붙이면 `rm -rf /tmp/x` 라는 이름 하나와 그 명령이 같아 보인다. */
function briefArgv(argv: readonly string[]): string {
  let room = BRIEF_MAX
  const shown: string[] = []
  for (const arg of argv) {
    if (room <= 0) break
    const one = brief(arg)
    shown.push(one)
    room -= length(one) + 1
  }
  const left = argv.length - shown.length
  return shown.join(' ') + (left === 0 ? '' : ` …(뒤 인자 ${String(left)}개 생략)`)
}

/** 직전에 읽은 신뢰 불가 출력. 이 요청이 거기서 유도됐는지는 사람만 판단할 수 있다. */
export function taintLines(refs: readonly TaintRef[]): string {
  if (refs.length === 0) return ''
  const line = ({ id, source }: TaintRef): string =>
    `  ${id} · ${brief(source.hostId)}: ${source.script === undefined ? briefArgv(source.argvCanonical) : brief(source.script)}\n`
  return `⚠ 직전에 신뢰 불가 출력을 읽었습니다 — 최근 ${String(refs.length)}건:\n${refs.map(line).join('')}`
}
