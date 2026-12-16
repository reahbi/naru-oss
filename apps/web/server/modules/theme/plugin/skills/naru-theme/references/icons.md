# App icon: marks and choosing

An icon is a **mark** (one transparent drawing) on a **tile** (a coloured rounded square). naru's server makes every file from the chosen mark — tab, logo, notification badge, Windows `.ico`, Mac Dock picture — and the small, bolder version for tiny sizes. You only choose the mark and the tile colour.

## 1. The cards in the icon slot (five new on first fill)

1. **The existing cards** — "Current theme's icon" / "This theme's icon" and "Default boat" (in Korean 쓰던 테마의 아이콘 / 이 테마의 아이콘, 기본 나룻배). The board starts with them; never add naru's default icon again.
2. **The character** (`icon.mark: "character"`) — recommended once a new character is on the board: the sidebar figure, the logo tile and the app icon become one figure.
3. **Seal** — one syllable that fits the theme (in Korean e.g. 냥 "meow", 비 "rain", 숲 "forest") in a font naru draws from (`theme_asset seal`); never generate lettering — generators break Korean.
4. **Generated marks** (`theme_asset generate`, `as: "mark"`, with `add: { slot: "icon", … }`) — two different ones; when the photo has a subject (a pet, an object), one is its face (`reference: "photo"`). With no picture service, `draw` one or two marks yourself (images.md §6).

A good mark: one idea, one to three shapes, no hairlines, no small details, no letters other than the seal. Nothing that looks like another company's logo.

## 2. Choosing

- Recommend by `theme_asset`'s 16 px result (coverage, thinnest stroke, number of blobs, an 8× view of the 16 px icon), not by how the large picture looks.
- The second row (three tile colours: `"background"`, `"primary"`, one contrasting) is made by the server for the chosen mark; add a tile yourself only when the user asks for a specific colour. The tile is never transparent: a bare mark looks wrong in the Mac Dock and gets lost on busy desktops.
- The board shows each option at 16 and 32 px, in a Mac Dock and a Windows taskbar, on light and dark desktops.

## 3. What to tell the user

- The phone app (naru-android) keeps its own icon; don't promise a phone icon.
- Notification badges show the mark as a one-colour shape, so its outline must read on its own.
- After applying: on Mac the Dock and Finder change at once; on Windows the taskbar changes at once and the desktop and Start menu may take a few seconds.
