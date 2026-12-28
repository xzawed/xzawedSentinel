import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        // `mcp-server` 가 부르는 `core` 를 **소스로** 잇는다. 패키지 이름대로 두면 `dist` 를 시험해, 빌드하지 않고 부른 `npm test` 와
        // 단일 파일 실행이 낡은 코드를 물고 초록이나 빨강을 낸다(B-179 · 실측). 자식 프로세스를 띄우는 시험은 여전히 `dist` 를 문다.
        resolve: {
          alias: [
            { find: /^@sentinel-ssh\/core$/, replacement: fileURLToPath(new URL('./packages/core/src/index.ts', import.meta.url)) },
          ],
        },
        // 제목에 넣은 값을 자르지 않는다 — 기본은 40자라 `cwd` 와 `env` 의 시험이 같은 이름이 되어 무엇이 빨간지 모른다.
        test: { name: 'unit', include: ['packages/*/test/**/*.test.ts'], taskTitleValueFormatTruncate: 0 },
      },
      {
        test: {
          name: 'integration',
          taskTitleValueFormatTruncate: 0,
          include: ['test/integration/**/*.test.ts'],
          testTimeout: 120_000,
          hookTimeout: 180_000,
          // **파일 병렬 금지.** 파일마다 컨테이너를 띄우므로 병렬로 돌리면 Docker
          // 데몬과 포트를 두고 경쟁하고, 실패가 서로를 가린다.
          fileParallelism: false,
        },
      },
    ],
  },
})
