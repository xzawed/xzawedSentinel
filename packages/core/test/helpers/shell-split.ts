/**
 * POSIX sh 의 단어 복원 규칙을 최소한으로 모사한 **독립 오라클**.
 *
 * 이것은 인용기를 다시 구현한 것이 아니다 — 반대 방향인 *셸이 어떻게 되돌리는가*를
 * 구현한 것이다. 그래서 인용기·조립기와 **같이 틀릴 수 없다.** `toBe(리터럴)` 단언은
 * "함수가 계획 문서에 박힌 문자열과 같은가"만 보므로, 알고리즘 이해가 틀렸다면 구현과
 * 기대값이 나란히 틀린다(Grok 라운드6 M1 — 오라클 공모).
 *
 * 규칙: 인용 밖에서 IFS 문자는 단어를 가른다 · `\`는 다음 한 글자를 리터럴로 만든다 ·
 * `'`는 다음 `'`까지 전부 리터럴이다.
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
  '\\',
  '"큰따옴표"',
  '!history',
  '한글',
  '😀',
  'café',        // NFC
  'café',  // NFD — 위와 다른 바이트열이며 그대로 보존돼야 한다
  'x'.repeat(3000),
]
