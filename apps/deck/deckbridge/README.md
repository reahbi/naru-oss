# Experimental DeckBridge patch for the Mirabox N4 Pro

**You do not need this to use the naru deck plugin.** It is an experimental patch for
[DeckBridge](https://github.com/lukasMega/DeckBridge), the program that lets the Elgato
Stream Deck app on Windows drive a Mirabox N4 Pro. It has been tried on one N4 Pro on
Windows with DeckBridge 0.22.0 and nothing else, there is no installer for it, and you
build and run it yourself. If you only want the plugin, see [../README.md](../README.md).

## What it changes

Every change is behind an environment variable. With none of them set, the patched
DeckBridge behaves like the original.

| Variable | Effect |
|---|---|
| `DECKBRIDGE_STRIP_BG="x,y[,sel0]"` (for example `0,20,2`) | The N4 Pro's strip is four firmware windows, each 176×112, so a strip picture drawn by the Elgato app shows gaps between its four parts. With this set, a whole-strip picture is written to the device's background layer instead and shows as one picture. |
| `DECKBRIDGE_TEN_KEYS=1` | The deck is announced as a ten-key (5×2) Stream Deck + instead of an eight-key one, so the right-hand column becomes two ordinary keys. This only helps if the Elgato app also accepts ten keys; see "Ten keys" below. |
| `DECKBRIDGE_VIBRATION=off` or `on` | Sets the N4 Pro's vibration on key presses each time the deck connects. |
| `DECKBRIDGE_KNOB_LEDS=off` | Keeps the lights around the four knobs dark. |

The patch does not use the device's boot-logo command, which writes to the device's
permanent memory; the strip picture goes to the background layer only.

## Files

| File | What it is |
|---|---|
| `naru-deckbridge.patch` | The patch, against the DeckBridge tag `deckbridge-v0.22.0`. Every changed place carries a "Modified for naru" comment. |
| `run-naru.cmd` | Stops the stock DeckBridge and starts the patched build, bound to `127.0.0.1`, with its web UI on port `39861`. Sets the variables above to `0,20,2`, `off` and `off` unless you have set them yourself. |
| `run-naru-hidden.vbs` | Runs `run-naru.cmd` without a console window, and starts the Elgato app again if swapping DeckBridge closed it. |
| `LICENSE` | DeckBridge's MIT licence. |
| `LICENSE-hellgato` | Hellgato's MIT licence (see "Ten keys"). |

## Build

```bash
git clone https://github.com/lukasMega/DeckBridge
cd DeckBridge
git checkout deckbridge-v0.22.0
git apply /path/to/naru/apps/deck/deckbridge/naru-deckbridge.patch
cd ts && npm ci && npm run build      # the result is in ts/dist
```

## Run on Windows

1. Install the stock DeckBridge 0.22.0 and run it once. The patched build uses the native
   libraries it unpacks into `%LOCALAPPDATA%\deckbridge\native-…`.
2. Make a folder of your own, for example `%LOCALAPPDATA%\deckbridge-naru`, and put in it:
   - `dist\`, the build result from above;
   - `tjs.exe`, the txiki.js runtime that DeckBridge 0.22.0 itself runs on;
   - `run-naru.cmd` and `run-naru-hidden.vbs` from this folder.
3. Start `run-naru-hidden.vbs`. Do not start `run-naru.cmd` directly: it then runs inside
   a console window, and closing that window stops DeckBridge and blanks the deck.

`run-naru.cmd` writes its log to `naru-run.log` in the same folder.

After a restart of the computer, the stock DeckBridge starts again by itself. To keep
using the patched build, run `run-naru-hidden.vbs` at logon, for example from a Task
Scheduler task that starts about half a minute after logon, so that it runs after the
stock one.

The web UI port is `39861` because the usual `3000` is what most development servers use.
The naru desktop app looks for DeckBridge on `39861` first and then on `3000`.

To go back, stop `tjs.exe` and start the stock DeckBridge.

## Ten keys

The Elgato app knows a Stream Deck + as eight keys (4×2), so the N4 Pro's fifth column is
normally not available as Elgato keys. Using it takes two things together:

- **On the DeckBridge side,** `DECKBRIDGE_TEN_KEYS=1` from this patch.
- **On the Elgato side,** [Hellgato](https://github.com/restarea92/hellgato)'s startup
  library for the Stream Deck app: two files, `version.dll` and `HellgatoStartup.plan`,
  placed in the Elgato program folder. They widen the app's Stream Deck + model to 5×2 in
  memory when it starts, and leave `StreamDeck.exe` on disk unchanged. They are made for
  one exact build of the Elgato app and do nothing on any other. naru does not ship them;
  build them from the Hellgato project by its own instructions. To undo, delete the two
  files and restart the Elgato app.

`run-naru.cmd` turns `DECKBRIDGE_TEN_KEYS` on only when both files are present in
`C:\Program Files\Elgato\StreamDeck`. Otherwise the deck stays at eight keys.

With ten keys, the naru profile's right-hand column holds the plugin's two side keys
("Next / hide" and "Usage / archive").

This was tried with Elgato Stream Deck 7.6.0 only.

## Licences

DeckBridge and Hellgato are MIT-licensed; their licence texts are the two `LICENSE` files
in this folder.
