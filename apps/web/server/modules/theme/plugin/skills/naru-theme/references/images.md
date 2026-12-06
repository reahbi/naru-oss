# Pictures: photos, finding, generating

Each board slot gets three new options (SKILL.md §2). On first fill they are generated when this computer can; the user's photo or a found picture takes a place only when it clearly fits better. All picture work goes through `theme_asset`; it returns an option id plus its checks.

## 1. The user's photo — `theme_asset from_photo`

- Fits `landscape` when it is a wide scene. A **character** is drawn from a photo, never cut out; an **icon silhouette** may be cut from a picture's one clear subject (`theme_asset from_photo` with `cut: subject` — it takes the user's photo or any picture option id).
- The hub stores and re-encodes it (location data removed). iPhone HEIC is converted on the hub; if it says it cannot read one, ask once for a JPEG.
- Choose the mode:
  - `mask` only for ink paintings, silhouettes, line art and misty scenes on a light ground. A colourful photo or print becomes a black slab; the tool refuses a mask covering more than 35 %.
  - `photo` for everything colourful (neon, nature, textures). The server lays a veil of the ground colour over it and sets its strength so the heading and verse stay readable.
- If the subject sits on the left, ask the tool to mirror it — never when the picture has text or faces.

## 2. Find — `theme_asset find`

- Public domain and CC0 only: The Met Open Access, Art Institute of Chicago, Wikimedia Commons (per-file PD/CC0), 공유마당 (만료 저작물 · CC0). The tool searches and downloads; you give the words.
- Search words in English and Korean from the concept plus the slot's need ("misty mountains ink painting wide", "산수화", "rain night street woodblock").
- No people's faces as the subject, no logos, no visible text.

## 3. Generate — `theme_asset generate`

Only when `theme_asset status` reports a path. The server knows each slot's needs: from `as` (and `mode`) it adds the layout (a first-screen scene in the lower right third with the upper left empty), the background its cutter expects (flat green, or black ink on white for `mask`), the "compact figure, thick outlines" rules for small pictures, the sheet layout, and "no text, no logo, no watermark …". It asks for the largest size and keeps the prompt in the credits.

**You write only what to draw and in what style** — the subject, the medium, the palette, the line — in **one to three plain sentences** grounded in the subject's real world:
- English. Option names and everything the user reads stay Korean. Describe Korean things instead of naming them ("gat, a wide-brimmed black horsehair hat").
- **Never name a living artist, studio or franchise;** describe the style.
- Don't write layout, background, "no text" or sheet words — never "grid", "cell", "panel" or "2×2" (they make the service draw frames).
- `aspect`: 16:9 for the first screen, 1:1 for everything else.
- **One set, one look:** the three first-screen pictures, the character sheet and the mark share one light (time of day) and the theme's colours — name the ground, main and accent colours in words in every prompt — so whatever the user picks from each slot belongs together. Vary the scene or the figure, not the palette.
- The first-screen picture sits behind the heading: ask for a calm, even clearing where the text goes rather than a busy picture the server must cover with a thick film.
- Three first-screen pictures: three different scenes or styles from the same concept, not three wordings of one.
- At most two regenerations per slot; then a found picture.

Examples (what you write):
- landscape-photo: "A narrow alley on a rainy night, neon signs glowing pink and teal, wet cobblestones reflecting the light, soft painterly digital illustration"
- landscape-mask: "Misty pine-covered mountains and a small pavilion by a river, loose ink-wash brushwork"
- character, `sheet: true`: "A chubby seal-point ragdoll cat, cute cartoon style, thick dark brown lines, flat pastel colours. Top left: wearing a gat and a white scholar's robe. Top right: lying belly-up, paws curled. Bottom left: sticking out its tongue. Bottom right: holding a tiny paper boat."
- mark: "A round ragdoll cat face with a pink nose and blue eyes, flat colours"
- chat-photo: "Soft drifting autumn leaves and warm evening haze in russet, amber and dusk blue, painterly and out of focus" (it is shown blurred and faint behind the chat: mood and colour, no subject to read)

## 4. The character

- Offer: the current 선비 redrawn in the theme's style (keeps naru's face) plus new figures from the mood — all four in one sheet (`sheet: true`), described by position as above. The server splits the sheet and enlarges each figure, so a tapped one is usable at once.
- From the user's own photo (themselves, their pet, their drawing): use it as the `reference` only after asking (SKILL.md §4). Never another real person's face; never anything resembling an existing character, mascot or logo.
- Redraw one large (that figure as the `reference`) only when the user asks for a cleaner version. Poses: one sheet "the same character in three poses side by side: waiting, working, done; identical proportions, outfit and line weight" with the chosen figure as the reference. If the path cannot take a reference image, make no poses. The small version and the icon are always made by naru from the chosen file, never generated again.

## 5. What the tool checks (you don't)

Size and weight, upper-left emptiness, mask coverage, corner watermarks from web generators, visibility on day and night grounds, readability over a photo, and that every file has credits. If it refuses an option, change the request — at most twice — then drop it.
