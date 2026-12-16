# naru — web app, server and desktop app

This folder is naru's server (Express + WebSocket), its web UI (React + Vite) and the
desktop app (`electron/naru`). What naru is and how to install it: see the repository's
root [README](../../README.md). How to build, run and test: [CONTRIBUTING](../../CONTRIBUTING.md).

How the code is laid out — the modules, how one chat turn flows, how the hub relays to
other computers and how an AI provider is added: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

Comments in the source cite design notes such as `docs/specs/…` and `docs/PLAN.md`, and
milestone codes such as `(M14)`. These refer to the maintainer's private design notes and
internal milestones. They are not in this repository; read them as labels.

It is a modified version of CloudCLI UI (https://github.com/siteboon/claudecodeui),
licensed under AGPL-3.0-or-later with the additional terms in [LICENSE](LICENSE) §7.
naru is not affiliated with or endorsed by CloudCLI, Siteboon or Anthropic.
Third-party notices: [NOTICE](NOTICE).
