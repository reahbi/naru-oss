# 나루 설치 지침 (AI가 따라 하는 문서)

[English](INSTALL.md) · **한국어**

사용자가 "INSTALL.ko.md대로 설치해 줘"라고 하면 이 순서를 따른다. 보통 사용자는 README의 **한 줄**("https://github.com/reahbi/naru-oss/blob/main/INSTALL.ko.md 대로 이 컴퓨터에 나루를 설치해 줘")을 AI에게 보냈고, 이 문서를 읽는 AI(Claude Code, Codex 등)는 그 사용자의 컴퓨터에서 명령을 실행한다. 사용자는 개발자가 아니고 설치를 전부 맡겼다. 할 수 있는 것은 묻지 않고 끝까지 하고, 사람 손이 필요한 곳에서만 멈춰서 **무엇을 눌러야 하는지 한 문장으로** 말한다.

## 1. 나루 설치 (출시판 — 보통은 이것)
출시판은 미리 빌드해 둔 나루다. Node를 함께 싣고 와서 이 컴퓨터에 git · Node · npm이 필요 없고, 나중에 **설정 › 업데이트**가 새 판을 통째로 갈아 끼운다(새 판이 안 뜨면 저절로 이전 판으로 돌아온다).
- **Mac 또는 Linux:**
  ```bash
  curl -fsSL -o "${TMPDIR:-/tmp}/naru-install.sh" https://github.com/reahbi/naru-oss/releases/latest/download/install.sh && bash "${TMPDIR:-/tmp}/naru-install.sh"
  ```
- **Windows (PowerShell):**
  ```powershell
  Invoke-WebRequest -UseBasicParsing -OutFile "$env:TEMP\naru-install.ps1" https://github.com/reahbi/naru-oss/releases/latest/download/install.ps1
  powershell -ExecutionPolicy Bypass -File "$env:TEMP\naru-install.ps1"
  ```
