# naru deck

An optional plugin that puts your naru sessions on a key deck: an Elgato Stream Deck, a
Mirabox, or anything else the Elgato Stream Deck app or [OpenDeck](https://github.com/nekename/OpenDeck) can drive.

- Each key is one session, from every computer, with its state (running, waiting for you, finished).
- Finished work is summarized on the touch strip, or on a row of keys on decks without one.
- Pressing a session key twice opens that session in naru.
- The keys and the strip follow the theme you picked in naru.

naru works without a deck. Nothing here is needed unless you own one.

## How it connects

```
deck  <->  Elgato Stream Deck app / OpenDeck  <->  naru deck plugin  <->  naru desktop app  <->  naru server
```

The plugin (`plugin/com.naru.deck.sdPlugin`) is started by the host app and speaks the
Stream Deck plugin protocol directly, without an SDK. On the naru side it talks only to
the **naru desktop app** on the same computer: the app listens on `127.0.0.1` (port
`39860`, or `NARU_DECK_PORT`) and writes a `deck.json` with the port and a random token
into its own data folder, which the plugin reads. The desktop app fetches the sessions
from the naru server it is connected to.

So the deck shows something only while the naru desktop app is running on that computer.

## Devices

The plugin picks a layout from the device the host app reports
(`plugin/com.naru.deck.sdPlugin/assets/device-catalog.json`).

| Status | Devices |
|---|---|
| **Tested on the hardware** | Mirabox N4 Pro |
| **Experimental: layout follows the published key grid, not yet tested on the hardware** | Elgato Stream Deck +, MK.2, Mini, XL, Neo |
| **Experimental: layout follows community reports** | Mirabox N4, N3, HSV293 |
| **In the catalogue, untested** | Elgato Stream Deck + XL, Stream Deck Studio, Mirabox M18 |
| **Not supported yet** | Ulanzi D200, D200H, D200X (catalogue entries only) |

A deck that is not in the catalogue gets a layout worked out from its number of columns and rows.

Host apps:

- **Elgato decks (macOS and Windows):** the Elgato Stream Deck app, version 6.5 or later.
- **Mirabox decks:** OpenDeck, or on Windows the Elgato Stream Deck app together with
  [DeckBridge](https://github.com/lukasMega/DeckBridge). Both are separate downloads;
  naru does not install them.

How finished work is shown depends on the deck, and can be changed in naru's settings:

| Mode | For | What it does |
|---|---|---|
| `physical-strip` | decks with a wide touch strip (N4 Pro, Stream Deck +) | the strip shows the summary |
| `virtual-strip` | decks with three or more rows (MK.2, XL) | the bottom row of keys acts as the strip |
| `infobar-overlay` | Stream Deck Neo | the Info Bar shows the status; a key press opens the detail on the keys |
| `full-overlay` | small decks (Mini, N3) | the summary takes over the keys for a moment |

## Install

The easiest ways are **Settings › Computers › Deck › Install plugin** in naru, or telling
naru `"Set up my deck"`. Both do the same copy as the scripts below.

```bash
# macOS
scripts/install-deck-mac.sh --check-only     # only report what is installed
scripts/install-deck-mac.sh                  # install or update the plugin
scripts/install-deck-mac.sh --host opendeck  # choose the host app (elgato | opendeck)
```

```powershell
# Windows
powershell -ExecutionPolicy Bypass -File scripts\install-deck-windows.ps1 -CheckOnly
powershell -ExecutionPolicy Bypass -File scripts\install-deck-windows.ps1
powershell -ExecutionPolicy Bypass -File scripts\install-deck-windows.ps1 -HostApp opendeck   # auto | elgato | mirabox | opendeck
```

What the scripts do: copy the plugin folder into the host app's plugin folder, put the
`ws` package inside it (run `npm ci` in `apps/web` first; the scripts take it from
there), and on Windows stop and restart the Elgato app if it was running. Your existing
profiles are not changed.

Then:

1. Restart the host app if the script did not.
2. In its action list, find the **naru** category and drag the action also called
   **naru** onto one empty key of your main screen.
3. Press that key. It switches to naru's own profile for your deck; the **Back to main**
   key in that profile brings you back.

On OpenDeck a plugin may not switch profiles itself. Use OpenDeck's own "Switch Profile"
action to enter and leave the naru profile.

## Actions

| Action | What the key does |
|---|---|
| naru | opens naru's profile |
| Back to main | returns to your own profile |
| Session key | one session; press twice to open it |
| Strip zone | one quarter of the touch strip, with its knob |
| Info bar | the Stream Deck Neo's Info Bar |
| Plan usage | the 5-hour and weekly usage |
| Next / hide, Usage / archive | the two keys of the right-hand column on a ten-key layout |
| Open or bring forward, Window key, Show desktop | switch between programs and windows on the computer |

## Windows: switching windows past administrator programs (optional)

While a program that runs as administrator is in front, Windows refuses window switches
from normal programs, so the window keys stop working. `helper/` holds a small helper for
that: it runs as administrator at logon and only brings a named window forward or shows
the desktop when the plugin asks. It never starts a program. To install it, run from an
elevated PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File apps\deck\helper\install-helper.ps1
```

It copies the helper into `Program Files\naru-deck` and registers the logon task
`naru-deck-helper`. To remove it, delete that task and that folder.

## Mirabox N4 Pro: one picture across the strip (experimental)

With the stock DeckBridge, the N4 Pro's strip shows four separate windows with gaps
between them. [`deckbridge/`](deckbridge/README.md) holds an experimental patch for
DeckBridge that draws the strip as one picture. It is not needed for the plugin to work.

## Development

```
apps/deck/
├── plugin/com.naru.deck.sdPlugin/   the plugin: manifest.json, bin/ (code), profiles/, layouts/, imgs/, assets/
├── test/                            node:test suites
├── scripts/                         preview.js, bundle.js, and the scripts that made the art and profiles
├── art/                             strip pictures
├── helper/                          the optional Windows helper
└── deckbridge/                      the experimental DeckBridge patch
```

```bash
cd apps/deck
npm ci
npm test              # node --test test/*.test.js
npm run preview       # draws every key and strip state into preview.html
npm run bundle        # copies ws into the plugin folder so it can be copied into a host app by hand
```

The plugin's text is in `plugin/com.naru.deck.sdPlugin/bin/strings.js`, in English and Korean.

## Licence

AGPL-3.0-or-later, like the rest of naru (see the `LICENSE` file at the repository root).
`deckbridge/` carries the MIT licences of the two projects its patch builds on.
