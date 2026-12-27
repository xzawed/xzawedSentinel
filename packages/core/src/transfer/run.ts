import { randomBytes } from 'node:crypto'
import { denial, type Refuse } from '../approve/denial.js'
import type { GrantStore } from '../approve/grant.js'
import { unavailableError, type UnansweredWhy } from '../approve/types.js'
import type { AuditEvent, AuditSink, TransferStage } from '../audit/chain.js'
import { END_DETAIL_KEYS, endDetailBound, whitelistDetail } from '../audit/detail.js'
import type { SentinelConfig } from '../config/schema.js'
import { SentinelError } from '../errors.js'
import type { Slots } from '../in-flight.js'
import { forAuditDetail, forMessage } from '../inventory/file-inventory.js'
import type { HostInventory } from '../inventory/types.js'
import type { Principal } from '../principal.js'
import type { DownloadDone, StageHooks, TransferAdapter } from '../ssh/sftp.js'
import type { TaintRef, TaintSession } from '../taint/session.js'
import { MAX_TRANSFER_BYTES, TRANSFER_ID_BYTES } from './limits.js'
import {
  ceilingOf,
  planDownloadTarget,
  readUploadSource,
  resolveLocalRoot,
  writeDownloadTarget,
  type LocalFs,
} from './local.js'
import { containingRemoteRoot, requestedRemoteIssue } from './paths.js'
import { recordTransferRefusal } from './refusal.js'
import { issueTicket } from './ticket.js'

/** 승인 화면이 그리는 것 전부. `bytes` 와 `sha256` 은 **읽은 바이트의 것**이고 업로드에만 있다. */
export type TransferApprovalRequest = {
  readonly principal: Principal
  readonly direction: 'upload' | 'download'
  readonly hostId: string
  /** 풀어 본 실제 로컬 경로. */
  readonly localResolved: string
  /** 요청한 그대로다. 원격에서 푸는 것은 승인 뒤다(설계 §3-1). */
  readonly remotePath: string
  /** 그것을 담는 설정 루트. */
  readonly remoteRoot: string
  readonly bytes?: number
  readonly sha256?: string
  readonly maxBytes: number
  readonly recentTaints: readonly TaintRef[]
  /** 사람의 거부. 명령의 것과 같은 까닭으로 필수다(`pipeline.ts`). */
  readonly refuse: Refuse
}

/** **세션이 없다** — 전송은 승인마다 한 번이다. */
export type TransferApprovalAnswer =
  | { readonly kind: 'accept' }
  | { readonly kind: 'decline' }
  | { readonly kind: 'unavailable'; readonly why?: UnansweredWhy }

export type TransferApprover = { request(req: TransferApprovalRequest): Promise<TransferApprovalAnswer> }

export type TransferArgs = { readonly host: string; readonly localPath: string; readonly remotePath: string }

export type TransferDeps = {
  readonly config: SentinelConfig
  readonly inventory: HostInventory
  readonly audit: AuditSink
  readonly taint: TaintSession
  readonly approver: TransferApprover
  /** 거부가 그 호스트의 exec 창을 닫는다. 창을 찾거나 열 수는 없게 이것만 받는다. */
  readonly grants: Pick<GrantStore, 'decline'> | undefined
  readonly transferAdapter: TransferAdapter
  /** 프로세스에 하나다. 요청마다 만들면 아무것도 묶지 못한다. */
  readonly slots: Slots
  readonly local: LocalFs
  /** 천장의 재료. 쓰는 쪽과 같은 값이어야 한다 — 다르면 천장이 빈 자리를 지킨다. */
  readonly configPath: string
  readonly stateDir: string
  readonly warn: (message: string) => void
  /** 시험 주입용. */
  readonly newTransferId?: () => string
  /** 시험 전용. 제품 배선은 넘기지 않는다. */
  readonly stageHooks?: StageHooks
}

export type TransferResult = {
  readonly transferId: string
  readonly hostId: string
  readonly direction: 'upload' | 'download'
  /** `transfer.end` 와 같은 말이다. 그 이름 뒤의 바이트를 보증하지 않는다(GOVERNANCE §2-2). */
  readonly outcome: 'renamed' | 'created'
  /** 둘 다 요청한 그대로다. 풀린 원격 경로는 감사만 받는다(설계 §3-1). */
  readonly remotePath: string
  readonly localPath: string
  readonly localResolved: string
  readonly bytes: number
  readonly sha256: string
  readonly auditIncomplete: boolean
}

/** `Record` 라서 `TransferStage` 에 값이 늘면 여기가 컴파일되지 않는다. */
const STAGES: Readonly<Record<TransferStage, true>> = {
  connect: true, sftp: true, realpath: true, contain: true, open: true, write: true, rename: true, local: true,
}
const isStage = (v: unknown): v is TransferStage => typeof v === 'string' && Object.hasOwn(STAGES, v)

