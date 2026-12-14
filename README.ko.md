<div align="center">
  <img src="https://reahbi.github.io/naru-oss/logo-256.png" alt="나루 로고" width="76" />

  <h1>나루 (naru)</h1>

  <p><strong>내 컴퓨터들에서 도는 Claude Code · OpenAI Codex · Gemini를 한 화면에서 다루는 멀티 AI 워크스페이스</strong></p>

  <p>
    <a href="README.md">English</a> ·
    <a href="README.ko.md"><strong>한국어</strong></a> ·
    <a href="https://reahbi.github.io/naru-oss/">소개 페이지 &amp; 데모 영상</a> ·
    <a href="INSTALL.ko.md">설치 안내서</a>
  </p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-23201b?style=flat-square" alt="AGPL-3.0-or-later" /></a>
    <img src="https://img.shields.io/badge/Node.js-22-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22" />
    <img src="https://img.shields.io/badge/OS-macOS%20%7C%20Windows%20%7C%20Linux-555555?style=flat-square" alt="macOS Windows Linux" />
    <img src="https://img.shields.io/badge/AI-Claude%20%7C%20Codex%20%7C%20Gemini-c96442?style=flat-square" alt="Claude Codex Gemini" />
  </p>

  <br />

  <a href="https://reahbi.github.io/naru-oss/">
    <img src="assets/readme-workspace-ko.webp" alt="나루 데스크톱 작업 화면" width="92%" />
  </a>

  <p><sub>내 컴퓨터에서 직접 도는 로컬 우선 앱 · 포트 개방 없음 · <a href="https://github.com/siteboon/claudecodeui">CloudCLI UI</a> 수정본</sub></p>
</div>

---

## 왜 나루인가요?

AI 도구 하나하나는 강력하지만, **Claude · Codex · Gemini**를 번갈아 쓰고, 집 Mac과 사무실 Windows를 오가며 일하다 보면 창과 터미널이 금세 어지러워집니다.

**나루**는 내 컴퓨터들에 깔린 AI들을 **하나의 차분한 화면**으로 모아 줍니다. 각 컴퓨터에서 나루 서버가 조용히 돌고, 필요할 때 **Tailscale**로 내 기기끼리만 연결하면 어느 컴퓨터와 휴대폰에서든 모든 작업을 이어서 다룰 수 있습니다.

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🤖 세 AI를 한 화면에서</h3>
      <strong>Claude Code · OpenAI Codex · Gemini</strong>를 같은 인터페이스로 쓰고, 자체 <code>/</code> 명령·승인 카드·실행 중 끼워 넣기는 물론 <strong>모델 바꿔 이어서 하기</strong>로 맥락을 그대로 넘길 수 있습니다.
    </td>
    <td width="50%" valign="top">
      <h3>🌐 옆 화면 브라우저 &amp; 안드로이드 폰 화면</h3>
      대화 바로 옆에 로컬 웹 화면을 띄워 <strong>요소 메모 · DOM 가져오기 · 직접 그리기</strong>로 수정을 맡길 수 있습니다. <strong>폰 화면</strong> 탭에서는 실제 안드로이드 폰(USB·Wi-Fi)과 AVD 에뮬레이터를 바로 보고 조작합니다.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🌿 워크트리 · 하위 에이전트 · 잠깐 묻기</h3>
      Git 워크트리에서 충돌 없이 병렬 작업하고 화면에서 바로 합칩니다. 다른 AI에게 격리된 워크트리로 일을 맡기거나, 진행 중인 대화를 끊지 않고 <strong>잠깐 묻기</strong>(<code>/side</code>)로 가볍게 질문할 수 있습니다.
    </td>
    <td width="50%" valign="top">
      <h3>⏰ 스마트 일정 &amp; 흐름 화면</h3>
      <strong>흐름</strong> 화면에서 진행 중·승인 대기·완료된 일을 한눈에 보고 바로 답합니다. 요일 다중 선택·cron·워크트리 격리·매번 새 대화 자동 보관까지 지원하는 예약은 서버를 껐다 켜도 유지됩니다.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔄 다중 계정 풀 &amp; 자동 재개</h3>
      Claude·Gemini 여러 계정을 암호화된 로컬 금고에 보관하고 5시간·주간 잔여량과 초기화 시각을 함께 봅니다. 한도에 닿으면 자동 전환하고, 풀리는 시각에 스스로 이어서 실행합니다.
    </td>
    <td width="50%" valign="top">
      <h3>🎙️ 로컬 음성 · 창 캡처 · 테마 · 덱</h3>
      OS 맞춤 3종 음성 모델과 토큰 비용 없는 군말·오인식 교정, 어느 앱에서든 <code>⌥⇧V</code>(<code>Alt+Shift+V</code>) 즉시 창 캡처, 맞춤 테마, Mirabox · Stream Deck 연동을 지원합니다.
    </td>
  </tr>
