# 나루 설치 지침 (AI가 따라 하는 문서)

[English](INSTALL.md) · **한국어**

사용자가 "INSTALL.ko.md대로 설치해 줘"라고 하면 이 순서를 따른다. 보통 사용자는 README의 **한 줄**("https://github.com/reahbi/naru-oss 를 내 홈 폴더의 naru 폴더에 받고, 그 안의 INSTALL.ko.md대로 이 컴퓨터에 나루를 설치해 줘")을 AI에게 보냈고, 이 문서를 읽는 AI(Claude Code, Codex 등)는 그 사용자의 컴퓨터에서 명령을 실행한다. 사용자는 개발자가 아니고 설치를 전부 맡겼다. 할 수 있는 것은 묻지 않고 끝까지 하고, 사용자 손이 필요한 곳에서만 멈춰서 **무엇을 눌러야 하는지 한 문장으로** 말한다.

## 0. 받기 (아직 안 받았으면)
- 받을 곳은 홈 폴더의 `naru`(Windows `%USERPROFILE%\naru`, Mac `~/naru`). Mac에서 `~/Documents` · `~/Desktop` · `~/Downloads` 아래는 피한다(macOS 개인정보 보호 창 때문에 서버가 멈출 수 있다). 이미 그 폴더에 나루가 있으면 받지 않고 `git pull --ff-only`만 한다.
- git이 없으면 먼저 깐다: Windows `winget install --id Git.Git -e --accept-source-agreements --accept-package-agreements`(설치 뒤 PATH를 다시 읽는다), Mac `xcode-select --install`(사용자에게 뜬 창에서 **설치**를 눌러 달라고 한다).
- `git clone https://github.com/reahbi/naru-oss.git <받을 곳>`.
- 이후 명령은 모두 그 폴더에서 돌린다.

**나루는 이 컴퓨터의 로컬 AI CLI(Claude Code · OpenAI Codex · Gemini `agy`) 중 하나 이상으로 일한다.** 셋 중 하나라도 이미 깔려 있으면 그대로 설치된다. 아무것도 없으면 아래 '빠진 것 설치' 단계가 Claude Code를 깐다. Claude Code가 깔려 있지만 로그인이 안 돼 있으면 사용자에게 "새 터미널에서 `claude`를 실행해 브라우저로 로그인해 주세요"라고 한다. 지금 이 AI가 그 컴퓨터에서 실행 중이라면 이미 로그인된 것이다.

> 테마 그림: 테마 보드는 Antigravity(`agy`)가 설치 · 로그인돼 있으면 그것으로, 아니면 `gcloud` 로그인의 Google Vertex로 그림을 만든다. 둘 다 없으면 보드 AI가 간단한 그림을 직접 그린다.

## 말하는 법
- 단계마다 무엇을 하는지 한 문장으로 알린다("나루를 내려받아 준비하고 있어요, 몇 분 걸려요").
- **포트 번호, 폴더 경로, 명령 · 스크립트 · 작업 이름, 옵션 이름은 사용자에게 말하지 않는다.** "나루 서버", "설치 프로그램", "점검"처럼 말한다. 오류가 나면 원문 대신 까닭과 할 일을 쉬운 말로.
- 고를 것이 있으면 추천을 먼저 두고 한 번에 하나만 묻는다. 기본값으로 되는 것은 묻지 않는다(Aside만 "설치할까요?"를 묻는다).
- 나루가 열리면 "연결된 AI를 확인하고 시작해 주세요"라고 안내하고(기본은 아이디·비밀번호 없이 바로 열린다. 잠금이 필요하면 나중에 설정 › 보안에서 켤 수 있다), 처음 준비가 끝나면 아래 "다른 기기 (Tailscale)"를 한 번 묻는다.

## 사용자 손이 필요한 것 (대신 하지 않는다)
- Windows 관리자 승인 창("이 앱이 디바이스를 변경하도록 허용하시겠어요?")에서 **예** 누르기
- 브라우저 로그인: Claude Code · Codex · Gemini, GitHub, Tailscale
- (선택) 설정 › 보안에서 **잠금 비밀번호 정하기**. 비밀번호를 채팅으로 받거나 대신 정하지 않는다.
- 백신 프로그램 알림에서 허용하기

