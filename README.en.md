# FatCat-AI

[中文](README.md) · Docs: <https://codinglossy.github.io/FatCat-AI/en/> · Source: <https://github.com/CodingLossy/FatCat-AI> · Issues: <https://github.com/CodingLossy/FatCat-AI/issues>

An AI assistant that is truly your own: self-hostable, open source, bring-your-own-model (BYO LLM), local-first, **telemetry-free**, and pluggable (MCP is a first-class citizen).

> Current version: **1.1.0** ([GitHub Release `v1.1.0`](https://github.com/CodingLossy/FatCat-AI/releases/tag/v1.1.0)). On top of 1.0.0 (everything planned for 1.0, 2.0 multi-user, performance baselines, accessibility, and backup, restore and config transfer) it adds the Telegram channel, push notifications, desktop system notifications and automatic updates, browser actions in the desktop app and the new design system. Prebuilt images and desktop installers are on the Release page. Usable from the Web UI, the desktop app, the command line or the HTTP API. See [CHANGELOG.md](CHANGELOG.md) for changes and the development plan (Chinese) at [docs/plan/FatCat-AI-开发计划.md](docs/plan/FatCat-AI-开发计划.md).

## Screenshots

The idle main screen (light theme):

![The idle main screen](docs/images/readme-main.png)

The workbench at work: the chat on the left, the panel a tool opened on the right (here the Code panel with test output):

![The workbench at work](docs/images/readme-workbench.png)

## Features

- **Models**: any OpenAI-compatible endpoint (including Ollama / LM Studio / vLLM), plus native Anthropic / Gemini support; confirmed working: DeepSeek and OpenRouter. Every capability is exposed through the versioned `/api/v1` HTTP + WebSocket API; the Web UI, CLI and channels are all clients of it.
- **Voice-first main screen**: voice input by default, continuous conversation, and a particle sphere that changes colour while listening, thinking and speaking. When nothing is running there is only the sphere; it makes room when a tool opens a panel. You can switch to text input at any time.
- **Tools and approvals**: local files, mail, web and browser, scheduled tasks and more, graded by risk; sending anything out and dangerous actions need your approval by default. A chat starts with the everyday tools only and the assistant turns on other tool groups when it needs them ([Tool groups](https://codinglossy.github.io/FatCat-AI/en/guides/tool-groups/)).
- **Skills**: three built-in skills (mail assistant, web research, local files), and plugins can bring their own; see and switch them under Settings → Tools & Plugins → Skills.
- **Plugins and the plugin market**: plugins run as separate processes and list the permissions they want before you install them; the market uses a signed index and supports upgrade and rollback.
- **Multi-agent and code agent**: custom agents (prompt, model, tool set, memory setting) that can delegate tasks to other agents in parallel; once you register a coding project, the assistant can read commits and diffs and run tests after you approve, with results in the Code panel.
- **Long-term memory**: typed, superseded rather than overwritten, with sources; answers carry trust labels (reliable, possibly stale, conflicted, inferred); credentials are always refused and sensitive data is redacted before it is stored; give feedback or forget a memory at any time.
- **Knowledge map**: mail, documents, people and more in one item index; browse it on a draggable particle sphere, or switch back to the tree browser at any time.
- **Channels: WeChat, QQ and Telegram**: chat with the assistant, approve actions and browse the knowledge map from a WeChat, QQ or Telegram direct message. Telegram uses long polling, so no public address is needed.
- **Push notifications**: Web Push notifications on phones and computers when an action waits for approval or one of your tasks finishes; they hold only a generic sentence and a link, never chat, mail or task content; off by default ([Push notifications](https://codinglossy.github.io/FatCat-AI/en/guides/push/)).
- **Multi-user 2.0**: the first account is an admin and can add family members with invite codes; each account's chats, memories and secrets are kept apart, and capabilities that act on the server machine are admin-only.
- **Clients**: Web (installable as a PWA, readable offline), desktop app (Windows / macOS / Linux; system notifications while in the background, and automatic updates that ask before downloading and verify the signature; 1.1.0 and earlier need the next release after 1.1.0 installed by hand once) and command line.
- **Chinese and English**: both the UI and the docs site.
- **Security**: listens on 127.0.0.1 by default; secrets files can be encrypted with `master.key` (AES-256-GCM); TOTP two-step login.
- **Performance**: peak memory stays under 200 MiB in every measured scenario (a 500-turn chat, syncing 10,000 mails, several accounts at once and more); see the [performance baseline](docs/milestones/perf-baseline.md) (Chinese).
- **Accessibility**: done, targeting WCAG 2.2 AA (keyboard, screen reader announcements, reduced motion, contrast in all five themes); see [ADR 0055](docs/adr/0055-accessibility.md) (Chinese) and the Accessibility page on the docs site.

## Telemetry-free

FatCat-AI contains **no** analytics or crash-reporting code. It only connects to the model endpoints, mailboxes, channels and plugins you configure, plus an optional (can be disabled) GitHub Releases update check.

## Quick start

The fastest way is Docker (Docker 24 or later with Compose v2; 2 GB or more is suggested; idle use is about 120 MiB with no channels, for reference only):

```bash
git clone https://github.com/CodingLossy/FatCat-AI.git
cd FatCat-AI
docker compose -f docker/docker-compose.yml up -d --build
docker compose -f docker/docker-compose.yml logs fatcat-ai | grep -i 'setup code'   # the one-time setup code
```

1. **First sign-in.** Open <http://127.0.0.1:8787>, create the first account when asked and paste the setup code from the log. The first account is an admin and can invite family members later; see [Family accounts](https://codinglossy.github.io/FatCat-AI/en/guides/accounts/).
2. **Add a model profile.** Settings → Models & Voice → Overview & models. Any OpenAI-compatible endpoint or a local Ollama works; keys are only read from environment variables or `secrets.yaml` in the data directory (see "Local development" and "Docker" below), never as plaintext through the page or the API. Once it shows "Key: set" you can chat.
3. **(Optional) Bind WeChat, QQ or Telegram.** Settings → Workbench → Channels, add a channel; see "5. Channels" below.
4. **Going public.** Don't expose port 8787 directly. Follow [docs/deploy/docker.en.md](docs/deploy/docker.en.md) (Caddy with automatic HTTPS, memory settings, a DNSPod example) and turn on two-step login and secrets-file encryption first.

> Prebuilt image: `ghcr.io/codinglossy/fatcat-ai:1.1.0` (also tagged `1` and `latest`, amd64 / arm64). To deploy from the image, set `FATCAT_AI_IMAGE=ghcr.io/codinglossy/fatcat-ai:1.1.0` in `docker/.env`, then run `docker compose -f docker/docker-compose.prod.yml pull && docker compose -f docker/docker-compose.prod.yml up -d` (see "Upgrade" in [docs/deploy/docker.en.md](docs/deploy/docker.en.md)). Building from source with `--build` as above still works.

The steps for local development follow. You need Node.js 24 LTS or later and pnpm 10 (`corepack enable` turns it on).

### 1. Local development

Model keys are only read from environment variables or a local file. The Web UI and the API never accept a plaintext key.

macOS / Linux:

```bash
git clone https://github.com/CodingLossy/FatCat-AI.git
cd FatCat-AI
pnpm install
export DEEPSEEK_API_KEY='<your key>'   # DeepSeek as an example; a local Ollama needs no key
pnpm dev
```

Windows (PowerShell):

```powershell
git clone https://github.com/CodingLossy/FatCat-AI.git
cd FatCat-AI
pnpm install
$env:DEEPSEEK_API_KEY = '<your key>'
pnpm dev
```

The default data directory is `%USERPROFILE%\.fatcat-ai` and the default port is 8787. To use something else, set only what you need: `FATCAT_AI_DATA_DIR` for the data directory, `FATCAT_AI_HOST` and `FATCAT_AI_PORT` for the listen address, and then also `FATCAT_AI_DEV_SERVER`, which the Vite proxy uses (for example `http://127.0.0.1:<port>`). If you only change the data directory, you don't need the port or `FATCAT_AI_DEV_SERVER`. This example changes everything:

```powershell
$env:FATCAT_AI_DATA_DIR = 'D:\fatcat-data'
$env:FATCAT_AI_PORT = '9797'
$env:FATCAT_AI_HOST = '127.0.0.1'
$env:FATCAT_AI_DEV_SERVER = 'http://127.0.0.1:9797'
pnpm dev
```

If you change only the server port and don't set `FATCAT_AI_DEV_SERVER`, `/api` and `/healthz` on port 5173 are still proxied to 8787.

- The first `pnpm dev` builds the dependency packages (`packages/*`) first, so it takes a bit longer; later runs only rebuild packages that changed.
- Core server: <http://127.0.0.1:8787/healthz>
- Web UI: <http://127.0.0.1:5173>. Create the first account (an admin) when asked, add a profile under Settings → Models & Voice → Overview & models with the key reference `env:DEEPSEEK_API_KEY` (leave it empty for a local Ollama), and start chatting once it shows "Key: Set".
- When you run it locally, the core server doesn't serve the Web UI by default: without `FATCAT_AI_WEB_DIR`, <http://127.0.0.1:8787/> returns 404. That is expected; with `pnpm dev`, use port 5173. To serve the Web UI from port 8787 (for example after `pnpm build`, with `pnpm --filter @fatcat-ai/server start`, which also sets the memory flag `--max-semi-space-size=8`), set `FATCAT_AI_WEB_DIR` to the absolute path of `apps/web/dist` first. The Docker image already sets it.

Instead of an environment variable, you can put keys in `secrets.yaml` in the data directory (`~/.fatcat-ai` by default, `%USERPROFILE%\.fatcat-ai` on Windows), one `NAME: value` per line, and reference them as `file:NAME`. Changes take effect without a restart. When the server writes this file itself (for example a WeChat login token), on Windows it removes inherited access entries and leaves full control only for the current user. If that step fails it logs a warning and keeps the file.

**Encrypting the secrets file** (optional; it needs your explicit confirmation and never happens automatically): use Settings → Secrets → "Encrypt secrets file", or stop the server and, from the `apps/server` directory, run `node dist/index.js secrets migrate [--plaintext-backups keep|encrypt|delete]` (for local development run `pnpm build` in the repository root first, otherwise `apps/server/dist/index.js` doesn't exist (`pnpm dev` doesn't create it); running it from the repository root fails because the file isn't found; the same applies to `secrets cleanup` and `secrets rekey`; `FATCAT_AI_DATA_DIR` decides which data directory is read and written, and the default one is used if it is unset). `--plaintext-backups` decides what happens to plaintext backups already in `backups/`: the default `keep` leaves them as they are, so plaintext keys remain in `backups/` after the migration; `encrypt` encrypts them and `delete` removes them. The server backs up first, encrypts `secrets.yaml` into `secrets.yaml.enc` (AES-256-GCM), decrypts it again and compares every key, and only if all of that passes renames the plaintext file to `secrets.yaml.migrated`; migration restricts it to the current user (mode 600 on Unix; icacls on Windows, not yet verified on a real machine, and on failure it only warns and keeps the file), but it still holds your keys, so as soon as you have checked everything works remove it with `node dist/index.js secrets cleanup` (run in `apps/server`). The master key comes from, in order: the environment variable `FATCAT_MASTER_KEY` (64 hex characters or base64), the file named by `FATCAT_MASTER_KEY_FILE`, or a `master.key` generated in the data directory (mode 600; current user only on Windows). If the first two are malformed the server refuses to start instead of silently using the next. **Losing the master key means losing every secret** (re-enter model keys, scan WeChat again); the master key is never part of a backup. Anyone who gets the whole data directory, `master.key` included, can still decrypt, so for public deployments keep the master key in an environment variable or a container secret. To rotate it, stop the server and run `node dist/index.js secrets rekey --new-key-file <file>` (a key is never accepted on the command line). On a fresh install with no secrets file, the first secret written (for example a WeChat login token) goes straight into the encrypted file; having both the plaintext and the encrypted file makes the server refuse to start.

**Two-step verification (TOTP, optional)**: turn it on in Settings → Security, scan the QR code with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, …) and save the 10 one-time recovery codes, which are shown only once. Afterwards signing in needs the password plus a 6-digit code (or a recovery code), and turning it on signs out every other session. Existing personal access tokens keep working, but creating a new one needs a browser session that passed the second factor. The shared secret is stored in the database encrypted with the master key described above; if that key is unavailable, signing in with a code fails rather than being skipped, and recovery codes are stored only as salted hashes. If you lose both the code and the recovery codes, run `node dist/index.js auth reset-totp USERNAME` on the server machine (it removes that account's TOTP data and signs its sessions out; the username can be left out when there is only one account); your password keeps working. Anyone who gets the whole data directory can decrypt the shared secret too, so for public deployments keep the master key in an environment variable.

> This project used to be called AI-Personal. After upgrading, the server moves an old `~/.ai-personal` to `~/.fatcat-ai` on its first start (it never overwrites an existing `~/.fatcat-ai`). Old `AIP_*` environment variables still work for now, with a warning to switch to `FATCAT_AI_*`.

### 2. Docker

```bash
docker compose -f docker/docker-compose.yml up -d --build
```

The image also serves the Web UI at <http://127.0.0.1:8787>. Data, including `secrets.yaml`, lives in the `/data` volume. Write a key there like this, then reference `file:DEEPSEEK_API_KEY` in the profile:

```bash
printf 'DEEPSEEK_API_KEY: "%s"\n' '<your key>' | \
  docker compose -f docker/docker-compose.yml exec -T fatcat-ai sh -c 'umask 077; cat > /data/secrets.yaml'
```

> Upgrading from AI-Personal: the compose service was renamed from `ai-personal` to `fatcat-ai`; the `ai-personal-data` volume is unchanged, so your data stays. Before upgrading, run `docker compose -f docker/docker-compose.yml down` with the old compose file, or start the new version with `docker compose -f docker/docker-compose.yml up -d --build --remove-orphans`. Otherwise the old container keeps running and holds port 8787, and the new one can't start.

**Public deployment** (memory sizing advice, automatic HTTPS with Caddy, a DNSPod example, backup and upgrade): see the [Docker deployment guide](docs/deploy/docker.en.md).

It only listens on 127.0.0.1 by default; to reach it from other machines, put it behind a reverse proxy with HTTPS. Setting it up from another machine or through a proxy needs the one-time setup code printed in the startup log (`docker compose -f docker/docker-compose.yml logs`).

### 3. Calling the API with curl or PowerShell

Everything is in the versioned `/api/v1` API, with the OpenAPI document at `/api/v1/openapi.json` (authentication required), so you can set up, add a model and stream a chat without the Web UI. The full curl and PowerShell examples are in [docs/deploy/api-curl.en.md](docs/deploy/api-curl.en.md).

### 4. Command-line client

You can also set up and chat without the Web UI (after `pnpm build`, run `node apps/cli/dist/bin.js …` from the repository root in place of `fatcat-ai` in the examples below):

```bash
fatcat-ai setup -u owner          # create the owner and save a personal access token (~/.fatcat-ai/cli.json, mode 0600)
fatcat-ai models add --label deepseek --base-url https://api.deepseek.com/v1 --model deepseek-flash --key-ref env:DEEPSEEK_API_KEY
fatcat-ai ask "Explain AGPL section 13 in three sentences"
fatcat-ai chat                    # interactive chat: /new /model /retry /exit; Ctrl+C stops the current reply
```

For Anthropic or Gemini use `--kind anthropic` or `--kind gemini` (no `--base-url` needed). Tool calls that need approval (such as `memory.save`) are asked about in a terminal and rejected when not interactive, unless you pass `--approve-tools`.

### 5. Channels

**WeChat** (details in [Connect WeChat](https://codinglossy.github.io/FatCat-AI/en/guides/channels/)):

1. Settings → Workbench → Channels: add a WeChat channel, enable it, click "Log in with QR code", scan with the WeChat account the assistant should use and confirm on the phone. The login token is only written to `secrets.yaml` in the data directory, with a backup first.
2. Click "Create pairing code" and send 「绑定 123456」 from your own WeChat to the assistant account. After that only your direct messages reach the chat.
3. Approve or deny actions with 「确认 K7」 / 「拒绝 K7」; `/clear` clears the current conversation (memories are kept) and `/map` browses the knowledge map.
4. When the login expires the channel shows "Needs QR login"; scan again.

**QQ** (the official bot platform, direct messages only; details in [Connect QQ](https://codinglossy.github.io/FatCat-AI/en/guides/qq/)):

1. Create a bot on the QQ open platform, allow direct messages, and note its AppID and AppSecret.
2. Settings → Workbench → Channels: pick QQ and add the channel, enter the AppID and AppSecret under QQ bot credentials, save, then enable it.
3. Create a pairing code as for WeChat and send 「绑定 123456」 to the bot from your own QQ.

**Telegram** (the official Bot API, direct messages only; details in [Connect Telegram](https://codinglossy.github.io/FatCat-AI/en/guides/telegram/)):

1. In Telegram, send `/newbot` to @BotFather to create a bot and note its token.
2. Settings → Workbench → Channels: pick Telegram and add the channel, paste the token, click "Verify and save", then enable it. If your network cannot reach Telegram, enter an HTTP proxy in the same form.
3. Create a pairing code and click "Open in Telegram to bind", or send "bind 123456" to the bot from your own Telegram.

### Development

`pnpm lint`, `pnpm typecheck`, `pnpm test` (Vitest), and after `pnpm build`, `pnpm test:e2e` (Playwright smoke test; run `pnpm --filter @fatcat-ai/web exec playwright install chromium` once first). Conventions are in [AGENTS.md](AGENTS.md) and changes in [CHANGELOG.md](CHANGELOG.md).

Please read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md) before contributing. For security issues, see [SECURITY.md](SECURITY.md). Planned work is in the [roadmap](ROADMAP.md); the versioning and compatibility rules are in [docs/release/versioning.md](docs/release/versioning.md).

## Docs and architecture

- [Docs site](https://codinglossy.github.io/FatCat-AI/en/): quick start, models, channels, family accounts, plugin development and the API reference.
- [AGENTS.md](AGENTS.md): layout, common commands and contribution conventions.
- [Development plan](docs/plan/FatCat-AI-开发计划.md) (Chinese): roadmap and settled decisions.
- [docs/adr/](docs/adr/): design records (ADRs, Chinese).
- Deployment: [Docker](docs/deploy/docker.en.md), [desktop app](docs/deploy/desktop.en.md).
- [Performance baseline](docs/milestones/perf-baseline.md) (Chinese): timing and memory measurements per scenario.

## License

FatCat-AI is dual-licensed:

- **Open source**: [GNU AGPL-3.0](LICENSE) (`AGPL-3.0-only`). You may use, modify and distribute it, including commercially, but if you distribute a modified version or **make a modified version available to users over a network**, you must release the complete corresponding source under the AGPL-3.0.
- **Commercial license**: to use, embed or modify FatCat-AI in closed-source products or services without AGPL obligations, see [COMMERCIAL.md](COMMERCIAL.md).

The plugin SDK (`@fatcat-ai/plugin-sdk`) and client SDK (`@fatcat-ai/client`) are released under [Apache-2.0](packages/plugin-sdk/LICENSE).

Contributions require signing the [CLA](CLA.md) (prompted automatically on your PR). The "FatCat-AI" name and logo are trademarks of the author; see [TRADEMARKS.md](TRADEMARKS.md). Commercial licensing: x19169738916@163.com.

Copyright (C) 2026 尹绪柏 (Theodore Yin)
