<div align="center">
  <img src="assets/logo-256.png" alt="나루 로고" width="76" />

  <h1>나루 (naru)</h1>

  <p><strong>내 컴퓨터들에서 도는 Claude Code · OpenAI Codex · Gemini · OpenCode를 한 화면에서 다루는 멀티 AI 워크스페이스</strong></p>

  <p>
    <a href="README.md">English</a> ·
    <a href="README.ko.md"><strong>한국어</strong></a> ·
    <a href="https://reahbi.github.io/naru-oss/">소개 페이지 &amp; 데모 영상</a> ·
    <a href="INSTALL.ko.md">설치 안내서</a>
  </p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-23201b?style=flat-square" alt="AGPL-3.0-or-later" /></a>
    <img src="https://img.shields.io/badge/Node.js-22-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22" />
    <img src="https://img.shields.io/badge/OS-macOS%20%7C%20Windows-555555?style=flat-square" alt="macOS Windows" />
    <img src="https://img.shields.io/badge/AI-Claude%20%7C%20Codex%20%7C%20Gemini%20%7C%20OpenCode-c96442?style=flat-square" alt="Claude Codex Gemini OpenCode" />
  </p>

  <br />

  <a href="https://reahbi.github.io/naru-oss/">
    <img src="assets/readme-workspace-ko.webp" alt="나루 데스크톱 작업 화면" width="92%" />
  </a>

  <p><sub>내 컴퓨터에서 직접 도는 로컬 우선 앱 · 같은 공유기의 다른 기기나 인터넷에 열리지 않음 · <a href="https://github.com/siteboon/claudecodeui">CloudCLI UI</a> 수정본</sub></p>
</div>

---

## 왜 나루인가요?

AI 코딩 도구 하나하나는 강력하지만, 여러 AI와 여러 계정을 번갈아 쓰고 집 Mac과 사무실 Windows를 오가며 일하다 보면 창과 터미널이 금세 어지러워집니다.

**나루**는 내 컴퓨터들에 깔린 AI CLI를 **하나의 차분한 화면**으로 모아 줍니다. 컴퓨터마다 나루 서버가 돌고, **Tailscale**로 내 기기끼리만 연결하면 늘 켜 둔 한 대(허브)를 통해 어느 컴퓨터에서든 모든 작업을 보고 이어 갈 수 있습니다.

나루가 다루는 AI CLI는 넷입니다: **Claude Code**, **OpenAI Codex**, **Gemini**(Antigravity CLI `agy`), **OpenCode**. Claude Code · Codex · Gemini는 아래 기능을 모두 씁니다. OpenCode는 자체 모델 · MCP 서버 · 스킬을 갖춘 대화 공급자로 돌지만, 나루 내장 도구 · 승인 카드 · 한도 뒤 자동 재개는 쓰지 못합니다.

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>여러 AI를 한 화면에서</h3>
      <strong>Claude Code · Codex · Gemini</strong>를 나란히 씁니다. 대화 기록이 한곳에 모이고, AI마다의 <code>/</code> 명령 · 승인 카드 · 실행 중 끼워 넣기를 쓰며, 하던 대화를 <strong>다른 AI에게 넘겨 이어 갈</strong> 수 있습니다.
    </td>
    <td width="50%" valign="top">
      <h3>옆 화면 브라우저와 안드로이드 폰 화면</h3>
      대화 바로 옆에 로컬 웹 화면을 띄웁니다. 데스크톱 앱에서는 요소에 <strong>메모</strong>를 남기고, 요소를 대화로 <strong>가져오고</strong>, 화면 위에 <strong>그릴</strong> 수 있습니다. <strong>폰 화면</strong> 탭에서는 안드로이드 폰(USB · Wi-Fi)이나 에뮬레이터를 보고 조작합니다.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>워크트리 · 하위 에이전트 · 잠깐 묻기</h3>
      Git 워크트리에서 대화를 시작하고 화면에서 바로 합칩니다. 다른 AI에게 따로 만든 워크트리에서 일을 맡기거나, 진행 중인 턴을 끊지 않고 <strong>잠깐 묻기</strong>(<code>/side</code>)로 질문할 수 있습니다.
    </td>
    <td width="50%" valign="top">
      <h3>예약과 흐름 화면</h3>
      <strong>흐름</strong> 화면에서 진행 중 · 승인 대기 · 끝난 턴을 한눈에 봅니다. 예약은 고른 요일이나 cron 식으로 되풀이하고, 워크트리에서 돌릴 수 있고, 매번 새 대화로 시작할 수 있으며, 서버를 껐다 켜도 유지됩니다.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>여러 계정과 자동 재개</h3>
      Claude · Gemini 계정을 여러 개 보관하고(디스크에 암호화해 두며 열쇠는 그 컴퓨터에만 있습니다), 5시간 · 주간 사용량과 초기화 시각을 함께 봅니다. 한도에 닿으면 계정을 바꾸고, 한도가 풀리면 이어서 실행합니다.
    </td>
    <td width="50%" valign="top">
      <h3>음성 · 창 캡처 · 테마</h3>
      내 컴퓨터에서 도는 음성 모델로 받아쓰고, 군말과 등록한 단어는 AI 호출 없이 정리합니다. <code>⌥⇧V</code>(<code>Alt+Shift+V</code>)로 앞에 있는 창을 첨부하고, 테마를 바꾸고, Stream Deck · Mirabox에서 대화 상태를 봅니다.
    </td>
  </tr>
