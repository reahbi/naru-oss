---
name: naru-theme
description: Change how naru looks — colours, fonts, the first-screen picture, the character, wording and the app icon — from a photo, a mood in words, or both, on the theme board. Use when the user opens the theme board (만들기 시작 / 고치기), or says things like "이 느낌으로 바꿔 줘", "테마 바꿔 줘", "아이콘 바꿔 줘", "색 바꾸고 싶어", "수묵 말고 다른 거", "change the theme". Not for changing naru's layout, menus or features.
---

# 테마 만들기 (naru theme)

The user is usually not a developer. They choose by looking at the theme board; you do the rest. Never ask about colour codes, file formats, pixels or CSS.

You decide **what**: the colours in a few seeds, names, wording, which pictures to use or request. naru's server does **how**: it computes every colour and checks contrast, crops, removes backgrounds, makes small and icon versions, and checks each option. Never do picture or colour work yourself with a shell, scripts or file edits — only through the theme tools.

**You are the art director, not the painter.** You read the photo and the words, decide which pictures to make and write their prompts; the pixels come from the picture service naru's server calls (`theme_asset status` names it — Antigravity or Google Vertex), whichever AI you are. When there is none, you draw SVG yourself (`draw`) and treat the photo (`from_photo` with `treat`). Be generous: the user picks from many beautiful, clearly different options, and tokens spent on more options are well spent.

