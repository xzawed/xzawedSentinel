# 1-C 설계 — 파일 전송 (SFTP)

> **선행이 닫혔다.** 소유자 결정 넷은 [결정 메모](2026-10-29-slice1c-owner-decisions.md)가, 불변조건 문안은
> [GOVERNANCE](../GOVERNANCE.md) §2(불변조건 1·8)와 §2-2 가 갖는다. 이 문서가 다음 한 걸음이라는 판정은
> [라운드100](../reviews/2026-10-29-grok-round100-1c-next-order.md)이 했다.
>
> 이 문서는 **무엇을 왜 막는지**를 갖는다(WORKFLOW 1단계). 스텝·산출물 목록은 실행계획이 갖는다.
> 빌더 점검 · 사전 라운드 둘(101 · 102) · 소유자 결정 셋(2026-10-29 — §14)을 거쳤다. **이 문서를 들인 PR 의 병합이
> 설계 승인이다** — 그 전에는 계획도 코드도 없다.

---

## 1. 무엇을 위한 기능인가

파일 **하나**를 `transfer.localRoot` 와 `transfer.remoteRoots` 사이에서 옮긴다.

- `ssh_upload` — 로컬 파일 하나를 원격 경로 하나에 **놓는다.** 배포 트리의 파일을 갈아끼우는 것이 주 용도라
  덮어쓰기를 허용한다(결정 2).
- `ssh_download` — 원격 파일 하나를 `localRoot` 아래의 **새 파일**로 가져온다(§3-4).

**AI 가 원격 파일의 내용을 읽기만 하면 되면 전송이 아니다.** `ssh_exec [cat, /srv/app/app.log]` 는 allowlist ·
감사 · 봉투 · taint 가 **전부 그대로 작동한다.** 다운로드한 바이트는 로컬 파일로 가고 봉투가 그것을 보지
못한다([B-159]). 1-T 의 「exec 으로 되는 일을 터널로 하지 않는다」와 같은 문장이다.

**하지 않는 것**: 디렉터리 · 재귀 · glob · 이어받기 · 모드·소유자 보존 · 상한(§10)을 넘는 파일 · 커넥션 풀
([B-158] — 전송도 exec 처럼 호출마다 `Client` 다) · 전송 allowlist(스펙 §6-2 — 항상 승인).

## 2. exec 과 무엇이 다른가

| | exec · shell | 전송 |
|---|---|---|
| 사람이 승인하는 것 | 와이어 문자열(`wireHash` · argv · cwd · env) | 방향 · 호스트 · 로컬 경로(풀어 본 것) · 원격 경로(요청한 것) · **업로드면 크기와 sha256** |
| 불변조건 8 | 정책·감사가 본 값 = `ssh2.exec` 에 넘기는 문자열 | 업로드: 화면·감사의 sha256 = `sftp.write` 에 넘긴 바이트. 다운로드는 **정의역 밖**(승인된 바이트가 없다) |
| 정책 | allowlist 매칭이면 무승인 | **항상 승인.** grant 를 찾지도 만들지도 않는다 |
| 감사 | `begin` / `end` | `transfer.begin` / `transfer.end` — `begin` 을 재사용하면 기록이 exec 이라고 거짓말하고 exec 세션 grant 를 탄다(라운드96 D1) |
| 결과 | 봉투 | 바이트가 모델에게 가지 않는다 — 업로드는 본문이 없고 다운로드는 로컬 파일이다 |
| 첫 원격 접촉 | `begin` 뒤의 연결 | `transfer.begin` 뒤의 연결 → `sftp()` → `realpath` (불변조건 1) |

## 3. 순서가 계약이다

```
 0  transfer 절이 없다                    TRANSFER_DISABLED                    원격 0 · 화면 없음
 1  호스트 해석                            HOST_NOT_FOUND                       원격 0
 2  원격 경로 — 어휘 판정만(§4-1)          PATH_INVALID · PATH_OUTSIDE_ROOT     원격 0 · 화면 없음
 3  로컬 경로 — 풀어서 판정 · 천장(§4)     PATH_* · TRANSFER_*                  원격 0 · 화면 없음
    업로드면 여기서 한 번 읽는다(§3-2)
 4  승인 — 전송 전용 화면(§6)              APPROVAL_DENIED · _UNAVAILABLE       원격 0
 5  append(transfer.begin)                 AUDIT_WRITE_FAILED                   원격 0   ← 불변조건 1
 6  연결(호스트키) → sftp() → 확장 확인 → realpath(루트) · realpath(대상) → 포함 판정
 7  업로드: lstat → open(임시,'wx') → write(버퍼) → close → sha256 재확인 → posix-rename
    다운로드: open(대상,'r') → fstat → read(≤ 상한) → 로컬 새 파일(§3-4)
 8  append(transfer.end)                   실패하면 auditIncomplete + 운영자 경보
```

0~4 의 거부는 아무것도 원격에 닿지 않았으므로 `security` 레코드를 **best-effort** 로 남긴다 — 파이프라인의
`securityEvent` 와 같은 지위다(스펙 §8). 5 는 게이트다 — 터널의 `tunnel.open` 처럼 append 가 던지면 연결도
`sftp()` 도 없다. 단계 사이마다 취소를 확인한다.

**exec 의 순서와 같고 터널과 다르다.** 터널은 연결(호스트키 검증) **뒤에** `tunnel.open` 을 쓴다
(`server.ts` `openTunnelOp`). 전송은 exec 처럼 **기록 뒤에 연결**한다 — 불변조건 1 의 SFTP 문장은 서브시스템과
`realpath` 를 말하지만, 기록 전에 소켓조차 열지 않는 쪽이 더 단순하고 시험하기 쉽다.

### 3-1. 승인이 원격 `realpath` 보다 앞이다 — 결정 1 이 설계에 남긴 것

결정 메모는 "어느 기록을 먼저 남기고 사람에게 무엇을 보이느냐" 를 설계에 남겼다. 저자의 이전 안 — 감사된 탐침 →
`realpath` → 포함 판정 → **풀린 경로를 화면에** → `begin` → 전송 — 을 **채택하지 않는다**:

1. **승인 전의 `realpath` 는 아무도 승인하지 않은 원격 요청이다.** 기록이 있어도 그렇다. 전송은 항상 승인인데
   (스펙 §6-2), 탐침이 승인 앞에 서면 **클릭 없이 도는 존재 오라클**이 된다 — 답(경로 / `No such file` / 루트 밖)의
   차이를 모델이 오류 코드로 읽는다(라운드96 S1). 운영자는 그 탐침을 allowlist 에 넣은 적이 없다.
2. **풀린 경로는 "바이트가 갈 곳" 이 아니다** — 라운드97 A8 이 그 과장을 반박했다. 화면에 올리면 §2-2 의 창을
   화면이 가린다. 정직하게 두려면 `begin` 뒤에 다시 푼 값이 화면 값과 다를 때 **멈춰야** 하고, 그것이 실패 상태를
   하나 더 만든다.

초안은 이유를 둘 더 적었다 — "승인 중에 세션을 쥐어야 한다" · "기록이 둘이 된다". **라운드101 R3 이 반박했고
지웠다**: 탐침 연결은 화면 전에 끊으면 되고, 터널이 이미 기록 둘(`open`·`bound`)을 쓴다.

**대가**: 사람이 승인한 전송이 승인 **뒤의** 포함 판정에서 거부될 수 있다. 닫힌 쪽 실패다 — `transfer.end` 와
오류가 이유를 말한다. 그래서 화면은 원격 경로를 "확인했다" 고 적지 않고 **"승인 뒤에 원격에서 풀어 루트 안인지
다시 본다"** 고 적는다(§6).

