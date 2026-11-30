# 20261015_Codex_Completion_Notifier — Agent Instructions

Parent rules come from the workspace root `AGENTS.md`, which preflight loads level by level along the path. This file records only rules specific to this project. Project status and verification results belong in `README.md`.

## Purpose

The Local Agent Completion Notifier VS Code extension shows a native notification when a Codex CLI (`notify`) or Kiro CLI V3 (`Stop` hook) turn ends. When the source process maps to exactly one integrated terminal, it offers an action to switch back to that terminal (`README.md`).

## Red lines

- Completion events must not include prompts, assistant replies, command lines, or environment variables (`CONTRIBUTING.md`, `README.md` "Privacy and behavior").
- Offer the switch only when the source process maps to exactly one integrated terminal. Do not guess another terminal, create a terminal, or restart a session (`README.md`).
- The Kiro hook installer must stop and keep the original file when an existing hook file has different content. Codex `notify` setup must keep the user's existing notification command (`README.md`).
- Supported scope is the local Windows VS Code integrated terminal. External terminals, WSL, Kiro IDE chat, Kiro Web/cloud, and Codex desktop are out of scope (`README.md`).

## Directories and Git boundaries

- This folder is an independent Git root. `origin` is GitHub; CI is in `.github/`.
- `source/`: extension code (`extension.js`, `notification*.js`, `terminal-matcher.js`).
- `scripts/`: provider bridges (`scripts/bridges/`), `install-codex-bridge.ps1`, `install-kiro-hook.ps1`, and release check scripts.
- `config/kiro/`: Kiro hook configuration. `test/`: `node --test` tests and PowerShell bridge tests.
- `release/`: VSIX output, excluded by `.gitignore`. `.gitignore` also excludes `node_modules/` and `.vscode-test/`.
- `.vscodeignore` keeps `.github/`, `docs/`, `test/`, `release/`, and the verify scripts out of the VSIX.

## Common operations

- From the repo root: `npm ci`, `npm test`, `npm run package:verify` (`README.md`, `CONTRIBUTING.md`). The VSIX file name is whatever the `package:verify` script in `package.json` produces.
- Provider install: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/install-codex-bridge.ps1` or `scripts/install-kiro-hook.ps1` (`README.md`).

## References

- [README.md](README.md)
- [CONTRIBUTING.md](CONTRIBUTING.md)
- [SECURITY.md](SECURITY.md)
- [CHANGELOG.md](CHANGELOG.md)
- [docs/kiro-integration-plan.md](docs/kiro-integration-plan.md)
- [docs/terminal-session-focus-plan.md](docs/terminal-session-focus-plan.md)