</table>

---

## ⚡ 가장 쉬운 설치 (AI에게 한 줄)

컴퓨터에 **Claude Code**, **Codex**, 또는 **Gemini**가 있다면 아래 한 줄을 복사해 그대로 보내기만 하면 됩니다. AI가 [INSTALL.ko.md](INSTALL.ko.md)를 보고 처음부터 끝까지 대신 설치합니다.

```text
https://github.com/reahbi/naru-oss 를 내 홈 폴더의 naru 폴더에 받고, 그 안의 INSTALL.ko.md대로 이 컴퓨터에 나루를 설치해 줘.
```

> **설치 흐름은 딱 3단계입니다:**
> 1. AI가 필요한 프로그램(git · Node 22 · Claude Code)과 나루, 데스크톱 앱을 자동으로 준비합니다.
> 2. 사람 확인이 꼭 필요한 순간(AI 로그인, 설치 확인, 선택 사항)에만 잠깐 멈춰 안내합니다.
> 3. 끝나면 나루가 바로 **AI 연결 확인**으로 열립니다. **기본은 아이디·비밀번호 없이 바로 시작**하며, 잠금이 필요할 때만 **설정 › 보안**에서 비밀번호를 켤 수 있습니다.
>
> 같은 한 줄을 다시 보내도 괜찮습니다. 이미 설치된 항목은 알아서 건너뜁니다.

<details>
<summary><strong>AI 없이 명령 한 줄로 설치하기 (Mac · Windows)</strong></summary>

<br />

저장소를 받은 뒤 운영체제에 맞는 설치 스크립트를 실행합니다:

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
- `--check-only` / `-CheckOnly` — 설치 전 환경만 먼저 점검
- `--language ko|en` / `-Language ko|en` — 기본 표시 언어 지정
- `--skip-desktop` / `-SkipDesktop`, `--skip-aside` / `-SkipAside` — 데스크톱 앱이나 Aside 건너뛰기
- `-WithVoice` (Windows) — 말로 입력(받아쓰기)을 미리 함께 설치 (첫 실행 화면에서도 원클릭 설치 가능)

</details>

<details>
<summary><strong>손으로 차근차근 설치하기</strong></summary>

<br />

**1. 받기 및 빌드** (앱 안의 원클릭 업데이트를 쓰려면 ZIP 다운로드 대신 `git clone`을 사용하세요. Mac에서는 개인정보 팝업을 피하기 위해 `~/Documents`나 `~/Desktop`이 아닌 `~/naru`를 권장합니다.)

```bash
git clone https://github.com/reahbi/naru-oss.git ~/naru
cd ~/naru/apps/web
npm ci
npm run build:client
```

> 터미널·DB용 네이티브 모듈이 정상 빌드되도록 `npm ci`는 `--ignore-scripts` 없이 실행하세요.

**2. 백그라운드 서비스 등록**

- **Mac:**
  ```bash
  scripts/naru-server-launchd.sh print     # Node 22와 AI CLI 경로 확인
  scripts/naru-server-launchd.sh install   # 로그인 시 자동 시작, 종료 시 자동 재시작
  ```
- **Windows (PowerShell):**
  ```powershell
  powershell -ExecutionPolicy Bypass -File scripts\naru-server-windows.ps1 install
  ```

`.env` 파일이 없어도 바로 동작하며 `127.0.0.1:3001`에서만 열립니다. 옵션을 바꾸고 싶을 때만 `apps/web/.env.example`을 `apps/web/.env`로 복사해 수정하세요.

**3. 처음 열기 및 상태 점검**
- 브라우저에서 **http://localhost:3001** 을 엽니다.
- 설치 상태 점검:
  ```bash
  node scripts/naru-doctor.mjs
  ```

</details>

---

## 📸 미리보기

<table>
  <tr>
    <td width="50%" align="center">
      <img src="assets/readme-sideview-ko.webp" alt="옆 화면 브라우저, 폰 화면, 잠깐 묻기" width="100%" /><br />
      <strong>옆 화면 (브라우저 · 폰 화면) &amp; 잠깐 묻기</strong>
    </td>
    <td width="50%" align="center">
      <img src="assets/readme-voice-ko.webp" alt="음성 3종 모델 선택 및 군말·단어 교정" width="100%" /><br />
      <strong>음성 3종 모델 선택 &amp; 실시간 단어·군말 정리</strong>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="assets/readme-schedules-ko.webp" alt="다중 요일, 새 대화, 워크트리 격리 일정 생성" width="100%" /><br />
      <strong>스마트 일정: 다중 요일 · 새 대화 · 워크트리 격리</strong>
    </td>
    <td width="50%" align="center">
      <a href="https://reahbi.github.io/naru-oss/">
        <img src="https://reahbi.github.io/naru-oss/assets/videos/poster-tutorial.jpg" alt="나루 데모 영상 보기" width="100%" />
      </a><br />
      <strong><a href="https://reahbi.github.io/naru-oss/">🎬 짧은 데모 영상 &amp; 인터랙티브 소개 보기 →</a></strong>
    </td>
  </tr>