</table>

---

## 가장 쉬운 설치: AI에게 한 줄

컴퓨터에 **Claude Code**, **Codex**, **Gemini** 중 하나가 있다면 아래 한 줄을 그대로 보내면 됩니다. AI가 [INSTALL.ko.md](INSTALL.ko.md)를 읽고 설치합니다. 하나도 없다면 아래 'AI 없이' 설치 스크립트로 나루를 깔고, 나루 첫 화면의 **[설치하기]** 단추로 AI를 넣으면 됩니다. AI 설치에는 명령을 칠 필요가 없습니다.

```text
https://github.com/reahbi/naru-oss/blob/main/INSTALL.ko.md 대로 이 컴퓨터에 나루를 설치해 줘.
```

> **그다음 일어나는 일:**
> 1. AI가 나루 출시판(미리 빌드해 Node까지 함께 든 것 — git · Node · 빌드 도구가 필요 없습니다)을 받아 백그라운드 서비스와 데스크톱 앱으로 설치합니다.
> 2. 사람의 클릭이나 로그인이 필요할 때만 멈춥니다(AI 로그인, 원하면 Tailscale).
> 3. 나루가 **AI 연결 확인** 화면으로 열립니다. 아직 없는 AI는 **[설치하기]**를 누르면 나루가 공식 설치 프로그램으로 깔고 로그인까지 이어서 합니다. 내 컴퓨터에서는 기본으로 아이디 · 비밀번호가 없고, 필요하면 **설정 › 보안**에서 비밀번호 잠금을 켤 수 있습니다.
> 4. 첫 준비가 끝나면 이 컴퓨터에 설치된 `naru` 폴더가 첫 프로젝트로 바로 열려, 코드를 살펴보거나 고치는 작업을 곧바로 시작할 수 있습니다.
>
> 그 뒤에는 **설정 › 업데이트**가 새 판을 통째로 갈아 끼우고, 새 판이 뜨지 않으면 저절로 이전 판으로 돌아옵니다.

<details>
<summary><strong>AI 없이: 설치 프로그램 (Mac · Windows · Linux)</strong></summary>

<br />

**macOS / Linux**
```bash
curl -fsSL -o "${TMPDIR:-/tmp}/naru-install.sh" https://github.com/reahbi/naru-oss/releases/latest/download/install.sh && bash "${TMPDIR:-/tmp}/naru-install.sh"
```

**Windows (PowerShell)**
```powershell
Invoke-WebRequest -UseBasicParsing -OutFile "$env:TEMP\naru-install.ps1" https://github.com/reahbi/naru-oss/releases/latest/download/install.ps1
powershell -ExecutionPolicy Bypass -File "$env:TEMP\naru-install.ps1"
```

약 450MB를 받아 서명된 출시 목록과 대조하고, 백그라운드 서비스를 등록하고, 데스크톱 앱을 깝니다. 데스크톱 앱은 코드 서명을 하지 않았습니다. 백신이 물으면 허용해 주세요.

</details>

<details>
<summary><strong>소스에서: 설치 스크립트 (개발자용)</strong></summary>

<br />

