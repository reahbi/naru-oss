# Customizing naru Deck

## Shared vs. Per-Device Settings
- **Shared settings (`shared` in `naru_confirm` `deck.config_patch`):** Synced on the hub across every connected deck — `style` (`theme` / `sumuk` / `plain`), night dark mode (`nightInk`), key order (`recent` / `urgent`), seat keeping (`keepSeats`), scope (`all` / `local`), seen retention (`seenHours`), finish banner & sheet stay (`finishBanner`, `noteStay`, `finishSummary`).
- **Per-device local settings (`local` in `naru_confirm` `deck.config_patch`):** Stored on the computer the deck is plugged into — `summaryMode`, `pcToastOnPick` (optional non-focusing desktop summary toast when picking on a small deck), `knobs` (up to 6 knob actions: `screen-bright`, `volume`, `sessions`, `naru-nav`, `none`), and `customKeys`.

## Allowed Custom Key Kinds (`naru_confirm` `deck.key_upsert`)
1. **`app`** (User PC Shortcut Surface): Launches or brings forward an installed desktop application. Must match an entry in `naru_tool` `deck.config_read`'s `installedApps`. Shell/script interpreters (`cmd`, `powershell`, `bash`, terminals) are strictly blocked.
2. **`window`** (User PC Shortcut Surface): Visible only while `target` process is running; stays neutral (isolated from naru themes) unless an explicit `#rrggbb` `bg` is provided.
3. **`desktop`** (User PC Shortcut Surface): Shows the desktop cleanly.
4. **`naru-usage`** (Naru Surface): Displays AI plan usage across Claude · Gemini · Codex.
5. **`url`**: Opens an `https://` or `http://localhost` address.
6. **`naru-prompt`** (Naru Surface): One-click AI prompt execution. Always pass both `projectPath` and full `prompt` text so the confirmation card shows the user exactly what will run.

## Theme Integration
- Any naru Theme Pack (shipped or created in the Theme Board) automatically drives the Naru Surface (main `'naru'` entry key, usage key, bottom strip, and internal screen) with **zero extra AI image calls**.
- Applying a theme in the Theme Board or Settings immediately bumps the hub's theme version so connected decks switch within a few seconds.
