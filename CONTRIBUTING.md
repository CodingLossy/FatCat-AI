# Contributing to FatCat-AI

Thank you for your interest in contributing! Source code and issues live at <https://github.com/CodingLossy/FatCat-AI>.

## 1. Sign the CLA first

FatCat-AI is dual-licensed (AGPL-3.0-only + a commercial license). So that the author can include your contribution in the commercial edition as well, **every external contributor must sign the [CLA](CLA.md)**.

- Individuals: CLA Assistant asks you to sign on your first pull request; just reply as instructed.
- Contributing on behalf of a company: have the company sign Part II of CLA.md (the Corporate CLA) and email it to x19169738916@163.com.

Pull requests without a signed CLA cannot be merged. The project does **not** accept a DCO sign-off in place of the CLA.

## 2. Development setup

- Node.js 24 LTS or later and pnpm 10 (`corepack enable`)
- `pnpm install` to install dependencies; `pnpm dev` starts the core server (127.0.0.1:8787) and the Web UI (127.0.0.1:5173)

| Command                                      | Purpose                                  |
| -------------------------------------------- | ---------------------------------------- |
| `pnpm dev`                                   | Run server + web in development mode     |
| `pnpm build`                                 | Build all packages                       |
| `pnpm lint` / `pnpm typecheck` / `pnpm test` | ESLint / type check / unit tests         |
| `pnpm format`                                | Format with Prettier                     |
| `pnpm check:spdx`                            | Check SPDX headers in source files       |
| `pnpm check:licenses`                        | Check the dependency license allowlist   |
| `pnpm check:placeholders`                    | Check for leftover template placeholders |

## 3. Commits and pull requests

- Use [Conventional Commits](https://www.conventionalcommits.org/) **in English**: `feat(server): ...`, `fix(web): ...`, `docs: ...`, `chore: ...`.
- Keep changes small: one feature per branch / PR. Describe the motivation, the changes and how you tested them; list open design questions under "Open questions".
- Branch names: `feat/<topic>`, `fix/<topic>`, `docs/<topic>`.
- Do not add AI attribution such as `Co-Authored-By: <AI tool>` trailers to commits or pull requests.
- The repository history was rewritten on 2026-11-10. Sync to the new `main` (or clone again) before you start, and never push `main`, `docs/m3-wrapup` or `docs/memory-plan-tdam` from an old clone.
- Write an ADR in `docs/adr/` before changing schemas or the event protocol in `packages/shared`.
- New tools need unit tests and at least one eval case; changes touching approvals or permissions need a privilege-escalation test case.

## 4. License headers

Every new source file starts with an SPDX header (the year is the year the file was created):

```ts
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)
```

`packages/plugin-sdk`, `packages/client` and `packages/shared` use `Apache-2.0`. YAML / shell / Dockerfile use `#`, CSS uses `/* */`, HTML uses `<!-- -->`. See [templates/FILE-HEADER.txt](templates/FILE-HEADER.txt). External contributors do not add their names to file headers; their copyright is covered by the CLA and recorded in git history.

## 5. Dependency license allowlist

Only permissively licensed dependencies are allowed: MIT, BSD-2-Clause, BSD-3-Clause, ISC, Apache-2.0, 0BSD, Unlicense, CC0-1.0, BlueOak-1.0.0, Python-2.0, MPL-2.0 **only when used as an unmodified library**, and OFL-1.1 for fonts used unmodified.

Third-party copyleft dependencies (GPL, LGPL, AGPL, SSPL, EUPL, CDDL, …) are **forbidden**, because they would make the commercial edition impossible to distribute. `pnpm check:licenses` enforces this in CI.

Also forbidden: telemetry or crash-reporting SDKs (Sentry, PostHog, Segment, …), dependencies that require an extra always-on service, and code snippets of unknown origin or license. AI-generated code is submitted under the project license; please disclose it in your PR.

## 6. Security issues

Please do not report vulnerabilities in public issues; see [SECURITY.md](SECURITY.md).

## 7. Code of conduct

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md). Report problems privately by email as described
there.

## 8. How changes are decided

- Small fixes: open a pull request directly.
- New features or anything that changes behavior: open an issue first. If it touches the API, the plugin interface,
  storage or security, it needs a design record (ADR) in `docs/adr/` before the code.
- The maintainer (the copyright holder) makes the final decision. The settled decisions in section 16 of the
  [development plan](docs/plan/FatCat-AI-开发计划.md) (licensing, CLA, scope of 1.0) are not open for change proposals.
- What is planned is listed in the [roadmap](ROADMAP.md).

## 9. Versioning and compatibility

Releases follow Semantic Versioning. What counts as a breaking change (the `/api/v1` API, the plugin interface,
configuration files, offline commands, environment variables, the data directory) and how deprecations work is
described in [docs/release/versioning.md](docs/release/versioning.md). A pull request that would break one of these
needs an ADR and waits for the next major version.

Copyright (C) 2026 尹绪柏 (Theodore Yin)
