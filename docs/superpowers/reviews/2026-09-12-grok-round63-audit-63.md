# 라운드63 — 전면 감사 3/5: 신뢰 저장소·호스트키 판정 (불변조건 2)

- **대상**: `packages/core/src/ssh/trust-store.ts` · `host-verifier.ts`
- **수단**: `grok_build_delegate` · `sandbox: read-only` · `effort: high` · 세션 `01a093b2`
- **묻는 것**: 검증자가 **받아서는 안 될 키를 받거나**, 운영자에게 **틀린 조치를
  시키는 결말**을 낼 수 있는가

**판정: `BREAKS`.** 그리고 이번에도 **주석이 주장하는 성질을 아무도 집행하지 않는**
형태였다 — 이 저장소가 반복해 겪는 클래스다.

⚠ **첫 위임이 900초에 죽었다.** 파일 5개 × 축 4개는 넓었다(스킬이 적은 실패 모드).
파일 **둘**로 좁히고 질문을 하나로 줄이자 완주했다. 남은 축(부팅 그물 · 게이트 vs 매처)은
[B-128] 이 갖는다.

## F1 · `keyOf` 의 NUL 접합이 다른 엔드포인트와 겹친다 · HIGH · conf 95 — **재현됨**

`trust-store.ts` 의 주석이 이렇게 적었다:

> 구분자가 NUL 인 이유: `hostId` 와 `hostname` 둘 다 NUL 을 가질 수 없으므로
> 접합 모호성이 없다.

**그 전제를 집행하는 곳이 없다** — `HostSchema` 의 `id`·`hostname` 은
`z.string().min(1)` 뿐이다(`schema.ts:272-273`). 저장소 테스트로 재현했다:

    put(hostId:'a',     hostname:'b\0c', 22)   ← 등록
    get(hostId:'a\0b',  hostname:'c',    22)   ← **남의 신뢰를 탄다**

불변조건 2 는 *"미등록/불일치 = 하드 실패"* 인데, 이 자리는 **미등록이 등록으로 보이는**
곳이다. TOFU 를 자동으로 하지 않는다는 약속이 다른 방향에서 뚫린다.

**고침**: `JSON.stringify([hostId, hostname, port])` — 조각을 따옴표로 감싸고 제어문자를
이스케이프하므로 **무손실**이다. 주석이 주장하는 성질이 **주석이 있는 자리에서** 참이 됐다.
내부 맵 키일 뿐 파일 포맷이 아니므로(확인) 저장 형식은 그대로다. mutation 1/1 사멸.

⚠ **스키마의 제어문자 거부는 하지 않았다.** `DECEPTIVE`(`\p{Cc}\p{Cf}\u2028\u2029`)가
`file-inventory.ts` 에 이미 있고 **그것을 어디에 둘지가 [B-39] 의 살아 있는 결정**이다.
여기서 따로 만들면 이 저장소가 반복해 싸운 **두 번째 해석기**가 된다 — [B-129] 로 넘긴다.

## F2 · `store-unavailable` 이 `HOST_KEY_UNKNOWN` 코드를 쓴다 · MEDIUM · conf 95

`outcome().kind` 는 `unknown` 과 `store-unavailable` 을 구별하는데, `hostKeyErrorOf` 가
**둘을 같은 코드**로 낸다. 메시지는 다르다("등록하지 말고 저장소를 먼저 고쳐라").

`errors.ts` 가 `TUNNEL_NOT_ALLOWED` 에 대해 적은 논거가 그대로 적용된다 —
*"승인자 부재와 **구별해야** 운영자가 무엇을 고쳐야 하는지 안다"*. 자동화와 모델은
**코드를 본다**. 저장소가 깨졌을 때 `trust add` 를 시키면 남은 키까지 잃는다.

곁가지(Grok 확인): `put` → `read()` 도 깨진 파일에서 던지므로 **덮어쓰기는 일어나지
않는다.** 위험은 조용한 손실이 아니라 **틀린 코드**다. → [B-130]

## F3 · NFC 동치 `hostId` 가 미등록으로 보인다 · LOW · conf 90

인벤토리는 `h.id.normalize('NFC')` 로 비교하는데(`schema.ts:392-401` · `sameHostId`)
신뢰 저장소는 **원시 문자열**로 키잉한다. NFD 로 등록한 `café` 를 NFC 로 조회하면
`unknown` 이고, 운영자는 지문 대조가 아니라 **`trust add`** 를 하게 된다. → [B-130]

## F4 · 같은 `hostId`, 다른 hostname/port → `unknown` · 결함 아님

`(web1, 10.0.0.11, 22)` 가 있는데 `(web1, 10.0.0.99, 22)` 로 붙으면 `unknown` 이고,
`put` 은 **행을 더한다**(옛 엔드포인트는 그대로 `ok`). **그것이 옳은 결합**이다 —
다른 SSH 엔드포인트다. Grok 도 같은 결론.

## 무너지지 않은 것

- 깨진/잘린/비-JSON/`{}`/`[1,2,3]`/여분 필드 파일 → `store-unavailable` 또는 진짜 빈
  저장소의 `unknown`. **fail-closed**
- `verify` 가 throw 를 삼켜 `false` 를 준다 — 예외가 새어 연결이 수락되지 않는다
- 비교가 **키 blob 바이트 동치**다(`knownBlob.equals(key)`) — 지문 문자열이나 길이가 아니다.
  같은 길이 다른 바이트는 `mismatch`
- 대소문자·포트 미지정 miss 는 전부 fail-closed

## 반영

| ID | 조치 |
|---|---|
| F1 | `keyOf` 무손실. mutation 1/1 사멸 |
| F2 · F3 | → [B-130] (코드 분리 · NFC 정규화) |
| 스키마 제어문자 | → [B-129] (`DECEPTIVE` 배치는 [B-39] 의 결정) |
| 못 문 축 | → [B-128] (부팅 그물 · 게이트 vs 매처) |

    VERDICT: BREAKS — NUL keyOf aliases another endpoint's trusted key   (Grok, 반영 전)
    → 반영 후: F1 해소. F2·F3 은 열어 둔다.
