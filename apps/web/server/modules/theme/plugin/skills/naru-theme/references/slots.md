# Theme slots

What a theme pack (`theme.json`) holds and what you decide in it. Empty fields come from the `base` theme (`sumuk`, `warm` or `classic`). This is the whole list of slots.

## Colours — `seed` (you), everything else (server)

You give four colours and three choices; the server computes all 19 colour tokens for day and night, the colour steps behind every badge and status chip (7 families × 11 steps + white + river), the terminal colours and the window colour, and fixes contrast to WCAG AA.

| Field | What it is |
|---|---|
| `ground` | The page colour of the side shown first |
| `ink` | Text on that ground |
| `primary` | Main buttons and the selected thing |
| `accent` | One highlight colour (hover, running dot, river) |
| `first` | `light` or `dark` — which side opens first; the server makes both |
| `corners` | `square` · `soft` · `round` |
| `surface` | `paper` (opaque bars) · `glass` (blurred bars) |

- Colours are "#rrggbb"; the server converts.
- One accent reads better than three. Status colours keep their meaning (green done, amber warning, red error); the server keeps them recognisable.
- `overrides` (`{ light: {token: value}, dark: {…} }`) only when the user asks to change one specific colour; the server re-checks contrast.

## Scenes — `scenes` (pick from these only)

Layout variants that already exist in naru. A theme cannot make new layouts.

| Field | Values | `sumuk` (Ink wash, 수묵) / `warm` · `classic` |
|---|---|---|
| `firstScreen` | `landscape` (text left, picture lower right, verse) · `centered` (card in the middle) | landscape / centered |
| `wordmark` | `brush` (brush lettering + character) · `tile` (logo tile + text) | brush / tile |
| `flowMap` | `river` (river, boats, computer seals) · `list` | river / list |
| `tabs` | `stroke` (brush-stroke underline) · `pill` | stroke / pill |
| `providerLogo` | `mono` · `colour` | mono / colour |

Name only the scenes you change; the rest come from `base`. A photo-led theme usually wants `firstScreen: landscape`. With `centered`, `art.landscape` is not shown.

## Fonts — `fonts`

