import { SentinelError } from '../errors.js'

const refuse = (issue: string): SentinelError =>
  new SentinelError('CONFIG_INVALID', '설정 파일을 읽을 수 없다', { issues: [issue] })

/**
 * 설정 원문을 값으로 바꾼다. 스키마가 못 보는 것 — 객체가 되면서 사라지는 것 — 을 여기서 거부한다(B-171 · B-197).
 *
 * - **UTF-8 이 아니면 거부한다.** 관대하게 읽으면 글자가 U+FFFD 로 바뀐 채 스키마를 통과해, 적은 경로와 다른 규칙이 산다.
 * - **같은 객체에 같은 키가 두 번이면 거부한다.** `JSON.parse` 는 말없이 뒤의 것을 쓴다 — 앞에 적은 정책이 사라진다.
 */
export function readConfigSource(source: string | Uint8Array): unknown {
  const text = typeof source === 'string' ? source : decode(source)
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (e) {
    throw refuse(`JSON 문법 오류: ${e instanceof Error ? e.message : String(e)}`)
  }
  const twice = repeatedKeys(text)
  if (twice.length > 0) {
    throw new SentinelError('CONFIG_INVALID', '설정 검증 실패', {
      issues: twice.map((at) => `${at}: 같은 키를 두 번 적었다 — 하나만 남겨라`),
    })
  }
  return value
}

function decode(bytes: Uint8Array): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    throw refuse('파일 앞에 BOM 이 있다 — BOM 없는 UTF-8 로 저장하라')
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw refuse('UTF-8 이 아니다 — UTF-8 로 저장하라')
  }
}

type Frame = { readonly seen: Set<string> | undefined; at: string | number; atKey: boolean }

/** 겹친 키의 경로. **`JSON.parse` 를 통과한 원문만 받는다** — 문법은 보지 않고 자리만 센다. */
function repeatedKeys(text: string): string[] {
  const found: string[] = []
  const stack: Frame[] = []
  for (let i = 0; i < text.length; i += 1) {
    const top = stack.at(-1)
    switch (text[i]) {
      case '{':
        stack.push({ seen: new Set(), at: '', atKey: true })
        break
      case '[':
        stack.push({ seen: undefined, at: 0, atKey: false })
        break
      case '}':
      case ']':
        stack.pop()
        break
      case ',':
        if (top?.seen !== undefined) top.atKey = true
        else if (typeof top?.at === 'number') top.at += 1
        break
      case '"': {
        const start = i
        for (i += 1; text[i] !== '"'; i += 1) if (text[i] === '\\') i += 1
        if (top?.seen === undefined || !top.atKey) break
        // 풀어서 견준다 — `"\u0075ser"` 도 `"user"` 와 같은 키다.
        const key = JSON.parse(text.slice(start, i + 1)) as string
        top.at = key
        top.atKey = false
        if (top.seen.has(key)) found.push(stack.map((f) => String(f.at)).join('.'))
        top.seen.add(key)
        break
      }
    }
  }
  return found
}