저장소를 받은 뒤 운영체제에 맞는 설치 스크립트를 실행합니다(git과 Node 22가 필요하고, 이 컴퓨터에서 빌드합니다):

**macOS**
```bash
git clone https://github.com/reahbi/naru-oss.git ~/naru
cd ~/naru
scripts/install-mac.sh --install-missing
```

**Windows (PowerShell)**
```powershell
git clone https://github.com/reahbi/naru-oss.git $HOME\naru
cd $HOME\naru
powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 -InstallMissing
```

자주 쓰는 옵션:
- `--check-only` / `-CheckOnly` — 설치된 것과 빠진 것만 알려 주고 아무것도 바꾸지 않음
- `--language ko|en` / `-Language ko|en` — 나루가 처음 뜨는 언어
- `--skip-desktop` / `-SkipDesktop`, `--skip-aside` / `-SkipAside` — 데스크톱 앱이나 Aside 단계 건너뛰기
- `-WithVoice` (Windows) — 받아쓰기를 지금 함께 설치(첫 실행 화면에서도 설치할 수 있습니다)

Aside는 AI가 내 로그인된 브라우저에서 웹 일을 하게 해 주는 별도의 브라우저 에이전트 앱입니다. 나루에 꼭 필요하지 않으며, 설치 스크립트는 Aside가 이미 깔려 있을 때만 연결합니다.

</details>

<details>
<summary><strong>손으로 차근차근 설치하기</strong></summary>

<br />

**1. 받기와 빌드.** **설정 › 업데이트**를 쓰려면 ZIP 다운로드 대신 `git clone`으로 받으세요. Mac에서는 `~/Documents` · `~/Desktop` · `~/Downloads` 아래가 아닌 `~/naru`에 두세요. 그 폴더들에서는 macOS 개인정보 보호 창 때문에 백그라운드 서버가 멈출 수 있습니다.

```bash
git clone https://github.com/reahbi/naru-oss.git ~/naru
cd ~/naru/apps/web
npm ci
npm run build:client
```

> `npm ci`는 `--ignore-scripts` 없이 실행하세요. 터미널 · SQLite 모듈은 네이티브 모듈이라 설치 단계가 필요합니다.

**2. 백그라운드 서비스 등록.** 서비스 스크립트는 저장소 맨 위 폴더에 있으니 먼저 그리로 돌아갑니다.

- **macOS:**
  ```bash
  cd ~/naru
  scripts/naru-server-launchd.sh print     # 어느 Node 22와 claude를 쓸지 보여 줌
  scripts/naru-server-launchd.sh install   # 로그인 때 시작, 꺼지면 다시 켬
  ```
- **Windows (PowerShell):**
  ```powershell
  cd $HOME\naru
  powershell -ExecutionPolicy Bypass -File scripts\naru-server-windows.ps1 install
  ```

`.env` 파일은 없어도 됩니다. 나루는 `127.0.0.1:3001`에서만 열립니다. 옵션을 바꾸고 싶을 때만 `apps/web/.env.example`을 `apps/web/.env`로 복사해 고치세요(예: `NARU_DEFAULT_LANGUAGE=ko`).

**3. 열기와 점검.**
- 브라우저에서 **http://localhost:3001** 을 엽니다.
- 저장소 맨 위 폴더에서 언제든 상태를 점검합니다:
  ```bash
  node scripts/naru-doctor.mjs
  ```

</details>

<details>
<summary><strong>Linux: 수동 설치, 실험적</strong></summary>

<br />

나루는 macOS와 Windows에서 개발하고 시험합니다. Linux(x64)에서는 출시판 설치 프로그램이 되고 `systemd --user`가 있으면 서비스로 등록하지만, 시험하는 대상은 아니고 데스크톱 앱 · 음성 설치 · 컴퓨터 화면 공유도 쓸 수 없습니다.

있는 것은 이렇습니다. 서버와 웹 화면은 일반 Node 프로그램이라 위의 수동 설치대로 빌드한 뒤 `apps/web`에서 `npm run server:dev`로 직접 띄울 수 있습니다(Mac 서비스가 돌리는 것과 같은 명령입니다). `naru`라는 이름의 systemd 유닛으로 돌리면(다른 이름이면 `NARU_SYSTEMD_UNIT`에 적습니다) **설정 › 업데이트**와 `scripts/naru-restart.mjs`가 `systemctl`로 다시 켭니다. `scripts/naru-doctor.mjs`는 열린 주소와 서비스를 macOS · Windows에서만 확인하므로 Linux에서는 그 두 줄이 실패로 나옵니다.

