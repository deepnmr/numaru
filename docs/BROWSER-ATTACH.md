# 브라우저 연결

## ego lite

고르는 법: `browser.engine` 기본값 `auto`는 PATH에 `ego-browser`가 있으면 ego lite를 고른다. `ego`로 고정할 수도 있다. 오류가 나면 오류로 끝난다.

ego lite는 로그인한 브라우저를 사용한다. numaru는 새로 만든 자기 작업 공간의 페이지 하나만 사용하고 끝나면 `finish({ keep: [] })`로 정리한다. 사용자의 다른 탭과 작업 공간을 읽거나 바꾸지 않으며 쿠키, 저장소, 저장된 비밀번호를 읽지 않는다. 앱을 활성화하거나 종료하거나 다시 시작하지 않는다.

실제 연결: 2026-12-26에 ego-browser 0.6.5.39로 확인했다. 증거 파일은 `ego-real-workspace.json`이다. 127.0.0.1 시험 페이지에서 누르기와 글 넣기를 확인했고 작업 공간 정리 전후 목록과 맨 앞 앱이 같았다. 포커스 변경은 0회다.

## playwright

`auto`에서 ego-browser가 없으면 playwright를 고른다. `browser.engine`을 `playwright`로 정하면 설치 여부와 관계없이 이 방식을 사용한다. `nmr browser install`은 고정 버전 playwright-core와 Chromium headless shell을 numaru 설정 폴더 아래 설치한다. `nmr browser status`는 설치 상태와 auto의 선택을 보여 준다.

numaru 전용 `browser/profile` 폴더(0700)를 사용하며 항상 헤드리스로 실행한다. 사용자의 Chrome 프로필은 사용하지 않는다. `browser.executablePath`로 실행 파일을 지정할 수 있다. 화면 찍기와 HTML 렌더 결과는 작업 폴더의 `.numaru/screenshots/`에 PNG로 저장된다. HTML 렌더는 route interception으로 인터넷 및 로컬 네트워크 요청을 막고 HTML 폴더 안의 파일과 data URL만 허용한다.
