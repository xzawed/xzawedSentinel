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
 * `kind` 는 **실행 채널**(exec / 나중에 sftp)이지 Intent 종류가 아니다. Intent 종류는
 * `sourceKind` 가 보존한다 — 둘을 합쳐 두면 다음이 완전히 같은 Operation 이 된다:
 *
 * | Intent | wire.text | 정책 티어 |
 * |---|---|---|
 * | `{kind:'exec', argv:['df','-h']}`   | `'df' '-h'` | allowlist 통과 시 **무승인** |
 * | `{kind:'shell', script:"'df' '-h'"}`| `'df' '-h'` | **항상 승인** |
 *
 * 실행 바이트가 같으니 "다른 명령 재생"은 아니지만, grant·감사가 Intent 를 식별하지
 * 못하게 된다(스펙 §4-2 · §7. Grok 라운드7 치명 2).
 *
 * `hash` 는 `sha256(sourceKind + "\0" + wire.text)` 다. 실행 바이트가 여전히 해시 입력에
 * 있으므로 "grant 는 실제로 보낸 바이트에 묶인다"는 성질은 그대로다. 구분자가 NUL 인
 * 이유는 `wire.text` 에 NUL 이 올 수 없어(§4-1) 접합 모호성이 원천적으로 없기 때문이다.
 *
 * `timeoutMs` 는 wire 에 들어가지 않으므로 해시에도 들어가지 않는다(스펙 §4-2 정합).
 */
export type Operation = {
  readonly kind: 'exec'
  readonly sourceKind: 'exec' | 'shell'
  readonly wire: WireCommand
  readonly hash: string
}
