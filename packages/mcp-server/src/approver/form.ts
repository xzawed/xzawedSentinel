import { deepFreeze } from '@sentinel-ssh/core'
import type { HandlerCtx } from '../server.js'

type Form = Parameters<HandlerCtx['mcpReq']['elicitInput']>[0]['requestedSchema']

/**
 * 승인 화면의 양식. **같은 모양이면 같은 객체다 ([B-210]).** 2025 판의 SDK 는 받은 객체마다 검사기를 하나 만들어 서버가 끝날 때까지 쥔다 —
 * 물을 때마다 새로 만들면 승인마다 몇 KB 가 는다. 문구는 창의 길이(상수 `GRANT_TTL_MS`)만 담으므로 몇 가지뿐이다. **요청의 값을 문구에 넣지 않는다.**
 */
const grants = new Map<string | undefined, Form>()

/** 이번 한 번, 그리고 `session` 이 있으면 그 문구의 창. 기본은 언제나 한 번이다. */
export function grantForm(session: string | undefined): Form {
  const known = grants.get(session)
  if (known !== undefined) return known
  const form: Form = deepFreeze({
    type: 'object',
    properties: {
      grant: {
        type: 'string',
        enum: session === undefined ? ['once'] : ['once', 'session'],
        enumNames: ['이번 한 번만', ...(session === undefined ? [] : [session])],
        default: 'once',
      },
    },
    required: ['grant'],
  })
  grants.set(session, form)
  return form
}

/** 고를 것이 없는 화면(전송). */
export const EMPTY_FORM: Form = deepFreeze({ type: 'object', properties: {} })
