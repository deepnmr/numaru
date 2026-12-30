# 구조 (ARCHITECTURE)

numaru 는 mitdol 엔진이 올리는 층 하나다. 엔진은 `layer.json` 의 진입 파일(`src/index.ts`)을 읽고 설정 함수에 층 API 객체(`api`)를 넘긴다. numaru 는 엔진에서 아무것도 가져오지(import) 않는다.

## 흐름

1. `src/index.ts` 가 `src/features.ts` 의 기능 목록을 순서대로 준비한다(`setupFeatures`).
2. 기능 하나는 `FeatureModule` 이다: 이름, 설정 구역(스키마와 기본값), 준비 함수. 준비 함수는 `api` 에 도구·명령·훅을 등록하고, 다른 기능이 쓸 서비스를 `shared.provide` 로 내놓는다.
3. 설정 `disabled` 에 적힌 기능은 준비하지 않는다. 그 기능의 도구·명령·훅·지시문은 없다.
4. 지시문에 붙는 글은 기능이 `shared.promptSection` 으로 낸 구역을 차례마다 다시 만들어 붙인다. 상태는 대화 글이 아니라 세션 기록(`context.session.entries`)에서 읽는다.
5. `publishedServices` 에 적힌 서비스는 위층이 `api.use("numaru")` 로 받는다.

## 규칙

- 기능 폴더는 다른 기능 폴더를 직접 가져오지 않는다. `src/core/` 와 뿌리의 계약 파일(`contract.ts`, `services.ts`, `shared.ts`)만 가져오고, 서로는 서비스로 만난다. 예외는 셋이다: `src/delegate/` 가 `src/models/` 의 대체 순서 함수와 카테고리 설명을 가져온다. `src/admin/` 의 관리 명령은 세션 밖에서 돌아 서비스가 없으므로 `src/guard/` 와 `src/models/` 의 설치용 함수(권한 묶음 넣기, 모델 목록 합치기)를 직접 가져온다. `src/kibitzer/` 의 상주 검색은 guard 기능이 꺼져 있어도 `engine.json` 의 읽기 규칙을 지켜야 하므로 `src/guard/` 의 검색 규칙 판정(search-rules)을 직접 가져온다. `node scripts/check-docs.mjs --architecture` 가 이 규칙을 검사한다.
- 다른 기능의 서비스는 쓸 때 `shared.hasService` 로 있는지 본다(그 기능이 꺼져 있을 수 있다).
- numaru 가 쓰는 파일은 `src/core/private-files.ts` 로 쓴다(파일 0600, 폴더 0700, 임시 파일 뒤 이름 바꾸기). 여러 세션이 함께 고치는 폴더는 `src/core/lock.ts` 로 잠근다. 잠금은 주인 프로세스가 사라졌거나 pid 가 다시 쓰인 증거가 있을 때만 풀리므로, 잠근 채 오래 걸리는 일을 하지 않는다.
- 명령을 실행하는 도구는 시작 전에 `guard` 서비스의 셸 판정을 받는다. 파일을 쓰는 층 도구는 만들지 않는다(엔진의 쓰기 권한 판정을 받을 방법이 없기 때문이다). `src/edits/` 의 서식은 엔진이 방금 허락하고 쓴 파일만 다시 쓴다.

## 폴더

