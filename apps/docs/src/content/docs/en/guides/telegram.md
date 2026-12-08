---
title: Connect Telegram
description: Connect the assistant to a Telegram bot with a bot token, an optional proxy and pairing.
---

> English version translated by a model; pending review.

The Telegram channel uses the official Telegram Bot API and handles direct (private) chats only. If the bot is added to a group, it does not answer group messages or pass them to the assistant, as with the WeChat channel, even when the bound owner sends them; talk to the assistant in a private chat with the bot. Binding, commands and approvals work exactly as in the [WeChat channel](/FatCat-AI/en/guides/channels/), and each channel accepts exactly one owner account.

## Prepare the bot

1. In Telegram, find **@BotFather**, send `/newbot` and follow the prompts to name the bot and pick a username (it must end in `bot`).
2. BotFather replies with a token such as `123456789:AA...`. The token is the bot's password: keep it private, and send `/revoke` to BotFather to replace it if it leaks.

## Steps

1. **(If needed) set a proxy.** If Telegram cannot be reached from your network, run a proxy app on this computer. In Settings → Workbench → Channels, add a channel of type "Telegram", click "Telegram bot", enter the proxy's HTTP address (for example `http://127.0.0.1:7890`) under "HTTP proxy" and save it. Only http / https proxies are supported, without a username or password; for a SOCKS proxy, turn on the proxy app's HTTP port. A proxy needs Node.js 24.5 or newer (the Docker image and the desktop app both qualify).
2. **Enter the token.** Paste the token in the same form and click "Verify and save". The server first asks Telegram who the bot is and saves the token only if that works, then shows the bot's username; if the bot had a webhook, it is removed (pending messages are kept). Then click "Enable".
3. **Pair.** Click "Generate pairing code", then "Open in Telegram to bind" and tap "Start" in Telegram. You can also send "bind 123456" (use the code on the page) to the bot yourself. After that, only your private chat reaches the assistant.
4. **Approve actions in Telegram.** Actions that need approval are sent to Telegram; reply "确认 K7" or "拒绝 K7" (use the code in the message).

## Where the token is stored

The token is stored in `secrets.yaml` in the data directory (key `TELEGRAM_BOT_TOKEN_<channel id>`) with the same rules as the WeChat login token: the file is backed up to `backups/` first, only this line changes, and nothing is written if the file cannot be parsed. The page and the API never show it again, and it never appears in logs; deleting the channel removes only this line. The proxy address is not a secret: it is kept in the channel settings and listed under Egress targets in Settings → System → Network & egress.

## Connection and sending

- The assistant long-polls `api.telegram.org` for messages, so no public address or HTTPS certificate is needed. Only one program can fetch messages for a token: if the status says another program is receiving this bot's messages, stop the other instance or remove its webhook.
- Replies are plain text without formatting or link previews; messages to the same chat are at least 1 second apart, and when Telegram rate-limits a send it waits the time Telegram gives and retries once.
- "Needs bot credentials" means no token yet, or the token was revoked; "Could not reach the proxy" means checking that the proxy app is running and the address is right.

## Current limits

Group chats, channels, buttons, Markdown, images and files are not supported yet; messages without text, such as voice or photos, get the reply "暂时只能看文字" (text only for now).
