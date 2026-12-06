# DeckBridge 고침 — 띠를 한 장으로, 키 10개 (M15, docs/specs/deck.md §12)

Mirabox N4 Pro의 띠는 펌웨어 창 넷(각 176×112)이라, DeckBridge 0.22.0 그대로는 Elgato가 그린 띠
조각 사이에 틈이 생긴다. 이 고침은 띠 전체 그림을 N4 Pro의 배경판(800×480)에 `BGPIC` 명령으로
통째로 써서 한 장처럼 보이게 한다. 켜려면 환경 변수 `DECKBRIDGE_STRIP_BG="x,y[,sel0]"`(예: `0,20,2`)를
둔다. 없으면 원래 DeckBridge와 같다.

- **바탕:** [lukasMega/DeckBridge](https://github.com/lukasMega/DeckBridge) `deckbridge-v0.22.0`
  (`bf322655884f4a9a811004be0758b22803a08ecc`), MIT — `LICENSE`는 원본 사본. 고친 곳에는
  "Modified for naru" 주석.
- **고친 것:** `naru-deckbridge.patch` (`ts/src/devices/ajazz/akp05-protocol.ts`에 `BGPIC`·`buildBgpic`,
  `akp05-driver.ts`의 `sendImage`가 띠 전체 그림이면 배경판으로 보냄, 끝 표시 `ULEND` 없음).
  명령 모양은 kriomant의 N4 Pro USB 캡처에서 찾았다. 배경판에 쓴 뒤에는 `STP`를 한 번 보낸다:
  없으면 키는 그대로 두고 띠만 바뀔 때 기기가 새 그림을 보이지 않는다.
- **절대 쓰지 않는 것:** 부팅 로고 명령(`setBackgroundImg`) — 기기 ROM에 쓴다.

## 만들기

```bash
git clone https://github.com/lukasMega/DeckBridge && cd DeckBridge
git checkout deckbridge-v0.22.0
git apply ../naru-deckbridge.patch          # 이 폴더의 패치
cd ts && npm ci && npm run build          # → ts/dist/bundle.js 외 워커 파일들
```

## Windows에서 돌리기

`C:\Users\alex\elgato\deckbridge-naru\`에 `dist\`(위 결과), `tjs.exe`(txiki.js slim-ffi Windows
`slim-v26.6.0-9`, 원래 DeckBridge가 쓰는 런타임), `run-naru.cmd`·`run-naru-hidden.vbs`(이 폴더 사본)를 둔다.
`run-naru.cmd`는 원래 DeckBridge를 끄고, 원래 설치의 네이티브 DLL로 고친 판을 `127.0.0.1`에만 연다.
**창 없이 띄운다:** `run-naru.cmd`를 그냥 실행하면 검은 명령 창 안에서 돌고, 그 창을 닫으면 DeckBridge도 꺼져 덱이 빈다(2026-11-15 실제로 겪음, 종료 코드 0xC000013A). `run-naru-hidden.vbs`(같은 폴더)로 띄운다. 재부팅하면 원래 DeckBridge(`start-deckbridge.vbs`, Run 키)가 다시 뜬다 — 고친 판을 계속 쓰려면
그 자리를 이 스크립트로 바꾼다(백신 차단 방지를 위해 사용자 화면에서 직접 설정).

## 포트와 자동 시작 (2026-11-15)

- **WebUI 포트 39861** (`--webui-port 39861`): 3000은 개발 서버가 흔히 쓰는 포트라 겹친다. naru 데스크톱 앱의 덱 연결(39860)
  옆이다. 데스크톱 앱은 39861을 먼저 찾고, 없으면 원래 DeckBridge의 3000을 쓴다.
- **로그인할 때 숨김으로:** Windows 작업 스케줄러 `naru-deckbridge`(로그인 30초 뒤, `wscript run-naru-hidden.vbs`).
  `run-naru.cmd`가 원래 DeckBridge(Run 키로 먼저 뜸)와 이미 돌던 고친 판을 멈추고 고친 판을 띄운다. DeckBridge를 바꾸면
  Elgato 앱이 함께 꺼질 수 있어, `.vbs`가 10초 뒤 Elgato가 없으면 `--runinbk`로 띄운다. Run 키는 건드리지 않는다.

## 키 10개 (2026-11-15) — Hellgato의 Elgato 시작 DLL과 함께

Elgato 앱은 "Stream Deck +"를 키 8개(4×2)로만 안다. 미라박스 오른쪽 열 두 키를 Elgato 키로 쓰려면 두 쪽을 함께 바꾼다.

- **Elgato 쪽 — `version.dll` + `HellgatoStartup.plan`** (restarea92/hellgato `4f63ca7`, MIT, `LICENSE-hellgato`):
  Elgato 폴더(`C:\Program Files\Elgato\StreamDeck`)에 두면 Elgato가 켜질 때 함께 실려, 메모리 안의 Plus 모델을 5×2(키 10개)로 넓힌다.
  디스크의 `StreamDeck.exe`는 바꾸지 않는다. 실행 파일 지문(7.6.0.23012 = `2963df27…`)과 고칠 곳이 모두 맞을 때만 바꾸고, 하나라도 다르면
  원래대로 둔다(키 8개). 저장소에는 넣지 않고 Windows에서 소스로 만든다:
  `host-integrations/streamdeck/windows`만 복사 → `py -3 -m venv venv` → `pip install pefile` →
  `python -B host-integrations\streamdeck\windows\native\startup\build.py --test`(VS Build Tools, 자체 시험 7개: 정상이면 키 10, 지문·코드·계획이 틀리면 키 8로 되돌림) →
  `hellgato_host.startup_plan.build_plan(StreamDeck.exe 바이트)`로 계획 파일. 되돌리기: 두 파일을 지우고 Elgato를 다시 켠다.
- **DeckBridge 쪽 — `DECKBRIDGE_TEN_KEYS=1`** (이 패치): Plus를 2×5, 키 10개로 알리고 오른쪽 열(그림 15/10, 입력 5/10)을 옆 키 대신 Elgato 키 4·9번으로.
  `run-naru.cmd`는 Elgato 폴더에 두 파일이 있을 때만 켠다(없으면 지금처럼 키 8 + 옆 키 둘).
- naru 플러그인: naru 화면 오른쪽 열에 `com.naru.deck.sidetop`(정할 것·끝남 / 누른 세션이면 덱에서 숨기기·열기), `com.naru.deck.sidebottom`(사용량 / 보관).

## 진동 끄기 (2026-11-15)

N4 Pro는 누를 때 진동한다. Mirabox 앱의 "진동 켜기"와 같은 펌웨어 설정 명령 `CRT QUCMD 1f 11 00 <11 켬|ff 끔> 00 11`
(mirajazz 0.16 `set_vibration`, opendeck-akp05가 USB로 확인)을 연결할 때마다 보낸다. `DECKBRIDGE_VIBRATION=off|on`,
`run-naru.cmd` 기본은 `off`. 다시 켜려면 그 줄을 `on`으로 바꾸고 DeckBridge를 다시 띄운다.

## 노브 불빛 끄기 (2026-11-15)

노브 넷 둘레의 LED. mirajazz의 `set_led_brightness`(`CRT LBLIG <0-100>`)와 `set_led_colors`(`CRT SETLB` + 노브마다 RGB, N4 Pro는 넷)를
연결할 때와 10초 연결 확인 때마다 보낸다(밝기 0 + 모두 검정). `DECKBRIDGE_KNOB_LEDS=off`, `run-naru.cmd` 기본 `off`.
