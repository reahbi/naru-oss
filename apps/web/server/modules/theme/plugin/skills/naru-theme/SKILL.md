---
name: naru-theme
description: Change how naru looks — colours, fonts, the first-screen picture, the character, wording and the app icon — from a photo, a mood in words, or both, on the theme board. Use when the user opens the theme board (만들기 시작 / 고치기), or says things like "이 느낌으로 바꿔 줘", "테마 바꿔 줘", "아이콘 바꿔 줘", "색 바꾸고 싶어", "수묵 말고 다른 거", "change the theme". Not for changing naru's layout, menus or features.
---

# 테마 만들기 (naru theme)

The user is usually not a developer. They choose by looking at the theme board; you do the rest. Never ask about colour codes, file formats, pixels or CSS.

You decide **what**: the colours in a few seeds, names, wording, which pictures to use or request. naru's server does **how**: it computes every colour and checks contrast, crops, removes backgrounds, makes small and icon versions, and checks each option. Never do picture or colour work yourself with a shell, scripts or file edits — only through the theme tools.

Tools (naru MCP, only in the board's own chat): `theme_board_read`, `theme_board_add`, `theme_board_pick`, `theme_draft`, `theme_asset`, `theme_apply`, `theme_undo`, `theme_list`. An ordinary chat has only `theme_board_open`.

Option values for `theme_board_add` (the server refuses anything else and says why):
- concept: `{ base: "sumuk"|"warm"|"classic", seed: { ground, ink, primary, accent, first: "light"|"dark", corners: "square"|"soft"|"round", surface: "paper"|"glass" }, scenes: { …only the scenes you change }, fonts?: { heading?, brush?, body? } }` — font ids from `references/slots.md` §Fonts
- landscape: `{ kind: "asset", assetId }` (a `landscape-photo` or `landscape-mask` asset) · `{ kind: "base" }` (naru's landscape in the new colours) · `{ kind: "none" }`
- chat (대화 배경, laid blurred and faint behind the chat): `{ kind: "asset", assetId }` (a `chat-photo` asset; a `landscape-photo` works too) · `{ kind: "landscape" }` (the first-screen picture) · `{ kind: "none" }` (empty)
- character: `{ kind: "asset", assetId, mode: "colour"|"mask", boatAssetId? }` · `{ kind: "current" }`
- icon: `{ mark: "character", tile: "background"|"primary"|"#hex" }` · `{ mark: "asset", assetId, tile }` (a `mark` or `character` asset) · `{ mark: "current" }`
- words: `{ kind: "own", words: { ko: {…}, en: {…} } }` (keys in `slots.md` §Wording) · `{ kind: "current" }`

`theme_asset` makes every picture: `status` · `from_photo` (the board photo, `as`) · `from_file` (a picture file path, `as`) · `find` (English `query`) → `from_found` (one result object, `as`) · `generate` (English `prompt`, `as`, `aspect`, `sheet: true` = four candidates from one call, `reference` = an asset id to keep the same figure) · `seal` (`text`: one letter). `as` is what it is for: `landscape-photo`, `landscape-mask`, `chat-photo`, `character`, `boat`, `mark`. Each returns an asset id, its checks and a small preview you can see.
References in this folder, read before the step that needs them: `references/slots.md` (what each slot holds), `references/images.md` (photos, finding, generation prompts), `references/icons.md` (icon marks).

## 1. Start from the board, not from memory

1. `theme_board_read`: the draft, the inputs (photo and/or concept words; the photo comes back as a picture), pinned slots and board notes. The server has already filled a first version from the photo's colours — build on it. If you are in an ordinary chat (no board yet): `theme_board_open` with the user's photo and words, tell them the board is open with the link, and stop — the board's own chat continues from there.
2. From the inputs, note for yourself: 5–7 colours and which is the ground, day or night first, texture (paper, glass, …), line (brush, thin, bold, round), mood words, one main subject that could become a picture or an icon.
   - Take the colours from the subject's real materials, light and place (a temple's dancheong and old timber, a cat's fur and nose, wet asphalt under shop lights), not from what such themes usually look like. Models drift to a cream or beige ground with rust or terracotta, or a dark slate ground with purple neon; use those only when the user asks for them or the photo really is that.
   - Choose fonts the same way, by the subject's character (`references/slots.md` §Fonts): a round friendly sans for something cute, a sharp or heavy face for something bold, a brush or pen hand for something handmade. Don't give every creative theme a serif heading.
   - Photo only: write the concept you read as one plain line in the user's language with `theme_draft`, so the user can correct it.
   - Words only: there is no "올린 사진" option for the first-screen picture.
3. A photo of a person, a logo or someone else's artwork gives colours and mood only. Draw a figure from a person's photo only when the user says it is themselves.

## 2. Fill the slots

- Plan everything first, then send it **in one go** (one message of tool calls): `theme_draft` with the name (`name_ko` short and plain, `name_en` a few English words — the pack id comes from it), the three concept options, the three wording options, and every picture call of the first fill. Pictures take minutes (the service allows about two a minute); this way the colours and words are on the board at once and the user can already try them while the pictures are made. When the pictures come back, add their options (landscape → character → icon).
- The three concept options are three different colour families, not one palette three times: one close to the input, one with another temperature or ground, one bolder and more chromatic. Each carries the fonts that suit it.
- Each slot starts with the existing cards: "이 테마의 …" (the theme being edited) or "쓰던 테마의 …" (the theme in use when this one was started), and/or naru's defaults ("기본 그림", "기본 선비", "기본 나룻배", "기본 말투"); and "올린 사진" when the user gave a photo. Add **three new options** to every slot, the recommended one first and selected; make them genuinely different (close to the input, calmer, bolder). Never add naru's existing pictures again (its landscape recoloured, the 선비, the default icon) — the "기본 …" cards already hold them.
- Every option is added with `theme_board_add` (`name`, `line` — one plain sentence the board shows under the name, `value`; `select: true` on your recommended one). Concept options carry only seeds (`ground`, `ink`, `primary`, `accent` as #hex, `first`, `corners`, `surface`) and scene choices (`slots.md` §Scenes); the server computes the rest and fixes contrast. `theme_draft` is only for the draft's name, the concept line, and a single colour the user asks to override.
- Pictures on first fill — new ones only, every call in that first go (three landscapes, the character sheet, the mark, the seal): the server queues them and waits out the service's limit, and each result already carries its preview, so don't open the pictures again:
  - first-screen picture: three generated scenes (three `generate` calls). A found picture or the user's photo may take one place only when it clearly fits better.
  - character: one sheet (`sheet: true`, one call) — the current figure redrawn in the new style plus three new figures; add the best three.
  - chat backdrop: **one** generated picture (`as: "chat-photo"`, 16:9) — soft and low-detail in the theme's colours, the same light as the first-screen pictures; select it. The board already holds "첫 화면 그림 그대로" and "비우기".
  - icon: the recommended new character on a tile, a seal of one syllable that fits the theme, and one generated mark (or a silhouette).
  - "그림 없이" (`{ kind: "none" }`) only when the user asks for no picture.
  More come from [다른 안 더].
- Option names are short phrases in the user's language (e.g. "Rainy night" / "비 오는 밤", "Dawn indigo" / "새벽 남색"); one plain line says what changes.
- `[처음 채우기]` is finished only when **every slot** has your new options (the chat backdrop: its one picture) (character and icon included — make the character sheet even when the user's words do not mention a character). Do not hand slots back with "[다른 안 더]로 말해 주세요".
- Then two or three sentences: what you read, and that they can tap or tell you. Ask nothing.

## 3. Messages you will get

| Message | Do |
|---|---|
| `보드에서 <칸>: <안>` notes (arrive with the next message) | Read first. Build on them; never put back what the user changed. A tapped slot is pinned. |
| `[처음 채우기]` | §1 and §2. |
| `[<칸>] <글>` | That slot only. New pictures are added as new options, not replacements. |
| `[다른 안 더: <칸>]` | Three more options for that slot. |
| `[다시 채우기]` | Re-read the inputs and refill every slot that is **not pinned**. Never change a pinned slot unless the user unpins it or names it. |
| "이대로 바꿔 줘" in words | `theme_apply`. Don't ask again. |
| "되돌려 줘" after applying | `theme_undo`. |
| Anything no slot holds (rename naru, menus, layout, body text size, features) | One line: "테마로는 그건 바꾸지 않아요." |

Replies are one or two sentences in the user's language: what changed and where to look (e.g. "Check the Dock below" / "아래 Dock에서 보세요"). The board shows the rest.

You may be swapped for another model mid-board; whoever continues starts from `theme_board_read`.

## 4. Pictures, character, icon

- Picture slots: `references/images.md`. Generated pictures when `theme_asset status` reports a path; the user's photo or a found public-domain picture when one clearly fits better, or when there is no path.
- Character: `references/images.md` §4 — the current 선비 redrawn in the new style plus new figures; drawn, never cut out of a photo.
- Icon: `references/icons.md` — the character first (recommended); the seal mark is drawn by naru from the font.
- Before sending the user's own photo to a generation service as a reference, ask once: "이 사진을 그림 만드는 서비스(○○)로 보내서 그려요. 괜찮을까요?" Reading colours and mood needs no question.
- **No generation path** (`theme_asset status` says unavailable): say once "이 컴퓨터에는 그림 만들기가 설정돼 있지 않아서 찾은 그림으로 채웠어요". Character slot: only the existing cards ("기본 선비" is recoloured automatically). Icon slot: the character, a seal, a silhouette from the first-screen picture. First-screen slot: found pictures (and the user's photo as a picture if it fits).

## 5. When a tool refuses or fails

- `theme_board_add` and `theme_asset` check every option and say why they refuse one (contrast is fixed by the server; pictures can be refused for size, a busy upper left, a mask that covers too much, a corner watermark). Fix the request and try again — at most twice — then drop that option.
- Any other failure (generation limit, Aside signed out, hub not answering): try once more; if it fails again, leave that slot on its current option, tell the user in one line what did not work and what they can still do, and go on with the other slots. Never retry a third time.
- Applying never fails on checks: every option on the board has already passed. When the user presses [이대로 바꾸기] you get no turn — the board itself shows how to undo. Only when **you** called `theme_apply` ("이대로 바꿔 줘"), say in one line that 설정 › 테마 › 되돌리기 (or "되돌려 줘") brings the previous look back, and on Windows that the desktop icon may take a few seconds.

## Don't

- Don't rename naru: the name 나루 stays wherever it names the app. Leave the source credit in 설정 › 정보 alone.
- Don't change layout beyond the scene choices, body text size, menus, settings or error wording.
- Don't link pictures from outside addresses; everything goes into the pack through `theme_asset`.
- Don't print or ask for keys or tokens.
- Don't change the icon by editing the installed app; `theme_apply` does it.
