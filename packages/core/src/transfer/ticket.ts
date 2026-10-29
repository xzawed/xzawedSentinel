import { SentinelError } from '../errors.js'
import type { ResolvedHost } from '../inventory/types.js'

/**
 * **일회용 표 — "기록한 뒤에만 원격을 연다" 의 런타임 증명이다 (설계 §8 · B-153).**
 *
 * 불변조건 1 의 SFTP 문장(`realpath` 도 원격 요청이다)을 코드 순서에만 맡기지 않는다. 표는 `transfer.begin`
 * append 가 **성공한 뒤에** 발급된다. 어댑터는 연결하기 **전에** 이 표를 바꾸고, 못 바꾸면 연결하지 않는다 —
 * append 가 던지면 표가 없으므로 순서를 뒤집은 배선은 연결 시도에서 죽는다. 이 모듈은 그 증명을 만든다.
 * 표는 한 번만 바꿀 수 있어서 한 `transfer.begin` 에 원격 전송은 하나다.
 *
 * `Vetted`(`policy/vet.ts`)와 같은 이중 경계다. 타입 브랜드는 **마찰**이고 아래 모듈 private `WeakMap` 이
 * **런타임 증명**이다 — `as TransferTicket` 로 모양만 흉내 낸 객체는 이 맵에 없다.
 *
 * ⚠ **`issueTicket` · `redeemTicket` 은 `index.ts` 로 내보내지 않는다.** 패키지 `exports` 가 `"."` 하나뿐이라
 * 재수출만 안 하면 deep import 도 닫혀 있다(`vet` 과 같다). 발급 자리는 `runTransfer` 의 `transfer.begin` append
 * 성공 뒤 하나여야 하고, 바꾸는 쪽은 어댑터다(설계 §8 · §11).
 */

/**
 * **표에 실리는 것 — `transfer.begin` 이 기록한 바로 그 전송이다.**
 *
 * `beginSeq` 는 그 레코드의 `seq` 다. 어댑터는 이 값에서 원격 경로 · 루트 · (업로드면) 바이트를 **읽을 뿐 다시
 * 만들지 않는다** — 화면과 감사가 본 것과 원격에 가는 것이 같은 값에서 온다.
 *
 * `data` · `sha256` 은 **업로드만** 갖는다. `data` 는 한 번 읽은 버퍼 **그대로**다 — 복사하지 않는다(불변조건 8 의
 * 1-C 문장). 어댑터가 **rename 직전에 `sftp.write` 에 넘긴 조각들**을 다시 해시해 `sha256` 과 대조하는 것이 이 문장을
 * 집행하는 런타임이다(설계 §3-2).
 */
export type TicketGrant = {
  readonly transferId: string
  readonly beginSeq: number
  readonly hostId: string
  readonly direction: 'upload' | 'download'
  readonly remotePath: string
  readonly remoteRoot: string
  /** 업로드만. 화면 · `transfer.begin` · `sftp.write` 가 전부 이 버퍼에서 온다. */
  readonly data?: Buffer
  /** 업로드만. `data` 의 sha256 hex — 화면과 `transfer.begin` 에 실린 값과 같다. */
  readonly sha256?: string
}

declare const TicketBrand: unique symbol

/**
 * 일회용 표. 값을 만드는 것은 `issueTicket` 하나다. 내용(`TicketGrant`)은 들고 있지 않다 — **바꿀 때에만**
 * 나온다.
 */
export type TransferTicket = { readonly transferId: string } & { readonly [TicketBrand]: true }

/**
 * 모듈 private. 이 파일 밖에서는 접근할 수 없으므로 캐스트로 표를 위조할 수 없다. 키는 **객체 동일성**이다 —
 * `transferId` 문자열을 키로 쓰면 같은 이름의 위조 객체가 진짜 표 행세를 한다.
 */
const issued = new WeakMap<TransferTicket, TicketGrant>()

/**
 * 표를 발급한다. **`transfer.begin` append 가 성공한 뒤에만 부른다.**
 *
 * **호출자가 넘긴 객체를 붙잡지 않고 동결한 사본을 저장한다** (`vet.ts` 의 기록 · `taint/session.ts` R35-03 과 같은
 * 이유). 참조를 저장하면 발급 뒤 호출자가 `grant` 의 필드를 바꾸는 것이 교환 결과에 그대로 반영된다 — 감사에
 * 기록된 전송과 어댑터가 받는 전송이 갈리고, `hostId` 를 바꾸면 표가 값에 대해 하는 유일한 검사(호스트 결합)가
 * 발급 뒤에 우회된다. `readonly` 는 타입 마찰일 뿐이다.
 *
 * 사본은 **얕다** — `data` 버퍼는 그대로 둔다. 한 번 읽은 버퍼를 복사하지 않는 것이 요점이고(최대 64 MiB 를 다시
 * 담지 않는다), 원소가 있는 타입 배열은 `Object.freeze` 가 던지므로 동결할 수도 없다. 그 바이트를 지키는 것은
 * 동결이 아니라 어댑터의 rename 직전 sha256 재확인이다. 표는 동결된 `{ transferId }` 뿐이라 내용을 열어 볼 길이 없다.
 */
export function issueTicket(grant: TicketGrant): TransferTicket {
  const stored = Object.freeze({ ...grant })
  const ticket = Object.freeze({ transferId: stored.transferId }) as TransferTicket
  issued.set(ticket, stored)
  return ticket
}

/**
 * 표를 바꾼다 — 어댑터가 **연결하기 전에** 부른다. 돌려주는 것은 발급 때 만들어 둔 **동결된 사본**이다. 위반은
 * 전부 `INTERNAL` 이다: 표가 없다(위조 포함) · 이미 썼다 · 호스트가 다르다. 사용자 입력이 아니라 **우리 쪽
 * 불변식이 깨진 것**이다.
 *
 * ⚠ **먼저 지우고 나중에 비교한다.** 호스트가 달라 거부하는 경우에도 표는 이미 소비돼 있다. 비교를 먼저 하면
 * 틀린 호스트로 한 번 시도하고 실패한 뒤 맞는 호스트로 **다시** 시도하는 길이 열린다 — 재시도로 맞는 호스트를
 * 찾지 못하게 한다.
 */
export function redeemTicket(ticket: TransferTicket, host: ResolvedHost): TicketGrant {
  const grant = issued.get(ticket)
  issued.delete(ticket)
  if (grant === undefined) {
    throw new SentinelError(
      'INTERNAL',
      '전송 표가 없다 — 발급되지 않았거나 이미 썼다. 표 없이는 원격에 연결하지 않는다',
    )
  }
  if (grant.hostId !== host.config.id) {
    throw new SentinelError(
      'INTERNAL',
      '전송 표가 발급된 호스트와 연결하려는 호스트가 다르다 — 표는 소비됐다',
    )
  }
  return grant
}
