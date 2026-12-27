/**
 * POSIX sh 의 단어 복원 규칙을 최소한으로 모사한 **독립 오라클**.
 *
 * 이것은 인용기를 다시 구현한 것이 아니다 — 반대 방향인 *셸이 어떻게 되돌리는가*를
 * 구현한 것이다. 그래서 인용기·조립기와 **같이 틀릴 수 없다.** `toBe(리터럴)` 단언은
 * "함수가 계획 문서에 박힌 문자열과 같은가"만 보므로, 알고리즘 이해가 틀렸다면 구현과
 * 기대값이 나란히 틀린다(Grok 라운드6 M1 — 오라클 공모).
 *
 * 규칙: 인용 밖에서 IFS 문자는 단어를 가른다 · `\`는 다음 한 글자를 리터럴로 만든다 ·
 * `'`는 다음 `'`까지 전부 리터럴이다 · `"` 안에서는 `\\` · `\"` 만 풀고, 확장이 일어날 글자는 모사하지 않고 던진다.
 *
 * **이것이 증명하지 못하는 것**: 실제 dash/bash/ash 가 이 모델과 같은가. 그건 T1 Docker
 * 왕복(Task 13)의 몫이며 유닛으로는 증명할 수 없다 — 백로그 B-18.
 */
export function shellSplit(line: string): string[] {
  const IFS = ' \t\n'
  const words: string[] = []
  let cur = ''
  let started = false
  let i = 0

  while (i < line.length) {
    const c = line[i] as string

    if (IFS.includes(c)) {
      if (started) {
        words.push(cur)
        cur = ''
        started = false
      }
      i += 1
      continue
    }

    started = true

    if (c === "'") {
      i += 1
      while (i < line.length && line[i] !== "'") {
        cur += line[i] as string
        i += 1
      }
      if (i >= line.length) throw new Error('닫히지 않은 작은따옴표')
      i += 1
      continue
    }

    if (c === '"') {
      i += 1
      while (i < line.length && line[i] !== '"') {
        if (line[i] === '$' || line[i] === '`') throw new Error('큰따옴표 안의 확장')
        if (line[i] === '\\' && (line[i + 1] === '\\' || line[i + 1] === '"')) i += 1
        cur += line[i] as string
        i += 1
      }
      if (i >= line.length) throw new Error('닫히지 않은 큰따옴표')
      i += 1
      continue
    }

    if (c === '\\') {
      if (i + 1 >= line.length) throw new Error('백슬래시로 끝나는 줄')
      cur += line[i + 1] as string
      i += 2
      continue
    }

    cur += c
    i += 1
  }

  if (started) words.push(cur)
  return words
}

/**
 * 유니코드 정규화 쌍. **반드시 이스케이프로 쓴다.**
 *
 * 원래는 소스에 `'café'` 를 두 번 적고 하나에 `// NFD` 주석을 달았는데, 두 글자가 눈으로
 * 구분되지 않아 **둘 다 NFC 인 채로 아무도 모른 상태**였다(Grok 라운드8 M2). 테스트는
 * 같은 문자열을 두 번 왕복시키며 초록이었고, "정규화 형태를 바꾸지 않는다"는 주장은
 * 검증된 적이 없었다. "초록은 증거가 아니다"(CLAUDE.md)가 겨냥하는 바로 그 상태다.
 *
 * 아래 자기 검사는 주석이 사실인지를 **코드가** 지키게 한다.
 */
const CAFE_NFC: string = 'café' // c a f é(U+00E9) — 4 코드포인트
const CAFE_NFD: string = 'café' // c a f e ´(U+0301) — 5 코드포인트

if (
  CAFE_NFC === CAFE_NFD ||
  CAFE_NFC.normalize('NFD') !== CAFE_NFD ||
  CAFE_NFD.normalize('NFC') !== CAFE_NFC
) {
  throw new Error('코퍼스의 NFC/NFD 항목이 실제로 다른 정규화 형태가 아니다')
}

/** 인용기·조립기가 함께 통과해야 하는 공용 코퍼스. */
export const CORPUS: readonly string[] = [
  'hello',
  "it's",
  "a'b'c",
  "'",
  "''",
  '$(id)',
  '`id`',
  'a; reboot',
  'a | b',
  'a && b',
  '*',
  '~',
  '>out',
  '<in',
  '${HOME}',
  'a\nb',
  'a\tb',
  '  공백으로 감싼  ',
  '',
  '--',
  '-rf',
  '-', // cd 의 특수 피연산자. '-rf' 가 있다고 이것이 덮이지 않는다 — 5축 감사 치명
  '\\',
  '\\\\',
  "\\'",
  'a\\(id)b',
  "x\\';id #",
  '"큰따옴표"',
  '!history',
  '한글',
  '😀',
  CAFE_NFC,
  CAFE_NFD,
  'x'.repeat(3000),
]
