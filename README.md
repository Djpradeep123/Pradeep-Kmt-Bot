# Pradeep Kmt Bot

Private project for a multi-user WhatsApp automation dashboard.

## Current status

**Phase 1 starter:** Express dashboard server and responsive premium-style dashboard preview are committed. The health endpoint is available at `/api/health`.

**Not implemented yet:** WhatsApp pairing/session management, admin-created user accounts, persistent database, photo/file import, Shayari/Jokes management, Gemini integration, group posting, and auto-reply. Dashboard controls remain disabled until those systems are implemented and tested.

## Run on Termux

1. Install Node.js LTS and Git:
   ```sh
   pkg update && pkg upgrade -y
   pkg install nodejs-lts git -y
   ```
2. Clone:
   ```sh
   git clone https://github.com/Djpradeep123/Pradeep-Kmt-Bot.git
   cd Pradeep-Kmt-Bot
   ```
3. Install and start:
   ```sh
   npm install
   cp .env.example .env
   npm start
   ```
4. Open `http://127.0.0.1:3000` in your phone browser.

Keep Termux running. Android battery management can stop background processes; 24/7 uptime is not guaranteed.

## Security

Never commit `.env`, WhatsApp session files, uploaded photos, passwords, or API keys. Authentication and isolated per-user storage must be implemented before public deployment.

## WhatsApp notice

No WhatsApp connection or sending feature is active in this starter build. Personal WhatsApp automation can rely on unofficial integrations and may carry account/terms risks.
