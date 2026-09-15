# 라운드79 — 호스트키 **결말 → 오류 코드** 매핑 (B-130 F2 + 새 실측)

- **대상**: `packages/core/src/ssh/host-verifier.ts` 의 `hostKeyErrorOf` (173줄 중 115~173) ·
  `packages/core/src/ssh/trust-store.ts` 의 `read()` (152~175) · `packages/core/src/errors.ts`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · **1축**(매핑 하나)
- **왜 1축인가**: B-130 은 두 결함(F2 코드 분리 · F3 NFC/NFD 키잉)인데 **파일도 기전도
  다르다.** 라운드63·66 이 4축으로 900초 유휴 타임아웃에 죽었다 — **F3 은 다음 라운드**다.
- **묻는 것**: 결말 넷이 코드 둘로 접히는 것을 어떻게 풀 것인가. **새 코드를 몇 개** 만들고,
  **모델과 운영자에게 각각 무엇을 보일 것인가.**

## 저자 사전 실측 (전부 재현했다)

**F2 — 코드가 접힌다.** `unknown` · `store-unavailable` · `malformed` 셋이 전부
`HOST_KEY_UNKNOWN` 이다. 문안은 다르지만 **자동화와 모델은 코드를 본다.**

    손상된 저장소 → 코드 HOST_KEY_UNKNOWN   (진짜 미등록과 구별 불가)

**⚠ 새 실측 — B-139 부류가 이 자리에 살아 있다.** `store-unavailable` 은 라이브러리 원문을
**모델이 보는 `message` 에** 싣고 `detail` 은 **비어 있다**. 같은 파일의 주석이 *"모델에게
가는 것은 message 뿐이고 detail 은 감사와 운영자 stderr 로만 간다"* 고 적은 바로 아래다.

    코드   : HOST_KEY_UNKNOWN
    문안   : …저장소를 먼저 고쳐라: SentinelError: 신뢰 저장소가 손상됐다:
             SyntaxError: Expected property name or '}' in JSON at position 2 (line 1 column 3)
    detail : undefined

경로가 샐 수 있다 — `open` 단계 fs 오류는 **경로를 싣는다**(실측: `EBUSY: resource busy or
locked, open 'C:\pagefile.sys'` → 경로 포함 YES). `read` 단계는 안 싣는다(`EISDIR` → no).
`ENOENT` 는 빈 배열로 흡수되므로 이 경로에 닿지 않는다.

<!-- 본문은 응답 회수 후 채운다 (grok-round §2: 껍데기를 위임 전에 만든다) -->