</details>

---

## 미리보기

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/readme-sideview-ko.webp" alt="옆 화면의 브라우저와 폰 화면 탭, 잠깐 묻기" width="100%" /><br />
      <strong>옆 화면(브라우저 · 폰 화면)과 잠깐 묻기</strong>
    </td>
    <td width="50%" align="center">
      <img src="assets/readme-voice-ko.webp" alt="음성 설정과 받아쓰기 정리" width="100%" /><br />
      <strong>음성 설정과 받아쓰기 정리</strong>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="assets/readme-schedules-ko.webp" alt="요일, 매번 새 대화, 워크트리를 고른 예약" width="100%" /><br />
      <strong>예약: 요일 · 매번 새 대화 · 워크트리</strong>
    </td>
    <td width="50%" align="center">
      <a href="https://reahbi.github.io/naru-oss/">
        <img src="https://reahbi.github.io/naru-oss/assets/videos/poster-tutorial.jpg" alt="나루 데모 영상 보기" width="100%" />
      </a><br />
      <strong><a href="https://reahbi.github.io/naru-oss/">짧은 데모 영상과 인터랙티브 소개 →</a></strong>
    </td>
  </tr>
</table>

---

## 다른 컴퓨터 · 휴대폰에서도 쓰기 (선택)

기본 상태에서 나루는 설치한 컴퓨터에서만 열립니다. (AI CLI 자체는 터미널에서 쓸 때처럼 각자의 서비스와 통신합니다.) 다른 기기에서도 쓰려면 **Tailscale**로 연결하세요. 내 기기끼리만 잇는 개인망이고, 개인 용도는 무료이며, 공유기 포트를 열 필요가 없습니다.

왼쪽 위 컴퓨터 단추의 **[컴퓨터 추가]**를 열거나 **설정 › 컴퓨터**로 가세요:

| | 나루에게 맡기기 (추천) | 직접 하기 |
|---|---|---|
| **이럴 때** | 프로젝트 폴더가 하나 이상 추가돼 있을 때 | 단추를 하나씩 누르며 진행하고 싶을 때 |
| **진행 방식** | 새 대화가 나루에게 `"다른 컴퓨터랑 연결해 줘"`를 보냅니다. 나루가 이 컴퓨터를 준비하고, Tailscale로 다른 기기의 나루를 찾아 추가합니다 | ① 이 컴퓨터를 내 기기에 열기 ② 다른 컴퓨터에 나루를 설치하고 같은 Tailscale 계정으로 로그인 ③ 찾아서 추가 |
| **사람이 할 일** | Tailscale 로그인과 처음 한 번 HTTPS 허용 | 같음 + 단추 누르기 |

휴대폰에서는 브라우저로 나루의 Tailscale 주소를 엽니다. 휴대폰 앱과 음성 비서는 이 저장소에 없습니다.

> **절대 하지 마세요:** `HOST=0.0.0.0`, 공유기 포트포워딩, `tailscale funnel`. 어느 것이든 셸 권한을 가진 서버를 내가 통제하지 못하는 네트워크에 내놓습니다.

<details>
<summary><strong>손으로: 터미널에서 Tailscale과 허브 연결하기</strong></summary>

<br />

1. **설정 › 보안**에서 비밀번호 잠금을 켭니다. 4번의 허브 명령이 그 비밀번호로 로그인합니다.
2. 나루를 내 tailnet에만 엽니다(저장소 맨 위 폴더에서 실행):
   - **Mac:** `scripts/serve-tailscale.sh`
   - **Windows:** `tailscale serve --bg 3001`
3. `apps/web/.env`에 두 줄을 넣고 나루를 다시 켭니다:
   ```env
   NARU_TS_HOST=<이 컴퓨터>.<tailnet>.ts.net
   NARU_OWNER_LOGINS=<내 Tailscale 로그인>
   ```
