import { forAuditDetail, type AuditCheck, type SegmentCheck } from '@sentinel-ssh/core'

const USAGE = 'node …/dist/cli.js audit verify\n'

/** `checkAudit` 의 짧은 사유를 사람의 말로. 여기 없는 것은 이미 문장이다. */
const REASONS: ReadonlyMap<string, string> = new Map([
  ['seq', '번호가 이어지지 않는다'],
  ['prevHash', '앞 줄에 이어지지 않는다'],
  ['tenant', '다른 테넌트의 기록이다'],
  ['hash', '내용이 해시와 다르다'],
  ['anchor', '끝이 앵커와 다르다 — 줄이나 파일이 없어졌거나 앵커가 바뀌었다'],
  ['start', '앞 조각의 끝에 이어지지 않는다 — 달라진 것은 앞 조각의 끝일 수 있다'],
  ['empty', '비어 있다'],
  ['later', '앵커가 가리키는 것보다 뒤의 조각이다 — 앵커가 옛것으로 되돌아갔다'],
])
const say = (reason: string | undefined): string => forAuditDetail(REASONS.get(reason ?? '') ?? reason ?? '알 수 없음', 400)

const lineOf = (s: SegmentCheck): string => {
  const range = s.first === undefined ? '' : ` (seq ${String(s.first)}~${String(s.first + s.records - 1)})`
  const counted = `기록 ${String(s.records)}건${range}`
  switch (s.result) {
    case 'ok':
      return `${counted} — 이어진다`
    case 'missing':
      return '여기 없다 — 옮겨 둔 조각이면 정상이다'
    case 'unreadable':
      return `읽지 못했다 — ${say(s.reason)}`
    case 'broken':
      return `깨졌다 — ${s.line === undefined ? '' : `${String(s.line)}번째 줄: `}${say(s.reason)}. 이어지는 것은 ${counted}`
  }
}

/**
 * **`audit verify` — 모든 조각을 처음부터 앵커까지 센다 (B-175).** 부팅은 지금 조각만 센다.
 *
 * 종료코드: 0 전부 이어진다 · 1 깨졌다 · 2 사용법 · 3 깨진 곳은 없지만 다 확인하지 못했다(조각이 없거나 읽지 못했다).
 * 3 을 0 과 가르는 까닭: 조각을 지운 조작이 「확인했다」 로 읽히면 안 된다. `check` 가 던지면 `runCli` 가 3 으로 끝낸다.
 */
export function auditCommand(args: readonly string[], stderr: (s: string) => void, check: () => AuditCheck): number {
  if (args.length !== 2 || args[1] !== 'verify') {
    stderr(USAGE)
    return 2
  }
  const { segments, anchor, trace } = check()
  for (const s of segments) stderr(`${s.file}${s.to === undefined ? '' : ` ~ ${s.to}`}  ${lineOf(s)}\n`)
  if (anchor !== undefined) stderr(`앵커  ${anchor.result === 'broken' ? '깨졌다' : '읽지 못했다'} — ${say(anchor.reason)}\n`)
  if (trace !== undefined) {
    stderr('끝에 적다 만 기록이 있다 — 도는 서버가 지금 적는 중이거나, 강제로 죽은 흔적이라 다음 서버가 잇는다\n')
  }

  if (anchor?.result === 'broken' || segments.some((s) => s.result === 'broken')) {
    stderr('감사 체인이 깨졌다. 고치지 말고 그대로 보관하라 — 운영자 가이드 §7-1\n')
    return 1
  }
  if (anchor === undefined && segments.length === 0) {
    stderr('감사 기록이 없다 — 서버가 뜬 적이 없거나, 지워졌거나, 위의 설정이 그 서버의 것이 아니다\n')
    return 3
  }
  if (anchor !== undefined || segments.some((s) => s.result !== 'ok')) {
    stderr('읽은 것에서 깨진 곳은 없다. 여기 없거나 읽지 못한 것은 확인하지 못했다\n')
    return 3
  }
  stderr('감사 체인이 처음부터 앵커까지 이어진다\n')
  return 0
}
