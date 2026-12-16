# screen-host — TailRemote, as its publisher released it

naru can show a computer's whole screen on your other devices. The program that does the
sharing is [TailRemote](https://github.com/LewisOrton/tailremote), a separate project. This
folder holds its official release files so that naru can install it without downloading
anything.

The files are **TailRemote 2.0.0**, unmodified, exactly as published by its author:

- Project: https://github.com/LewisOrton/tailremote (tag `v2.0.0`)
- Licence: GNU Affero General Public License v3.0 — [`LICENSE`](LICENSE) in this folder
- Source: the project's release page for that tag

| File | What | SHA-256 |
|---|---|---|
| `TailRemote-2.0.0-arm64.dmg` | macOS (Apple Silicon). Signed "Developer ID Application: Red Dawn Digital LLC (SM85ZMALZ9)", notarized | `cf0fb2166c1b3e141313d1581bec9583046c4f2215e5333c5b76e47789adc7a2` |
| `TailRemote-2.0.0-windows-x64-setup.exe` | Windows x64 setup. Signed "Shanghai Resu Information Technology Co., Ltd." | `3bd55de0b35f725b082262633e97b31a75d84c4f5d69fa5fbfd8d7f987a607fb` |
| `tailremote-2.0.0-source.tar.gz` | The complete source of that version (GitHub's archive of tag `v2.0.0`) | `fe29401353a53066d7e5d33bd1292ae9fa4eea2f3bb4b3c8afba5063201da093` |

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
4. **Starts it** and waits until it answers.

Supported computers: Apple Silicon Macs and 64-bit (x64) Windows PCs. On a Mac a person
still has to allow Accessibility and Screen Recording for TailRemote; naru opens those two
settings pages (**[Open the permission page]**) but cannot flip the switches.

After that, naru talks to TailRemote in two ways only
([`../computer-screen.service.ts`](../computer-screen.service.ts)):

- It asks for status on loopback, `http://127.0.0.1:17581/api/status`, to know whether
  sharing is ready and what is still missing.
- The **[Remote]** button at the top of naru opens the viewer page that TailRemote itself
  serves at `https://<computer>.ts.net:7443` on your tailnet, in its own window or tab. naru
  accepts only an address of that form and never embeds the page in a frame.

naru never receives or relays the screen picture. Any device on the same Tailscale network
can open a shared screen without a password, so leave sharing off on a computer whose
screen others must not see. To turn it off, quit TailRemote on that computer.
