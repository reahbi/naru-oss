# screen-host — TailRemote, as its publisher released it

naru can show a computer's whole screen on your other devices. The program that does the
sharing is [TailRemote](https://github.com/LewisOrton/tailremote), a separate project. This
folder holds its official release files so that naru can install it without downloading
anything.

The files are **TailRemote 2.5.0**, unmodified, exactly as published by its author:

- Project: https://github.com/LewisOrton/tailremote (tag `v2.5.0`)
- Licence: GNU Affero General Public License v3.0 — [`LICENSE`](LICENSE) in this folder
- Source: the project's release page for that tag

| File | What | SHA-256 |
|---|---|---|
| `TailRemote-2.5.0-arm64.dmg` | macOS (Apple Silicon, `2.5.0`). Signed "Developer ID Application: Red Dawn Digital LLC (SM85ZMALZ9)", notarized | `e780b849468e54363d3a807a5ef2b40660500294c6c65d3647f81fbfb2846d69` |
| `TailRemote-2.5.0-windows-x64-setup.exe` | Windows x64 setup (`2.5.0`). Signed "Shanghai Resu Information Technology Co., Ltd." | `ec7d4717e16230d147d1426362598e4c7ceef05432080effb334e627d02bf27d` |
| `tailremote-2.5.0-source.tar.gz` | The complete source of that version (GitHub's archive of tag `v2.5.0`) | `c457baba64aa9403ab1ac17dccf281a9562539fa0b4232667db3be91b417b023` |

To check a file yourself: `shasum -a 256 <file>` on macOS, `Get-FileHash <file>` in
PowerShell on Windows.

naru does not change, rebuild or re-sign TailRemote, and links none of its code. The source
archive is here because the AGPL asks whoever passes the program on to pass its source on
too.

TailRemote is its author's project and name; naru is not affiliated with or endorsed by it.

## What naru does with these files

Screen sharing is off until someone turns it on for a computer: **[Turn on]** under
**Settings › Computers › Computer screen sharing**, or the same button on the first-run
screen. The server on that computer then does the following
([`../computer-screen.setup.ts`](../computer-screen.setup.ts)):

1. **Checks the file.** It reads the release file for its platform from this folder and
   compares its SHA-256 with the value pinned in the code. The checked bytes are written to
   a private temporary folder, and that copy is the one that gets installed.
2. **Checks the publisher's signature.** On macOS the app inside the image must pass
   `codesign --verify --deep --strict` and Gatekeeper's assessment (`spctl`), and must be
   signed by Developer ID team `SM85ZMALZ9`. On Windows the setup file's Authenticode
   signature must be valid and name the signer in the table above. If either check fails,
   nothing is installed.
3. **Installs it.** On macOS it copies `TailRemote.app` to `/Applications`, or to
   `~/Applications` when that is not writable. On Windows it runs the setup with
   `/VERYSILENT --no-remote-unlock`; Windows shows its permission prompt and a person has
   to press **Yes**. The optional "Remote Unlock" service is left out on purpose.
4. **Starts it** and waits until it answers. On Windows the setup and the end of the tray copy
   it starts run together under one permission prompt (a small batch file run with
   administrator rights), because naru could not end that copy afterwards.

From then on naru starts TailRemote when naru starts and stops it when naru stops
([`../computer-screen.lifecycle.ts`](../computer-screen.lifecycle.ts)): macOS
`open -g -a TailRemote.app --args --headless`, Windows `TailRemote.exe --host` (no window, no
tray icon). TailRemote's own start at sign-in is turned off the way the program records it
(its `ConfiguredLoginItem` setting, and on Windows its Run value removed). A small watcher
process stops TailRemote when naru ends in any other way (killed for an update, a crash).
**[Turn off]** in the same settings row turns sharing off for that computer.

Supported computers: Apple Silicon Macs and 64-bit (x64) Windows PCs. On a Mac a person
still has to allow Accessibility and Screen Recording for TailRemote; naru opens those two
settings pages (**[Open the permission page]**) but cannot flip the switches.

After that, naru talks to TailRemote in two ways only
([`../computer-screen.service.ts`](../computer-screen.service.ts)):

- It asks for status on loopback, `http://127.0.0.1:17581/api/status` (sending the per-boot
  `X-TailRemote-Local` capability key from TailRemote's `local.key` file on v2.3.0+), to know
  whether sharing is ready and what is still missing.
- The **[Remote]** button at the top of naru opens the viewer page that TailRemote itself
  serves at `https://<computer>.ts.net:7443` on your tailnet, in its own window or tab. naru
  accepts only an address of that form and never embeds the page in a frame.

naru never receives or relays the screen picture. Any device on the same Tailscale network
can open a shared screen without a password, so leave sharing off on a computer whose
screen others must not see. To turn it off, press **[Turn off]** in that computer's row.