4. 허브의 **설정 › 컴퓨터**에서 다른 컴퓨터를 추가하거나, 저장소 맨 위 폴더에서:
   ```bash
   printf '%s' "<비밀번호>" | NARU_USER=<로그인 이름> node scripts/naru-hub.mjs add <다른 컴퓨터>.<tailnet>.ts.net
   ```
   `NARU_USER`는 나루 로그인 이름입니다. 비밀번호 없이 시작한 설치에서는 `local`입니다.
   연결한 뒤에는 허브의 **설정 › 업데이트**가 모든 컴퓨터와 데스크톱 앱을 함께 올립니다.

</details>

---

## 필요한 것

- **출시판 설치는 그 밖에 필요한 것이 없습니다**(Node를 함께 싣습니다). 소스에서 설치할 때: **git**과 **Node 22** (`apps/web/.nvmrc`)
- **로그인한 AI 하나 이상:** Claude Code(`claude`), OpenAI Codex(`codex`), Gemini(`agy`), OpenCode(`opencode`). 나루는 그 CLI에 이미 있는 로그인이나 API 키를 그대로 씁니다. Codex는 나루에 들어 있고, Claude Code · Gemini는 나루 첫 화면이나 **설정 › 모델·에이전트**의 [설치하기]로 깔 수 있습니다. 설치 스크립트는 이미 있는 Claude Code · `agy`를 최신으로 올립니다.
- **Tailscale** *(선택 — 다른 기기에서 나루를 쓸 때만)*
- **Windows만:** 네이티브 모듈을 빌드해야 할 때 Python과 Visual Studio Build Tools

---

## 선택 기능

모두 켜기 전까지는 꺼져 있습니다.

<details>
<summary><strong>로컬 받아쓰기와 답 듣기</strong></summary>

<br />

- **Mac (애플 칩, Homebrew):** 첫 실행 화면과 **설정 › 음성**에서 설치합니다. Cohere Transcribe 2를 설치합니다(모델 2.6GB, Python 패키지까지 약 3.4GB). 손으로: `scripts/naru-voice-launchd.sh install-dictation`, 받아쓰기에 Qwen3-TTS 답 듣기까지는 `install`.
- **Windows (CPU만, 그래픽 카드 불필요):** 첫 실행 화면과 **설정 › 음성**에서 설치합니다. `whisper.cpp`와 Whisper Large v3 Turbo 모델을 설치합니다(약 600MB). 손으로: `scripts\naru-voice-windows.ps1 install -Language ko`. 받아쓰기만 됩니다.
- **OpenAI 호환 음성 엔드포인트**라면 클라우드 것도 `apps/web/.env`의 `VOICE_API_BASE_URL`로 쓸 수 있습니다. 이때 말한 내용은 그 엔드포인트로 전송됩니다.

</details>

<details>
<summary><strong>데스크톱 앱 (Mac · Windows)</strong></summary>

<br />

데스크톱 앱에서는 진짜 옆 화면 브라우저(메모 · 가져오기 · 그리기), 어느 앱에서든 `Alt+Space`로 여는 **빠른 입력**, `Alt+Shift+V` 창 캡처를 씁니다. 설치 스크립트가 대신 빌드해 주며, 직접 빌드하려면:

```bash
cd apps/web
npm run desktop:naru:dist:mac    # 또는 desktop:naru:dist:win
```

결과물은 `apps/web/release/naru-desktop/`에 생깁니다. 코드 서명을 하지 않은 빌드라 Windows에서는 설치 파일을 실행할 때 "알 수 없는 게시자" 경고가 나옵니다. 한 번 설치한 뒤에는 **설정 › 업데이트**가 서버와 함께 앱도 올립니다.

</details>

<details>
<summary><strong>Stream Deck · Mirabox</strong></summary>

<br />

Elgato Stream Deck 앱(과 OpenDeck)용 플러그인이 대화 상태를 키에 올려 줍니다. Mirabox N4 Pro에서 시험했고, Stream Deck + · MK.2 · Mini · Neo · XL 레이아웃은 공개된 키 배열을 따라 만든 것으로 실제 기기에서는 아직 시험하지 않았습니다. 자세한 내용: [apps/deck/README.md](apps/deck/README.md).