- 나루(약 450MB)를 받아 서명된 출시 목록과 대조하고, 나루 서버를 백그라운드 서비스로 띄우고(로그인하면 켜지고 멈추면 다시 켜짐), 데스크톱 앱을 깔고, http://localhost:3001 로 연다. 이미 나루가 있는 컴퓨터에서 다시 돌리면 멈추고 그렇다고 말한다. 업데이트는 **설정 › 업데이트**로 한다.
- AI CLI가 하나도 없으면 그렇다고 말한다: Claude Code를 깔고(Windows `winget install --id Anthropic.ClaudeCode -e`, Mac `brew install --cask claude-code`, 또는 https://code.claude.com 의 설치 파일) 사용자에게 로그인해 달라고 한다.
- 서버가 안 뜨면 설치 폴더 옆의 `logs` 폴더를 읽는다(Mac `~/Library/Application Support/naru/app/logs`, Windows `%LOCALAPPDATA%\naru\app\logs`).
- 그다음은 아래 Windows · Mac 절의 마지막 단계인 **첫 실행**과 **다른 기기**로 이어 간다.

## 소스에서 설치 (사용자가 소스 빌드나 개발을 원할 때만)
아래 '다른 기기' 앞까지는 예전 방식이다. git으로 받아 이 컴퓨터에서 빌드한다. 공개 저장소에서 받은 설치는 출시판이 나온 뒤 다음 **설정 › 업데이트** 때 스스로 출시판 설치로 옮겨 간다.

### 0. 받기 (아직 안 받았으면)
- 받을 곳은 Mac `~/naru`, Windows `%USERPROFILE%\naru`. Mac에서 `~/Documents` · `~/Desktop` · `~/Downloads` 아래는 피한다(macOS 개인정보 보호 창 때문에 백그라운드 서버가 멈출 수 있다). 이미 그 폴더에 나루가 있으면 다시 받지 않고 `git pull --ff-only`만 한다.
- `git`이 없으면 먼저 깐다: Windows `winget install --id Git.Git -e --accept-source-agreements --accept-package-agreements`(설치 뒤 PATH를 다시 읽는다), Mac `xcode-select --install`(macOS 창이 뜬다 — 사용자에게 **설치**를 누르고 끝날 때까지 기다려 달라고 한다).
- `git clone https://github.com/reahbi/naru-oss.git <받을 곳>`. GitHub 로그인 창이 뜨면 사용자에게 로그인해 달라고 한다.
- 아래 명령은 모두 그 폴더 안에서 돌린다.

**나루는 이 컴퓨터의 AI CLI로 일한다: Claude Code, OpenAI Codex, Gemini(`agy`), OpenCode.** 설치 스크립트는 앞의 셋을 찾아, 깔려 있는 Claude Code · `agy`를 최신으로 올린다(실패해도 설치는 계속된다). 하나도 없어도 설치는 멈추지 않는다: 나루에는 Codex가 들어 있고, 나루의 첫 화면 **AI 연결 확인**에서 Claude Code · Gemini를 [설치하기] 단추 하나로 깔고 로그인까지 이어서 한다. '빠진 것 설치' 단계는 AI CLI가 하나도 없을 때 Claude Code를 미리 깐다. Claude Code가 깔려 있지만 로그인이 안 돼 있으면 사용자에게 새 터미널에서 `claude`를 실행해 브라우저로 로그인해 달라고 한다. 지금 이 문서를 읽는 AI가 그 컴퓨터에서 도는 Claude Code라면 이미 로그인된 것이다.

> 테마 그림: 테마 보드는 Antigravity(`agy`)가 설치 · 로그인돼 있으면 그것으로, 아니면 `gcloud` 로그인의 Google Vertex로 그림을 만든다. 둘 다 없으면 보드의 AI가 간단한 그림을 직접 그린다.

## 말하는 법
- 단계마다 무엇을 하는지 짧고 쉬운 한 문장으로 알린다("나루를 내려받아 준비하고 있어요, 몇 분 걸려요").
- **포트 번호, 폴더 경로, 명령 · 스크립트 · 작업 이름, 옵션 이름은 말하지 않는다.** "나루 서버", "설치 프로그램", "점검"처럼 말한다. 무언가 실패하면 오류 원문 대신 까닭과 다음 할 일을 쉬운 말로 알린다.
- 고를 것이 있으면 추천을 먼저 두고 한 번에 하나만 묻는다. 기본값으로 되는 것은 묻지 않는다.
- 나루가 열리면 연결된 AI를 확인하고 시작해 달라고 안내한다(기본은 아이디 · 비밀번호 없이 열린다. 비밀번호 잠금은 나중에 **설정 › 보안**에서 켤 수 있다). 처음 준비 단계가 끝나면 아래 "다른 기기 (Tailscale)"를 한 번 묻는다.

## 사용자만 할 수 있는 것 (대신 하지 않는다)
- Windows 관리자 승인 창("이 앱이 디바이스를 변경하도록 허용하시겠어요?")에서 **예** 누르기
- 브라우저 로그인: Claude Code, Codex, Gemini, GitHub, Tailscale
- (선택) 설정 › 보안에서 잠금 **비밀번호** 정하기. 비밀번호를 채팅으로 묻지 않고 대신 정하지도 않는다.
- 백신 프로그램 알림에서 허용하기

## 하지 않는 것
- 나루를 네트워크에 여는 것: `HOST=0.0.0.0`, 공유기 · 방화벽 포트 열기, `tailscale funnel`
- 내려받은 스크립트를 곧바로 실행하기(`irm … | iex`, `curl … | sh`). Windows 백신이 이 방식을 막고, 그 뒤 PowerShell까지 막기도 한다. 설치는 winget · Homebrew · 설치 파일로 한다.
- 시스템 전체 설정 바꾸기(실행 정책, 백신 끄기). 필요하면 그 명령 하나에만 `-ExecutionPolicy Bypass`를 붙인다.
- 비밀값(토큰, 비밀번호, `.env` 내용) 출력하기

## 소스에서 설치: Windows

Windows의 Claude Code는 명령을 Git Bash로 돌리기도 한다. 그래서 아래 명령은 경로를 `/`로 쓴다(PowerShell은 `/`와 `\`를 둘 다 받는다).

1. **확인**
   ```powershell
   powershell.exe -ExecutionPolicy Bypass -File scripts/install-windows.ps1 -CheckOnly
   ```
   git, Node 22, AI CLI, winget, Tailscale, Claude 로그인, 3001번 포트 사용 여부를 알려 준다.
2. **빠진 것 설치**
   ```powershell
   powershell.exe -ExecutionPolicy Bypass -File scripts/install-windows.ps1 -InstallMissing
   ```
   - git, Node 22, (AI CLI가 하나도 없을 때) Claude Code를 winget으로 넣고, 이미 있는 Claude Code · `agy`는 최신으로 올린 뒤 이어서 나루까지 설치한다. 관리자 승인 창이 뜨면 사용자에게 **예**를 눌러 달라고 한다.
   - **Node가 22가 아닌 버전으로 이미 깔려 있으면** 바꾸기 전에 사용자에게 묻는다(다른 프로그램이 쓸 수 있다). nvm-windows가 있으면 `nvm install 22` 다음 `nvm use 22`.
   - **winget이 없으면** 사용자에게 Microsoft Store에서 "앱 설치 관리자(App Installer)"를 설치해 달라고 하거나, 설치 파일을 하나씩 받게 한다(Git: git-scm.com, Node 22: nodejs.org의 v22 MSI, Claude Code: code.claude.com).
   - 방금 설치한 프로그램이 안 보이면 스크립트가 PATH를 스스로 다시 읽는다. 그래도 안 되면 새 PowerShell 창에서 다시 돌린다.
   - 사용자가 특정 언어를 원하면 `-Language ko`나 `-Language en`을 붙인다. 없으면 스크립트가 Windows 언어를 따른다.
3. **Claude 로그인:** 확인 결과가 `claude login: NO`이면 사용자에게 새 PowerShell 창에서 `claude`를 실행해 로그인해 달라고 한다. 지금 이 문서를 읽는 AI가 그 컴퓨터에서 도는 Claude Code라면 이미 로그인된 것이므로 NO는 무시해도 된다(SSH 같은 원격 창에서는 로그인 정보가 안 보여 NO로 나온다).
4. **설치** (빠진 것이 없을 때. `-InstallMissing`으로 이미 돌렸으면 건너뛴다)
   ```powershell
   powershell.exe -ExecutionPolicy Bypass -File scripts/install-windows.ps1
   ```
   `npm ci`(몇 분) → 화면 빌드 → 작업 스케줄러 작업 `naru`(로그온 때 시작, 멈추면 다시 켬) → `.env`에 언어와 `claude` 위치 기록 → **Aside**(아래) → **데스크톱 앱 설치 프로그램** → 점검 → 나루 열기.
   - **받아쓰기**는 스크립트가 깔지 않는다. 나루를 처음 열면 "말로 입력하기" 단계에서 사용자가 설치할 수 있다(Windows: whisper.cpp 약 600MB, 애플 칩 Mac: Cohere Transcribe 2 약 3.4GB). 건너뛰었으면 설정 › 음성에서 언제든 설치한다. Windows에서는 `-WithVoice`를 붙이면 지금 같이 깐다.
   - **Aside**(선택)는 AI가 사용자의 로그인된 브라우저에서 웹 일을 하게 해 주는 별도의 브라우저 에이전트 앱이다. 이미 깔려 있으면 스크립트가 연결하고, 없으면 내려받는 주소만 알려 주고 넘어가며, 이 때문에 브라우저 창을 띄우지 않는다. 설치할지 묻지 않는다. 사용자가 원할 때만: 사용자가 설치해 로그인한 뒤 `aside login`과 `aside skills install`을 실행한다. 나루는 Aside 없이도 내장 옆 화면 브라우저로 웹 일을 한다.
   - **데스크톱 앱:** 설치 프로그램이 뜨면 사용자에게 "다음, 그다음 설치를 눌러 주세요"라고 하고, Windows가 알 수 없는 게시자라고 경고하면 "추가 정보, 그다음 실행을 눌러 주세요"라고 한다(앱은 이 컴퓨터에서 빌드하며 코드 서명이 없다). 빌드가 실패해도 나루는 브라우저로 쓸 수 있다.
5. **처음 열기:** 나루 앱(또는 브라우저의 http://localhost:3001)이 아이디 · 비밀번호 없이 **AI 연결 확인** 화면으로 열린다. 다음 단계인 작업 기록 이름(git)은 건너뛰어도 된다고 알려 준다. 이어서 짧은 둘러보기가 나오고, 설치된 `naru` 폴더가 첫 프로젝트로 바로 열린다. 비밀번호 잠금은 나중에 **설정 › 보안**에서 켤 수 있다.
6. **끝 확인:** `node scripts/naru-doctor.mjs` — `✗`가 없으면 끝이다. `⚠`는 있으면 좋은 것(백업, 잠자기 끄기, Tailscale)이다.

### Windows에서 자주 막히는 곳
| 증상 | 할 일 |
|---|---|
| `npm ci`가 `node-gyp` · MSBuild · Visual Studio 오류로 실패 | 네이티브 모듈의 미리 빌드본을 받지 못한 것이다. `winget install --id Microsoft.VisualStudio.2022.BuildTools -e --override "--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"`, Python을 요구하면 `winget install --id Python.Python.3.12 -e`, 그다음 설치를 다시 돌린다 |
| `winget`이 없음 | 사용자에게 Microsoft Store에서 "앱 설치 관리자(App Installer)"를 설치해 달라고 하거나, 설치 파일을 받게 한다(Git: git-scm.com, Node 22 MSI: nodejs.org, Claude Code: code.claude.com) |
| 스크립트가 막힘(실행 정책) | 명령에 `-ExecutionPolicy Bypass`가 붙어 있는지 확인한다. 시스템 정책은 바꾸지 않는다 |
| 백신이 `node` · PowerShell · 작업 스케줄러 작업을 막음 | 사용자에게 백신 알림에서 허용하고 나루 폴더를 예외에 넣어 달라고 한다 |
| 3001번 포트를 다른 프로그램이 씀 | 어떤 프로그램인지 알려 주고 끌지 묻는다 |
| 서버가 안 뜸 | `%LOCALAPPDATA%\naru\logs\server.log`의 마지막 줄들을 읽는다 |
| 화면은 뜨는데 Claude가 답하지 않음 | `apps\web\.env`의 `CLAUDE_CLI_PATH`가 실제 `claude.exe`인지, `claude auth status`가 로그인 상태인지 확인한다 |

## 소스에서 설치: Mac

1. **확인:** `scripts/install-mac.sh --check-only`
2. 저장소가 `~/Documents` · `~/Desktop` · `~/Downloads` 아래에 있으면 macOS 개인정보 보호 창 때문에 서버가 멈출 수 있다. 사용자에게 묻고 `~/naru`로 옮긴다.
3. **빠진 것 설치:** `scripts/install-mac.sh --install-missing` (Node 22는 Homebrew로, AI CLI가 하나도 없으면 Claude Code는 공식 설치 프로그램으로 넣고 이어서 나루를 설치한다. Claude Code 설치에는 Homebrew도 비밀번호도 필요 없다). Node 22가 없는데 Homebrew도 없으면 사용자에게 https://brew.sh 의 설치 명령을 터미널에 **직접** 붙여 넣어 달라고 한다(관리자 비밀번호를 묻는다). git이 없으면 `xcode-select --install`. 사용자가 특정 언어를 원하면 `--language ko`나 `--language en`을 붙인다. 없으면 스크립트가 macOS 언어를 따른다.
4. **설치** (빠진 것이 없을 때): `scripts/install-mac.sh` → LaunchAgent `com.claude.naru`(로그인 때 시작, 멈추면 다시 켬) → Aside(Windows와 같음) → 데스크톱 앱을 `~/Applications`에 → 나루 열기. 이미 설치된 데스크톱 앱은 바꾸지 않는다.
5. 처음 열기와 끝 확인은 Windows와 같다.
6. 서버가 안 뜨면 `~/Library/Logs/naru/err.log`를 읽는다. 떠 있다가 응답이 멈추면 숨은 권한 창이 기다리는 것이다. 사용자에게 **시스템 설정 › 개인정보 보호 및 보안**을 확인해 달라고 한다.

## 다른 기기 (Tailscale) — 끝에 한 번 묻는다
처음 준비 단계가 끝나면 이렇게 묻는다: "지금 나루는 이 컴퓨터에서만 쓸 수 있어요. 휴대폰이나 다른 컴퓨터에서도 쓰려면 Tailscale이라는 무료 앱으로 내 기기끼리 이어야 해요. 지금 연결할까요?" (다른 기기가 있으면 연결을 권한다.)
- **아니오**면: 왼쪽 위 컴퓨터 단추의 **[컴퓨터 추가]**(또는 **설정 › 컴퓨터**)에서 언제든 할 수 있고, 나루에게 맡기거나 직접 하면 된다고 알려 주고 끝낸다.
- **예**면:
  1. Tailscale이 없으면 깐다: Windows `winget install --id Tailscale.Tailscale -e --accept-source-agreements --accept-package-agreements`, Mac `brew install --cask tailscale-app`(Homebrew가 없으면 Mac App Store의 Tailscale).
  2. 사용자에게 Tailscale 앱을 열고 로그인해 달라고 한다. 휴대폰과 다른 컴퓨터도 모두 같은 계정으로 로그인해야 한다.
  3. 로그인되면 이 컴퓨터를 내 기기에 연다. 사용자에게 나루 대화에서 "다른 기기에서 쓰게 열어 줘"라고 말해 달라고 하거나(나루의 AI가 연결 도구로 연다), 단추를 좋아하면 컴퓨터 단추 › **[컴퓨터 추가]** › **직접 하기**(또는 **설정 › 컴퓨터**)에서 **[이 컴퓨터를 내 기기에 열기]**를 눌러 달라고 한다. 나루가 Tailscale 연결과 설정 기록, 다시 켜기를 스스로 한다. 처음이면 Tailscale이 HTTPS 허용을 묻는 페이지를 열 수 있다 — 허용해 달라고 한다. 무언가 막으면 나루가 까닭을 사용자의 언어로 알려 준다.
  4. 다 되면 화면에 이 컴퓨터의 주소가 나온다. 다른 기기는 Tailscale에 로그인한 뒤 그 주소를 연다.
  5. 다른 컴퓨터도 묶으려면: 그 컴퓨터에 같은 한 줄로 나루를 설치하고(끝에 같은 질문이 나온다), 늘 켜 둘 컴퓨터(허브)에서 컴퓨터 단추 › **[컴퓨터 추가]**를 연다. **나루에게 맡기기**는 나루가 찾아서 추가하고, **직접 하기**는 **[내 tailnet에서 나루 찾기]** 다음 **[추가]**를 누른다. 추가하면 컴퓨터 단추와 프로젝트 목록에 바로 나온다.
  6. 화면 공유(선택, 컴퓨터마다 한 번): 다른 기기에서 컴퓨터의 **화면 전체**를 열려면, 처음 실행 화면의 "화면 공유" 단계나 **설정 › 컴퓨터 › 컴퓨터 화면 공유**에서 그 컴퓨터의 **[켜기]**를 누른다. 나루에는 작은 화면 공유 프로그램(TailRemote)이 들어 있어, 진짜인지 확인한 뒤 설치한다 — 손으로 내려받거나 설치하지 않는다. Mac에서는 **[권한 창 열기]**가 그 Mac에 여는 설정 화면에서 사람이 스위치 두 개를 켜야 하고, Windows에서는 사람이 권한 창의 **[예]**를 눌러야 한다. 그 뒤에는 나루 위쪽의 **[원격]** 단추가 그 컴퓨터의 화면을 연다. 같은 Tailscale의 기기는 비밀번호 없이 그 화면을 열 수 있으니, 남이 보면 안 되는 화면의 컴퓨터에서는 켜지 않는다. 한 번만 말하고, 사용자가 관심 없으면 넘어간다.
- `tailscale serve`를 직접 돌리지 않는다. 단추가 한다. 단추가 계속 실패할 때만 README의 "손으로: 터미널에서 Tailscale과 허브 연결하기"를 따른다. `tailscale funnel`은 어떤 경우에도 쓰지 않는다.

## 나중에 (사용자가 원할 때)
- 데스크톱 앱과 선택 기능(음성, 덱, 우체통): README의 각 절을 본다. Stream Deck이나 Mirabox는 사용자가 먼저 꺼내기 전에는 설치 중에 묻지 않는다. 덱이 있는 사용자는 **설정 › 컴퓨터 › 덱**, 나루에게 `"내 덱 세팅해 줘"`라고 말하기, 또는 `scripts/install-deck-mac.sh` · `scripts/install-deck-windows.ps1`로 언제든 연결할 수 있다.
- 업데이트: 나루의 **설정 › 업데이트**(또는 사이드바의 **naru 업데이트**). 출시판 설치는 새 판을 받아 두고, 진행 중인 대화가 끝나면 바꾸고, 새 판이 안 뜨면 저절로 이전 판으로 돌아온다. 손으로는 설치 안의 Node로 `node scripts/naru-release.mjs update`(소스 설치는 `node scripts/naru-update.mjs --ref origin/main --fetch` — 나루가 켜져 있으면 `--now`를 붙이지 않는 한 재시작하지 않는다).
- 서비스 끄기: Windows `scripts\naru-server-windows.ps1 uninstall`, Mac `scripts/naru-server-launchd.sh uninstall`
