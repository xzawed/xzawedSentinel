import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import tseslint from 'typescript-eslint'

/**
 * **저장소 루트에서 git 이 추적하지 않는 최상위 디렉터리는 린트 대상에서 뺀다.**
 *
 * `eslint .` 은 파일시스템을 걷는다. 이 워크트리와 같은 디스크 위치에 무관한 외부
 * 프로젝트(다른 언어의 빌드 산출물 등)가 추적되지 않은 채로 놓이면, 그 트리까지
 * 파싱하려다 게이트가 이 저장소와 무관한 이유로 죽는다 — 실측: `tests/…/.playwright/`
 * 번들 37건. `packages/core/test/repo-hygiene.test.ts` 가 같은 결정을 내렸다: 저장소
 * 위생은 "저장소에 있는 것"에 대한 주장이고, git 이 추적하지 않으면 저장소에 있지
 * 않다. 이름을 나열해 막는 대신(예: `/src/**`) git 에게 직접 묻는다 — 어떤 이름의
 * 외부 디렉터리가 나타나도 여기를 고칠 필요가 없고, 이 프로젝트가 나중에 진짜로
 * 루트에 `src/` 를 추가해 추적하기 시작하면 자동으로 대상에 들어온다.
 *
 * 최상위 항목 하나라도 그 아래에 추적된 파일이 있으면 절대 통째로 무시하지 않는다
 * (부분 추적 디렉터리를 실수로 가리지 않기 위함). git 을 부를 수 없으면(예: git 미설치)
 * 조용히 넘어간다 — 이전 동작(전체 스캔)으로 돌아갈 뿐, 새로 거짓 초록을 만들지 않는다.
 */
function untrackedTopLevelIgnores() {
  try {
    const tracked = new Set(
      execFileSync('git', ['ls-files'], { cwd: import.meta.dirname, encoding: 'utf8' })
        .split('\n')
        .filter(Boolean)
        .map((rel) => rel.split('/')[0]),
    )
    return readdirSync(import.meta.dirname, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !tracked.has(e.name))
      .map((e) => `${e.name}/**`)
  } catch {
    return []
  }
}

/**
 * **타입 인지 룰을 켠다 (B-23, Task 8).**
 *
 * `recommended` 는 타입을 모르므로 **부동 프로미스를 못 잡는다.** Task 8 이 들여온 것이
 * 전부 비동기 콜백(`collectChannel` 의 타이머·이벤트, `openChannel` 의 Promise 배선)이라
 * 그 축이 비어 있는 채로 두면 다음 태스크가 그 위에 쌓인다.
 *
 * `projectService: true` 만으로는 **테스트 파일이 어느 프로젝트에도 안 잡힌다** —
 * 패키지 tsconfig 가 `include: ['src']` 라서 테스트는 `tsconfig.test.json` 소관인데
 * 서비스가 그것을 못 찾는다(실측: "not found by the project service" 20건).
 * 그래서 두 tsconfig 를 명시한다.
 *
 * ⚠ 이 주석에 패키지 글롭을 그대로 쓰지 마라 — 그 안의 별표-슬래시가 **블록 주석을
 * 닫는다.** 방금 그렇게 설정 파일이 통째로 깨졌다(SyntaxError: Unexpected identifier).
 */
export default tseslint.config(
  { ignores: ['**/dist/**', 'node_modules/**', ...untrackedTopLevelIgnores()] },
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        project: ['./packages/*/tsconfig.json', './tsconfig.test.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // 설정 파일 자신은 어느 tsconfig 에도 없다. 타입 인지 룰을 걸 대상이 아니다.
    files: ['**/*.js', '**/*.mjs'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    rules: {
      'no-console': ['error', { allow: ['error', 'warn'] }],
      'no-restricted-properties': ['error', {
        object: 'process', property: 'stdout',
        message: 'stdout 오염은 stdio MCP 연결을 끊는다. console.error 를 쓸 것.',
      }],
    },
  },
  {
    // **루트 통합 테스트는 소스 경로로만 들어간다** ([B-90] · 라운드41 실측).
    //
    // 빌드 산출물과 소스를 함께 가져오면 서로 다른 모듈 인스턴스가 된다 — `Vetted` 를
    // 지키는 WeakMap 이 갈리고 `SentinelError` 의 클래스도 갈려 `vetRecordOf` 가
    // `NOT_VETTED` 를 던지고 `instanceof` 가 거짓이 된다. 실측으로 통합 테스트 40개가
    // 통째로 죽었다. **경계가 설계대로 작동한 것이지 결함이 아니다** — 그래서 이 규칙이
    // 막는 것은 취약점이 아니라 다음 사람이 잃을 반나절이다.
    //
    // ⚠ 글롭을 넓히지 마라. 패키지 안의 테스트 디렉터리까지 물면 **정당한 사용자**가
    // 빨개진다 — 거기는 공개 표면을 시험하는 것이 일이라 패키지로 들어가는 것이 옳다.
    // `repo-hygiene.test.ts` 가 그 오탐을 전수로 가드한다.
    files: ['test/**'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [{
          name: '@sentinel-ssh/core',
          message:
            '루트 통합 테스트는 상대 src 경로로 들어간다 — 빌드 산출물과 섞으면 Vetted 의 WeakMap 과 SentinelError 클래스가 갈린다 (B-90).',
        }],
        patterns: [{
          group: ['@sentinel-ssh/*'],
          message:
            '루트 통합 테스트는 상대 src 경로로 들어간다 — 빌드 산출물과 섞으면 Vetted 의 WeakMap 과 SentinelError 클래스가 갈린다 (B-90).',
        }],
      }],
    },
  },
)
