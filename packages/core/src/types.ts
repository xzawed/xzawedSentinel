export type ShellFamily = 'posix-sh'

/**
 * A단계는 exec 와 shell 만 다룬다. upload/download 변형은 SFTP realpath 해석이
 * 붙는 C단계 전송 태스크에서 이 유니온에 추가한다 — 지금 넣으면 realpath 없이
 * "Absolute" 라는 거짓 이름의 필드가 생긴다. 유니온에 나중에 추가하면 TypeScript
 * 망라성 검사가 assemble 을 강제로 갱신시킨다.
 */
export type Intent =
  | {
      readonly kind: 'exec'
      readonly argv: readonly string[]
      readonly cwd?: string
      readonly env?: Readonly<Record<string, string>>
      readonly timeoutMs?: number
    }
  | { readonly kind: 'shell'; readonly script: string; readonly cwd?: string; readonly timeoutMs?: number }

export type WireCommand = {
  readonly text: string
  readonly argvCanonical: readonly string[]
  readonly quoteStyle: ShellFamily
}

/**
 * hash 는 `sha256(wire.text)` 다 — 즉 **원격에 실제로 보낸 바이트**의 해시.
 * `timeoutMs` 는 wire 에 들어가지 않으므로 해시에도 들어가지 않는다(스펙 §4-2 정합).
 */
export type Operation = { readonly kind: 'exec'; readonly wire: WireCommand; readonly hash: string }