⚠ **Grok 은 반대한다(라운드101 R3 · MEDIUM).** 탐침 안(감사된 탐침 → `realpath` → 풀린 경로를 "탐침 시점 값 ·
`begin` 뒤 재확인" 으로 화면에 → 승인 → `begin`)도 결정 1(append 뒤 `realpath`)을 지키고, 승인 뒤의 실패 사유도
오라클이며(클릭 한 번 값일 뿐이다), 배포 트리(`current → v42`)에서는 사람이 실제 목적지를 보는 이득이 크다는 것이다.
저자와 Grok 이 갈려 소유자에게 갔고, **소유자 결정(2026-10-29)은 저자 안이다** — 요청 경로만 보이고 승인 뒤에 푼다.
승인 전의 원격 접촉은 0 이다.

거부 문안에 **풀린 경로를 싣지 않는다** — 링크가 어디를 가리키는지는 원격 파일시스템의 정보다. 풀린 경로는
`transfer.end` 만 받는다.

### 3-2. 업로드 — 한 번 읽은 버퍼를 올린다 (결정 4)

```
lstat(로컬): 일반 파일도 디렉터리도 아니면(FIFO 등) 열지 않고 거부
→ open(로컬, 'r' — POSIX 는 O_NONBLOCK) → fstat(fd, bigint) → 일반 파일 · nlink 1 · 천장 밖(§4-4) · size ≤ 상한
→ 같은 fd 로 EOF 까지 읽되 상한 + 1 에서 멈춘다 → sha256 → close
```

- **특수 파일은 열기 전에 거부한다.** POSIX 에서 FIFO 를 막히는 `open(O_RDONLY)` 으로 열면 쓰는 쪽을 기다리고, 호출이
  동기라 stdio MCP 서버 전체가 멈춘다(시간 상한 타이머도 돌지 못한다 — `transfer-local.test.ts` 의 POSIX FIFO 시험). 미리
  깔린 것은 `lstat` 이 거부하고, `lstat` 과 `open` 사이에 바꿔치기한 것은 `O_NONBLOCK` 이라 바로 열려 `fstat` 의 일반 파일
  판정이 거부한다. 디렉터리는 열어도 막히지 않으므로 `fstat` 이 거부한다. win32 에는 `O_NONBLOCK` 이 없다.
- **경로로 다시 열지 않는다.** 화면의 크기·sha256, `transfer.begin`, `sftp.write` 가 전부 이 버퍼에서 온다.
- `fstat` 과 읽기 사이에 파일이 자랄 수 있다 — 크기는 **읽은 바이트**로 정한다.
- **rename 직전에 sha256 을 다시 잰다.** 어댑터가 `sftp.write` 에 넘긴 조각들의 해시가 `transfer.begin` 의 값과
  다르면 이름을 놓지 않는다(`INTERNAL`). 시험이 아니라 **런타임**이 불변조건 8 의 업로드 문장을 집행하는
  자리다 — exec 어댑터가 `vetted.wire.text` 를 재조립하지 않는 것과 같은 성질이다.

### 3-3. 원격에 놓기 — 임시 이름 + `posix-rename` (결정 2)

```
sftp() → posix-rename@openssh.com 지원 확인 — 없으면 SFTP_UNSUPPORTED (아무것도 만들지 않았다)
→ realpath(루트) = R' · realpath(대상) = P' → P' 가 R' 아래(§4-1)
→ lstat(P'): 없음 → 새 파일 / 일반 파일 → 덮어쓰기 / 그 밖(디렉터리·링크·장치) → 거부
→ open(dirname(P') + "/.sentinel-<transferId>.tmp", 'wx') → write(버퍼) → close(오류 확인)
→ sha256 재확인 → ext_openssh_rename(임시, P')
```

- **확장 판정은 첫 쓰기 전이다.** ssh2 1.17.0 은 확장 목록을 공개 API 로 내지 않는다 — `ext_openssh_rename` 은
  미지원이면 **동기로 던지지만**(`lib/protocol/SFTP.js` 의 `_extensions` 검사) 그때는 임시 파일이 이미 있다.
  그래서 `sftp()` 직후 private `_extensions['posix-rename@openssh.com'] === '1'` 을 본다. `ssh2` 는
  `^1.17.0` 이라 그 필드가 움직일 수 있다 — **실 sshd 통합 시험이 그것을 잠근다**(확장이 있는 서버에서 업로드가
  성공해야 한다). 폴백은 없다(결정 2).
- **임시 파일은 대상과 같은 디렉터리다** — 같은 파일시스템이라 rename 이 원자적이다.
- **대상의 종류 판정을 쓰기 전에 한다.** rename 실패는 코드 `4`(Failure) 하나로 뭉뚱그려진다 — 쓴 뒤에 알면
  원인을 말할 수 없고 임시 파일만 남는다.
- **모드·소유자는 보존하지 않는다** — 결정 2 의 대가다(`600` → umask 기본값). 화면이 그것을 말한다.
- 임시 파일을 쓴 뒤의 실패 · 취소는 임시 파일을 **best-effort 로 지운다.** 못 지우면 `transfer.end` 의
  `tempLeft` 에 이름을 남긴다.
- **rename 의 성공은 "승인된 바이트가 그 경로에 있다" 가 아니다** — §2-2 ② 다. `transfer.end` 는
  `outcome: 'renamed'` 라고만 적는다(§7). **다시 읽어 확인하지 않는다** — 그 확인도 같은 창 안에 있어서
  확인한 척이 된다.
- **모델에게 가는 결과도 같은 문장이다**(라운드101 R1). 성공 응답에 요청 경로와 승인된 sha256 만 실으면 그것이
  곧 "그 바이트가 그 경로에 있다" 로 읽힌다 — 감사만 `renamed` 라고 적고 툴 결과가 완료된 put 처럼 보이면 결정의
  절반만 지킨 것이다. 결과는 `outcome: 'renamed'` 를 싣고 본문은 "posix-rename 이 성공했다 — 그 이름 뒤의 바이트는
  확인하지 않았다" 고 말한다(§5).

### 3-4. 다운로드 — 새 파일만 만든다

```
(승인 전)   로컬 대상 디렉터리를 풀어 루트 안 · 천장 밖 · 대상 이름이 없음
(append 뒤) realpath → 포함 판정 → open(P','r') → fstat: 일반 파일 · size ≤ 상한
            → EOF 까지 읽되 상한 + 1 에서 멈춘다 → sha256 → close
(로컬)      천장을 푼다 → open(대상,'wx') → 만든 inode 가 없는 identityFile 자리 · 천장 디렉터리 안에 없는지 본다
            → write → close
```

**덮어쓰지 않는다 — 저자 판단.** 이유는 천장이다(§4-4). 임시 이름 + rename 으로 덮어쓰면 rename 이 대상 경로를
판정 **뒤에 한 번 더** 해석한다 — 그 두 번째 해석이 판정과 다른 디렉터리(설정 디렉터리 안)를 가리킬 수 있는지는
OS 내부 순서에 달렸고 **재지 않았다**(라운드102 가 그 점을 짚었다). `wx` 로 대상에 바로 만들면 **두 번째 해석이
없다** — 파일은 만들어진 자리에 머물고, 그 자리가 천장 안인지는 **inode 로** 확인할 수 있다(만든 직후 · 바이트를
쓰기 전). 이 형태는 rename 에 대한 그 주장이 참인지에 기대지 않는다. 있는 이름은 `wx` 가 거부한다 — 하드 링크
이름과 **있는** 대상을 가리키는 정션 이름은 `EEXIST` 다. 대상이 없는(매달린) 정션 이름이면 `wx` 가 그 대상 자리에
**빈 디렉터리**를 만들고 그 fd 를 준다. 미리 깔린 것은 계획의 `lstat` 이 거부한다. 경주로 끼운 것은 정션이 가리킨 자리로
갈린다 — 천장 트리 안이면 생성 뒤 스캔이 찾아(정체 집합에 디렉터리도 든다) `rmdir` 로 지우고(못 지우면 찾은 디렉터리가 그대로
있고 `localLeft` 가 그 이름이다), 없는 `identityFile` 자리면 지우지 않고 `PATH_PROTECTED`(`localLeft` 는 그 자리), 그 밖이면
그 자리에 빈 디렉터리가 생긴 채 `TRANSFER_FAILED` 다(`localLeft` 는 정션 이름이고 빈 디렉터리는 정션이 가리키는 자리에
있다). 어느 쪽이든 일반 파일이 아니므로 바이트는 쓰지 않는다(§4-4 실측).

천장 디렉터리 안에서 그 inode 가 보이면 `PATH_PROTECTED` 로 끝낸다. 그 항목은 **확인한 뒤에만** 지운다 — 찾은 이름이
하나뿐이고, 지우기 직전 그 이름의 `lstat` 이 만든 정체를 지니고, 만든 것과 같은 종류이고, 파일이면 **0 바이트**일 때다
(바이트는 아직 쓰지 않았다 — 그것을 이름으로 확인한다). 정체 집합은 `(dev, ino)` 가 유일하다는 전제에 선다. 그 전제가
깨지는 파일시스템(ino 0 을 보고하는 마운트 · 유일하지 않은 id 의 ReFS · Dev Drive)에서 찾은 이름은 **아무 천장 항목**일 수
있어서, 하나라도 어긋나면 아무것도 지우지 않고 "판정할 수 없다" 로 끝낸다 — `localLeft` 는 만든 대상 이름이다(1-C 최종
검토 C1: 확인 없이 지우던 판은 보통 다운로드 한 번이 감사 체인을 지웠고, 다시 부를 때마다 설정 트리가 하나씩 사라졌다).
지운 경우 다른 이름이 필요하면 모델이 새 이름을 고른다. 그 항목은 **실제 천장 디렉터리를 읽어 찾은** 이름이므로 지워도
경로 재해석이 끼지 않는다.

**없는 `identityFile` 자리도 만든 뒤에 본다**(1-C 최종 검토 I1). 그 자리는 트리에 없어 스캔이 걷지 않는다 — 계획의 경로
규칙은 판정한 순간의 이름이라, 그 뒤 중간 디렉터리를 키 디렉터리로 가는 링크로 바꾸면 `wx` 가 없는 키 자리에 만든다.
그래서 천장을 **만들기 전에** 풀고(만든 뒤에 풀면 거기 만들어진 것이 "있는 키" 로 보인다) 만든 뒤 그 자리들(쓴 그대로 ·
가장 가까운 조상을 푼 자리)을 `lstat` 한다. 만든 정체가 보이면 쓰지도 지우지도 않고 `PATH_PROTECTED` 다 — 그 자리의
디렉터리는 경주한 쪽이 쥐고 있을 수 있다. 빈 키로는 인증이 닫힌 쪽으로 실패한다.

**만든 뒤의 실패는 이름으로 지우지 않는다**(빌더 점검). 대상 이름은 모델이 고른 것이라, 이름으로 지우면 경로를
다시 찾고 §4-5 의 경주가 그 사이에 정션을 끼우면 루트 밖의 **남의 파일**을 지운다. 대신 **fd 로 0 바이트로 자르고**
닫는다 — 이름에는 빈 파일이 남고 `transfer.end` 의 `localLeft` 가 그 이름을 적는다. 다시 받으려면 모델이 새 이름을
고르거나 사람이 지운다. 반쯤 쓴 파일보다 빈 파일이 낫다 — 그럴듯한 앞부분이 성공처럼 읽히지 않는다.

**다운로드에는 임시 이름이 없다** — 포함 판정과 `open(P','r')` 사이에 **마지막 조각**을 링크로 바꾸면 루트 밖을
읽는다. SFTP v3 의 `open` 은 링크를 따르고 속성에 inode 가 없어 사후에도 알아볼 수 없다. 업로드의 마지막 조각은
임시 이름 + rename 이 닫지만 읽기에는 그 수단이 없다. §2-2 ① 과 같은 클래스(검사한 이름을 다시 연다)라 ① 의
문장을 "다운로드는 마지막 조각까지" 로 넓혔다 — **결정은 그대로이고 문장의 범위가 바뀌었다**(빌더 점검 1).

다운로드한 바이트는 **모델에게 가지 않는다.** 결과는 크기 · sha256 · 요청 경로다. taint 집합에는 넣지 않는다
([B-159] 기각 · 라운드101 R4 — §14).

## 4. 경로

### 4-1. 원격

- 입력 `remotePath` 는 `canonicalAbsPathIssue(p) ?? wireEncodableIssue(p)` 를 탄다 — **`remoteRoots` 와 같은
  술어를 호출한다**(사본 없음). 라운드100 Q3 이 "`canonicalAbsPathIssue` 호출은 모순" 이라고 한 것은 **로컬**
  검사다 — POSIX 술어라 Windows 경로를 거부한다. 원격 경로는 POSIX 다.
- **어휘 포함**: 가장 긴 루트 `R` 에 대해 `R === '/'` 이거나 `p.startsWith(R + '/')`, 그리고 `p !== R`. 밖이면
  **거부이지 에스컬레이션이 아니다** — 승인으로도 열 수 없으므로 화면을 띄우지 않는다(불변조건 4 의 터널
  문장과 같은 천장). `root + 구분자` 는 `allowlist.test.ts` 의 형제 접두 사례를 옮긴다 — `/srv/app` 은
  `/srv/application` 을 담지 않는다.
- **풀어 본 포함 (append 뒤)**: `realpath(R)` = `R'` 과 `realpath(p)` = `P'` 를 같은 규칙으로 본다. 루트 자체가
  링크여도(`/srv/app` → `/data/app`) 풀린 쪽끼리 비교하므로 맞는다. 없는 **마지막** 조각은 받고 없는 **중간**
  디렉터리는 실패한다(라운드96 S1) — 실패면 거부다.
- `ChrootDirectory` 를 쓰는 서버에서 SFTP 경로는 **chroot 안의 경로**다 — `remoteRoots` 도 그 시야로 적어야
  한다. 운영자 가이드가 받는다.

### 4-2. 로컬 입력은 **루트 기준 상대 경로**다 — 저자 판단

모델이 주는 `localPath` 는 `localRoot` 기준 상대 경로이고 구분자는 `/` 하나다. 조각마다:

    비어 있지 않다 · "." / ".." 가 아니다 · "\" 와 ":" 가 없다 · Cc 제어문자가 없다
    끝이 공백·점이 아니다 · Windows 장치 이름(CON PRN AUX NUL COM1-9 LPT1-9, 확장자가 붙어도)이 아니다

**모든 플랫폼에서 같은 규칙이다** — 모델이 플랫폼 차이를 보지 않는다. 절대 경로를 받지 않는 이유는 그것이
**플랫폼 문법**이라서다: 드라이브 상대(`C:x`) · UNC · `\\?\` · 대체 데이터 스트림(`a:b`) · 끝 점 제거 · 장치
이름. 규칙이 그 정의역을 표 하나로 셀 수 있게 줄인다. 그래도 **판정은 풀린 경로로 한다**(§4-4) — 이 규칙은
하한이지 경계가 아니다. 저자 실측(Windows 11 · node v22.18.0): 8.3 짧은 이름(`AVERYV~1`)과 소문자로 바꾼 경로는
`realpathSync.native` 가 **실제 이름**으로 푼다 — 포함 판정이 풀린 값끼리 비교하므로 별칭이 경계를 넘지 못한다.
끝 점 · 끝 공백 · 스트림(`a:s`) · `CON` · `nul.txt` 는 `realpathSync.native` 가 `ENOENT` 다 — 닫힌 쪽이다.

### 4-3. `localRoot` 의 부팅 판정 (결정 3)

- **플랫폼별 정규 절대 경로** — 술어는 플랫폼을 **인자로** 받는다(`localRootIssue(p, platform)`). 그래야 두
  분기가 Windows 호스트와 리눅스 CI **양쪽에서** 시험된다.
  - posix: `/` 로 시작 · `path.posix.normalize(p) === p` · 끝 `/` 없음(`/` 자체는 통과)
  - win32: 드라이브 절대(`X:\` 또는 `X:/`) · 구분자를 `\` 로 바꾼 값이 `path.win32.normalize` 항등 · 끝
    구분자 없음(드라이브 루트는 통과) · UNC(`\\server\share`)와 장치 경로(`\\?\` · `\\.\`) 거부.
    **`C:/w` 는 통과한다** — JSON 에 백슬래시를 이스케이프해 적게 만들지 않는다([B-155] 의 오탐 가드).
    드라이브 뒤의 **조각마다** 끝 점·공백 · `:`(대체 데이터 스트림) · NTFS 가 금지하는 문자(`? * < > | "`) · 장치 이름도
    거부한다 — 정규화는 그것들을 항등으로 두지만 `realpathSync.native` 는 ENOENT 라(§4-2 의 실측 · 금지 문자도 ENOENT 다) 그
    루트는 영원히 자기 자신으로 풀리지 않는다. 전송마다 실패하는 죽은 설정이라 부팅이 막는다(불변조건 9 · 1-C 최종 검토 m4 ·
    후속 판정 F2). 끝 점·공백과 장치 이름은 §4-2 의 조각 규칙과 같은 술어를 부른다(`transfer/win32-names.ts`) — 금지 문자
    술어도 그 모듈에 있지만 루트만 부른다(§4-2 의 목록에는 없다 · 리눅스에서는 정상 이름이다).
  - `canonicalAbsPathIssue` 를 부르지 않는다(결정 3).
- **넓이는 판정하지 않는다** — `/` 도 `C:\` 도 통과한다([B-40] 과 같은 원칙). 넓이와 무관하게 막는 것이 천장이다.
- **`localRoot` 가 설정 디렉터리와 같거나 그 안이면 부팅 실패** — 모든 전송이 천장에 걸리는 **죽은 설정**이다
  (불변조건 9 의 원칙). 설정 디렉터리는 스키마가 모르는 값(`configPath` 의 dirname)이라 이 검사는 파싱 뒤에
  부팅이 한다. 반대(설정 디렉터리가 루트 안)는 정상이다 — 그때를 위해 천장이 있다.
- **존재는 부팅에서 보지 않는다** — 디렉터리는 나중에 만들 수 있다. 없으면 전송 시점의 `realpath` 가 말한다.
- **전송 시점에 `realpath(localRoot)` 가 `localRoot` 와 같아야 한다**(win32 는 대소문자·구분자 무시) — 루트가
  링크를 거치면 거부하고 "실제 경로를 적으라" 고 말한다. 루트의 부모를 쓸 수 있는 자가 루트를 정션으로
  갈아끼우는 것을 전송마다 막는다.

### 4-4. 천장 — 경로와 **열린 파일의 정체** 둘로 본다 (결정 3)

천장 = **설정 디렉터리 전체**(`realpath(dirname(configPath))` · 상태 디렉터리 포함) + **설정된 모든
`identityFile`**(풀어 본 실제 파일). 전송마다 새로 계산한다. 승인과 무관하다 — `PATH_PROTECTED` 는 화면을
띄우지 않고 `security` 레코드를 남긴다.

| 규칙 | 무엇을 잡나 |
|---|---|
| **경로**: 풀린 로컬 경로가 설정 디렉터리와 같거나 그 아래 · 어느 `identityFile` 과 같음 → 거부 | 미리 깔린 심볼릭 링크 · 정션 |
| **정체 (업로드)**: 연 fd 의 `fstat(bigint)` — `nlink` 가 1 이 아님 → 거부 · `(dev, ino)` 가 천장 파일(설정 디렉터리 **트리**의 모든 파일 · `identityFile`) 중 하나 → 거부 | **하드 링크**(`realpath` 가 못 본다) · 경로 판정 뒤 링크를 바꿔 **다른 파일이 열린** 경우 |
| **정체 (다운로드)**: `wx` 로 만든 fd 의 `(dev, ino)` 가 없는 `identityFile` 자리(`lstat`)에 보임 → 쓰지도 지우지도 않고 거부 · 설정 디렉터리 **트리 어디엔가** 보임 → 그 항목이 만든 것임을 확인한 뒤에만 지우고 거부(§3-4) | 경로 판정 뒤 디렉터리 조각을 바꿔 **천장 안에 만들어진** 경우 |

**매달린 키 링크**(설정한 `identityFile` 이 대상 없는 링크 — 정션 포함 · 그 이름을 볼 수 없는 경우도)는 두 규칙 어느 쪽으로도
그 대상 자리를 판정할 수 없으므로 **다운로드를 거부한다**(`PATH_PROTECTED` — 계획에서 한 번 · `wx` 전에 한 번 · 라운드104).
업로드는 아무것도 만들지 않으므로 그대로다.

**정체 규칙이 요점이다.** 경로는 판정한 순간의 이름이고 fd 는 실제로 연 파일이다 — 어떤 링크 놀음이든 fd 가
가리키는 inode 는 속일 수 없다. `nlink` 규칙은 천장만이 아니라 **루트 밖의 모든 파일**의 하드 링크를 막는다
(`~/.aws/credentials` 의 하드 링크도 거부된다).

**정체 판정은 설정 디렉터리 트리 전체를 걷는다.** 링크는 따라가지 않고(`lstat`), 항목이 **4,096** 을 넘으면 그
전송을 거부한다. 처음에는 빌더 점검 5(설정 디렉터리가 홈이면 전송마다 홈을 걷는다)를 받아 **세 디렉터리의 직속
항목만** 보게 줄였는데, [라운드102](../reviews/2026-10-29-grok-round102-1c-transfer-design-pre-local.md) LC-1 ·
LC-2 가 그것을 깼다 — 천장은 트리 전체인데 정체 집합이 직속 항목뿐이면 `config/nested/x` 나
`state/audit/archive/y` 는 경로 규칙을 지난 경주 한 번에 집합 밖에서 열리고, 다운로드는 그 아래에 만든 파일을 못
찾는다. 상한은 그 빌더 질문의 답이다 — 넓은 설정 디렉터리에서 **조용히 느려지지 않고 크게 실패한다.** 그것은
부팅이 아니라 전송의 거부다(새 부팅 실패를 만들지 않는다).

설정 · 상태 · 감사 디렉터리(`state/audit`)와 그 안의 파일 이름은 쓰는 쪽과 **같은 함수에서** 얻는다(`stateDirOf` ·
`trustFileOf` · `auditFilesOf`) — 사본을 두면 한쪽이 옮겨 갈 때 천장이 빈 디렉터리를 지킨다. 그 자리가 링크면 **진짜 자리도**
지킨다: 디렉터리는 트리로, 파일은 `identityFile` 처럼([B-176] · [B-199]). 매달린 링크면 다운로드를 거부한다.

정체 규칙은 `lstat` 과 `fstat` 이 같은 답을 준다는 전제 위에 있다. 지원 범위 안의 Node 몇은 Windows 에서 그렇지 않다 —
전송마다 설정 디렉터리 하나로 먼저 재고, 다르면 아무것도 하지 않고 거부한다.

 다운로드가 존재하지 않는 상태
파일(예: 첫 `trust add` 전의 신뢰 저장소)을 새로 만드는 길이 다운로드 쪽 스캔이 막는 바로 그 자리다.

트리를 걷는 일 자체는 경주의 대상이 아니다 — 설정 디렉터리를 쓸 수 있는 OS 사용자는 위협 모델 밖이다([B-131]).

실측(Windows 11 · node v22.18.0 · 저자 프로브 — 임시 디렉터리에 루트·바깥을 만들고 링크를 걸어 잰다, 2026-10-29):

    하드 링크    관리자 권한 없이 생긴다 · realpathSync.native 는 루트 안이라고 답한다
                fstat nlink = 2 · (dev, ino) 가 밖의 원본과 같다
    ino         number = …4471396 · bigint = …4471397 — number 는 정밀도를 잃는다
    정션        권한 없이 생긴다 · realpathSync.native 가 밖의 경로를 드러낸다 · 정션을 통한 읽기가 밖에 닿는다
    임시+rename  하드 링크 이름 위로 rename → 밖의 원본 그대로 · 'w' 로 열면 → 밖의 원본이 덮였다
    정션 이름    그 위로 rename → EPERM · 'wx' → EEXIST (하드 링크 이름도 EEXIST) — 'wx' 는 정션의 대상이 있을 때다
    매달린 정션  'wx' 가 EEXIST 가 아니다 — 정션이 가리키는 자리에 빈 디렉터리가 생기고 fd 가 그것을 연다(같은 dev · ino)
                그 fd 로 write → EISDIR · 그 디렉터리 unlink → EPERM · rmdir → 지워진다
                (빌더 프로브 probe-dangling3 · probe-dangling4 · probe-rmdir. transfer-local.test.ts 의 실 fs 경주가 잠그는
                것은 빈 디렉터리가 생기고 rmdir 이 지운다는 데까지다 — write → EISDIR · unlink → EPERM 은 프로브로만 쟀다)

⚠ **`(dev, ino)` 는 반드시 bigint 로 비교한다** — number 로 비교하면 다른 두 파일이 같다고, 같은 파일이 다르다고
나올 수 있다(위 실측). 정체 규칙이 조용히 죽는 가장 싼 길이다.

### 4-5. 로컬에 남는 창 — ⚠ 소유자 결정 대상

미리 깔린 링크는 닫힌다(경로 · `nlink` · 정체). 천장도 경주에 닫힌다 — 업로드는 fd 로, 다운로드는 만든 자리로
판정하고, 정체 집합이 **천장 트리 전체**이기 때문이다(직속 항목만 보던 판은 라운드102 가 깼다 — §4-4). 없는
`identityFile` 은 트리에 없으므로 다운로드가 만든 뒤 그 자리들을 `lstat` 해 본다(§3-4 · 1-C 최종 검토 I1 — 그 전에는 경주로
키 자리에 받은 바이트가 쓰였다). 그 자리의 조상 디렉터리를 바꿔 `lstat` 하는 순간에만 숨길 수 있는 자는 그 검사를 비켜
가지만, 그는 우리 없이도 그 자리에 키를 둔다 — 우리 프로세스가 대신 써 주는 자리는 없다. **닫히지 않는 것은 천장 밖의
일반 범위다**:

> 경로 판정과 `open`(업로드) · `wx` 생성(다운로드) **사이에** 루트 아래의 디렉터리 조각을 링크로 바꾸는 경주 —
> 업로드는 루트 밖의 (천장이 아닌) 파일을 읽고, 다운로드는 루트 밖에 **새 파일**을 만든다.

Node 에는 이식 가능한 `openat` · 조각별 `O_NOFOLLOW` · fd → 경로(`GetFinalPathNameByHandle`)가 없다 — Windows 에서
닫으려면 **네이티브 애드온**(새 공급망 의존)이 필요하다. 저자 실측(Windows 11 · node v22.18.0):
`fs.constants.O_NOFOLLOW` = `undefined` · procfs 없음. **리눅스는 다르다** — `/proc/self/fd/<fd>` 를 읽으면 연 파일의
실제 경로가 나와 일반 범위까지 닫을 수 있다(이 호스트에서는 재지 않았다). 그러나 플랫폼마다 보증이 갈리면 선언도
둘이 된다 — 소유자 질문 1 의 선택지로 둔다. 그리고 링크를 만드는 것은 파일 쓰기가 아니라 **명령 실행**이다 —
그 주체는 로컬에서 명령을 돌릴 수 있는 자(예: MCP 클라이언트 자신의 셸 툴을 쓰는 모델)이고, 그 능력의 경계는
클라이언트의 권한 체계다.

**소유자 결정(2026-10-29): 선언한다** — GOVERNANCE §2-2 의 로컬 문단이 원격 선언과 같은 꼴(막는 것 · 못 막는
것)로 갖고, 모든 플랫폼에 같은 문장이다. 리눅스 `/proc/self/fd` 로 일반 범위를 닫는 안과 네이티브 애드온 안은
채택하지 않았다. 분석은 라운드102 가 먼저 공격했다 — 천장 쪽 주장이 깨졌고(LC-1 · LC-2, §4-4 가 고쳤다) 일반
범위가 닫히지 않는다는 쪽은 서 있다.

## 5. 툴 표면 — `transfer` 모드

```ts
ssh_upload   { host, localPath, remotePath }
ssh_download { host, remotePath, localPath }

PolicyMeta |= { mode: 'transfer'; direction: 'upload' | 'download' }
```

- **`pipeline` 모드가 아니다.** `extract → Intent → runPipeline` 은 exec 의미론이다 — `assemble` · allowlist · exec
  승인 화면(세션 문안) · exec grant. 전송을 거기 태우면 분기마다 exec 의 문장이 샌다. 1-T 가 같은 이유로
  `tunnel` 모드를 만들었다(라운드53 A5). 이름 분기로 등록하지 않는다 — 레퍼런스의 `ssh_db_query` 사고다.
- **`Intent`·`Operation` 유니온을 넓히지 않는다.** `types.ts` 주석은 "C단계에서 이 유니온에 추가한다" 고 적었지만,
  그러면 망라성 검사가 `assemble` 에 전송을 처리하게 강제한다 — 인용기가 볼 일이 없는 값이다. 전송은 자기 요청
  타입을 갖고, 그 주석은 착지 PR 이 고친다.
- 핸들러는 어댑터를 주입받지 않는다 — `runTransfer(deps, principal, direction, args, signal)` 를 부를 뿐이다.
  `transfer` 절이 없어도 툴은 등록되고 `TRANSFER_DISABLED` 로 답한다(터널과 같다).
- **출력**: `{ transferId, hostId, direction, outcome, remotePath, localPath, localResolved, bytes, sha256,
  auditIncomplete }`. `outcome` 은 업로드면 `'renamed'`, 다운로드면 `'created'` 다 — `transfer.end` 와 **같은 말**이다
  (라운드101 R1). `localPath`·`remotePath` 는 **요청한 그대로**다 — 풀린 원격 경로는 감사만 받는다(§3-1).
  `localResolved` 는 풀어 본 **로컬** 절대 경로다(업로드는 원본 · 다운로드는 만든 파일) — 모델이 받은 파일을 자기
  툴로 열 자리다. 파이프라인의 12필드 스키마를 재사용하지 않는다 — `wireHash`·`exitCode` 가 없는 결과에 그 필드를
  채우면 거짓이 된다.
- **모델이 루트를 아는 길 — 소유자 결정(2026-10-29)**(빌더 점검 2). `localPath` 가 상대 경로라 모델은 루트를 알아야
  올릴 파일을 둘 수 있다. **`ssh_list_hosts` 결과에 최상위 `transfer: { localRoot, remoteRoots } | null`** 을 더한다
  (`transfer` 절이 없으면 `null`). 호스트별 여섯 필드의 화이트리스트([B-38])는 그대로다 — 이것은 호스트 항목이 아니라
  설정의 전역 절이다. 루트는 비밀이 아니다(운영자가 고른 디렉터리) — [B-38] 은 **키 경로**가 모델에게 나가던
  문제였다. `list-hosts` 의 화이트리스트 시험이 이 필드의 모양도 같이 잠근다.

## 6. 승인 화면 — 전송 전용

exec 화면은 "session 을 고르면 … exec 을 다시 묻지 않습니다" 로 끝나고 터널 화면은 자원 창을 말한다 — **둘 다
재사용하지 않는다**(라운드53 A3 과 같은 형태). 화면이 반드시 말할 것:

- 방향 · 호스트 · **로컬 경로(풀어 본 실제 경로)** · 원격 경로(요청한 것)와 그것을 담는 루트
- 업로드: **크기와 sha256 전체**(64 hex) · "승인하면 이 바이트를 임시 이름으로 쓴 뒤 이 이름으로 바꿔 놓는다
  (posix-rename) — 같은 이름이 있으면 대체되고 모드·소유자는 유지되지 않는다. 바꿔 놓은 뒤 그 이름의 바이트는 다시
  확인하지 않는다"(라운드101 R1 — 화면도 rename 을 "바이트가 거기 있다" 로 말하지 않는다)
- 다운로드: 상한 · "로컬에 같은 이름이 있으면 거부한다"
- "원격 경로는 **승인 뒤에** 원격에서 풀어 루트 안인지 다시 본다 — 밖이면 보내지 않는다"
- 직전 taint 건수(exec 화면과 같은 문장)

**세션 선택지가 없다** — 전송은 grant 가 없다. 답은 `accept` · `decline` · `unavailable` 셋이고(`unavailable` 은
터널이 가른 것과 같은 이유 — 운영자가 고칠 곳이 다르다), 모르는 값은 `decline` 이다. 값은 전부
`forApprovalDisplay` 를 거친다 — 경로가 입력 규칙을 통과했어도 **화면은 화면**이다.

## 7. 감사 — 전송 전용 이벤트

```ts
| { type: 'transfer.begin'; principalId; tenantId; hostId; transferId
    direction: 'upload' | 'download'
    localPath: string               // 풀어 본 실제 경로
    remotePath: string              // 요청한 경로 (어휘 판정 통과)
    remoteRoot: string              // 그것을 담은 설정 루트
    bytes?: number; sha256?: string // 업로드만 — 화면에 보인 값
    inventoryEpoch: string }
| { type: 'transfer.end'; tenantId; beginSeq; transferId
    outcome: 'renamed' | 'created' | 'failed'
    remoteResolved?: string         // realpath 결과. 얻었을 때만
    bytes?: number; sha256?: string // 업로드: write 에 넘긴 것 · 다운로드: 받은 것
    stage?: 'connect' | 'sftp' | 'realpath' | 'contain' | 'open' | 'write' | 'rename' | 'local'
    error?: string
    tempLeft?: string               // 지우지 못한 원격 임시 이름
    localLeft?: string }            // 다운로드가 실패하며 남긴 빈 로컬 파일 이름(§3-4)
```

- **`renamed` 는 "posix-rename 이 성공했다" 이다** — 그 이름 뒤의 바이트를 보증하지 않는다(§2-2 ②). `written` ·
  `uploaded` 같은 이름을 쓰지 않는다. `created` 는 다운로드가 로컬에 **우리가 만든 inode** 에 바이트를 썼다는
  뜻이고, 그 바이트가 어느 원격 파일의 것인지는 §2-2 ③ 의 창 안에 있다.
- `begin` 에 `decision` 이 없다 — 전송은 언제나 사람이 승인한 것이고 grant 탑승이 없다. 필드를 두면 `'allow'`
  가 들어갈 자리가 생긴다.
- 결말 기록 실패는 exec 과 같다 — 결과는 유효하고 `auditIncomplete: true` · 운영자 경보([B-140] 의 통로).
- 체인 검증은 형태를 모른다(해시 연쇄다) — 새 두 형태는 기존 체인·앵커에 영향이 없다.

## 8. 이음매

| 자리 | 무엇 | 왜 |
|---|---|---|
| `core/src/transfer/run.ts` | `runTransfer` — §3 의 순서를 **소유**한다 | 터널의 `openTunnel` 과 같은 지위. 핸들러는 순서를 모른다 |
| `core/src/transfer/ticket.ts` | append 뒤에만 발급하는 **일회용 표**(모듈 private `WeakMap`). 어댑터는 표가 없으면 연결하지 않는다 | `Vetted` 와 같은 이중 경계 — 타입은 마찰이고 `WeakMap` 이 런타임 증명이다. 한 `begin` 에 원격 전송 하나 |
| `core/src/ssh/sftp.ts` | `createSsh2TransferAdapter` → `{ upload(host, ticket, signal, opts), download(…) }` | 원격만 한다. 로컬 읽기·쓰기는 `runTransfer` 가 한다 |
| `core/src/transfer/local.ts` | 로컬 판정·읽기·생성. 파일시스템은 **주입**(`realpath.native` · `open` · `fstat(bigint)` · `readdir` · …) | 두 플랫폼 분기와 경주를 페이크로 흔들 수 있어야 한다 |
| `mcp-server` | `tools/upload.ts` · `tools/download.ts` · `approver/transfer-elicit.ts` · `register` 의 `transfer` 분기 · `server` 배선 | 불변조건 7 — 화면·MCP 는 바깥이다 |

**연결 배선은 새로 쓰지 않는다**(빌더 점검 4). "준비될 때까지" 의 실패 배선(`close` · `end` · `error` · 취소 ·
`readyTimeout` — R31-03 · P2-08)은 이미 **두 벌**이다 — exec 의 `openChannel` 과 터널의 `createSsh2TunnelConnector`.
전송은 셋째를 만들지 않고 **터널 쪽을 `ssh/connect.ts` 로 꺼내 터널과 전송이 같이 부른다** — 터널 커넥터가 이미
"연결해 `ready` 에서 돌려준다" 는 모양이라 전송이 그대로 받는다. 꺼낸 함수는 **연결과 `ready` 까지만** 한다 — 채널을
열지 않는다(라운드101 R2: 공유 배선 안에서 `subsys` 로 서브시스템을 열면 `.sftp` 셈에 걸리지 않는다). exec 의
`openChannel` 은 그대로 둔다 — 합치는 것은 착지한 exec 경로를 건드리는 별 일이다([B-160]). 터널 쪽을 꺼내는 것은
**착지한 1-T 코드**를 건드리므로 게이트 4(`tunnel-wiring.test.ts`)가 그대로 초록이어야 하고, 구현 뒤 Grok 사후
라운드가 그 이음매를 본다(`resolveAuth` 를 꺼낸 1-T Task 7b 와 같은 논거 — 사본은 한쪽만 고쳐지는 날이 온다).
성공이면 `sftp.end()` · `client.end()`, 실패면 `client.destroy()` 다.

## 9. 실패 경로

| 시점 | 남는 기록 | 모델이 받는 것 |
|---|---|---|
| 0~3 (원격 전) | `security` (best-effort) | 코드 + 문장 |
| 4 승인 | `security` | `APPROVAL_DENIED` · `APPROVAL_UNAVAILABLE` |
| 5 `begin` 실패 | 없음 | `AUDIT_WRITE_FAILED` — 원격 0 |
| 6 연결 · 호스트키 | `end(failed, connect)` | `HOST_KEY_*` · `SSH_CONNECT_FAILED` |
| 6 확장 없음 | `end(failed, sftp)` | `SFTP_UNSUPPORTED` — 원격에 아무것도 만들지 않았다 |
| 6 포함 판정 | `end(failed, contain, remoteResolved)` | `PATH_OUTSIDE_ROOT` — 풀린 경로 없이 |
| 7 쓰기 · rename · 로컬 생성 | `end(failed, stage, tempLeft?)` | `TRANSFER_FAILED` · `PATH_PROTECTED` |
| 취소 · 시간 초과 | `end(failed, …, tempLeft?)` | `ABORTED` · `TIMEOUT` |
| 8 `end` 실패 | 운영자 경보 | 결과 + `auditIncomplete: true` |

- **시간 상한은 호스트의 `defaultTimeoutMs`** 하나가 원격 단계 전체(연결 → rename)를 덮는다. 툴 인자로 받지 않는다.
- **재시도 없음**(스펙 §8).
- 새 코드(제안 — 이름은 빌더 몫): `PATH_INVALID` · `PATH_PROTECTED` · `TRANSFER_TOO_LARGE` ·
  `TRANSFER_TARGET_EXISTS` · `TRANSFER_SOURCE_INVALID`(일반 파일 아님 · `nlink` ≠ 1 · 디렉터리 대상) ·
  `SFTP_UNSUPPORTED` · `TRANSFER_FAILED`. `TRANSFER_DISABLED` · `PATH_OUTSIDE_ROOT` 는 선언만 돼 있고 던지는 곳이
  없다. `error-codes.test.ts` 가 `src` 에서 유도하므로 표에 없으면 빨갛다.

## 10. 상수

| 항목 | 값 | 근거 |
|---|---|---|
| 전송 크기 상한 | **64 MiB** (67,108,864) — 설정이 아니다 | 결정 4 가 버퍼를 메모리에 한 번 담으므로 상한이 하중을 받는다. 배포 산출물·로그를 덮고, 넘는 것은 스트리밍이 필요한데 스트리밍은 "한 번 읽은 버퍼" 와 양립하지 않는다. [B-105] 처럼 상수다 |
| 임시 이름 | `.sentinel-<transferId>.tmp` · `transferId` = 무작위 16바이트 hex | 대상과 같은 디렉터리 · 충돌하면 `wx` 가 실패한다(폴백 없음) |
| 천장 트리 항목 상한 | **4,096** — 넘으면 그 전송을 `PATH_PROTECTED` 로 거부 | 정체 판정이 트리 전체를 걷는다(§4-4). 넓은 설정 디렉터리가 조용히 느려지지 않고 크게 실패한다 |
| 시간 상한 | 호스트 `defaultTimeoutMs` | 새 노브를 만들지 않는다 |

## 11. 구조 게이트 확장 (T4)

`structure-gates.test.ts` 에 더한다 — 셈법(꺼냄 · 식별자 쓰임 · 함수 단위 · 지정자 일곱 형태)은 그대로다.

    ssh2 를 가리키는 src 파일        정확히 {core ssh/exec.ts · ssh/tunnel-connect.ts · ssh/connect.ts · ssh/sftp.ts ·
                                    mcp-server cli.ts} — 지정자의 모든 형태 · ssh2/lib/… 깊은 경로 포함
    .sftp 꺼냄                       정확히 하나 — core/src/ssh/sftp.ts (연결 배선 ssh/connect.ts 에는 0)
    다른 문 (src 전체 0)              subsys · shell · forwardIn · openssh_forwardInStreamLocal ·
                                    openssh_forwardOutStreamLocal · fastPut · fastGet · createReadStream ·
                                    createWriteStream · appendFile
    writeFile · readFile             ssh2 를 가리키는 파일과 transfer/ 에서 0 (server.ts 의 io.readFile 은 SFTP 가 아니다)
    createSsh2TransferAdapter 식별자   core index 재수출 · sftp.ts 정의 · server.ts import · 쓰임
    deps.transferAdapter 꺼냄         정확히 하나 — transfer/run.ts runTransfer
    .upload / .download 꺼냄 (그 어댑터) 각각 정확히 하나 — transfer/run.ts runTransfer
    issueTicket 쓰임                  정의 + 호출 하나 — transfer/run.ts runTransfer
    inventory.resolve 허용 집합        += transfer/run.ts runTransfer

라운드100 ⑤ 가 짚은 자리다 — 지금 게이트는 `adapter.exec` 만 센다. **라운드101 R2 가 이 절의 첫 판을 깼다**: `.sftp`
꺼냄만 세면 `client.subsys('sftp')` 가 서브시스템을 열고 날 바이트로 REALPATH 를 보내도 초록이다. 저자 재현(node
v22.18.0 · ssh2 1.17.0 · 같은 프로세스의 루프백 ssh2 서버, 클라이언트는 `.sftp(` 를 한 번도 부르지 않는다):

    [srv] SFTP subsystem opened (session "sftp" event)
    [cli] subsys callback — channel ctor = Channel · has realpath = undefined
    [srv] REALPATH "/srv/app/secret"
    [cli] got SSH_FXP_NAME — realpath answered without Client.sftp()

그래서 **ssh2 를 쓸 수 있는 파일을 먼저 가두고**, 그 안팎에서 채널을 여는 다른 문과 경로 기반 편의 메서드를 센다 —
`fastPut` 은 로컬 파일을 **경로로 다시 읽어** 불변조건 8 의 업로드 문장을 비켜 가고, `writeFile` 은 원격에 `w` 로
바로 써 임시 이름 + rename 을 비켜 간다. 이름 셈은 마찰이지 봉인이 아니다 — 게이트가 못 보는 것은 행동 시험(§12 의
1)이 **서버 쪽에서** 본다. **순서 자체는 AST 로 보지 않는다** — 순서를 뒤집은 mutant 는 거기서 죽어야 한다.

## 12. 착수 게이트 — 이 시험 없이는 착지하지 않는다

결정 메모의 넷이 먼저다.

1. **append 실패 → 원격 0** — **루프백 ssh2 서버**(같은 프로세스)가 받은 것을 센다: TCP 연결 0 · 서브시스템 0 ·
   SFTP 패킷 0. 클라이언트 쪽 메서드 이름(`sftp()` 호출 수)이 아니라 **서버가 받은 것**이다 — 이름은 `subsys` 로
   비켜 간다(라운드101 R2). append 를 연결 뒤로 옮긴 mutant 와 `subsys('sftp')` 로 연 mutant 가 죽는다.
2. **실 sshd: 마지막 조각 바꿔치기(업로드)** — 포함 판정 뒤 대상 이름을 심볼릭·하드 링크로 바꿔도 루트 밖 파일이
   그대로다. §2-2 의 「못 막는 것」(중간 디렉터리 · **다운로드의 마지막 조각** · rename 전 임시 이름 · 다운로드 쪽
   하드 링크)은 **뚫린다는 것을 실증하는** 시험으로 둔다 — 차단이 아니라 문서화된 한계의 회귀 증빙이다. "밖 파일이
   그대로" 는 쓰기에만 뜻이 있다 — 다운로드 쪽은 **밖의 바이트를 읽는다**를 단언한다(빌더 점검 1). 임시 이름 시험은
   `transfer.end` **와 툴 결과**가 `renamed` 를 적고, 툴 결과 어디에도 "그 바이트가 그 경로에 있다" 는 필드·문장이
   없는 것까지 본다(라운드101 R1). 바꿔치기를 끼울 자리는 어댑터의 **단계 훅**(시험 전용 주입 — 제품 배선은 넘기지
   않는다)이다.
3. **로컬 천장** — 정션·심볼릭 거부 · `nlink` 2 거부 · 설정 디렉터리 전체와 `identityFile` 이 **accept 승인자에도**
   거부(승인자가 **불리지도 않는다**) · 주입 fs 로 "연 fd 가 `identityFile` 의 inode" 와 "만든 파일이 설정 디렉터리
   안" 을 만들어 거부 — **중첩 디렉터리**(`config/nested/x` · `state/audit/archive/y`)의 경우까지(라운드102 LC-1 ·
   LC-2 — 직속 항목만 보는 mutant 가 여기서 죽는다) · 4,096 항목을 넘는 설정 디렉터리에서 전송 거부 · number 로는
   같고 bigint 로는 다른 `ino` 픽스처.
4. **승인 대기 중 바뀐 파일** — 승인자가 답하기 전에 로컬 파일을 바꿔도 `write` 에 넘긴 바이트의 sha256 = 화면 =
   `begin`. 다시 읽는 mutant · sha256 재확인을 지운 mutant 가 죽는다.

그 밖:

5. `localRootIssue` 표 — 두 플랫폼 분기를 어느 호스트에서나(`..` · 상대 · 비정규형 · 끝 구분자 · UNC · 장치 경로
   거부 / `C:/w` · `C:\w` · `/srv/x` · `/` 통과) · 루트가 설정 디렉터리 안이면 부팅 실패.
6. `posix-rename` 없는 서버(페이크) → `open('wx')` 가 **나가지 않는다.**
7. 원격 대상이 디렉터리 → 임시 파일을 만들기 전에 거부(페이크 + 실 sshd).
8. 상한 — `fstat` 이 넘으면 읽지 않는다 · 읽는 중 자라 넘으면 놓지 않는다(업로드는 rename 없음 · 다운로드는 생성 없음).
9. 다운로드 — 있는 로컬 이름(파일 · 정션 · 하드 링크) 거부 · 만든 뒤 실패하면 fd 로 0 바이트가 되고 `localLeft` 가
   남으며 **대상 경로로 `unlink` 가 불리지 않는다**(주입 fs).
10. 화면 — 세션 선택지 없음 · 크기·sha256 전체 · rename 문장 · 제어문자가 `forApprovalDisplay` 를 거친다.
11. 구조 게이트 §11 각 줄 + 그것을 지운 mutant.
12. `PolicyMeta` 폐쇄 유니온에 `transfer` — `register.test.ts` 가 망라성을 본다.
13. **exec 의미론을 타지 않는다** — 전송 경로에서 `grants.find` · `mint` · `use`, `runPipeline`, exec 승인자가 한 번도
    불리지 않는다(던지는 페이크로 단언). 라운드101 이 「무너지지 않은 것」에 적은 빈칸이다 — 문장은 금지하는데
    시험이 없었다.
14. `ssh_list_hosts` 의 `transfer` 절 — 설정이 있으면 `{ localRoot, remoteRoots }` 정확히 두 키 · 없으면 `null` ·
    호스트 항목의 여섯 필드는 그대로([B-38] 화이트리스트 시험). 전송 결과의 `localResolved` 가 실제 경로다.

## 13. 이 설계가 막지 못하는 것

- **원격의 창**(§2-2 ①②③ — ① 은 다운로드의 마지막 조각을 포함한다) — 선언됐다. 운영자는 `remoteRoots` 아래를 SSH
  사용자만 쓰게 둔다.
- **로컬 경주**(§4-5) — 천장 밖의 일반 범위. 선언 여부는 소유자 결정이다.
- **덮어쓴 원격 파일의 모드·소유자** — 결정 2 의 대가.
- **다운로드한 바이트의 봉투** — 모델은 그 파일을 클라이언트 자기 툴로 읽는다. 봉투는 거기 닿지 않고 taint 집합에도
  들지 않는다([B-159] 기각). 출처는 결과의 `{ transferId, remotePath, sha256 }` 다.
- **사람이 sha256 으로 파일을 알아보는 것** — 해시는 사람의 인식이 아니라 **기록의 결합**이다. 사람이 판단할
  근거는 경로와 크기다.
- **원격 `ForceCommand`·chroot 가 바꾸는 경로의 뜻** — 스펙 §9-2 와 같은 클래스다.

## 14. 저자가 정한 것 · 판정 · 소유자 질문

**저자 판단** — 빌더 몫을 이 문서가 정했다. 소유자는 읽으면서 이것만 확인하면 된다:

1. **다운로드는 새 파일만**(§3-4) — 천장을 경주에도 닫는 형태라서
2. 다운로드가 파일을 만든 뒤 실패하면 빈 파일을 남기고 **이름으로 지우지 않는다**(§3-4)
3. `localPath` 는 루트 기준 상대 경로 · 조각 규칙(§4-2)
4. 업로드 원본은 `nlink` 1 · bigint `(dev, ino)` 정체 판정 · 정체 판정은 설정 디렉터리 트리 전체(링크를 따르지
   않음 · 4,096 항목 상한 — 넘으면 전송 거부)(§4-4)
5. 상한 64 MiB(§10)
6. 일회용 표(`WeakMap`)가 어댑터의 전제 조건(§8)
7. rename 직전 sha256 재확인(§3-2) · 다시 읽어 확인하지 않음(§3-3)
8. 확장 판정은 ssh2 private `_extensions` — 통합 시험이 잠근다(§3-3)
9. 루트는 전송 시점에 링크가 없어야 하고, 설정 디렉터리 안이면 부팅 실패(§4-3)
10. 풀린 원격 경로는 모델에게 주지 않는다(§3-1)
11. `Intent`·`Operation` 을 넓히지 않는다(§5)
12. 연결 배선은 터널 커넥터에서 꺼내 같이 쓴다(§8) · exec 쪽 사본은 [B-160]

**사전 라운드의 판정**

- [라운드101](../reviews/2026-10-29-grok-round101-1c-transfer-design-pre-remote.md)(원격 순서와 기록) — 판정 NO,
  R1·R2 반영. 글자 그대로의 순서는 append 앞에 바이트를 내지 않는다(Grok 루프백 실측) · 툴 결과와 화면도
  `renamed` 를 말한다(R1) · 게이트를 ssh2 를 쓰는 파일 집합으로 넓히고 행동 시험을 서버 쪽으로 옮겼다(R2) ·
  **[B-159] 는 기각**(R4 — `TaintSource` 는 argv 를 요구하고 exec 화면의 "신뢰 불가 **출력**" 문장이 다운로드에는
  거짓이 된다. 출처는 결과가 이미 준다. 나중에 넣는다면 별 타입·별 문장이다) · R3 은 아래 소유자 결정 2 가
  받았다(저자 안)
- [라운드102](../reviews/2026-10-29-grok-round102-1c-transfer-design-pre-local.md)(로컬 경로와 천장) — 판정 NO,
  LC-1 · LC-2 반영(정체 집합과 다운로드 스캔을 직속 항목에서 **트리 전체**로). 900초 타임아웃 뒤 보고만 회수했고
  **경주 실측은 돌지 않았다** — 판정은 설계 문장에서 나왔다(집합이 문장 그대로 비어 있었다). `canonicalAbsPathIssue`
  를 로컬이 부르는 길과 승인이 천장을 여는 길은 없다(읽기). 입력 별칭과 no-follow 는 저자가 쟀다 — 8.3 짧은 이름 ·
  대소문자는 `realpathSync.native` 가 실제 이름으로 풀고, 끝 점 · 끝 공백 · 스트림 · 장치 이름은 `ENOENT` 이며,
  Windows 에는 `O_NOFOLLOW` 가 없다(§4-5)

**소유자 결정 (2026-10-29)** — 사전 라운드 뒤에 한 번에 물었고, 셋 다 권고안이 골라졌다:

1. §4-5 — 로컬 경주 창은 **선언한다**(GOVERNANCE §2-2 의 로컬 문단 · 모든 플랫폼에 같은 문장)
2. §3-1 — 원격 경로는 **요청 경로만** 보이고 승인 뒤에 푼다(저자 안 · Grok 의 탐침 안은 채택하지 않았다)
3. §5 — 모델은 `ssh_list_hosts` 의 최상위 `transfer` 절로 루트를 알고, 전송 결과의 `localResolved` 로 파일을 연다

**결정이 아니라 문장의 범위를 고친 것** — GOVERNANCE §2-2 ① 에 "다운로드는 마지막 조각까지" 를 더했다(§3-4 ·
빌더 점검 1). 결정 2 의 선언 그대로이고, 빠져 있던 같은 클래스의 한 경우다.

**착지할 때 고칠 문장** — 스펙 §4-2(`SftpOperation` · `Operation.kind:'sftp'` → 이 문서) · §5-1("모든 원격 작업이
이 단일 진입점" → exec 계열 · 터널과 전송은 전용 경로) · §6-2(다운로드는 새 파일만 · `localPath` 는 상대) ·
§6-5(상한 행) · §10-2 T8(→ §12) · `types.ts` 의 유니온 주석 · `SECURITY.md` 범위 밖 목록에 §2-2([B-154]).
