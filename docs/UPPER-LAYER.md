# 위층에서 쓰는 numaru

2단 층은 manifest에 `requires: { "numaru": ">=2026.12.28-3" }`(버전은 `년.월.일-그날의 몇 번째`)을 적고 setup에서
`api.use("numaru")`를 호출한다. `apiVersion`은 numaru 층 버전이다.
기능을 설정의 `disabled`로 끄면 해당 공개 멤버도 없으므로 먼저 존재를 확인한다.

- `models.chain/categories/blockReason/signedOut/strict/problems`: 작업 종류별 모델과 대체 판정을 조회한다.
- `todo.list/open/init/append/set`: 세션의 할 일을 조회하고 변경한다.
- `memory.save/read/list/search/remove`: 기억을 저장하고 찾거나 지운다. 저장과 삭제는 기억 저장소(git)의 커밋이 된다. `search` 는 자동으로 모은 사실과 사람 기록도 찾고, 그 이름은 `notes/facts/2026-12` 같은 경로이며 `read` 로 읽는다. `documents` 는 그 전부를 본문과 함께 준다.
- `skills.list/body/problems`: 사용할 스킬과 본문, 설정 문제를 읽는다.
- `sessions.open/list/result`: 별도 작업 세션을 열고 상태와 결과를 읽는다.
- `threads.list/read/send/bind/unbind/rebind/bindings/report/outbox/ack/answer`: 사용자의 다른 세션에 글을 보내고 읽으며, 세션을 채팅에 묶는다. 2026.12.29-11 부터 `read` 는 `limit`, `from_start`, `wait_ms`, `delivery_id` 를, `list` 는 `query`, `state`, `limit` 를 받는다. 이때부터 첫 `read` 는 마지막 말로 끝나고, `next_cursor` 는 더 읽을 것이 없어도 와서 나중에 이어 읽는 데 쓰며, 앞쪽은 `older_cursor` 로 읽는다. `seq` 는 순서만 뜻한다(1부터 세지 않음). `send` 의 `auto` 는 도는 차례에 바로 들어간다. 차례가 끝나기를 기다리게 하려면 `follow_up` 을 쓴다. 채팅에서 온 글은 전처럼 차례 끝에 들어간다. `nmr thread ... --json` 과 같은 값을 주고 거절도 값으로 온다(`{kind:"error", error:{code, message, next_action}}`). 메신저를 잇는 층은 바깥 글을 `send({binding_id, text, idempotency_key: <이벤트 번호>, author})` 로 넣고, `agent/gateway/outbox.marker` 가 바뀌면 `outbox` 를 읽어 올린 뒤 `ack` 하고, 질문의 답은 `answer` 로 돌려준다. 올린 뒤 `ack` 전에 죽으면 같은 줄을 다시 받으므로 `(binding_id, cursor)` 를 기록해 두 번 올리지 않는다.
- `sessionModel.current/list/set`: 현재 모델, 사용 가능한 모델을 조회하고 변경한다. 없는 모델은 오류이며 기존 모델은 유지된다.
- `delegate.run/start/status/cancel/send/pending`: 작업을 맡기고 결과를 모으거나 백그라운드 작업을 추적한다.
- `goal.current/set/update`: 현재 목표를 읽고 등록하거나 완료·막힘 상태로 바꾼다.

기본 깨우기 출처는 `message`다. `nmr wake <session-id> --source message
--id <signal-id> --text <text>`로 전달한다. `upper.wakeSources`로 출처를
추가할 수 있으며 소문자, 숫자, 붙임표로 된 1~32자 이름을 쓴다.
같은 출처와 번호는 한 번 처리한다. 재시작 직전 충돌한 전달은 엔진이
`redelivered: true`와 본문 첫머리 경고를 붙여 다시 보낼 수 있다. 이때
처리기는 다시 호출되지 않는다. 이미 처리했을 수 있으므로 번호를 확인하고
메시지 보내기, 결제 같은 바깥 행동을 반복하지 않는다.

`session_open { name, prompt, cwd?, model? }`은 별도 프로세스를 연다. `session_open`, `session_list`,
`session_result`는 모델이 `tool_search`로 찾을 때 실린다.
cwd는 `upper.sessionRoots` 안의 실제 경로만 허용한다. 기본 허용 루트는 현재
세션 작업 폴더다. `session_list`는 상태를, `session_result { name }`은 결과를
읽는다. 열린 세션 내부에서는 `session_done { result }`로 완료를 선언한다.
부모는 완료, 종료, 실패, 유실 때 `numaru:session-result` 메시지를 한 번 받고
`numaru:session-notified` 기록을 남긴다. 결과는 20,000자로 제한한다.

`session_history { op, session?, query?, from?, limit? }`은 이 제품의 세션만
목록, 범위 읽기, 대소문자 구분 없는 검색으로 조회한다. `op`는 `list`, `read`,
`search`다. 결과는 비밀 가리기를 거치며 도구 출력은 이름과 크기로 요약한다.
최대 100개 결과, 파일 32 MiB, 줄 1 MiB, 검색 5초 제한을 둔다.

numaru는 메신저 연결, 사용자 이름으로 보내기, 결제를 하지 않는다.
위층이 연결과 외부 행동의 승인, 중복 방지, 보고 규칙을 맡는다.
