import fs from 'node:fs'
import { nap } from './audit/lock.js'

const AGAIN = ['EPERM', 'EACCES', 'EBUSY']

/**
 * 임시 파일을 제자리로 옮긴다. Windows 는 남이 대상을 잠깐 읽는 동안의 교체를 거부한다([B-198]) — 금방 풀리므로
 * 짧게 다시 한다. 끝까지 안 되면 마지막 오류를 던진다.
 */
export function replaceFile(from: string, to: string): void {
  for (let left = 10; ; left -= 1) {
    try {
      fs.renameSync(from, to)
      return
    } catch (e) {
      if (left === 0 || !AGAIN.includes((e as NodeJS.ErrnoException).code ?? '')) throw e
      nap(20)
    }
  }
}