</table>

---

## 🖥️ 다른 컴퓨터·휴대폰에서도 쓰기 (Tailscale, 선택)

기본 상태에서 나루는 **설치한 컴퓨터 안에서만** 열립니다. 다른 컴퓨터나 휴대폰에서 안전하게 접속하려면 **Tailscale**(내 기기끼리만 잇는 무료 개인망)을 켤 수 있습니다.

나루 왼쪽 위 컴퓨터 단추의 **[컴퓨터 추가]**(브라우저에서는 **설정 › 컴퓨터**)를 여세요:

| | 나루에게 맡기기 (추천) | 직접 하기 |
|---|---|---|
| **추천 대상** | 일할 폴더가 하나 이상 추가되어 있을 때 | 단추를 직접 누르며 단계별로 진행하고 싶을 때 |
| **진행 방식** | 새 대화에 `"다른 컴퓨터랑 연결해 줘"`라고 말하면 Tailscale 설정 · 이 컴퓨터 열기 · 다른 컴퓨터 찾기·추가까지 안내 | ① 이 컴퓨터를 내 기기에 열기 ② 다른 컴퓨터에 나루 설치 &amp; 같은 Tailscale 계정 로그인 ③ 찾아서 추가 |
| **사람이 할 일** | Tailscale 로그인 &amp; 처음 한 번 HTTPS 허용 | 같음 + 단추 클릭 |

> **보안 원칙 — 절대 하지 마세요:** `HOST=0.0.0.0`, 공유기 포트포워딩, `tailscale funnel`, `VITE_IS_PLATFORM=true`(인증이 꺼집니다).

<details>
<summary><strong>터미널로 직접 Tailscale · 여러 대 허브 연결하기</strong></summary>

<br />

1. 먼저 **설정 › 보안**에서 비밀번호 잠금을 켭니다.
2. 개인 tailnet에만 서버를 엽니다:
   - **Mac:** `scripts/serve-tailscale.sh`
   - **Windows:** `tailscale serve --bg 3001`
3. `apps/web/.env`에 두 줄을 넣고 서버를 다시 켭니다:
   ```env
   NARU_TS_HOST=<이 컴퓨터>.<tailnet>.ts.net
   NARU_OWNER_LOGINS=<내 Tailscale 로그인 이메일>
   ```
4. 허브로 쓸 컴퓨터(항상 켜 두는 Mac 권장)의 **설정 › 컴퓨터 › 컴퓨터 추가**에서 찾거나 터미널로 붙입니다:
   ```bash
   printf '%s' "<비밀번호>" | NARU_USER=<계정> node scripts/naru-hub.mjs add <다른 컴퓨터>.<tailnet>.ts.net
   ```
   연결된 컴퓨터들은 허브의 **설정 › 업데이트**로 한꺼번에 최신 버전으로 올릴 수 있습니다.

</details>

---

## 📋 필요한 것

- **git** 및 **Node 22** (`apps/web/.nvmrc`)
- **로컬 AI CLI 중 하나 이상:** **Claude Code**(`claude`), **OpenAI Codex**(`codex`), **Gemini**(`agy`) — 기존 로그인(또는 API 키)을 그대로 쓰며, 셋 다 없으면 `--install-missing`이 Claude Code를 설치합니다
- **Tailscale** *(선택 — 여러 기기 연결 시에만 필요)*
- **Windows:** 네이티브 모듈 빌드가 필요하면 Python 및 Visual Studio Build Tools

---

## 🧩 선택 기능 (필요할 때만 켜서 쓰세요)

설정하기 전까지는 모두 꺼진 상태로 가볍게 유지됩니다.

<details>
<summary><strong>🎙️ 로컬 말로 입력(받아쓰기) &amp; 답 듣기</strong></summary>

<br />

- **Mac (Apple Silicon + Homebrew):** 첫 실행 화면과 **설정 › 음성**에서 단추 하나로 설치합니다(Cohere Transcribe 2 약 3.4GB / 경량 SenseVoice ONNX 약 253MB 선택 가능). 손으로 설치: `scripts/naru-voice-launchd.sh install-dictation` (답 듣기 TTS 포함은 `install`).
- **Windows (CPU 전용, GPU 불필요):** 첫 실행 화면과 **설정 › 음성**에서 원클릭 설치(`whisper.cpp`, 약 600MB). 손으로 설치: `scripts\naru-voice-windows.ps1 install`.

