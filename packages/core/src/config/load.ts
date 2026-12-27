import { createHash } from 'node:crypto'
import path from 'node:path'
import { SentinelError } from '../errors.js'
import { hasDotDotSegment } from '../policy/rules.js'
import {
  ConfigSchema,
  HOST_PLATFORM,
  localRootIssue,
  type PathPlatform,
  type SentinelConfig,
} from './schema.js'

/** 서버를 띄운 폴더와 드라이브가 무엇이든 같은 파일을 가리키는가. Windows 의 `/a` 는 `isAbsolute` 지만 현재 드라이브를 따른다. */
const isFixedPath = (p: string, platform: PathPlatform): boolean =>
  path[platform].isAbsolute(p) && (platform === 'posix' || path.win32.parse(p).root.length > 1)

/**
 * 키 파일의 자리가 하나로 정해지는가. 첫 연결이 아니라 부팅이 말한다.
 *
 *   - 상대 경로와 `~` 는 서버를 띄운 폴더에 따라 다른 파일이거나 없는 파일이다.
 *   - `..` 는 전송의 천장이 글자로 접고(`path.resolve`) 키는 쓴 그대로 읽는다. POSIX 에서 앞의 조각이 링크면 지키는 파일과 읽는
 *     파일이 갈린다(B-162). Windows 는 둘 다 글자로 접지만 규칙은 하나로 둔다.
 */
function identityFileIssue(p: string, platform: PathPlatform): string | undefined {
  if (!isFixedPath(p, platform)) return '절대 경로여야 한다 — ~ 는 펴지 않고, Windows 에서는 드라이브까지 적는다'
  return hasDotDotSegment(platform === 'win32' ? p.replaceAll('\\', '/') : p)
    ? '".." 조각은 쓸 수 없다 — 링크 뒤의 ".." 는 읽는 파일과 전송이 지키는 파일을 가른다. ".." 를 푼 경로를 적으라'
    : undefined
}

/** 설정 소스는 단 하나다. 폴백 체인을 추가하지 말 것 (스펙 §6-1). */
export function configPath(env: NodeJS.ProcessEnv, home: string, platform: PathPlatform = HOST_PLATFORM): string {
  const explicit = env['SENTINEL_SSH_CONFIG']
  if (explicit !== undefined && explicit !== '') return explicit
  // 홈이 비면 경로가 상대가 되어 **현재 폴더의** 설정과 신뢰 저장소를 읽는다 — 남이 준 프로젝트가 정책을 정한다(B-197).
  if (!isFixedPath(home, platform)) {
    throw new SentinelError('CONFIG_INVALID', '설정 파일의 자리를 정할 수 없다', {
      issues: ['홈 디렉터리가 비었거나 절대 경로가 아니다 — HOME 을 바로잡거나 SENTINEL_SSH_CONFIG 로 설정 파일을 지정하라'],
    })
  }
  return path[platform].join(home, '.sentinel-ssh', 'config.json')
}

/**
 * 객체 그래프를 **제자리에서** 깊이 동결한다.
 *
 * 라운드28(R28-01·R28-04)이 연 자리다. 이 저장소는 같은 결함을 세 번 고쳤는데
 * (`ResolvedHost` · `Operation` · `vet` 기록) 매번 **그 한 객체**만 고쳤고, 정작
 * 그 셋의 입력인 **설정 트리는 통째로 변조 가능**한 채였다. 실측:
 *
 *     cfg.policy.autoAllow.push({argv0:'rm', args:[{anyOne:true},{anyOne:true}]})
 *     → 판정 needs-approval → allow, 그런데 engine.epoch 은 그대로
 *
 * `readonly` 는 타입 마찰일 뿐 런타임에 아무것도 막지 않는다 — `Operation` 2단 동결이
 * 같은 이유로 필요했다. ESM 은 strict mode 라 동결 뒤 쓰기는 **조용히 무시되지 않고
 * throw** 된다. 그것이 목적이다.
 *
 * 순환 참조는 zod 파싱 결과에 나올 수 없지만, 이 함수가 다른 곳에서 재사용될 때를
 * 위해 `seen` 으로 막는다 — 무한 재귀는 부팅을 멈춘다.
 */
export function deepFreeze<T>(v: T, seen: WeakSet<object> = new WeakSet()): T {
  if (v === null || typeof v !== 'object') return v
  const o: object = v
  if (seen.has(o)) return v
  seen.add(o)
  // **값을 먼저 얼리고 자신을 얼린다.** 순서가 뒤집혀도 결과는 같지만, 얼린 뒤
  // 순회하면 중간에 던지는 구현으로 바뀌었을 때 부분 동결이 남는다.
  for (const k of Reflect.ownKeys(o)) {
    const d = Object.getOwnPropertyDescriptor(o, k)
    // 접근자는 건드리지 않는다 — 호출하면 부작용이 생길 수 있다.
    if (d !== undefined && 'value' in d) deepFreeze(d.value, seen)
  }
  Object.freeze(o)
  return v
}

