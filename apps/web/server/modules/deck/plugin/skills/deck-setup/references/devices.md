# Supported Devices & Summary Modes

## Support Tiers
- **Tier 1 (Hardware-verified):**
  - **Mirabox N4 Pro / N4 Pro E** (5×2, 112×112 keys, 800×100 touch strip, 4 knobs) — verified on Windows with Elgato 7.6.0 + DeckBridge and on OpenDeck (`opendeck-akp05`).
- **Tier 2 (Experimental — bundled profiles & snapshot verified):**
  - **Elgato Stream Deck +** (4×2, 120px, 800×100 strip, 4 knobs) → bundled profile `profiles/naru`
  - **Elgato Stream Deck MK.2** (5×3 = 15 keys, 72px compact) → bundled profile `profiles/naru-mk2`
  - **Elgato Stream Deck Mini** (3×2 = 6 keys, 72px compact) → bundled profile `profiles/naru-mini`
  - **Elgato Stream Deck XL** (8×4 = 32 keys, 96px) → bundled profile `profiles/naru-xl`
  - **Elgato Stream Deck Neo** (4×2 = 8 keys, 72px compact + 232×50 Info Bar) → bundled profile `profiles/naru-neo`
  - **Mirabox N3 / N4 / HSV293 / M18** — supported via DeckBridge or OpenDeck.
- **Tier 3 (Deferred):**
  - **Ulanzi D200 / D200H / D200X** and hardware LED ring control are deferred until cross-platform OpenDeck host plugins mature.

## Host App Guidance
- **Genuine Elgato (macOS & Windows):** Use the official Elgato Stream Deck app (6.5+; 7.6.0+ for Neo Info Bar). No DeckBridge needed.
- **Mirabox N4 / N4 Pro (Windows):** Works with Elgato 7.6.0 + DeckBridge, or with OpenDeck + `opendeck-akp05` (10 keys + 4 knobs natively without DLL patches).
- **OpenDeck profile switching note:** OpenDeck restricts `switchToProfile` to its built-in `starterpack` plugin. On OpenDeck, place a `starterpack` Switch Profile action (with the naru icon) on the main screen to enter the naru JSON profile and another to return.

## 4 Finished-Work Summary Modes
1. **`physical-strip`** (N4 Pro, Stream Deck +): Wide 800×100 strip shows theme panorama at rest, 8s finished banner, and persistent sheet until acknowledged.
2. **`virtual-strip`** (MK.2, XL, 15+ key decks): Bottom row (3–5 keys) automatically acts as a bezel-safe summary bar and theme mosaic — switchable live without restarting.
3. **`infobar-overlay`** (Stream Deck Neo): 232×50 Info Bar shows compact status and finished alerts; pressing a session key opens a temporary detail overlay.
4. **`full-overlay`** (Mini 6-key, N3): Auto finished alerts never place destructive actions (`hide`/`archive`) and enforce a 400 ms misclick guard on open and close. `hide`/`archive` appear only when the user explicitly presses a session key.
