# 나루 (naru)

[English](README.md) · **한국어**

내 컴퓨터들(Mac · Windows · Linux)에서 도는 **Claude Code · OpenAI Codex · Gemini** 작업을 한 화면에서 보고 다루는 멀티 AI 워크스페이스입니다. 컴퓨터마다 naru 서버가 돌고, 브라우저나 데스크톱 앱으로 프로젝트 · 대화 · 터미널 · 파일을 다룹니다. 여러 대를 Tailscale로 묶으면 한 대(허브)에서 모든 컴퓨터의 작업을 함께 봅니다.

`apps/web`은 CloudCLI UI(https://github.com/siteboon/claudecodeui)를 고친 수정본입니다.

## 핵심 기능

- **멀티 AI 네이티브 런타임 통합:** Claude Code(Agent SDK), OpenAI Codex(`app-server`), Gemini(`agy acp`)를 한 화면에서 실행하며, 각 AI 자체 `/` 명령 · 승인 카드 · 선택지 질문 카드 · 실행 중 끼워 넣기를 공통 경험으로 제공합니다.
- **다중 계정 풀 · 자동 로테이션:** Claude·Gemini 여러 계정을 암호화된 로컬 금고에 보관하고, 5시간·주간 잔여량과 초기화 시각을 함께 보며 한도 도달 시 자동 전환 및 최단 초기화 시점 자동 재개를 지원합니다.
- **Tailscale 기반 멀티 컴퓨터 허브:** 포트 개방 없이 Mac · Windows · Linux 컴퓨터를 개인 tailnet으로 묶어 한 사이드바에서 다루고, **설정 › 업데이트**로 모든 컴퓨터와 데스크톱 앱을 함께 갱신합니다.
- **흐름 화면 · 바로 답하기:** 진행 중인 작업, 승인 대기, 방금 끝난 일을 한눈에 모아 보고 대화를 옮기지 않은 채 바로 답하거나 승인할 수 있으며, **어제 정리** 요약을 제공합니다.
- **Git 워크트리 대화 · 원본 합치기:** 모든 AI 공급자에서 격리된 워크트리로 병렬 작업을 시작하고, 끝난 가지를 화면에서 바로 원본 브랜치에 합칠 수 있습니다.
- **옆 화면(사이드 브라우저) · 요소 메모:** 대화 옆에 로컬 테스트 서버를 띄우고 화면 요소를 짚어 바로 AI에게 수정을 맡길 수 있습니다.
- **다른 대화로 일 맡기기 · 영구 예약:** 다른 대화에 쪽지를 남기거나 새 작업 대화를 띄우고, 서버 재시작 후에도 유지되는 예약·반복 실행을 걸 수 있습니다.
- **선택형 로컬 확장:** 영어·한국어 다국어, 커스텀 테마, 로컬 음성(받아쓰기/TTS), Mirabox / Stream Deck 플러그인(`apps/deck`), Cloudflare Workers 외부 우체통(`apps/post`)을 지원합니다.

## 폴더

| 폴더 | 내용 |
|---|---|
| `apps/web` | naru 서버(Express + WebSocket) · 화면(React + Vite) · 얇은 데스크톱 앱(`electron/naru`) |
| `apps/deck` | Mirabox / Stream Deck 덱 플러그인 (선택) |
| `apps/post` | 바깥 소식을 받아 두는 우체통 Cloudflare Worker (선택) |
| `scripts` | 서비스 등록 · 점검 · 백업 · 업데이트 · 음성 서버 |

## 설치: AI에게 한 줄

내 컴퓨터에서 명령을 실행할 수 있는 AI(Claude 데스크톱 앱의 Claude Code, 터미널의 Claude Code, Codex 등)에게 아래 한 줄을 그대로 보내면 됩니다.

> https://github.com/reahbi/naru-oss 를 내 홈 폴더의 naru 폴더에 받고, 그 안의 INSTALL.ko.md대로 이 컴퓨터에 나루를 설치해 줘.

AI가 필요한 프로그램(git · Node 22 · Claude Code)부터 나루 · 사이드 브라우저 · 데스크톱 앱 · (원하면) Aside까지 [INSTALL.ko.md](INSTALL.ko.md)를 보고 끝까지 설치합니다. 사람 손이 필요한 곳에서만 멈추고 무엇을 누르면 되는지 알려 줍니다.

| 사람 손이 필요한 곳 | 할 일 |
|---|---|
| Windows "이 앱이 디바이스를 변경하도록 허용하시겠어요?" | **예** |
| AI가 명령을 실행해도 되는지 물을 때 | 허용 |
| Claude Code 로그인 (나루가 쓰는 AI, 아직 로그인 전이면) | AI가 알려 주는 대로 브라우저에서 로그인 |
| 데스크톱 앱 설치 창, "Windows의 PC 보호" | **다음 → 설치**, 경고면 **추가 정보 → 실행** |
| Aside (선택) | 설치할지 답하고, 설치하면 Aside 앱에서 로그인 |
| 다른 기기 연결 (선택) | AI가 물으면 답하고, 연결하면 Tailscale 앱에서 로그인. 나중에는 왼쪽 위 컴퓨터 단추의 **[컴퓨터 추가]**에서 나루에게 맡기거나 직접 하면 됩니다 |

끝나면 나루 앱이 열리고 바로 **AI 연결 확인**과 짧은 둘러보기가 나옵니다. 기본은 아이디·비밀번호 없이 이 컴퓨터에서 바로 시작하며, 잠금이 필요할 때만 **설정 › 보안**에서 비밀번호를 켤 수 있습니다. 같은 한 줄을 다시 보내도 괜찮습니다. 이미 있는 것은 건너뜁니다.

> AI 없이: 나루를 받은 폴더에서 Windows `powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 -InstallMissing`, Mac `scripts/install-mac.sh --install-missing`. `-CheckOnly` / `--check-only`로 무엇이 있고 없는지 먼저 볼 수 있고, `-Language en|ko` / `--language en|ko`로 기본 언어를 정하거나 `-SkipAside` · `-SkipDesktop`(Mac `--skip-aside` · `--skip-desktop`)으로 Aside · 데스크톱 앱을 뺄 수 있습니다. Windows 말로 입력(받아쓰기)은 처음 열 때 선택 설치하며 미리 깔려면 `-WithVoice`를 붙입니다. 아래는 같은 일을 손으로 하는 순서입니다.

## 필요한 것

- **git**
- **Node 22** (`apps/web/.nvmrc`). 다른 버전에서는 테스트가 깨집니다.
- **로컬 AI CLI 중 하나 이상:** **Claude Code**(`claude`, `claude auth login`) · **OpenAI Codex**(`codex`) · **Gemini**(`agy`). 이 컴퓨터의 기존 로그인(또는 API 키)을 그대로 쓰며, 셋 다 없으면 `--install-missing`이 Claude Code를 설치합니다.
- (다른 기기에서 접속하려면) **Tailscale**
- Windows: 설치 중 네이티브 모듈을 빌드해야 하면 Python과 Visual Studio Build Tools가 필요할 수 있습니다.

## 손으로 설치 — 한 대

### 1. 받기

```bash
git clone https://github.com/reahbi/naru-oss.git ~/naru
cd ~/naru/apps/web
npm ci
npm run build:client
```

- **Mac:** `~/Documents`, `~/Desktop`, `~/Downloads` 아래에 두지 마세요. 서버가 macOS 개인정보 보호 창(파일 접근 허용)에 걸려 멈출 수 있습니다. 홈 바로 아래(`~/naru`)를 권합니다.
- **GitHub의 Download ZIP 대신 `git clone`으로 받으세요.** `git` 이력이 있어야 앱 안의 **설정 › 업데이트** 원클릭 업데이트가 동작합니다.
- `npm ci`는 `--ignore-scripts` 없이 돌려야 합니다(터미널 · DB용 네이티브 모듈).

### 2. 서버를 상주시키기

- **Mac**
  ```bash
  scripts/naru-server-launchd.sh print     # 쓸 node(22)와 claude 위치 확인
  scripts/naru-server-launchd.sh install   # 로그인할 때 켜지고, 꺼지면 다시 켬
  ```
- **Windows** (PowerShell)
  ```powershell
  powershell -ExecutionPolicy Bypass -File scripts\naru-server-windows.ps1 install
  ```
  작업 스케줄러에 `naru` 작업을 만듭니다(로그온 때 시작, 꺼지면 다시 켬).

설정 파일 `apps/web/.env`는 없어도 됩니다. 이 컴퓨터에서만 `127.0.0.1:3001`로 열립니다. 바꿀 것이 있으면 `apps/web/.env.example`을 복사해 고칩니다.

### 3. 처음 열기

이 컴퓨터의 브라우저에서 **http://localhost:3001** 을 엽니다. 기본은 아이디·비밀번호 없이 바로 열리며, **AI 연결 확인**과 선택적인 작업 기록 이름(git) 설정을 지나 짧은 둘러보기로 이어집니다. 공용 컴퓨터이거나 잠금이 필요하면 **설정 › 보안**에서 비밀번호 잠금(앱·창 새로 열 때 / 재부팅 후 첫 실행 / 자리 비울 때)을 켤 수 있습니다.

### 4. 점검

```bash
node scripts/naru-doctor.mjs
```

✗는 고쳐야 할 것, ⚠는 있으면 좋은 것(백업 · 잠자기 끄기 · Tailscale 등)입니다.

## 다른 기기에서 접속 (Tailscale, 선택)

**Tailscale 없이는 나루를 설치한 그 컴퓨터에서만 씁니다**(나루는 이 컴퓨터 안에서만 열립니다). 휴대폰이나 다른 컴퓨터에서 쓰거나 여러 대를 한 화면에서 보려면 Tailscale(내 기기끼리만 잇는 무료 앱)이 필요합니다. AI로 설치했다면 설치 끝에 AI가 연결할지 묻습니다.

**쉬운 길:** 나루 왼쪽 위 컴퓨터 단추의 **[컴퓨터 추가]**(브라우저에서는 **설정 › 컴퓨터**)를 엽니다. 어느 쪽이든 내 Tailscale 계정의 기기끼리만 이어지고, 인터넷에는 열리지 않으며 공유기 설정도 건드리지 않습니다.

| | 나루에게 맡기기 (추천) | 직접 하기 |
|---|---|---|
| 이런 분께 | 이 컴퓨터에 대화할 폴더가 하나라도 있음 | AI가 명령을 실행하는 게 싫거나, 맡기기가 막혔을 때 |
| 하는 일 | 새 대화에서 "다른 컴퓨터랑 연결해 줘" → 나루의 AI가 Tailscale 설치 · 이 컴퓨터 열기 · 다른 컴퓨터 찾기 · 추가 | ① [이 컴퓨터를 내 기기에 열기] ② 다른 컴퓨터에 설치(한 줄 복사) · 같은 계정 로그인 · 열기 ③ [내 tailnet에서 나루 찾기] → [추가] |
| 사람 몫 | Tailscale 로그인(모든 기기 같은 계정), 처음 한 번 HTTPS 허용 | 같음 + 단추 누르기 |

추가한 컴퓨터는 새로고침 없이 컴퓨터 단추와 프로젝트 목록에 바로 나옵니다(프로젝트를 고르지 않아도 됩니다). [이 컴퓨터를 내 기기에 열기]는 아래 1~2를 대신하고 스스로 다시 켜집니다(계정이 있고 funnel이 꺼져 있을 때만). 터미널로 직접 하려면:

1. **계정을 먼저 만든 뒤** 서버를 tailnet에만 엽니다. 계정이 없을 때 열면 다른 사람이 먼저 가입할 수 있습니다.
   - Mac: `scripts/serve-tailscale.sh` (계정 · 127.0.0.1 · funnel 꺼짐을 확인하고 엽니다)
   - Windows: `tailscale serve --bg 3001`
2. `apps/web/.env`에 두 줄을 넣고 서버를 다시 켭니다.
   ```
   NARU_TS_HOST=<이 컴퓨터>.<tailnet>.ts.net
   NARU_OWNER_LOGINS=<내 Tailscale 로그인, 예: me@example.com>
   ```
   두 번째 줄이 있으면 같은 tailnet의 내 기기에서 비밀번호 없이 들어옵니다(태그 없는 내 기기만).
3. 다른 기기에서 `https://<이 컴퓨터>.<tailnet>.ts.net` 을 엽니다.

**하지 말 것:** `HOST=0.0.0.0`, 공유기 포트 열기, `tailscale funnel`, `VITE_IS_PLATFORM`(로그인이 꺼집니다).

### 여러 대 묶기

컴퓨터마다 위 설치와 Tailscale 연결을 한 뒤, 허브로 쓸 컴퓨터(항상 켜 두는 Mac 권장)에서 다른 컴퓨터를 붙입니다. 화면에서는 컴퓨터 단추 › **[컴퓨터 추가] › 직접 하기**(또는 **설정 › 컴퓨터 › 컴퓨터 추가**)의 **[내 tailnet에서 나루 찾기]**로 찾은 컴퓨터마다 [추가]를 누릅니다. 터미널로는:

```bash
# 비밀번호는 표준 입력으로만 넘깁니다. 로그인 이름은 NARU_USER (또는 apps/web/.env의 NARU_USER)
printf '%s' "<비밀번호>" | NARU_USER=<계정> node scripts/naru-hub.mjs add <다른 컴퓨터>.<tailnet>.ts.net
```

붙인 컴퓨터는 상대 쪽 `.env`의 `NARU_OWNER_LOGINS`에 내 로그인이 있어야 합니다. 이후 허브의 **설정 › 업데이트**가 모든 컴퓨터를 같은 버전으로 올립니다.

## 데스크톱 앱 (선택)

```bash
cd apps/web
npm run desktop:naru:dist:mac    # 또는 desktop:naru:dist:win
```

`apps/web/release/naru-desktop/`에 설치 파일이 생깁니다. 서명하지 않은 빌드라 처음 열 때 운영체제 경고가 뜹니다. 이 앱은 각 컴퓨터의 naru 서버에 붙는 창일 뿐이고 서버를 대신하지 않습니다. 한 번 설치하면 나루 업데이트가 앱도 함께 새 버전으로 바꿉니다(열려 있었으면 다시 엽니다).

## 선택 기능

설정하지 않으면 모두 꺼진 채로 둡니다.

| 기능 | 필요한 것 | 켜는 법 |
|---|---|---|
| **말로 입력** (Windows, 받아쓰기) | 없음. 그래픽카드 없이 CPU로 돕니다(whisper.cpp, 약 600MB 받기). 짧은 말은 멈춘 뒤 3~4초, 30초 가까운 말은 11초쯤 | 나루를 처음 열 때 "말로 입력하기" 단계와 설정 › 음성에서 단추 하나로 설치합니다. 손으로: `install-windows.ps1 -WithVoice`, 또는 `scripts\naru-voice-windows.ps1 install`(`-Language en` 등, 기본 한국어). 답을 소리로 읽지는 않습니다 — 설정 › 음성에 그래픽카드 없이 쓸 수 있는 목소리 모델 안내 |
| **말로 입력** (Mac, 받아쓰기) | Apple Silicon Mac + Homebrew(Python 3.11이 없으면 같이 설치). Cohere Transcribe 2, 약 3.4GB | 처음 열 때 "말로 입력하기" 단계와 설정 › 음성에서 단추 하나로. 손으로: `scripts/naru-voice-launchd.sh install-dictation`(`.env`도 알아서 적음) |
| **음성** (말로 입력 · 듣기) | Apple Silicon Mac + Homebrew: `brew install whisper-cpp ffmpeg python@3.11`, whisper 모델 `~/models/whisper/ggml-large-v3-turbo.bin` | `scripts/naru-voice-launchd.sh install` (말소리 합성 Qwen3-TTS는 처음 켤 때 받습니다), 그다음 `.env`에 `VOICE_API_BASE_URL=http://127.0.0.1:3011/v1`. 기본 언어는 한국어 |
| **Gemini 대화** | Antigravity CLI `agy` 설치 · 로그인 (https://antigravity.google/download) | 화면의 공급자 목록에서 Gemini를 고릅니다 |
| **Kiro를 거친 Claude 모델** | Kiro 게이트웨이(예: [kiro-lb](https://github.com/minpeter/kiro-lb)) | `.env`에 `KIRO_CLAUDE_BASE_URL` · `KIRO_CLAUDE_AUTH_TOKEN`. Mac에서 상주시키기: `KIRO_LB_BUILD_DIR=<kiro-lb 폴더> scripts/kiro-lb-launchd.sh install` |
| **덱** (Mirabox · Stream Deck, 선택) | Mac 또는 Windows + Elgato Stream Deck 앱(Mirabox·Linux는 OpenDeck 별도 설치 지원). Mirabox N4 Pro 실기 검증, Stream Deck + · MK.2 · Mini · Neo · XL 실험 지원 | **설정 › 컴퓨터 › 덱**에서 플러그인을 설치하거나, 나루 대화에 `"내 덱 세팅해 줘"`라고 말하거나, `scripts/install-deck-mac.sh` · `scripts\install-deck-windows.ps1` 실행. 기존 프로필을 덮어쓰지 않고 빈 칸에 `naru` 키 하나만 올려 쓰며, 나루 테마를 바꾸면 덱에도 자동 반영됩니다 |
| **우체통** (사이트 · 앱의 후기 · 문의를 나루로) | Cloudflare 계정 | 아래 |

### 우체통 연결

```bash
cd apps/post && npm ci
npx wrangler login
npx wrangler d1 create naru-post            # 나온 database_id를 wrangler.jsonc에
npx wrangler d1 migrations apply naru-post --remote
npx wrangler secret put NARU_KEY            # 16자 이상 아무 긴 문자열
npx wrangler deploy                         # https://naru-post.<계정>.workers.dev
```

그다음 허브 naru에 주소와 키를 알려 줍니다(로그인 토큰은 `POST /api/auth/login`).

```bash
TOKEN=$(curl -s http://127.0.0.1:3001/api/auth/login -H 'content-type: application/json' \
  -d '{"username":"<계정>","password":"<비밀번호>"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
curl -s http://127.0.0.1:3001/api/mailbox/config -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"url":"https://naru-post.<계정>.workers.dev","naruKey":"<NARU_KEY>"}'
```

통로(어느 소식을 어느 프로젝트로)는 Claude에게 "통로 열어 줘"라고 하면 만듭니다.

## 데이터 · 업데이트 · 끄기

- 데이터: `~/.cloudcli`(계정 · 설정 DB `auth.db`, 첨부 파일), `~/.naru`(글꼴 · 테마). 대화 기록은 각 AI CLI의 로컬 기록(예: Claude Code `~/.claude/projects`)을 그대로 읽습니다.
- 백업: `node scripts/naru-backup.mjs install` (매일 DB와 대화 기록을 복사)
- 업데이트: 이 저장소에 새 버전이 올라오면 30분 안에 사이드바 아래에 **나루 업데이트**가 뜹니다. 누르거나 **설정 › 업데이트**(이 clone의 `origin/main`으로 앞으로 감기 → 패키지 · 화면 빌드 → 도는 대화가 끝나면 재시작 → 데스크톱 앱 교체), 또는 `node scripts/naru-update.mjs --ref origin/main --fetch`
- 끄기: Mac `scripts/naru-server-launchd.sh uninstall`, Windows `scripts\naru-server-windows.ps1 uninstall`

## 개발

```bash
cd apps/web
npm run test:client     # 화면 테스트 (vitest)
npm run test            # 서버 테스트 (node:test)
npm run dev             # 서버 + Vite 개발 서버
```

기여 규칙은 [AGENTS.md](AGENTS.md).

## 라이선스

[AGPL-3.0-or-later](LICENSE) 라이선스로 공개됩니다. `apps/web`은 [CloudCLI UI](https://github.com/siteboon/claudecodeui)(`80fbeac`)의 수정본이며, 원저작물의 §7 추가 조건과 `apps/web/NOTICE` 고지를 유지합니다. naru는 독립 프로젝트이며 Anthropic · OpenAI · Google · Siteboon AI B.V. / CloudCLI · Elgato / Corsair · Mirabox · Ulanzi와 공식 관계가 없습니다.