</details>

<details>
<summary><strong>💻 데스크톱 앱 (Mac · Windows)</strong></summary>

<br />

대화 옆 진짜 브라우저(메모 · 가져오기 · 그리기), `⌥Space`(`Alt+Space`) 빠른 입력, `⌥⇧V`(`Alt+Shift+V`) 창 캡처를 쓰려면 데스크톱 앱을 설치합니다.

```bash
cd apps/web
npm run desktop:naru:dist:mac    # 또는 desktop:naru:dist:win
```

`apps/web/release/naru-desktop/`에 설치 파일이 생성되며, 한 번 설치하면 이후 **설정 › 업데이트**가 앱까지 자동으로 함께 교체합니다.

</details>

<details>
<summary><strong>🎛️ 물리 덱 연동 (Mirabox · Stream Deck)</strong></summary>

<br />

Elgato Stream Deck 앱과 OpenDeck(Mirabox · Linux)을 지원합니다. Mirabox N4 Pro 실기 검증 완료, Stream Deck + · MK.2 · Mini · Neo · XL 레이아웃 실험 지원.

- **설정 › 컴퓨터 › 덱**에서 설치하거나, 나루 대화에 `"내 덱 세팅해 줘"`라고 말하거나, `scripts/install-deck-mac.sh` · `scripts\install-deck-windows.ps1`을 실행하세요.
- 기존 프로필을 덮어쓰지 않고 빈 칸에 `naru` 키 하나만 올려 쓰며, 나루 테마를 바꾸면 덱에도 자동 반영됩니다.

</details>

<details>
<summary><strong>📬 외부 우체통 &amp; 추가 AI 백엔드</strong></summary>

<br />

- **우체통 (`apps/post`):** 내 사이트·앱의 후기와 문의를 Cloudflare Worker + D1으로 받아 나루에서 바로 처리합니다(`cd apps/post && npm ci && npx wrangler deploy` 후 `POST /api/mailbox/config` 연결).
- **Gemini (`agy`):** Antigravity CLI 설치·로그인 후 공급자 목록에서 Gemini를 선택합니다.
- **Kiro를 거친 Claude 모델:** `apps/web/.env`에 `KIRO_CLAUDE_BASE_URL` · `KIRO_CLAUDE_AUTH_TOKEN`을 설정합니다.

</details>

---

## 🛠️ 폴더 구조 · 데이터 · 업데이트 · 개발

<details>
<summary><strong>폴더 구조, 데이터 위치, 백업, 업데이트 및 제거</strong></summary>

<br />

| 폴더 | 역할 |
|---|---|
| `apps/web` | naru 서버(Express + WebSocket) · 화면(React + Vite) · 얇은 데스크톱 앱(`electron/naru`) |
| `apps/deck` | Mirabox / Stream Deck 덱 플러그인 *(선택)* |
| `apps/post` | 외부 소식을 받아 두는 Cloudflare Worker 우체통 *(선택)* |
| `scripts` | 서비스 등록 · 상태 점검 · 백업 · 업데이트 · 로컬 음성 서버 |

- **데이터:** `~/.cloudcli`(설정 DB `auth.db`, 첨부 파일), `~/.naru`(글꼴 · 테마). 대화 기록은 각 AI CLI의 로컬 기록을 그대로 읽습니다.
- **자동 백업:** `node scripts/naru-backup.mjs install`
- **업데이트:** 사이드바의 **나루 업데이트** 또는 **설정 › 업데이트** 클릭, 또는 `node scripts/naru-update.mjs --ref origin/main --fetch`
- **서비스 제거:** Mac `scripts/naru-server-launchd.sh uninstall` · Windows `scripts\naru-server-windows.ps1 uninstall`

</details>

<details>
<summary><strong>로컬 개발 및 테스트</strong></summary>

<br />

```bash
cd apps/web
npm run dev             # Express 서버 + Vite 개발 서버
npm run test:client     # 화면 테스트 (vitest)
npm run test            # 서버 테스트 (node:test)
```

기여 규칙은 [AGENTS.md](AGENTS.md)를 참고하세요.

</details>

---

## 라이선스

[AGPL-3.0-or-later](LICENSE) 라이선스로 공개됩니다. `apps/web`은 [CloudCLI UI](https://github.com/siteboon/claudecodeui)(`80fbeac`)의 수정본이며, 원저작물의 §7 추가 조건과 [`apps/web/NOTICE`](apps/web/NOTICE) 고지([Orca](https://github.com/stablyai/orca) MIT 등 제3자 고지 포함)를 유지합니다.

naru는 독립 프로젝트이며 Anthropic · OpenAI · Google · Siteboon AI B.V. / CloudCLI · Elgato / Corsair · Mirabox · Ulanzi와 공식 관계가 없습니다.