/** 증적에 싣는 경로의 상한. 원격이 고른 이름이 무한정 들어가면 감사의 꼬리 캐시 창을 넘긴다. */
const PATH_IN_AUDIT_MAX = 1024
const pathsOf = (from: Readonly<Record<string, unknown>>): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const k of ['remoteResolved', 'tempLeft', 'localLeft']) {
    const v = from[k]
    if (typeof v === 'string') out[k] = forAuditDetail(v, PATH_IN_AUDIT_MAX)
  }
  return out
}

/** 던지지 않는다. 거부를 적는 길에서 부르므로, 여기서 새면 까닭도 흔적도 없이 나간다. */
const coded = (e: unknown): SentinelError => {
  try {
    return e instanceof SentinelError ? e : new SentinelError('INTERNAL', String(e))
  } catch {
    return new SentinelError('INTERNAL', '글자로 바꿀 수 없는 것이 던져졌다')
  }
}

/**
 * **전송 하나의 순서를 소유한다 (설계 §3).** 부르는 쪽은 순서를 모른다.
 *
 *     판정(어휘) → 자리 → 로컬 판정 · 업로드는 여기서 한 번 읽는다 → 승인 → transfer.begin → 표 → 원격 → transfer.end
 *
 * - `transfer.begin` 앞에는 원격이 없다(불변조건 1). 그것이 던지면 표가 없고, 어댑터는 표 없이 연결하지 않는다.
 *   **이 함수가 `issueTicket` 의 유일한 호출자다** — "`begin` 하나에 원격 전송 하나" 가 그것에 기댄다.
 * - 업로드의 바이트는 읽은 버퍼 하나다(불변조건 8). 화면 · 기록 · 원격이 전부 거기서 온다.
 * - grant 를 찾지도 열지도 않는다. 거부만 그 호스트의 exec 창을 닫는다(불변조건 4).
 *
 * 취소는 `await` 가 끼는 자리에서만 다시 본다 — 그 사이에는 신호가 바뀔 수 없다.
 */
