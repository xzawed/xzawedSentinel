import tseslint from 'typescript-eslint'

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
  { ignores: ['**/dist/**', 'node_modules/**'] },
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
)