| Field | Use | Rule |
|---|---|---|
| `body` | All text | A body font only (left out = the base's, Pretendard). Long reading: keep it plain. |
| `heading` | Titles | A heading font. |
| `brush` | The "나루" (naru) wordmark, verses | A brush font. Chosun Gungseo (`gungseo`) is a subset (KS X 1001 Hangul + Latin): keep verses to common words. |

Free fonts (SIL OFL) naru downloads on the computer the first time a theme uses them; `theme_asset status` lists the ids with their roles. Pick by character, not habit:

| id | Name (Korean name) | Roles | Character |
|---|---|---|---|
| `pretendard` | Pretendard (프리텐다드) | body, heading | neutral modern sans (naru's own) |
| `gungseo` | Chosun Gungseo (조선궁서체) | heading, brush | formal palace brush (the Ink wash look's) |
| `nanum-gothic` | Nanum Gothic (나눔고딕) | body, heading | plain familiar sans |
| `ibm-plex-sans-kr` | IBM Plex Sans KR | body, heading | technical, engineered sans |
| `noto-sans-kr` | Noto Sans KR (본고딕) | body, heading | clean even sans, many weights |
| `gowun-dodum` | Gowun Dodum (고운돋움) | body, heading | soft rounded sans, gentle |
| `nanum-myeongjo` | Nanum Myeongjo (나눔명조) | body, heading, brush | classic book serif |
| `gowun-batang` | Gowun Batang (고운바탕) | body, heading, brush | warm literary serif |
| `hahmlet` | Hahmlet (함렛) | heading, brush | sharp contemporary serif, editorial |
| `song-myung` | Song Myung (송명) | heading, brush | old woodblock print serif |
| `do-hyeon` | Do Hyeon (도현) | heading | condensed bold sans, signage |
| `black-han-sans` | Black Han Sans (검은고딕) | heading | very heavy poster sans, loud |
| `jua` | Jua (주아) | heading, brush | round chunky, cute and friendly |
| `sunflower` | Sunflower (해바라기) | heading | light geometric sans, airy |
| `nanum-brush-script` | Nanum Brush Script (나눔손글씨 붓) | brush | quick ink brush hand |
| `nanum-pen-script` | Nanum Pen Script (나눔손글씨 펜) | brush | casual pen handwriting |
| `east-sea-dokdo` | East Sea Dokdo (동해 독도) | brush | rough marker, wild |
| `yeon-sung` | Yeon Sung (연성) | brush | neat calligraphic hand, calm |
| `gaegu` | Gaegu (개구) | brush | childlike crayon hand, playful |
| `dongle` | Dongle (동글) | brush | very round bubbly, toy-like |

## Pictures — `art`

| Field | Where | Size and composition |
|---|---|---|
| `landscape` | First screen, sign-in, first setup | `art/<name>.webp` or `.png`, ≤ 3 MB (aim ≤ 400 KB). About 16:9; mask ≥ 1024 wide, photo ≥ 1600 wide. Subject in the lower right third; upper-left two thirds empty (the heading and verse sit there). `anchor`: `bottom-right` (default) · `bottom` · `right` · `center` · `bottom-left` |
| `landscape.mode` | | `mask` = one-colour ink painted in the text colour along the bottom, full width (one file for day and night). The server refuses a mask that is not wide (under 1.3:1) or whose ink covers over 35 % — use `photo` for a full picture. · `photo` = full colour filling the screen, under a film of the ground colour the server measures per side so the text reaches 4.5:1 (on the left ~78 %, where text and verse sit). A dark photo in day mode (or a bright one at night) gets a thick film and looks washed out — say so, or keep that theme to the side the photo suits (`seed.first`). |
| `chat` | Behind the chat, blurred and faint (Settings › Theme › "Chat background" — 설정 › 테마 › "대화 화면 배경" — sets how faint; a theme with its own picture shows it very faintly until the user chooses) | `art/chat.webp`, any shape, ≤ 1920 on the long side; `{ "none": true }` = empty. Left out: the first-screen picture |
| `boat` | Beside the sign-in heading, before a running chat on the flow map, first page of the welcome tour | `art/<name>.png`, transparent silhouette painted in the text colour, ~27×31 px on screen |

## Character — `character`

naru's face; now a seonbi (선비, a Joseon scholar) in a gat on a ferry boat with a laptop, in ink. `file` (1024 square, transparent png); `small` for the 40×32 sidebar spot (the server will make it later; until then give one, or `file` is shown small). It appears beside the naru wordmark in the sidebar, on the logo tile (Settings › About, loading, sign-in), as the tab and home-screen icon, and by default as the app icon.

- `mode`: `mask` = one-colour ink repainted in the text colour (needs open line work, not a filled blob) · `colour` = shown as drawn.
- One figure, clear silhouette, recognisable at 32 px, the same figure everywhere.
- `poses` (optional): `waiting`, `working`, `done` — the same figure for loading, empty and finished scenes (images.md §4).

## Wording — `words.ko`, `words.en`

Only these keys. Fill both languages, each written natively, not translated (every other UI language shows `en`). Short, calm, in the theme's voice; a non-developer must still know what to do. A key you leave out shows the base look's words. Plain text only (no `<` `>`); the server refuses anything longer than the limit in brackets.

The limits count characters, and English runs long: count before you send. English verse lines are 16 characters at most — "Sun on the sill" (15) / "Paws keep time" (14), not "The sunlight warms the windowsill". `emptyDescription` in English fits 60: "Pick a job to continue, or start a new one on the left." (55). A line over its limit is left out and the base look's words show there.

| Field | Now, in the Ink wash look: the Korean words (English gloss) |
|---|---|
| `verses` | Up to 6 pairs of lines, each line ≤ 16 characters (~8 reads best): 흐르는 물은 / 앞을 다투지 않는다 (Flowing water / does not race ahead). Shown one per visit. On narrow windows the two lines are joined as the heading, so they must read as one sentence. |
| `emptyDescription` (60) | 이어 갈 일을 고르거나, 왼쪽에서 새 물길을 여세요. (Pick up what is under way, or open a new crossing from the left.) |
| `listLabel` (20) | 지금 강 위에 (On the river now) |
| `quiet` (60) | 강이 고요합니다. 왼쪽에서 프로젝트를 고르면 배가 뜹니다. (The river is quiet. Choose a project on the left to set out.) |
| `chatEmptyTitle` (30) | 이 물길에 무엇을 띄울까요 (What shall we set afloat?) |
| `flowOnRiver` (16), `flowJournal` (16), `flowQuiet` (12), `flowQuietCount` (24, must contain `{{count}}`) | 강 위에 · 나루 일지 · 잔잔 · 잔잔한 물 {{count}} (On the water · Ferry log · Calm · Calm water {{count}}) |

## Icon — `icon`

`mark`: `"character"` (default) · `"seal"` · `{ file }` (small made by the server). `tile`: `"background"`, `"primary"` (follow the concept slot when it changes) or a `"#hex"`. Shapes and sizes are naru's; see icons.md.

## Credits — `credits`

One entry per file: `source` (`user` · `found` · `generated`), `by`, `license`, `url`, `service`, `prompt`, `date`. `theme_asset` fills most of it; add the prompt you used.

## Board slots

| Slot — its 칸 ("slot") word in board messages | Options change | Thumbnail |
|---|---|---|
| concept — 컨셉 (colours, texture, scenes) | `seed`, `scenes`, `fonts` | strip of ground · primary · accent |
| landscape — 첫 화면 그림 (first-screen picture) | `art.landscape` (+ mode) | the first screen with it |
| chat — 대화 배경 (chat backdrop) | `art.chat` ("Same as first screen" · "Clear" — in Korean 첫 화면 그림 그대로 · 비우기 — + two new) | a chat, blurred and faint |
| character — 캐릭터 | `character` (the existing cards + 4, 8 from a photo's subject). Once the user has pinned one and asks: `character.poses` and `art.boat` (a small silhouette that suits the figure) are added to that option, not offered as separate cards | sidebar top, logo tile, 32 px, day and night |
| icon — 앱 아이콘 (app icon) | `icon.mark` (the existing cards + 5), second row `icon.tile` (3) | Dock and taskbar on light and dark desktops, 16 and 32 px |
| words — 말투 (voice and wording) | `words` | the first screen with the words |
