---
name: deck-setup
description: Set up, diagnose, and safely customize an Elgato Stream Deck or Mirabox controller with naru (plugin install, main-screen entry key, theme sync, summary modes, and verified custom keys).
---

# naru Deck Setup & Customization

Physical Stream Deck / Mirabox controllers are **completely optional** in naru. Never push deck setup to users who did not ask for it. When a user says they have a deck or asks to set up / tweak one, guide them smoothly with zero jargon.

## Core Principles
1. **Strict 2-Zone Main-Screen Boundary:**
   - **Naru Surface (follows active naru theme):** main `'naru'` entry key (`com.naru.deck.home`), AI usage key (`com.naru.deck.usage`), bottom 800×100 strip (`com.naru.deck.strip`), and the entire internal naru screen.
   - **User PC Shortcut Surface (strictly isolated from naru theme):** app launch keys (`com.naru.deck.app`), desktop key (`com.naru.deck.desktop`), and running-window keys (`com.naru.deck.window`). Never re-skin the user's PC shortcuts when naru's theme changes.
2. **One Entry Key on the Main Screen (Safe Default):**
   - Never overwrite the user's personal Elgato/OpenDeck main profile by default.
   - Install the plugin with `deck_setup`, then guide the user in one simple step: *"Restart Stream Deck (or OpenDeck), then drag `naru → naru` onto one empty slot on your main screen."*
   - Once inside naru's internal screen, every slot and summary mode changes live without touching profiles or restarting the app.
3. **Target the Right Computer (`computerId`):**
   - In multi-computer setups (hub + remote PCs), always confirm which computer the deck is plugged into and pass `computerId` to every `deck_*` tool.
   - If `deck_detect` returns `needsComputerChoice: true`, ask the user which computer they mean before continuing.
4. **Confirmation & Safety Boundaries:**
   - All write tools (`deck_setup`, `deck_config_patch`, `deck_key_upsert`, `deck_key_remove`) always show a user confirmation card, regardless of permission mode.
   - Never try to bind arbitrary shell commands (`cmd`, `powershell`, `bash`, terminal apps) to a key — pick `app` targets strictly from `deck_config_read`'s `installedApps` whitelist.
   - For `naru-prompt` one-click AI keys, always include the exact `projectPath` and full `prompt` text so the user can review it verbatim on the confirmation card.

## Standard Workflow
1. **Diagnose (`deck_detect`):** Check host software (Elgato Stream Deck app, OpenDeck, or Mirabox DeckBridge), installed plugin version, and connection state on the target computer.
2. **Install / Update (`deck_setup`):** If the plugin is missing or outdated, run `deck_setup` (confirmation card appears). Then give the user the 1-step drag instruction for the `'naru'` entry key.
3. **Preview (`deck_preview`):** Show how the user's active naru theme looks on their device form factor (e.g. N4 Pro / +, MK.2, Mini, Neo, XL) in `idle`, `banner`, and `detail` states.
4. **Customize (`deck_config_read` → `deck_config_patch` / `deck_key_upsert`):** Adjust look (`theme` / `sumuk` / `plain`), summary mode (`physical-strip` / `virtual-strip` / `infobar-overlay` / `full-overlay`), PC corner toast (`pcToastOnPick`), knob actions, or verified custom keys.

## Reference Guides
- Supported hardware tiers, Elgato/Mirabox/OpenDeck host paths, and the 4 summary modes: `references/devices.md`
- Custom keys, 2-zone boundary rules, knob mappings, and theme integration: `references/customizing.md`
