---
name: device-connect
description: Share naru on the user's private Tailscale network and connect other computers or phones via `naru_tool` (`devices.*`). Use when the user wants naru on another computer or phone, or asks to connect/add a device ("다른 기기에서 쓰고 싶어", "폰에서 나루 쓰기", "집 컴퓨터 연결해 줘", "회사 PC 추가해 줘", "기기 연결", "connect my home computer", "use naru from my phone").
---

# Connect other devices to naru (`naru_tool`)

naru opens only on this computer until it is shared on the user's own Tailscale network; then other computers and the phone can use it, and one always-on computer (the hub) can show every computer's work.

## Rules
- Use only `naru_tool` `devices.*` actions (`devices.status`, `devices.open_this_computer`, `devices.find`, `devices.add`) — **never** use SSH or hand-run `tailscale` commands.
- **Never** use `tailscale funnel`.
- Edit naru's `.env` only where a tool's `what_to_do` explicitly says so.
- Never sign in to Tailscale for the user.
- Speak plainly: no ports, folder paths, or command names.

## Steps
1. Call `naru_tool({ action: "devices.status" })`.
2. If Tailscale is not installed, install it yourself:
   - Windows: `winget install --id Tailscale.Tailscale -e --accept-source-agreements --accept-package-agreements`
   - macOS: `brew install --cask tailscale-app` (or ask the user to install from the Mac App Store when Homebrew is missing)
   Then ask the user to open the Tailscale app and sign in with the **same account on every device**, and call `devices.status` again.
   - When any step is blocked, pass on the tool's `reason` and `what_to_do` in plain words; do not investigate with `tailscale` or other commands, and change nothing `what_to_do` does not name.
3. If this computer is not open yet:
   - Tell the user that naru will restart for about ten seconds and this chat will carry on, then call `naru_tool({ action: "devices.open_this_computer" })`.
   - If it answers `approve`, give the user the link and ask them to press allow, then call it again.
   - If it refuses, pass on its plain `reason` and `what_to_do`.
4. To add other computers (on the always-on hub computer):
   - Call `naru_tool({ action: "devices.find" })`, tell the user what was found by name, ask once, then call `naru_tool({ action: "devices.add", params: { address } })`.
   - A computer listed as `unfinished` has naru installed but is not open yet: ask the user to tell naru on that computer to open it for their devices (or press *Open this computer to my devices* in *Settings › Computer*).
   - A computer that is not found needs naru installed there first and Tailscale signed in.
5. When finished, give the user the address to open on other devices (with Tailscale signed in there).