| 폴더 | 맡은 일 | 내놓는 서비스 |
|---|---|---|
| `src/core/` | 비공개 파일 쓰기, 메모 순위와 발췌(`rank.ts`), 잠금 파일, 프로세스가 살아 있는지와 같은 프로세스인지, 기록을 쥔 다른 프로세스가 있는지 가리기(`process.ts`), 비밀 무늬, 기다림 수 세기, 도우미 프로세스 시작, 고친 파일 알아내기(`changed.ts`), 설정 읽기(`settings.ts`: 틀린 값만 빼고 쓰며, 도는 중에 깨지면 앞의 설정을 지킨다), 스키마 검사와 고치기(`schema.ts`), 화면 없는 실행의 알림(`notice.ts`), 거절된 답 알아보기(`refusal.ts`), 남이 쓴 글에서 터미널 제어 문자 빼기(`terminal-text.ts`) | `waiting`, `features` |
| `src/models/` | 종류별 모델 순서, 대체 판단, 주 세션 대체 목록 적용, opencodex 모델 목록 합치기, 모델 프로필(`profile.ts`, 따로 끄는 기능) | `models` |
| `src/todo/` | 할 일 도구, 상태 줄, 남은 일 이어 하기 | `todo` |
| `src/memory/` | 프로젝트마다 하나인 기억 저장소(git)와 기억 도구, 지시문의 기억, 사실 추출, 되돌아보기, 기억 정리(꿈), 기억 명령. 배경 작업은 따로 도는 `nmr` 이고 그 안에서는 `src/features.ts` 의 `memoryJobFeatures` 만 켜진다. 되돌아보기는 `supervisor.mjs` 가 지켜보며 세션이 끝나도 계속된다. 그 프로세스에는 셸과 git 이 없고(`confine.ts`), 고친 것은 부모가 커밋하고 파일마다 검사해 합친다(`screen.ts`). 연결된 worktree 는 주 checkout 의 기억을 쓴다(`checkout.ts`), 사람과의 약속과 깨진 횟수(`agreements.ts`) | `memory`, `reflection`, `memoryHealth`, `memoryState` |
| `src/guard/` | 기본 권한 묶음, 셸 판정, 도구 결과의 비밀 가리기, 읽은 뒤 고치기 | `guard` |
| `src/codetools/` | 언어 서버 도구(진단, 정의, 참조, 심볼, 이름 바꾸기 미리보기), ast-grep 구조 검색과 바꾸기 미리보기. 어느 서버를 어떻게 켜는지는 `servers.ts`, 답이 지금 글의 것인지 가리는 일은 `connection.ts`, 고친 뒤 오류를 붙이는 일은 `after-edit.ts` | - |
| `src/edits/` | 엔진의 edit·write 가 끝난 뒤 하는 일. 프로젝트가 정한 도구로 서식 맞추기(`format.ts`), 새 주석 알려 주기(`comments.ts`, 언어별 주석 찾기는 `scan.ts`). 서로 따로 끈다 | - |
| `src/web/` | 웹 검색과 주소 가져오기(내부 주소 차단, 남의 글 표시). xAI 가 연결됐을 때만 X 검색(`x.ts`, 스킬 `x-search/`) | - |
| `src/delegate/` | 하위 에이전트 맡기기, 동시 수 제한, 대체, worktree 분리와 합치기, 결과 기록 | `delegate` |
| `src/workers/` | 따로 도는 도우미 프로세스(RPC 모드 `nmr`, 세션 저장): 동시 수, 모델 대체, 끝난 뒤 이어 말하기, 끊긴 뒤 이어 가기. 기록에 세션과 쥔 프로세스를 적고 다른 세션에는 보이지 않는다. 도우미 안에서는 `src/features.ts` 의 `workerFeatures` 만 켜진다 | `workers` |
| `src/team/` | 팀: 구성원 시작과 종료, 파일 우편함(한 번만 전달), 공용 작업 목록, 종료 합의. 구성원 쪽 기능은 `member.ts` | `team` |
| `src/graph/` | 작업 그래프(`workflow` 도구): 검사와 모양 계산, 순서대로 실행, 재시도·수정·되살리기, 이벤트 기록과 재개, 저장해 둔 그래프 찾기와 채우기(`library.ts`, 파일은 모델이 엔진의 write 로 쓴다), `/dag` | - |
| `src/background/` | 백그라운드 명령, 감시 | - |
| `src/skills/` | 스킬 찾기와 검사, 묶음 스킬마다 하나인 명령, 끈 스킬 빼기, git 스킬을 열 때 커밋 끝줄 규칙 붙이기, 이름이 바뀐 스킬의 옛 이름(git-master → git) | `skills` |
| `src/initdeep/` | AGENTS.md 가 없거나 뒤처졌는지 재기(`measure.ts`, 읽기만 함)와 한 줄 안내, `/init-deep-advisor`. 기록 파일 `.numaru/init-deep.json` 은 init-deep 스킬의 `snapshot.mjs` 가 쓴다 | - |
| `src/ask/` | 질문 도구 | - |
| `src/instructions/` | numaru 지시문, 프로젝트 규칙 파일 | - |
| `src/flow/` | 계획 파일, /plan /work /verify, 증거 장부, /reflect | - |
| `src/claims/` | 최종 답의 주장(시험 통과, 완료, 있음)을 세션에서 실제로 돈 검사와 대조한다. 기본은 기록만(그림자 모드)이고 `claims.nudge` 면 안내하며 리뷰어의 요청에 붙인다 | `claims` |
| `src/aside/` | 곁대화(/aside): 도구 없는 별도 실행으로 묻고 답을 받음 | - |
| `src/goal/` | 목표 도구, 이어 가기, /goal, /handoff | `goal` |
| `src/ulw/` | 글 속 ulw 요청과 확정된 작업 방식 알아보기, ulw-loop 상태(목표·기준·증거·체크포인트·최종 심사), 증거가 나온 때의 파일 상태(`mark.ts`), ulw-execute 계획 기록, 끝나지 않은 일 이어 가기 | `ulw` |
| `src/kibitzer/` | 세션마다 하나씩 상주하는 읽기 전용 조언자. 저장된 메모가 새로 관련될 때만 묻고, 필요한 메모를 한 문장으로 알림. 상주 프로세스의 도구 5개는 본체가 판정하고 답함 | `kibitzerState` |
| `src/herdr/` | herdr 창에서 돌 때 세션 상태(idle, working, blocked)를 herdr 에 알림 | - |
| `src/thread/` | 세션끼리 주고받는 메시지와 채팅에 묶인 세션(`thread_*` 도구 17개), `nmr thread`. 도구는 엔진의 지연 노출(`exposure: "deferred"`)이라 모델이 `tool_search` 로 찾을 때만 실린다. 메시지는 모든 세션이 함께 쓰는 `agent/gateway/gateway.sqlite` 에 있고, 세션마다 하나인 유닉스 소켓은 "지금 보라"는 신호와 상태 묻기에만 쓴다. 받는 세션만 자기 메시지를 꺼내고, 같은 세션을 여러 프로세스가 열었으면 `sessions.holder` 에 적힌 마지막 것만 꺼낸다(`receiver.ts`). 대화 읽기는 파일 끝에서 거꾸로 하며 한 번에 1 MiB 남짓만 본다(`sessions.ts`). cursor 는 파일 안의 위치와 그 항목의 번호다. 화면 없는 세션은 `host.mjs` 가 RPC 모드 `nmr` 을 돌보고 쉬면 끝낸다 | `threads` |
| `src/panel/` | 입력창 위의 패널. 이벤트에서는 표시만 하고 읽기는 뒤로 미룬다. 줄 만들기(`sections.ts`)는 화면을 모른다. git 읽기, 구독 사용량(모든 세션이 `cache/side-panel-usage.json` 을 함께 씀), 쪽을 넘기는 보기 창 | - |
| `src/upper/` | 위층을 위한 깨우기 출처, 다른 세션 열기, 세션 기록 읽기 | `sessions`, `sessionModel` |
| `src/feedback/` | `/bug`: 보고서를 보여 주고 허락을 받아 비공개 파일로만 쓴다. 보내지 않는다. 비정상 종료 알림(`crash.ts`) | - |
| `src/evidence/` | `.numaru/` 의 오래된 증거(화면, 그림, 인계, 끝난 일의 폴더)를 30일 뒤 지운다. 설정을 못 읽거나, 홈 폴더이거나, 링크이거나, 도는 일이나 이어 갈 일이 이름을 대면 지우지 않는다 | - |
| `src/admin/` | 설치 뒤 관리 명령(doctor, models, upgrade, rollback), /doctor, /usage | - |
| `src/browser/` | 브라우저 조작과 화면 찍기, HTML 을 그림으로 | - |
| `src/screen/` | 화면 조작의 공통 부분(도구, 안전 판정, 도우미와의 통신). 운영체제별 도우미는 `native/screen-helper/<os>/` 에 있다 | - |
| `src/image/` | 그림 만들기와 고치기 | - |

저장소의 그 밖의 폴더: `agents/`(묶음 에이전트 정의), `skills/`(묶음 스킬. 스킬의 `scripts/` 는 모델이 셸로 돌리는 도구이고, `visual-qa/scripts/browser.mjs`(`capture.mjs`·`measure.mjs`·`pair.mjs` 가 씀), `frontend/scripts/` 의 `extract.mjs`·`lighthouse.mjs`, `browser/scripts/{owned,doctor}.mjs`, `ultimate-browsing/scripts/chrome-fetch.mjs`, `visualize/scripts/preview.mjs`(`visual-qa/scripts/measure.mjs` 도 가져옴) 는 `src/browser/resolve.ts` 를 가져온다), `third-party/`(스킬이 읽는 다른 프로젝트의 자료, 스킬마다 폴더 하나(frontend, ast-grep, ultimate-browsing). 고치지 않고 싣는다. 출처·커밋·해시는 `SOURCES.json`, 다시 받기와 대조는 `scripts/third-party.mjs`), `bin/`(실행 파일 틀), `native/`(화면 조작 도우미 소스), `scripts/`(검사, 묶기, 실제 엔진 시험), `test/`(단위 시험), `docs/`.
