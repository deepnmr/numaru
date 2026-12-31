# Installing and maintaining numaru

Read [known limits](KNOWN-LIMITS.md) first ([한국어](KNOWN-LIMITS.ko.md)). Use Node.js 22.19 or newer.

## Install from npm

```sh
npx numaru@latest
```

The package holds numaru and its engine. It installs both below `~/.numaru` and needs no other download.
`--home <folder>` chooses another home folder. `--engine-bin <path>` uses a mitdol engine you installed yourself.
To update, run the same command again: it installs the new version beside the old one, and `nmr rollback`
returns to the previous numaru once. After a rollback, the same command makes the newer version current again.
Sessions, settings and notes stay.
The engine is replaced only by a newer engine version. When a package holds an engine with the installed
version number but other content, the command stops with an error and changes nothing. An installation made
before numaru 0.1.1 has no record to compare with; the command says so and keeps the installed engine.
`nmr update` is an engine command for extensions; it does not update numaru.

## Windows (experimental)

The same command installs below `%USERPROFILE%\.numaru`; the command is `nmr.cmd` in `.numaru\bin`. Install
[Git for Windows](https://git-scm.com/download/win) first: the shell tools and memory need it. Add the folder to
`PATH` yourself, as the installer prints it for cmd and for PowerShell. `nmr upgrade --from` and `nmr rollback` work as
elsewhere. What is not available or not verified on Windows is listed in [known limits](KNOWN-LIMITS.md), "On Windows".

## Permissions on macOS

**화면 조작 권한 끄기:** `nmr`을 종료하고 시스템 설정 → 개인정보 보호 및 보안에서 **손쉬운 사용**과 **화면 및 시스템 오디오 녹화**를 차례로 연다. 각각에서 `screen-macos-arm64` 항목을 끈다. 같은 이름이 여럿이면 경로를 확인하고 다른 항목은 그대로 둔다. `screen.enabled`를 끄는 것만으로는 운영체제가 부여한 권한이 취소되지 않는다.

## Build a bundle from source

For numaru 2026.12.31-2, use mitdol 2026.12.31-1 from commit `edffca12b8fdfd9335eba405d73187241cc83ead` (`engine.pin`).
Verify `mitdol-2026.12.31-1.tgz` before bundling: SHA-256 `78001d2922674276d8d8744ea665381773c30999b198efbf5cad4b0be7dc0903`.

No network access is needed for a local bundle.
Build with `node scripts/pack.mjs --out ./releases [--version 2026.12.31-1]`.
The optional `--with-engine engine.tgz` embeds an engine distribution and an
adapter that calls its published release installer. Its own files stay below
`.numaru/engine/`; all numaru installation files stay below `.numaru/`.

The archive has one `numaru-<version>/` folder containing `layer/` (manifest,
source, bundled agents, skills and native resources when present), `admin/`
(launcher and administration entry), LICENSE, NOTICE, user documentation, and
MANIFEST.json. The manifest records each file's SHA-256 and size, version, and
engine API range. Optional `engine/` holds the engine archive and installer.
Tests, development scripts, dependencies, evidence, and hidden files are omitted.

Install a bundle from the source checkout with:

```sh
node scripts/install/install.mjs --tarball /path/to/numaru-2026.12.28-7.tgz --home /path/to/home --engine-bin /path/to/engine --allow-unsigned
```

Or unpack a bundle and run its `admin/install.mjs` with the same options; that installer
comes from the bundle itself, so its check of the signature proves nothing about the bundle. Omit
`--engine-bin` when the bundle includes an engine. Verification occurs before
the installer touches the destination. It rejects links, escaping paths,
missing manifests, and files that differ from their recorded size or hash.
It stages a release, checks the engine, then links the launchers and installs
the permission preset. No shell profile or global PATH is edited.

The installed layout is:

```text
.numaru/
  bin/nmr
  libexec/nmr
  releases/<version>/{layer,admin,MANIFEST.json,LICENSE,NOTICE}
  staging/
  screen/                 # private helper and its checksums; outside releases/
  engine/                 # only for a bundled engine
  current-version
  previous-version        # after an upgrade
  engine-bin
  agent/
    engine.json
    settings.json
    models.json
    layer-data/numaru/settings.json
    sessions/
    gateway/              # messages between sessions, bindings, sockets
  memory/agents/{global,<project>}/{repo,runtime}/   # git repositories; needs git
  memory/{global,projects}/                          # notes of versions before 2026.12.28-2, kept as they were
```

Check the installation and reapply the preset with:

```sh nmr-doc-test
"$NMR" mcp list
"$NMR" layers --json
"$NMR" setup
"$NMR" doctor --json
"$NMR" --help
```

## Signature

Releases since 2026.12.30-4 are signed with Ed25519. The signature stands in `MANIFEST.json` and covers the manifest, and so,
through its checksums, every file of the bundle with the engine. The installer and `nmr upgrade` check it with the public
keys of `scripts/install/release-keys.mjs`. A bundle that was changed after it was signed is refused: so is a signed
`MANIFEST.json` in any other text than the one that was signed, and anything after the end of the archive. One without a signature, such as
one you built yourself or an older release, needs `--allow-unsigned`. `nmr upgrade` uses the keys of the version you already
have; `npx numaru` brings its own, so there you trust npm. The version and the engine are read from the signed bundle, never from
the name of a file or from the package.

## Update from a bundle

`nmr upgrade --from` also installs the engine of the bundle when it is another version than yours, unless you chose your own with `--engine-bin`. **In numaru 0.1.7 and earlier the command keeps the old engine: go from there with `npx numaru@latest`.** Update using `nmr upgrade --from /path/to/new-bundle.tgz` (a pipe such as `<(curl -sL …)` works too). The new bundle must
have a newer version than the current one; an older one is refused, signed or not. Settings, sessions and memory are preserved. Run
`nmr rollback` to return to the preceding release once; the next rollback fails
without changing the current release. Old release folders remain available.

## Remove

To remove executable files while preserving data, run the following in the
chosen HOME (check the current folder before running it):

```sh
rm -rf .numaru/bin .numaru/libexec .numaru/releases .numaru/staging .numaru/engine
rm -f .numaru/current-version .numaru/previous-version .numaru/engine-bin
```

Keep `.numaru/agent` and `.numaru/memory` for settings, sessions and notes. To remove those too, delete the
whole `.numaru` folder. On macOS, also turn off the permissions described above if you gave them.

## Troubleshooting

Troubleshoot with `nmr doctor`: OK means valid, WARN means optional software or
configuration is absent, and FAIL means a problem requiring attention. A FAIL
exits with code 1. Broken settings report their file path and key; a session
starts without the wrong entries and names them once. Model errors
name the category or fallback key; fix that setting or run `nmr models sync`.
Missing opencodex only produces one warning before a session starts.
`nmr models apply` copies `models.mainFallback` into engine fallback settings.

`nmr` starts Node.js with `NODE_USE_SYSTEM_CA=1`, so certificates of the system
store are trusted too: on a network that inspects TLS, web search and model
requests work when the network's certificate is installed in the system. The
programs the agent starts inherit it. Set `NODE_USE_SYSTEM_CA=0` before `nmr`
to trust only the certificates that come with Node.js.

## 화면 조작 (macOS)

기본값은 꺼짐이다. 사용하려면 설정에서 `screen.enabled`를 true로 바꾼다. Apple Silicon의 도우미는
`$HOME/.numaru/screen/screen-macos-arm64`에 있다(사용자 지정 설치는
`<configRoot>/screen/screen-macos-arm64`). 배포본에 없으면 Command Line Tools가 설치된
Mac에서 `nmr screen build-helper`로 한 번 만든다. 이 명령은 기존 파일을 덮어쓰지 않는다.

`nmr screen status`로 권한을 확인하고 `nmr screen prepare`로 허용해야 할 대상과 설정 항목을 본다.
두 명령은 권한을 요청하거나 설정 창을 열지 않는다. 허용할 곳은 시스템 설정 → 개인정보 보호 및 보안의
**손쉬운 사용**과 **화면 및 시스템 오디오 녹화**(이전: 화면 기록)다.

두 권한 모두 **설치한 도우미 파일** `<configRoot>/screen/screen-macos-<arch>`을 허용한다. `nmr screen status`는
파일 경로·SHA-256·시작 방식과 권한을 요청하지 않는 진단 결과를 표시한다. 현재 사용자의 로컬 GUI 세션에서
`nmr`이 임시 launchd 작업을 등록하고 launchd가 도우미를 직접 실행한다. 이 방식에서 macOS가 도우미 자체를
권한의 책임 프로세스로 보는 것을 확인했다. 터미널에서 실행한 `nmr`의 자식으로 화면 도우미를 띄우지 않는다.
종료하면 작업이 사라지며 로그인 때 자동으로 시작하지 않는다. 설정 목록의 정확한 표시명은 OS에 따라 다를 수 있다.

SSH 또는 SSH에서 시작한 터미널 서버(`launchctl managername`이 Background인 경우 포함)는
`RemoteSession`으로 거절한다. 로컬 GUI나 화면을 확인하지 못해도 다른 방식으로 재시도하지 않는다.

앱별 허용은 길어도 현재 `nmr` 실행이 끝날 때까지만 유효하다. 새로 시작하면 다시 묻는다.
설정 파일에서 이전 허용을 되살리지 않는다. 승인이 없는 무화면 세션은 앱별 작업을 거절한다.
창을 먼저 조회해 허용한 경우에만 화면 단위 사진에 해당 창을 포함한다.

업그레이드는 `releases/` 밖의 이 실행 파일을 자동으로 교체하지 않는다. 소스 해시가 같으면
새 배포본의 바이너리와 바이트가 달라도 기존 파일을 유지한다. 소스가 달라졌거나 이전 형식의
빌드라서 검증할 수 없다면, 변경 사항을 검토한 뒤 `nmr screen build-helper --force`로 교체한다.
현재 ad-hoc 서명은 코드 해시에 묶이므로 도우미를 업데이트할 때마다 두 권한을 다시 허용해야 한다.

별도 시험 계정에서 권한이 필요한 시험은 `NUMARU_SCREEN_MAC_HELPER`에 위 파일의 **절대 경로**를
지정한다. 도우미와 같은 폴더의 `.sha256`·`.source` 파일도 유지한다. 시험은 지정된 파일을
그대로 실행하며, 없을 때 새로 빌드하지 않는다. Linux Wayland에서는 `nmr screen prepare`로 지원 범위를
확인한다. 포털 세션을 안전하게 재사용할 수 없으면 영상과 합성 입력을 쓸 수 없다.

## 그림 만들기

`image_generate` 와 `image_edit` 는 opencodex 의 그림 경로를 쓴다. 결과에는 요청한 모델과 실제로 답한 모델이 함께 적힌다. 둘이 다르면 그 사실이 한 줄로 보인다. 확인한 opencodex 에서는 목록의 `google-antigravity/gemini-3.1-flash-image` 로 요청해도 `gpt-image-2-codex` 가 답했다(프록시가 그림 요청을 그 모델로 보낸다).

## 화면 조작 (Linux)

Linux 에서도 `screen` 은 기본으로 꺼져 있고 `screen.enabled` 를 true 로 바꿔야 켜진다. 설치만으로는 켜지지 않고, 패키지를 대신 설치하거나 권한을 대신 허락하지 않는다. macOS 의 손쉬운 사용·화면 기록에 해당하는 설정 창은 없다. 상태는 `nmr screen status` 로 본다.

앱마다 처음 쓸 때 사용자에게 한 번 묻는다(이번 세션만, 이번 실행이 끝날 때까지, 거절). 암호 칸, 터미널·실행 창, 보안·권한 설정, 정체를 확인할 수 없는 앱은 허락과 관계없이 막는다. ssh 접속, 화면 없는 서버, 잠긴 화면에서는 이유를 말하고 멈춘다.

### Linux (X11)

도우미는 `/usr/bin/python3` 로 도는 소스다. 필요한 것은 배포판 패키지로 사용자가 직접 설치한다. Debian·Ubuntu 이름으로는 `python3-gi`, `gir1.2-atspi-2.0`, `at-spi2-core`(요소 읽기와 조작), `libxtst6`(전면 입력), `libxrandr2`(화면 목록과 사진), `libxcomposite1` 과 합성 관리자(창 사진), `libxres1`(창 소유자 확인)이다. 없는 것은 `nmr screen status` 가 기능과 함께 알려 준다. `nmr screen prepare` 는 준비할 것이 없다고 답한다.

- 앱은 실행 파일과 시스템에 설치된 `.desktop` 항목으로 확인한다. 인터프리터나 스크립트로 띄운 프로그램, Flatpak·Snap 같은 격리 앱, 홈 폴더에 둔 프로그램은 확인할 수 없어서 막는다.
- 세션이 활성이고 잠기지 않았다는 것을 logind 와 잠금 서비스(`org.freedesktop.ScreenSaver` 또는 `org.gnome.ScreenSaver`) 양쪽에서 확인한다. 한쪽이라도 답이 없으면 `LockUnknown` 으로 멈춘다.
- X 서버가 접속을 거절하면 인증을 풀지 않고 그 화면의 로컬 로그인에서 실행하라고 알린다.

### Linux (Wayland)

Wayland 에서는 접근성(AT-SPI)으로 되는 일만 된다: 접근성을 내놓는 앱과 창의 목록, 요소 트리 읽기, 단추 누르기와 켜고 끄기, 글 상자 값 바꾸기, 메뉴 고르기, 접근성 스크롤 막대를 통한 스크롤.

되지 않는 것: 화면·창 사진, 타이핑과 키 조합, 포인터 누르기·끌기, 창을 앞으로 올리기, 화면 좌표. 이 요청들은 이유를 담은 오류로 끝난다.

`nmr screen prepare` 는 Wayland 에서 포털 허락을 받지 않고, 위 한계를 설명한 뒤 실패로 끝난다. 이유는 다음과 같다.

- 포털(RemoteDesktop, ScreenCast)의 복원 토큰은 복원을 보장하지 않는다. 저장된 허락을 되살릴 수 없으면 포털이 동의 창을 다시 띄운다. 그러면 모델이 부른 호출이 창을 띄우게 되는데, 모델이 부르는 도구는 포털 요청을 한 번도 보내지 않는 것이 규칙이다.
- 포털 세션은 그것을 연 D-Bus 연결이 살아 있는 동안만 유효하다. 나중 호출이 다시 쓰려면 입력 권한을 쥔 프로세스를 계속 띄워 두어야 한다.
- 세션이 있어도 Wayland 프로그램은 창의 화면 위치를 알 수 없어서, 포인터 좌표가 가리키는 요소를 확인할 수 없다.

실제로 돌려 본 조합(Ubuntu 24.04 컨테이너, mitdol 0.1.0): X11 은 Xvfb 21.1.12 와 Xorg 21.1.12(dummy 드라이버, 출력 2개)에 Openbox 3.6.1 과 picom 10.2, Wayland 는 sway 1.9(wlroots headless), 접근성은 at-spi2-core 2.52 와 GTK 3.24, 실제 앱은 Mousepad 0.6.1 이다. GNOME 과 KDE 에서는 실행해 보지 않았다. 실제 로그인 관리자의 잠금, 배율이 다른 화면 두 대, 승인된 포털 세션이 필요한 항목은 확인하지 못했다. 이 시험에서 "세션이 활성이고 잠기지 않았다"는 응답은 컨테이너 안의 시험용 D-Bus 가 준 것이고(컨테이너에는 실제 로그인 관리자가 없다), 그 뒤의 X 서버·접근성·컴포지터 관찰은 실제다. 원격 세션 거절은 같은 컨테이너 안의 loopback ssh 로 확인했다. GNOME 과 KDE 는 지원한다고 말할 수 없다.
