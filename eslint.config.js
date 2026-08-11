import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['**/dist/**', 'node_modules/**'] },
  ...tseslint.configs.recommended,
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