export async function runTransfer(
  deps: TransferDeps,
  principal: Principal,
  direction: 'upload' | 'download',
  args: TransferArgs,
  signal: AbortSignal,
): Promise<TransferResult> {
  const { tenantId } = principal
  const live = (): void => {
    if (signal.aborted) throw new SentinelError('ABORTED', '요청이 취소됐다')
  }
  /**
   * 호출자의 객체다. 두 번 읽으면 화면과 원격이 다른 경로를 볼 수 있어 여기서 한 번만 읽는다. 맨 앞인 까닭은 어느 거부든 무엇을
   * 요청했는지 남겨야 해서다. 읽다가 던진 것은 판정의 제 차례에 낸다 — 먼저 걸릴 까닭을 가로채지 않는다.
   */
  const read: { host?: string; localPath?: string; remotePath?: string } = {}
  let unread: SentinelError | undefined
  try {
    read.host = args.host
    read.localPath = args.localPath
    read.remotePath = args.remotePath
  } catch (e) {
    unread = coded(e)
  }
  /** 원격에 닿지 않은 거부. */
  const refused = (e: unknown): SentinelError => {
    const err = coded(e)
    recordTransferRefusal(deps.audit, { tenantId, principalId: principal.id, direction, asked: read }, err)
    return err
  }

  const judge = () => {
    live()
    const { transfer } = deps.config
    if (transfer === undefined) {
      throw new SentinelError('TRANSFER_DISABLED', '파일 전송이 꺼져 있다 — 켜려면 운영자가 설정에 transfer 절을 적어야 한다')
    }
    if (unread !== undefined) throw unread
    // 던지지 않았으면 셋 다 읽었다.
    const asked = Object.freeze({ ...read }) as TransferArgs
    const host = deps.inventory.resolve(principal, asked.host)
    const issue = requestedRemoteIssue(asked.remotePath)
    if (issue !== undefined) throw new SentinelError('PATH_INVALID', issue)
    const remoteRoot = containingRemoteRoot(asked.remotePath, transfer.remoteRoots)
    if (remoteRoot === undefined) {
      throw new SentinelError('PATH_OUTSIDE_ROOT', '원격 경로가 transfer.remoteRoots 아래가 아니다 — 승인으로도 열 수 없다')
    }
    // 파일을 읽기 전에 센다. 업로드는 사람이 답할 때까지 버퍼를 쥔다.
    return { localRoot: transfer.localRoot, asked, host, remoteRoot, release: deps.slots.take() }
  }

  let judged: ReturnType<typeof judge>
  try {
    judged = judge()
  } catch (e) {
    throw refused(e)
  }
  const { localRoot, asked, host, remoteRoot, release } = judged
  const hostId = host.config.id

  const approve = async () => {
    const rootReal = resolveLocalRoot(deps.local, localRoot)
    const ceiling = ceilingOf(deps.config, { configPath: deps.configPath, stateDir: deps.stateDir })
    const source = direction === 'upload' ? readUploadSource(deps.local, rootReal, asked.localPath, ceiling) : undefined
    const { localResolved } = source ?? planDownloadTarget(deps.local, rootReal, asked.localPath, ceiling)
    /** 사람이 볼 값이자 기록할 값이다. 따로 만들지 않는다. */
    const content = source === undefined ? {} : { bytes: source.data.length, sha256: source.sha256 }

    const refuse = denial('사람이 파일 전송을 거부했다', deps.grants, { tenantId, principalId: principal.id, hostId })
    const answer = await deps.approver.request({
      principal,
      direction,
      hostId,
      localResolved,
      remotePath: asked.remotePath,
      remoteRoot,
      ...content,
      maxBytes: MAX_TRANSFER_BYTES,
      recentTaints: deps.taint.recent(3),
      refuse,
    })
    if (answer.kind === 'unavailable') {
      live()
      throw unavailableError(answer)
    }
    // 바로 뒤따른 취소가 거부를 지우지 못하게 취소보다 먼저 본다. 취소로 적으면 창이 열린 채 남는다.
    if (answer.kind !== 'accept') throw refuse()
    const transferId = deps.newTransferId?.() ?? randomBytes(TRANSFER_ID_BYTES).toString('hex')
    return { ceiling, source, localResolved, content, transferId }
  }

  try {
    let approved: Awaited<ReturnType<typeof approve>>
    try {
      approved = await approve()
      // `approve` 안에서 보면 돌아오는 사이에 바뀔 수 있다. 여기부터 원격까지는 `await` 가 없다.
      live()
      if (deps.inventory.epoch !== host.inventoryEpoch) {
        throw new SentinelError('EPOCH_MISMATCH', '승인을 기다리는 사이 호스트 설정이 바뀌었다')
      }
    } catch (e) {
      throw refused(e)
    }
    const { ceiling, source, localResolved, content, transferId } = approved

    // 게이트다. 던지면 그대로 나가고 원격은 없다.
    const began = deps.audit.append(tenantId, {
      type: 'transfer.begin',
      principalId: principal.id,
      tenantId,
      hostId,
      transferId,
      direction,
      localPath: localResolved,
      remotePath: asked.remotePath,
      remoteRoot,
      ...content,
      inventoryEpoch: host.inventoryEpoch,
    })

    /** 결말을 적는다. 못 적으면 운영자에게 알리고 거짓을 돌려준다 — 원격에서 일어난 일은 그대로다. */
    const end = (
      fields: Omit<Extract<AuditEvent, { type: 'transfer.end' }>, 'type' | 'tenantId' | 'beginSeq' | 'transferId'>,
    ): boolean => {
      try {
        deps.audit.append(tenantId, { type: 'transfer.end', tenantId, beginSeq: began.seq, transferId, ...fields })
        return true
      } catch (e) {
        const { code, message } = coded(e)
        try {
          deps.warn(
            `[${code}] 전송의 결말을 남기지 못했다 (${tenantId}) — ${forMessage(message)} · 파일은 이미 옮겨졌을 수 있다`,
          )
        } catch {
          // 알리지 못한 것이 결과를 삼키면 안 된다.
        }
        return false
      }
    }

    let received: DownloadDone | undefined
    let done: { readonly remoteResolved: string; readonly bytes: number; readonly sha256: string }
    try {
      const ticket = issueTicket({
        transferId,
        beginSeq: began.seq,
        hostId,
        direction,
        remotePath: asked.remotePath,
        remoteRoot,
        ...(source === undefined ? {} : { data: source.data, sha256: source.sha256 }),
      })
      const opts = {
        timeoutMs: host.config.defaultTimeoutMs,
        ...(deps.stageHooks === undefined ? {} : { hooks: deps.stageHooks }),
      }
      const { transferAdapter } = deps
      if (direction === 'upload') {
        done = await transferAdapter.upload(host, ticket, signal, opts)
      } else {
        received = await transferAdapter.download(host, ticket, signal, opts)
        live()
        writeDownloadTarget(deps.local, localResolved, received.data, ceiling)
        done = { remoteResolved: received.remoteResolved, bytes: received.data.length, sha256: received.sha256 }
      }
    } catch (e) {
      const err = coded(e)
      const known = err.detail ?? {}
      const stage = isStage(known['stage']) ? known['stage'] : received === undefined ? undefined : 'local'
      const detail = whitelistDetail(known, END_DETAIL_KEYS, endDetailBound) as Record<string, string> | undefined
      end({
        outcome: known['placed'] === 'unknown' ? 'unknown' : 'failed',
        // 다 받고 로컬에서 실패했으면 무엇을 받았는지는 안다.
        ...(received === undefined ? {} : { bytes: received.data.length, sha256: received.sha256 }),
        ...pathsOf({ remoteResolved: received?.remoteResolved, ...known }),
        ...(stage === undefined ? {} : { stage }),
        error: err.code,
        ...(detail === undefined ? {} : { detail }),
      })
      throw err
    }

    const { bytes, sha256 } = done
    const outcome = direction === 'upload' ? 'renamed' : 'created'
    const recorded = end({ outcome, ...pathsOf({ remoteResolved: done.remoteResolved }), bytes, sha256 })
    return Object.freeze({
      transferId,
      hostId,
      direction,
      outcome,
      remotePath: asked.remotePath,
      localPath: asked.localPath,
      localResolved,
      bytes,
      sha256,
      auditIncomplete: !recorded,
    })
  } finally {
    release()
  }
}