/**
 * 설정 JSON 을 검증하고 동결해서 돌려준다. 거부는 전부 `CONFIG_INVALID` 이고 `detail.issues` 의 각 줄은
 * `경로: 문장` 모양이다.
 *
 * **`platform` 은 `transfer.localRoot` 를 어느 문법으로 읽을지 정한다** ([B-155] · 설계 §4-3). 스키마(`ConfigSchema`)는
 * 모듈 상수라 이 인자를 받을 수 없어서 `localRoot` 만 스키마 **뒤**에 판정한다. 기본값 `HOST_PLATFORM` 이 부팅의 길이고
 * (서버는 한 인자로 부른다), 시험은 두 값을 어느 호스트에서나 준다 — 분기를 호스트가 고르면 한 호스트에서는 다른
 * 분기가 영원히 시험되지 않는다.
 */
export function parseConfig(raw: unknown, platform: PathPlatform = HOST_PLATFORM): SentinelConfig {
  const r = ConfigSchema.safeParse(raw)
  if (!r.success) {
    throw new SentinelError('CONFIG_INVALID', '설정 검증 실패', {
      issues: r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    })
  }
  const keyIssues = r.data.hosts.flatMap((h, i) => {
    const issue = h.auth.kind === 'key' ? identityFileIssue(h.auth.identityFile, platform) : undefined
    return issue === undefined ? [] : [`hosts.${String(i)}.auth.identityFile: ${issue}`]
  })
  if (keyIssues.length > 0) throw new SentinelError('CONFIG_INVALID', '설정 검증 실패', { issues: keyIssues })
  // **스키마 뒤 · 동결 전.** 사유는 스키마 사유와 같은 모양(`경로: 문장`)이고 값을 싣지 않는다 — 불변조건 9: 위험한
  // 설정은 검증에서 거부되고 그 거부는 프로세스 종료다.
  if (r.data.transfer !== undefined) {
    const rootIssue = localRootIssue(r.data.transfer.localRoot, platform)
    if (rootIssue !== undefined) {
      throw new SentinelError('CONFIG_INVALID', '설정 검증 실패', {
        issues: [`transfer.localRoot: ${rootIssue}`],
      })
    }
  }
  // 설정은 **부팅 이후 불변**이다. 여기서 얼리지 않으면 검증을 통과한 값과 집행되는
  // 값이 갈릴 수 있다 — 불변조건 8이 와이어에 대해 막는 것과 같은 클래스다.
  return deepFreeze(r.data)
}

/**
 * `argPattern` 을 쓰는 **규칙** 수. B-6 이 약속한 부팅 경고의 입력이다.
 *
 * 부팅 게이트가 중첩 수량자를 거부한 뒤에도 **교대 중복 잔여**가 남는다 —
 * `(a|aa)+` 는 중첩이 없어 통과하지만 지수 시간이다(실측은 스펙 §9-14 한 곳에만 둔다).
 * 그래서 "정규식 규칙이 몇 개인가" 는 여전히 운영자가 알아야 할 위험도 입력이다(스펙 §11).
 *
 * 패턴 개수가 아니라 **규칙 개수**를 센다 — 운영자가 설정 파일에서 보는 단위가 규칙이다.
 *
 * `checkStatePermissions` 와 같은 형태의 **순수 판정 함수**다. `console.error` 배선은
 * 서버·CLI 몫으로 남는다(Task 12). 순수해야 부팅 없이 테스트할 수 있다.
 * Task 5 가 `riskyArgv0Warnings` 를 만들 때 그 옆으로 옮겨도 된다.
 */
export function argPatternRuleCount(cfg: SentinelConfig): number {
  return cfg.policy.autoAllow.filter((r) => r.args.some((a) => 'argPattern' in a)).length
}

/** 키 순서에 무관한 안정 직렬화. epoch 계산의 입력이다. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null'
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`
  const entries = Object.entries(v as Record<string, unknown>)
    .filter(([, val]) => val !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, val]) => `${JSON.stringify(k)}:${canonicalJson(val)}`).join(',')}}`
}

/** 스펙 §6-5 대로 sha256 hex 전체다. 잘라 쓰지 않는다 — 한쪽만 자르면 비교가 어긋난다. */
export function epochOf(v: unknown): string {
  return createHash('sha256').update(canonicalJson(v), 'utf8').digest('hex')
}