Tools (naru MCP, only in the board's own chat): `theme_board_read`, `theme_board_add`, `theme_board_pick`, `theme_draft`, `theme_asset`, `theme_apply`, `theme_undo`, `theme_list`. An ordinary chat has only `theme_board_open`.

Option values for `theme_board_add` (the server refuses anything else and says why):
- concept: `{ base: "sumuk"|"warm"|"classic", seed: { ground, ink, primary, accent, first: "light"|"dark", corners: "square"|"soft"|"round", surface: "paper"|"glass" }, scenes: { …only the scenes you change }, fonts?: { heading?, brush?, body? } }` — font ids from `references/slots.md` §Fonts
- landscape: `{ kind: "asset", assetId }` (a `landscape-photo` or `landscape-mask` asset) · `{ kind: "base" }` (naru's landscape in the new colours) · `{ kind: "none" }`
- chat (대화 배경, laid blurred and faint behind the chat): `{ kind: "asset", assetId }` (a `chat-photo` asset; a `landscape-photo` works too) · `{ kind: "landscape" }` (the first-screen picture) · `{ kind: "none" }` (empty)
- character: `{ kind: "asset", assetId, mode: "colour"|"mask", boatAssetId? }` · `{ kind: "current" }`
- icon: `{ mark: "character", tile: "background"|"primary"|"#hex" }` · `{ mark: "asset", assetId, tile }` (a `mark` or `character` asset) · `{ mark: "current" }`
- words: `{ kind: "own", words: { ko: {…}, en: {…} } }` (keys in `slots.md` §Wording) · `{ kind: "current" }`

`theme_asset` makes every picture: `status` · `generate` (English `prompt`, `as`, `aspect`, `reference: "photo"` = redraw the board photo, or an asset id to keep a figure; `sheet: true` = four figures in one call — Vertex only, see status) · `draw` (your own `svg`, when there is no picture service) · `from_photo` (the board photo, `as`, `anchor` = which part to keep when cutting to 16:9, `treat` = duotone | poster | paper | ink | soft) · `from_file` · `find` (English `query`) → `from_found` · `seal` (`text`: one letter). `as` is what it is for: `landscape-photo`, `landscape-mask`, `chat-photo`, `character`, `boat`, `mark`.
**`add: { slot, name, line, select, tile }` on every picture call:** the server puts each finished picture on the board by itself as an option of that slot. A `generate` with `add` answers at once (`queued`) and is made in the background — the board fills one picture at a time while the user watches; never add it again yourself and never wait for it. Without `add` you get the asset id, checks and a preview back.
References in this folder, read before the step that needs them: `references/slots.md` (what each slot holds), `references/images.md` (photos, finding, generation prompts), `references/icons.md` (icon marks).

## 1. Start from the board, not from memory

1. `theme_board_read`: the draft, the inputs (photo and/or concept words; the photo comes back as a picture), pinned slots and board notes. The server has already filled a first version from the photo's colours — build on it. If you are in an ordinary chat (no board yet): `theme_board_open` with the user's photo and words, tell them the board is open with the link, and stop — the board's own chat continues from there.
2. From the inputs, note for yourself: 5–7 colours and which is the ground, day or night first, texture (paper, glass, …), line (brush, thin, bold, round), mood words, one main subject that could become a picture or an icon.
   - Take the colours from the subject's real materials, light and place (a temple's dancheong and old timber, a cat's fur and nose, wet asphalt under shop lights), not from what such themes usually look like. Models drift to a cream or beige ground with rust or terracotta, or a dark slate ground with purple neon; use those only when the user asks for them or the photo really is that.
   - Choose fonts the same way, by the subject's character (`references/slots.md` §Fonts): a round friendly sans for something cute, a sharp or heavy face for something bold, a brush or pen hand for something handmade. Don't give every creative theme a serif heading.
   - Photo only: write the concept you read as one plain line in the user's language with `theme_draft`, so the user can correct it.
   - Words only: there is no "올린 사진" option for the first-screen picture.
3. **Read the photo and predict what the user wants from it** (the "올린 사진" card is only the photo cut to 16:9 — never the whole answer):

   | The photo shows | Make from it (`reference: "photo"`) |
   |---|---|
   | a place, a landscape, a room | two first-screen redraws in two different styles from the theme (e.g. watercolour, cel animation, woodblock, ink wash), one redraw recomposed so the scene sits lower right with a calm upper left, and the chat backdrop |
   | an animal, a pet, an object | that subject as the character in four styles or poses, its face as an icon mark, and one first-screen scene with it in it |
   | the user, when they say it is them | the character drawn from them; otherwise nothing of the person |
   | another person, a logo, someone's artwork | colours and mood only — no redraw |

   Style words the user gave win ("애니메이션풍", "수채화로"); without them, predict two or three styles from the photo's mood. `theme_board_read` says whether the user allows sending the photo to the picture service (the switch beside the photo); when it is off, use only its colours and mood, and `from_photo` with `treat`. Never ask about it in the chat.

## 2. Fill the slots

- Plan everything first, then send it **in one go** (one message of tool calls): `theme_draft` with the name (`name_ko` short and plain, `name_en` a few English words — the pack id comes from it), the concept options, the wording options, and **every picture call of the first fill, each with `add`**. Colours and words are on the board at once; pictures arrive one by one by themselves.
- **How many new options (first fill):**

  | Slot | New options |
  |---|---|
  | 컨셉 (colours) | 4 — four different colour families, not one palette four times: close to the input, another temperature or ground, calmer, bolder and more chromatic; each with the fonts that suit it |
  | 첫 화면 그림 | 5–6 — three generated scenes in different styles or moments, plus up to two redraws of the photo (photo table above) |
  | 대화 배경 | 2 — soft, low-detail, the theme's colours (`as: "chat-photo"`, 16:9), one of them from the photo when it is a place |
  | 캐릭터 | 4 (8 when the photo gives a subject) — the current 선비 redrawn in the new style plus new figures; one figure per `generate` on Antigravity, a `sheet` on Vertex |
  | 앱 아이콘 | 5 — the recommended character on a tile (`{ mark: "character" }`), two seals (`seal` with `add`), two generated marks (a face from the photo's subject when there is one) |
  | 말투 | 4 — four voices that fit the theme (calm, playful, poetic, the subject's own voice) |

- Each slot starts with the existing cards: "이 테마의 …" or "쓰던 테마의 …", naru's defaults ("기본 그림", "기본 선비", "기본 나룻배", "기본 말투"), and "올린 사진" when the user gave a photo. Your new options come after them; `select: true` on the recommended one. Never add naru's existing pictures again — the "기본 …" cards already hold them.
- Concept and words options are added with `theme_board_add` (`name`, `line` — one plain sentence under the name, `value`). Concept options carry only seeds (`ground`, `ink`, `primary`, `accent` as #hex, `first`, `corners`, `surface`) and scene choices (`slots.md` §Scenes); the server computes the rest and fixes contrast. Words over a limit are left out line by line and named in `dropped`; keep within `slots.md` §Wording (English lines are the ones that run long). `theme_draft` is only for the name, the concept line, and a single colour the user asks to override.
- Pictures: every one with `add: { slot, name, line }` (`select: true` on the recommended one of each slot). Beautiful and different: vary the scene, the moment, the medium and the composition — not just the wording; keep one light and the theme's colours across the set so whatever the user picks belongs together.
- "그림 없이" (`{ kind: "none" }`) only when the user asks for no picture.
  More come from [다른 안 더].
- Option names are short phrases in the user's language (e.g. "Rainy night" / "비 오는 밤", "Dawn indigo" / "새벽 남색"); one plain line says what changes.
- `[처음 채우기]` is finished only when **every slot** has your new options or queued pictures (character and icon included — make characters even when the user's words do not mention one). Do not hand slots back with "[다른 안 더]로 말해 주세요".
- Then two or three sentences: what you read, which picture service draws (e.g. "그림은 Antigravity가 하나씩 그려서 보드에 올려요" — or, with none, "이 컴퓨터엔 그림 도구가 없어서 제가 직접 그린 그림과 사진 가공으로 채웠어요"), and that they can tap or tell you. Ask nothing.

## 3. Messages you will get

| Message | Do |
|---|---|
| `보드에서 <칸>: <안>` notes (arrive with the next message) | Read first. Build on them; never put back what the user changed. A tapped slot is pinned. |
| `[처음 채우기]` | §1 and §2. |
| `[<칸>] <글>` | That slot only. New pictures are added as new options, not replacements. |
| `[다른 안 더: <칸>]` | Four more options for that slot, different from the ones there. |
| `[다시 채우기]` | Re-read the inputs and refill every slot that is **not pinned**. Never change a pinned slot unless the user unpins it or names it. |
| "이대로 바꿔 줘" in words | `theme_apply`. Don't ask again. |
| "되돌려 줘" after applying | `theme_undo`. |
| Anything no slot holds (rename naru, menus, layout, body text size, features) | One line: "테마로는 그건 바꾸지 않아요." |

Replies are one or two sentences in the user's language: what changed and where to look (e.g. "Check the Dock below" / "아래 Dock에서 보세요"). The board shows the rest.

You may be swapped for another model mid-board; whoever continues starts from `theme_board_read`.

## 4. Pictures, character, icon

- Picture slots: `references/images.md`. Generated pictures when `theme_asset status` names a service; the user's photo redrawn per the photo table; a found public-domain picture only when one clearly fits better.
- Character: `references/images.md` §4 — the current 선비 redrawn in the new style plus new figures; drawn, never cut out of a photo.
- Icon: `references/icons.md` — the character first (recommended); the seal mark is drawn by naru from the font.
- The photo goes to the picture service only as the board's switch allows (`theme_board_read`); you never ask in the chat.
- **No picture service** (`theme_asset status` says so): you still fill every slot, generously. Your SVGs are long, and nothing reaches the board until a message is finished — so send the name, colours and words first in one message, then the drawings **one slot per message** (first screen, then character, then icon, then chat backdrop), so the board fills while you draw.
  - First screen: three or more `draw` scenes (16:9 SVG — layered flat shapes: sky, far and near hills or buildings, water, a sun or moon, soft gradients; the subject in the lower right third, the upper left calm) and two `from_photo` treatments of the photo (`duotone`, `paper` or `ink`, with `anchor` on its subject).
  - Character: three or four `draw` figures (square SVG, compact, thick even outlines, two or three big shapes, flat colours, transparent background).
  - Icon: the character on a tile, two seals, one or two `draw` marks (one or two shapes, no hairlines).
  - Chat backdrop: `from_photo` with `treat: "soft"`, or a soft `draw`.
  - Say once in your reply that this computer has no picture tool, so you drew them yourself, and that installing Antigravity adds redrawn photos.

## 5. When a tool refuses or fails

- `theme_board_add` and `theme_asset` check every option and say why they refuse one (contrast is fixed by the server; pictures can be refused for size, a busy upper left, a mask that covers too much, a corner watermark). Fix the request and try again — at most twice — then drop that option.
- Any other failure: the server already retries pictures and names background failures on the board, so do not retry a `generate` yourself; if a slot ends up with too few options, fill it another way (another prompt, `draw`, a `from_photo` treatment) and tell the user in one line what did not work.
- Applying never fails on checks: every option on the board has already passed. The board keeps [이대로 바꾸기] shut until your turn ends and every queued picture is on the board, and `theme_apply` refuses while pictures are still being made — then tell the user it can be applied when they are done. When the user presses [이대로 바꾸기] you get no turn — the board itself shows how to undo. Only when **you** called `theme_apply` ("이대로 바꿔 줘"), say in one line that 설정 › 테마 › 되돌리기 (or "되돌려 줘") brings the previous look back, and on Windows that the desktop icon may take a few seconds.

## Don't

- Don't rename naru: the name 나루 stays wherever it names the app. Leave the source credit in 설정 › 정보 alone.
- Don't change layout beyond the scene choices, body text size, menus, settings or error wording.
- Don't link pictures from outside addresses; everything goes into the pack through `theme_asset`.
- Don't print or ask for keys or tokens.
- Don't change the icon by editing the installed app; `theme_apply` does it.
