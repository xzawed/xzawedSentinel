import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['packages/*/test/**/*.test.ts'] } },
      {
        test: {
          name: 'integration',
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
