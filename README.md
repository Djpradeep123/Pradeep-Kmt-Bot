# Pradeep Kmt Creator Studio

A Termux-hosted, single-user WhatsApp creator dashboard.

## Included in this build

- Single-user Admin login and owner-controlled WhatsApp session.
- Shayari/Jokes content, photos, settings, and selected groups.
- Phone-number pairing through the WhatsApp dashboard panel.
- Bulk content import, photo import, group selection, and manual publishing.
- Gemini photo-to-Hindi-Shayari generation.
- Scheduled photo posting with separate Manual and AI modes.
- Auto Reply group selections and owner self-chat commands.
- Compact, color-coded Termux logs that shorten long IDs and filenames.

## One-command Termux control

After updating the project once, run:

```bash
bash install-termux.sh
```

Close and reopen Termux. Then use:

| Command | Action |
|---|---|
| `bot` | Show command menu |
| `bot start` | Start the dashboard and bot |
| `bot stop` | Stop it |
| `bot restart` | Restart it |
| `bot update` | Pull GitHub changes, install dependencies, and restart if it was running |
| `bot status` | Check whether it is running |
| `bot logs` | Follow live logs |

Dashboard: http://127.0.0.1:3000

The controller stores runtime logs in `logs/termux.log` and its process ID in `.bot.pid`. Keep `.env`, `data/`, `users/`, WhatsApp session files, passwords, and API keys local; never commit them.

## Manual setup

```bash
git pull
npm install
npm start
```

## Important limitations and safety

- WhatsApp integration uses the unofficial Baileys WhatsApp Web library, not the official WhatsApp Business API. Account restrictions or service interruptions are possible.
- Termux/Android battery management may stop the server; continuous 24/7 uptime is not guaranteed.
- Keep the dashboard local. Do not expose it publicly without additional hardening, HTTPS, rate limiting, and review.