- **설정 › 컴퓨터 › 덱**에서 설치하거나, 나루에게 `"내 덱 세팅해 줘"`라고 말하거나, `scripts/install-deck-mac.sh` · `scripts\install-deck-windows.ps1`을 실행하세요.
- 기존 프로필은 바뀌지 않습니다. 설치한 뒤 Stream Deck 앱을 다시 열고, 동작 목록의 **naru** 분류에서 이름이 **naru**인 동작을 빈 키 하나에 끌어다 놓으세요. 그 키를 누르면 나루 전용 키 배치가 열립니다.

</details>

<details>
<summary><strong>바깥 소식을 받는 우체통</strong></summary>

<br />

`apps/post`는 내 Cloudflare 계정에 올려 쓰는 작은 Cloudflare Worker(D1 데이터베이스 포함)입니다. 내 사이트와 앱이 후기 · 구매 · 문의를 여기에 보내면 나루가 1분마다 가져옵니다. 올리고 연결하는 방법: [apps/post/README.md](apps/post/README.md).

</details>

---

## 폴더 구조 · 데이터 · 업데이트

<details>
<summary><strong>폴더, 데이터 위치, 백업, 업데이트, 제거</strong></summary>

<br />

| 폴더 | 역할 |
|---|---|
| `apps/web` | 나루 서버(Express + WebSocket), 웹 화면(React + Vite), 데스크톱 앱(`electron/naru`). 구조 개요: [apps/web/docs/ARCHITECTURE.md](apps/web/docs/ARCHITECTURE.md) |
| `apps/deck` | Stream Deck / Mirabox 플러그인 *(선택)* |
| `apps/post` | Cloudflare Worker 우체통 *(선택)* |
| `scripts` | 설치, 서비스 등록, 상태 점검, 백업, 업데이트, 로컬 음성 서버 |

- **데이터:** `~/.cloudcli`(데이터베이스 `auth.db`, 올린 파일, 보관한 AI 계정)와 `~/.naru`(테마, 글꼴, 프로젝트 기억, 음성 설정). 대화는 복사해 두지 않고 각 AI CLI의 기록을 그대로 읽습니다. `~/.cloudcli`, `~/.claude-code-ui/plugins`, `CLOUDCLI_*` 환경 변수, macOS 서비스 이름 `com.claude.naru`는 원본 프로젝트에서 물려받은 이름이며, 이미 설치된 나루가 계속 돌도록 그대로 둡니다.
- **백업:** `node scripts/naru-backup.mjs install`이 데이터베이스를 매일 백업합니다.
- **업데이트:** 사이드바의 **naru 업데이트** 또는 **설정 › 업데이트**. 출시판 설치(`~/Library/Application Support/naru/app`, `%LOCALAPPDATA%\naru\app`, `~/.local/share/naru/app`)는 판마다 폴더를 따로 두고, 진행 중인 대화가 없을 때 바꾸고, 새 판이 안 뜨면 저절로 이전 판으로 돌아옵니다. 설정은 그 안의 `naru.env`에 있습니다. 이 저장소를 받은 설치는 다음 업데이트에서 출시판 설치로 옮겨 갑니다. 손으로, 소스 설치: `node scripts/naru-update.mjs --ref origin/main --fetch`.
- **서비스 제거:** Mac `scripts/naru-server-launchd.sh uninstall` · Windows `scripts\naru-server-windows.ps1 uninstall`

</details>

<details>
<summary><strong>개발과 테스트</strong></summary>

<br />

```bash
cd apps/web
npm run dev             # Express 서버 + Vite 개발 서버
npm run test:client     # 화면 테스트 (vitest)
npm run test            # 서버 테스트 (node:test)
```

빌드 · 테스트 · 변경 보내는 방법은 [CONTRIBUTING.md](CONTRIBUTING.md)(영문)를 보세요.

</details>

---

## 라이선스

[AGPL-3.0-or-later](LICENSE)로 공개합니다. `apps/web`은 [CloudCLI UI](https://github.com/siteboon/claudecodeui)(`80fbeac`)의 수정본이며, 원저작물의 §7 추가 조건과 [`apps/web/NOTICE`](apps/web/NOTICE)의 고지를 유지합니다. 나루가 싣거나 고쳐 쓴 제3자 저작물도 그 파일에 적혀 있습니다.

naru는 독립 프로젝트이며 Anthropic · OpenAI · Google · Siteboon AI B.V. / CloudCLI · Elgato / Corsair · Mirabox · Ulanzi와 관계가 없습니다.
