# numaru (누마루)

터미널에서 쓰는 코딩 에이전트의 작업 층입니다. mitdol(밑돌) 엔진 위에서 돌고, `nmr` 로 시작합니다.
하위 에이전트, 모델 배정, 할 일과 목표, 세션이 끝나도 남는 메모, 코드 도구, 웹·브라우저 도구, 기본 권한 규칙을 더합니다.

초기 판(0.1.4)입니다. 심각한 보안 지적 1건과 중간 17건이 아직 열려 있습니다. 중요한 일에 쓰기 전에
[알려진 한계](docs/KNOWN-LIMITS.ko.md)를 먼저 읽어 주세요.

## 필요한 것

- Apple Silicon 맥. 다른 운영체제는 [운영체제별 상태](docs/KNOWN-LIMITS.ko.md#운영체제별-상태)를 보세요.
- Node.js 22.19 이상.
- 모델 회사의 계정이나 API 키, 또는 내 컴퓨터의 모델 서버. 누마루에는 모델이 들어 있지 않습니다.

## 설치

```sh
npx numaru@latest
export PATH="$HOME/.numaru/bin:$PATH"
```

첫 줄이 누마루와 엔진을 `~/.numaru` 아래에 설치합니다. 셸 설정 파일은 고치지 않습니다.
새 터미널에서도 `nmr` 을 쓰려면 둘째 줄을 셸 설정 파일에 직접 넣으세요.

## 시작

```sh
cd 내-프로젝트
nmr
```

1. 폴더에서 처음 켜면 그 폴더를 믿는지 묻습니다. 설정과 확장이 실행돼도 되는 프로젝트만 믿는다고 답하세요.
2. 모델 연결: `/login` 을 입력합니다. 또는 `nmr` 을 켜기 전에 모델 회사의 API 키 환경 변수를 정합니다.
   이 컴퓨터에서 opencodex 를 쓰고 있다면 `nmr models sync` 로 모델 목록을 가져올 수 있습니다.
3. 모델 고르기: `/model` 을 입력합니다.
4. 일을 시킵니다. 큰 일은 `/plan`, `/work`, `/verify` 로 나눌 수 있습니다.

모델을 연결하지 않으면 `nmr` 은 열리지만 답하지 못합니다. 설치 상태는 `nmr doctor` 로 확인합니다. WARN 은 선택 사항이 빠져 있다는 뜻입니다.
"Model export command is unavailable" 은 opencodex 가 없다는 말일 뿐이니 넘어가도 됩니다.

## ULW와 YOLO

요청을 뒤에 붙여 `/ulw`, `/ultrawork`, `/ulw-plan`, `/ulw-execute`, `/ulw-loop`,
`/ulw-research`, `/mass-ulw`를 쓸 수 있습니다. upstream 절차를 누마루 도구에 맞춘 버전이며,
전용 팀·DAG 실행 엔진이나 루프 SDK는 포함하지 않습니다. 진행 파일로 작업을 재개할 수 있지만
무인 실행이나 외부 작업의 정확히 한 번 처리를 보장하지 않습니다.

`nmr --yolo`로 시작하면 이번 프로세스에서 계획 실행·작업 병합·권한 검사를 통과한 프로세스 입력·
모니터 복원의 추가 확인을 생략합니다. 기본값은 꺼짐이고, 켜면 경고를 표시하며 설정에 저장하지 않습니다.
엔진의 ask/deny 규칙, 프로젝트 신뢰, 비밀 파일 보호, 출력 가리기, 외부 행동 승인은 유지합니다.
전체 권한 우회나 샌드박스가 아닙니다. `--yolo` 없이 재시작하면 꺼집니다.

## herdr

[herdr](https://herdr.dev) 창 안에서 `nmr` 을 켜면 에이전트 목록에 `numaru` 로 나타나고, 대기(idle)·작업 중(working)·
답을 기다림(blocked) 상태를 알립니다. 이 컴퓨터의 herdr 소켓에 상태만 보내며 대화 내용은 보내지 않습니다.
끄려면 [설정](docs/CONFIG.md)의 `disabled` 에 `"herdr"` 를 적습니다.

## 끝내기, 끄기, 지우기

- 세션 끝내기: `/quit`. 나중에 `nmr --continue` 로 이어 갑니다.
- 기능 하나씩 끄기: [설정](docs/CONFIG.md)의 `disabled` 에 이름을 적습니다.
- 세션·설정·메모는 남기고 프로그램만 지우기: [지우는 법](docs/INSTALL.md#remove).

## 스스로 보내는 요청

- 화면이 있는 세션은 하루 한 번 `https://registry.npmjs.org/numaru/latest` 에 새 버전이 있는지 묻습니다.
  npm 쪽에는 IP 주소와 프로그램 이름이 보입니다. 자동으로 설치하지는 않습니다. 끄려면
  `~/.numaru/agent/layer-data/numaru/settings.json` 에 `{"admin":{"updateCheck":false}}` 를 적습니다.
- 엔진은 `pi.dev` 에서 모델 목록을 새로 받고, 검색 프로그램(`fd`, `rg`)이 없으면 GitHub 에서 내려받을 수 있습니다.
  엔진이 시작할 때 보내는 요청은 `nmr --offline` 으로 막습니다.
- 입력한 글과 에이전트가 읽은 파일·명령 결과는 연결한 모델 회사로 갑니다.

라이선스: MIT ([LICENSE](LICENSE)). 다른 곳에서 온 부분은 [NOTICE](NOTICE)를 보세요. 나머지 문서는 [README.md](README.md)의 목록에 있습니다.
