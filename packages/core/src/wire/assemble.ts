import { createHash } from 'node:crypto'
import { SentinelError } from '../errors.js'
import type { Intent, Operation, ShellFamily, WireCommand } from '../types.js'
import { assertWireEncodable, posixQuote, quoteArgv } from './quote.js'

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/

function sha256(s: string): string {
  return `sha256:${createHash('sha256').update(s, 'utf8').digest('hex')}`
}

function cdPrefix(cwd: string | undefined): string {
  return cwd === undefined ? '' : `cd -- ${posixQuote(cwd)} && `
}

function envPrefix(env: Readonly<Record<string, string>> | undefined): string {
  if (env === undefined) return ''
  const keys = Object.keys(env).sort()
  for (const k of keys) {
    if (!ENV_KEY.test(k)) {
      throw new SentinelError('INVALID_ENV_KEY', `환경변수 키가 규칙에 맞지 않는다: ${JSON.stringify(k)}`)
    }
  }
  if (keys.length === 0) return ''
  return `${keys.map((k) => `${k}=${posixQuote(env[k] as string)}`).join(' ')} `
}

function wire(text: string, argvCanonical: readonly string[]): Operation {
  const w: WireCommand = { text, argvCanonical, quoteStyle: 'posix-sh' }
  return { kind: 'exec', wire: w, hash: sha256(text) }
}

/**
 * Intent 를 "실제로 수행될 연산"의 확정 표현으로 바꾼다.
 * 여기서 나온 값이 이후 정책·감사·grant·실행의 유일한 진실이다.
 */
export function assemble(intent: Intent, shellFamily: ShellFamily): Operation {
  if (shellFamily !== 'posix-sh') {
    throw new SentinelError('SHELL_FAMILY_UNSUPPORTED', `지원하지 않는 셸 계열: ${String(shellFamily)}`)
  }

  switch (intent.kind) {
    case 'exec': {
      if (intent.argv.length === 0) {
        throw new SentinelError('UNQUOTABLE_ARG', 'argv 가 비어 있다')
      }
      const text = `${cdPrefix(intent.cwd)}${envPrefix(intent.env)}${quoteArgv(intent.argv)}`
      return wire(text, [...intent.argv])
    }
    case 'shell': {
      // script 는 인용하지 않고 원문 그대로 싣는다(그래서 항상 승인 대상이다). 인용을
      // 거치지 않으므로 posixQuote 의 정의역 검사도 타지 않는다 — 여기서 직접 부른다.
      assertWireEncodable(intent.script, '스크립트')
      return wire(`${cdPrefix(intent.cwd)}${intent.script}`, [])
    }
  }
}