## 하지 않는 것
- 나루를 네트워크에 여는 설정: `HOST=0.0.0.0`, 공유기·방화벽 포트 열기, `tailscale funnel`, `VITE_IS_PLATFORM`(로그인이 꺼진다)
- 내려받은 스크립트를 곧바로 실행하기(`irm … | iex`, `curl … | sh`). Windows 백신이 이 방식을 막고, 그 뒤 PowerShell까지 막히기도 한다. 설치는 winget · Homebrew · 설치 파일로 한다.
- 시스템 전체 설정 바꾸기(실행 정책, 백신 끄기). 필요하면 명령 한 번에만 `-ExecutionPolicy Bypass`를 붙인다.
- 비밀값(토큰, 비밀번호, `.env` 내용)을 화면에 출력하기

## Windows

Windows의 Claude Code는 명령을 Git Bash로 돌리기도 한다. 아래 명령은 그래서 경로를 `/`로 쓴다(PowerShell은 `/`와 `\` 둘 다 받는다).

1. **확인**
   ```powershell
   powershell.exe -ExecutionPolicy Bypass -File scripts/install-windows.ps1 -CheckOnly
   ```
   git · Node 22 · claude · winget · Tailscale · Claude 로그인 · 3001번 포트를 알려 준다.
2. **빠진 것 설치**
   ```powershell
   powershell.exe -ExecutionPolicy Bypass -File scripts/install-windows.ps1 -InstallMissing
   ```
   - git · Node 22 · Claude Code를 winget으로 넣고 이어서 나루까지 설치한다. 관리자 승인 창이 뜨면 사용자에게 **예**를 눌러 달라고 한다.
   - **Node가 22가 아닌 다른 버전으로 이미 있으면** 바꾸기 전에 사용자에게 묻는다(다른 프로그램이 쓸 수 있다). nvm-windows가 있으면 `nvm install 22` → `nvm use 22`.
   - **winget이 없으면** 사용자에게 Microsoft Store에서 "앱 설치 관리자(App Installer)"를 설치해 달라고 하거나, 각 설치 파일을 받게 한다(Git: git-scm.com, Node 22: nodejs.org의 v22 MSI, Claude Code: code.claude.com).
   - 설치 직후 새 프로그램이 이 창에서 안 보이면 스크립트가 PATH를 다시 읽는다. 그래도 안 되면 새 PowerShell 창에서 다시 돌린다.
3. **Claude 로그인**: 확인 결과가 `claude login: NO`이면 사용자에게 새 PowerShell 창에서 `claude`를 실행해 로그인해 달라고 한다. 지금 이 대화를 하고 있는 Claude가 그 컴퓨터에서 돌고 있다면 이미 로그인된 것이므로 NO는 무시해도 된다(SSH 같은 원격 창에서는 로그인 정보가 안 보여 NO로 나온다).
4. **설치** (빠진 것이 없을 때. `-InstallMissing`로 이미 돌렸으면 건너뜀)
   ```powershell
   powershell.exe -ExecutionPolicy Bypass -File scripts/install-windows.ps1
   ```
   `npm ci`(몇 분) → 화면 빌드 → 작업 스케줄러 `naru`(로그온 때 시작, 꺼지면 다시 켬) → `.env`에 언어·claude 위치 기록 → **Aside**(아래) → **데스크톱 앱 설치 마법사** → 점검 → 나루 열기.
   - **말로 입력 엔진**(받아쓰기)은 설치 스크립트가 깔지 않는다. 나루를 처음 열면 "말로 입력하기" 단계에서 원하는 사람만 [이 컴퓨터에 설치]를 누른다(Windows는 whisper.cpp 약 600MB, 애플 칩 Mac은 Cohere Transcribe 2 약 3.4GB). 건너뛰었으면 설정 › 음성에서 언제든 설치한다. 사용자가 미리 원하면 Windows는 `-WithVoice`로 같이 깔 수 있다.
   - **Aside**(선택, 사용자의 로그인된 브라우저로 웹 일을 하는 앱): 이미 깔려 있으면 자동으로 연결하고, 없으면 설치 주소만 안내하고 건너뛴다(강제로 브라우저 창을 띄우지 않는다). 사용자가 원할 때만 설치해 로그인한 뒤 `aside login` → `aside skills install`을 진행한다 — 나루는 Aside 없이도 내장 사이드 브라우저로 웹 일을 한다.
   - **데스크톱 앱**: 설치 마법사가 뜨면 사용자에게 "다음 → 설치를 눌러 주세요, '알 수 없는 게시자' 경고가 나오면 추가 정보 → 실행"이라고 한다. 빌드가 실패해도 나루는 브라우저로 쓸 수 있다.
5. **처음 열기**: 나루 앱(또는 브라우저의 http://localhost:3001)을 열면 아이디·비밀번호 없이 바로 **AI 연결 확인** 화면이 나온다. 다음 단계의 작업 기록 이름(git)은 건너뛰어도 된다고 알려 준다. 끝나면 짧은 둘러보기가 뜬다(잠금이 필요하면 나중에 설정 › 보안에서 비밀번호만 켤 수 있다).
6. **끝 확인**: `node scripts/naru-doctor.mjs` — ✗가 없으면 끝. ⚠는 있으면 좋은 것(백업, 잠자기 끄기, Tailscale)이다.

### Windows에서 자주 막히는 곳
| 증상 | 할 일 |
|---|---|
| `npm ci`가 node-gyp · MSBuild · Visual Studio 오류로 실패 | 네이티브 모듈 미리 빌드본을 못 받은 것. `winget install --id Microsoft.VisualStudio.2022.BuildTools -e --override "--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"`, 필요하면 `winget install --id Python.Python.3.12 -e`, 그다음 설치를 다시 |
| 스크립트 실행이 막힘(실행 정책) | 명령에 `-ExecutionPolicy Bypass`가 붙어 있는지 확인. 시스템 정책은 바꾸지 않는다 |
| 백신이 node · PowerShell · 작업 스케줄러를 막음 | 사용자에게 백신 알림에서 허용하고, 저장소 폴더를 예외에 넣어 달라고 한다 |
| 3001번 포트를 다른 프로그램이 씀 | 사용자에게 그 프로그램을 알려 주고 끌지 묻는다 |
| 서버가 안 뜸 | `%LOCALAPPDATA%\naru\logs\server.log`의 마지막 줄을 읽는다 |
| 화면은 뜨는데 Claude 대화가 안 됨 | `apps\web\.env`의 `CLAUDE_CLI_PATH`가 실제 `claude.exe`인지, `claude auth status`가 로그인인지 |

## Mac

1. **확인**: `scripts/install-mac.sh --check-only`
2. 저장소가 `~/Documents` · `~/Desktop` · `~/Downloads` 아래에 있으면, macOS 개인정보 보호 창 때문에 서버가 멈출 수 있다. 사용자에게 묻고 `~/naru`로 옮긴다.
3. **빠진 것**: `scripts/install-mac.sh --install-missing` (Homebrew로 Node 22 · Claude Code). Homebrew가 없으면 사용자에게 https://brew.sh 의 설치 명령을 **직접** 터미널에 붙여 넣어 달라고 한다(관리자 비밀번호를 묻는다). git이 없으면 `xcode-select --install`.
4. **설치**: `scripts/install-mac.sh` → LaunchAgent `com.claude.naru`(로그인 때 시작, 꺼지면 다시 켬) → Aside(Windows와 같은 순서) → 데스크톱 앱을 `~/Applications`에 → 나루 열기. 이미 있는 데스크톱 앱은 덮어쓰지 않는다.
5. 처음 열기 · 끝 확인은 Windows와 같다.
6. 서버가 안 뜨면 `~/Library/Logs/naru/err.log`. 떠 있다가 응답 없이 멈추면 숨은 권한 창이다. 사용자에게 시스템 설정 › 개인정보 보호 및 보안을 확인해 달라고 한다.

## 다른 기기 (Tailscale) — 설치 끝에 한 번 묻는다
처음 열기가 끝나면 사용자에게 이렇게 묻는다: "지금 나루는 이 컴퓨터에서만 쓸 수 있어요. 휴대폰이나 다른 컴퓨터에서도 쓰려면 Tailscale이라는 무료 앱으로 내 기기끼리만 이어야 해요. 지금 연결할까요?" (다른 기기가 있으면 연결을 권한다.)
- **아니오**면: "나중에 나루 왼쪽 위 컴퓨터 단추의 [컴퓨터 추가](브라우저에서는 설정 › 컴퓨터)에서 언제든 할 수 있어요. 나루에게 맡기거나 직접 하면 돼요"라고 하고 끝낸다.
- **예**면:
  1. Tailscale이 없으면 깐다: Windows `winget install --id Tailscale.Tailscale -e --accept-source-agreements --accept-package-agreements`, Mac `brew install --cask tailscale-app`(Homebrew가 없으면 Mac App Store의 Tailscale).
  2. 사용자에게 "Tailscale 앱을 열고 로그인해 주세요. 휴대폰과 다른 컴퓨터도 같은 계정으로 로그인해야 서로 보여요"라고 한다.
  3. 로그인되면 이 컴퓨터를 내 기기에 연다. 사용자에게 "나루 대화에서 '다른 기기에서 쓰게 열어 줘'라고 말해 주세요"라고 하거나(나루의 AI가 연결 도구로 연다), 화면을 좋아하면 "왼쪽 위 컴퓨터 단추 › [컴퓨터 추가] › 직접 하기(브라우저에서는 설정 › 컴퓨터)에서 [이 컴퓨터를 내 기기에 열기]를 눌러 주세요"라고 한다. 나루가 Tailscale 연결 · 설정 · 다시 켜기를 스스로 한다. 처음이면 Tailscale이 HTTPS 허용 페이지를 열 수 있다 → "허용을 눌러 주세요". 막히면 까닭이 한국어로 나온다(계정이 없으면 먼저 계정).
  4. 다 되면 화면에 이 컴퓨터의 주소가 나온다. 다른 기기에서는 Tailscale 로그인 뒤 그 주소를 연다.
  5. 다른 컴퓨터도 묶으려면: 그 컴퓨터에도 같은 한 줄로 나루를 설치하고(설치 끝에 같은 질문으로 열린다), 늘 켜 둘 컴퓨터(허브)의 나루에서 컴퓨터 단추 › [컴퓨터 추가]를 연다. **나루에게 맡기기**를 누르면 나루가 찾아서 추가하고, **직접 하기**면 [내 tailnet에서 나루 찾기] → [추가]. 추가하면 새로고침 없이 컴퓨터 단추와 프로젝트 목록에 바로 나온다(프로젝트를 고르지 않아도 된다).
- `tailscale serve`를 직접 돌리지 않는다(단추가 한다). 단추가 계속 실패할 때만 README "다른 기기에서 접속"의 손으로 하는 순서를 따른다. `tailscale funnel`은 어떤 경우에도 쓰지 않는다.

## 다음 (사용자가 원할 때)
- 데스크톱 앱, 선택 기능(음성 · Gemini · Kiro · 덱 · 우체통): README의 각 절. Stream Deck / Mirabox 덱은 사용자가 먼저 꺼내기 전에는 설치 끝에 굳이 묻지 않는다 — 덱이 있는 사용자는 나중에 **설정 › 컴퓨터 › 덱**이나 `"내 덱 세팅해 줘"` 한마디, 또는 `scripts/install-deck-mac.sh` · `scripts\install-deck-windows.ps1`로 언제든 연결할 수 있다.
- 업데이트: 나루 화면의 설정 › 업데이트, 또는 `node scripts/naru-update.mjs --ref origin/main --fetch`
- 끄기: Windows `scripts\naru-server-windows.ps1 uninstall`, Mac `scripts/naru-server-launchd.sh uninstall`
