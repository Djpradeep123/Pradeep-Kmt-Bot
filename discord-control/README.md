# Pradeep KMT Discord Control (isolated preview)

This folder is a separate Discord UI preview. It does not modify or start the WhatsApp bot, does not read WhatsApp session files, and does not expose the existing web dashboard.

## Setup

1. Create a Discord application at https://discord.com/developers/applications.
2. Add a Bot user and invite it to a private test server with the `bot` and `applications.commands` scopes. No message-content intent is needed.
3. Copy `.env.example` to `.env` and fill in the bot token, application/client ID, test server ID, and your numeric Discord user ID as `DISCORD_OWNER_ID`. Keep `.env` private and never commit it. The owner ID is used for an owner-only command check; it is not embedded in the repository.
4. From this folder run:

   ```sh
   npm install
   npm start
   ```

5. Use `/panel` or `/help` in the test server.

## Current scope

- Displays a Discord embed and control-panel layout.
- Slash commands are registered only in the configured test server.
- `/panel` and `/help` are restricted to the single `DISCORD_OWNER_ID` configured in the local `.env`.
- Control buttons are intentionally disabled. No WhatsApp control bridge is connected yet.
- Discord does not host the WhatsApp process. The existing WhatsApp bot continues to run independently.

## Next safe integration step

A future bridge must use a separate, authenticated, owner-only interface with a strong secret, request validation, rate limiting, and explicit allow-listed actions. It must not expose WhatsApp session credentials or arbitrary shell commands. Do not connect this preview to the running bot until that bridge has been reviewed and tested.
