---
title: 'Backup & transfer'
description: Full backups, daily automatic backups, restoring, and exporting and importing an account's configuration.
---

> English translation by the model, pending review.

FatCat-AI has two tools with different jobs (design in ADR 0056):

- **Full backups**: all the data of the whole installation. They protect against mistakes and failed upgrades, and can move a whole installation to another machine. Only admins manage them.
- **Config export and import**: one account's configuration (settings, model profiles, agents, MCP servers, tasks), without conversations, memories or any key values. Use it to take your configuration to a new machine, or to copy a setup to a family member's account. Every account can use it.

Both are under Settings → System → Backup & transfer.

## Full backups

### What is in one

A full backup is a folder `full-<time>-<kind>/`, where the kind is `daily`, `manual` or `pre-upgrade`:

| Content                              | Notes                                                                                                                                    |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `db.sqlite`                          | A consistent snapshot of the database: accounts, conversations, memories, items, mail cache, tasks, profiles, settings…                  |
| `secrets.yaml.enc` or `secrets.yaml` | The secrets file, copied as it is. If it is not encrypted the backup holds plain keys; the settings page reminds you to encrypt it first |
| `attachments/`                       | Chat images and other attachments                                                                                                        |
| `plugins/`, `plugin-data/`           | Installed plugins and their data                                                                                                         |
| `home/`                              | The working folder of the coding and browser tools                                                                                       |
| `manifest.json`                      | Version, database migration number, and each file's size and SHA-256                                                                     |

**The master key (`master.key` or `FATCAT_MASTER_KEY`) is never in a backup.** If the backup folder leaks, the encrypted secrets file and two-factor secrets still cannot be opened. The price is that restoring needs the same master key, so keep it somewhere safe.

A backup can be made while the server is running. Plugin data files that change during copying are noted in the manifest; attachments, plugin files or `home/` files that cannot be read are skipped and listed in the manifest instead of failing the whole backup.

### When backups are made

- **Every day**: at 03:00 server time by default, keeping 7. Admins can change the hour or the number, or turn it off, on the settings page. A failed run is retried once.
- **Before an upgrade**: when a new version starts for the first time and has database migrations to run, it makes one first. If it cannot (for example not enough space), it does not upgrade and the log says why and what to do: free up space, point `FATCAT_AI_BACKUP_DIR` at another disk, or set `FATCAT_AI_SKIP_PRE_UPGRADE_BACKUP=1` to skip it (the migration's own database backup is still made).
- **By hand**: Back up now on the settings page, or the `backup create` command.

Manual and pre-upgrade backups keep 5 each and are never removed by the daily ones.

### Where they go

By default `backups/full/` in the data directory. That is the same disk as the data, so it protects against mistakes and failed upgrades but **not against a broken disk**. Point the environment variable `FATCAT_AI_BACKUP_DIR` at another disk or a mounted network folder, or copy the `full-…` folders away regularly. For a single file, use the system's own tools:

```bash
tar czf fatcat-ai-backup-$(date +%F).tgz -C <data directory>/backups/full full-20261203T030000Z-daily
```

Full backups cannot be downloaded from the web page (they hold all your data), and restoring is not possible from the web either.

**On Windows** the backup folder is restricted to the current user. Backups made before this fix (2026-12-04) were not restricted, so other users on the same computer may be able to read them: after upgrading, delete the old `full-…` folders, or click Back up now to make a fresh one and then delete the old ones. If restricting fails, the backup still completes and the log has a warning.

### Commands

Run them where the server program is (the full Docker form is in section 8 of the [Docker guide](/FatCat-AI/en/guides/docker/)):

```bash
node apps/server/dist/index.js backup create            # make one (works while the server runs)
node apps/server/dist/index.js backup list              # list backups
node apps/server/dist/index.js backup verify <folder>   # check every file against the manifest; changes nothing
node apps/server/dist/index.js backup restore <folder>  # restore; the server must be stopped
```

If the data directory is not in the default place, put `FATCAT_AI_DATA_DIR=<data directory>` in front.

## Restoring

1. Stop the server (quit the desktop app).
2. Make sure the master key is the one the backup was made with: a `master.key` in the data directory is kept by the restore; if you use the environment variable, set it as usual.
3. Run `backup restore <backup folder>`.

The command checks first and changes nothing if any check fails:

- The server is still running: refused.
- The files do not match the manifest (changed or missing): refused.
- The backup was made by a newer version: refused; upgrade the program first.
- The current master key cannot open the backup's secrets file or two-factor secret: refused, and it shows the fingerprint of the key the backup was made with (not the key itself).

When the checks pass, what is in the data directory now (except `backups/`) is moved into a subfolder `.before-restore-<time>/`, **not deleted**, and then the backup is copied in. The server runs migrations as usual when it starts. Once you are sure everything is fine, delete that subfolder yourself. If something fails halfway, the original contents are moved back; anything that cannot be moved back is listed and nothing is deleted.

A newer version can restore any backup made by an older one.

## Config export and import

### Export

Backup & transfer → Export config downloads `fatcat-ai-config-<date>.json`, or use the command-line client:

```bash
fatcat-ai config export > config.json
```

The file has:

- **Settings**: language, theme, time zone, memory, knowledge base, voice, Skills, and the default model profiles (by name).
- **Model profiles**: your own, not the ones shared with you. Keys are only `env:` / `file:` references, never values.
- **Agents**: the ones you made; the model profile they use is written by name.
- **MCP servers** and **tasks** (one-time tasks that are done or whose time has passed are left out).
- **Plugin list** (id and version) and **items tied to this machine** (authorized folders, coding projects): for reference only, never imported automatically.

Not in the file: conversations, memories, items, mail, attachments, audit, channels (their credentials and sign-ins live on this machine; on a new machine scan or fill them in again), preauthorizations (importing them would let tools run without approval) and network targets. Export also scans everything once more: fields that look like keys are removed, and the page lists what was removed.

The file has no keys, but it does have internal addresses, prompts and so on. Don't share it publicly.

### Import

Backup & transfer → Import config shows a preview after you pick a file. Each item is marked:

| Status           | Meaning                                                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| New              | Imported by default                                                                                                                                                      |
| Same name exists | Skipped by default; model profiles, agents, tasks and settings can be set to Overwrite, MCP servers cannot                                                               |
| Cannot import    | Breaks a rule on this server (the reason follows); not imported                                                                                                          |
| Needs an admin   | Only admins can add these: MCP servers, `env:` references, embedding profiles. Not imported for members                                                                  |
| Do it yourself   | Plugins (install from the plugin market), machine-specific items, tasks triggered by a folder or mail account on the other machine, one-time tasks whose time has passed |

Rules:

- Same names are **skipped** by default, settings included: choose Overwrite in the preview to replace this account's settings.
- Imported **MCP servers and tasks are turned off**; turn them on when you need them.
- A task output that points to a channel this account doesn't have is dropped, and results stay in the task's conversation.
- Items are applied in order; if one fails, everything imported in that run is undone and nothing is left behind.
- After importing, save the model profiles' keys again on this machine (Settings → System → Secrets).

Command line:

```bash
fatcat-ai config import config.json                       # preview only
fatcat-ai config import config.json --yes                 # apply
fatcat-ai config import config.json --yes --overwrite agents:Writer --overwrite settings:settings
```
