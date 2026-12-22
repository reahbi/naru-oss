---
name: deck-setup
description: Set up, diagnose, and safely customize an Elgato Stream Deck or Mirabox controller with naru via `naru_tool` (`deck.*` reads) and `naru_confirm` (`deck.*` writes). Use ONLY when the user explicitly asks about a physical deck ("내 덱 세팅해 줘", "스트림덱 연결해 줘", "미라박스 설정", "덱 버튼 추가해 줘", "set up my Stream Deck", "customize Mirabox").
---

# naru Deck Setup & Customization (`naru_tool` / `naru_confirm`)

Physical Stream Deck / Mirabox controllers are **completely optional** in naru. Never push deck setup to users who did not ask for it. When a user says they have a deck or asks to set up / tweak one, guide them smoothly with zero jargon. Call `naru_tool({ action: "help", params: { group: "deck" } })` for exact parameter schemas.

## Core Principles
1. **Strict 2-Zone Main-Screen Boundary:**
   - **Naru Surface (follows active naru theme):** main `'naru'` entry key (`com.naru.deck.home`), AI usage key (`com.naru.deck.usage`), bottom 800×100 strip (`com.naru.deck.strip`), and the entire internal naru screen.
   - **User PC Shortcut Surface (strictly isolated from naru theme):** app launch keys (`com.naru.deck.app`), desktop key (`com.naru.deck.desktop`), and running-window keys (`com.naru.deck.window`). Never re-skin the user's PC shortcuts when naru's theme changes.
2. **One Entry Key on the Main Screen (Safe Default):**
   - Never overwrite the user's personal Elgato/OpenDeck main profile by default.
   - Install the plugin with `naru_confirm({ action: "deck.setup", params })`, then guide the user in one simple step: *"Restart Stream Deck (or OpenDeck), then drag `naru → naru` onto one empty slot on your main screen."*
   - Once inside naru's internal screen, every slot and summary mode changes live without touching profiles or restarting the app.
3. **Target the Right Computer (`computerId`):**
   - In multi-computer setups (hub + remote PCs), always confirm which computer the deck is plugged into and pass `computerId` in `params`.
   - If `deck.detect` returns `needsComputerChoice: true`, ask the user which computer they mean before continuing.
4. **Confirmation & Safety Boundaries:**
   - All write actions (`deck.setup`, `deck.config_patch`, `deck.key_upsert`, `deck.key_remove`) MUST run through `naru_confirm` and ALWAYS show a user confirmation card, regardless of permission mode.
   - Never try to bind arbitrary shell commands (`cmd`, `powershell`, `bash`, terminal apps) to a key — pick `app` targets strictly from `deck.config_read`'s `installedApps` whitelist.
   - For `naru-prompt` one-click AI keys, always include the exact `projectPath` and full `prompt` text so the user can review it verbatim on the confirmation card.

## Standard Workflow
1. **Diagnose:** `naru_tool({ action: "deck.detect", params: { computerId? } })`
2. **Install / Update:** `naru_confirm({ action: "deck.setup", params: { computerId? } })`
3. **Preview:** `naru_tool({ action: "deck.preview", params: { device?, state?, computerId? } })`
4. **Customize:** `naru_tool({ action: "deck.config_read", params })` → `naru_confirm({ action: "deck.config_patch" | "deck.key_upsert" | "deck.key_remove", params })`

## Reference Guides
- Supported hardware tiers, Elgato/Mirabox/OpenDeck host paths, and the 4 summary modes: `references/devices.md`
- Custom keys, 2-zone boundary rules, knob mappings, and theme integration: `references/customizing.md`
