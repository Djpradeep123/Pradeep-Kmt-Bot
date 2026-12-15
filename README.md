# Pradeep Kmt Creator Studio

A Termux-hosted, multi-user WhatsApp creator dashboard prototype.

## Included in this build

- First-run Admin setup and Login ID/password login.
- Admin can create, enable, disable, reset password, and delete user accounts.
- Per-user WhatsApp session, Shayari/Jokes content, photos, settings, and selected groups.
- Phone-number pairing through a floating WhatsApp dashboard panel.
- Shayari and Jokes add, edit, delete, delete-last, clear-all, bulk TXT/CSV/DOCX/XLSX/XLS import, and recycle-bin restore.
- Multi-photo import, existing-folder import where supported by the mobile browser, and duplicate-photo hash checks.
- WhatsApp group loading and manual text/photo publishing with preview and watermark caption.
- Gemini photo-to-Hindi-Shayari generation (requires an API key saved by the Admin in Dashboard Settings).
- Scheduled photo posting with separate Manual and AI modes; if both are enabled, the scheduler alternates them.
- Separate Auto Posting and Auto Reply group selections. Auto Reply uses the configured comment list and attempts replies on 3 of every 10 eligible Shayari-like group posts.
- Owner self-chat commands: wm: Your watermark, wm on, wm off, and comment add: Your comment.

## Run on Termux

1. Update the repository: git pull
2. Install dependencies: npm install (required for DOCX and Excel import dependencies)
3. Start: npm start
4. Open http://127.0.0.1:3000 in your phone browser.
5. On first launch, create the Admin Login ID and password in the setup panel.
6. Admin can optionally save a Gemini API key in Dashboard > Settings. The key is stored locally under ignored data/ and is not committed to GitHub.

The first Admin setup migrates the previous single-owner WhatsApp session, content, and photos into the Admin workspace when those local files are present. Local data/session files are never uploaded to GitHub.

## Important limitations and safety

- WhatsApp integration uses the unofficial Baileys WhatsApp Web library, not the official WhatsApp Business API. Account restrictions or service interruptions are possible; use at your own risk.
- This is an early implementation. Test each feature with a secondary WhatsApp account/group before relying on it.
- AI-generated Shayari is sent as the image caption. The current build does not burn text into the photo pixels.
- Auto Reply uses a basic text/format heuristic to identify Shayari-like posts; it is not OCR and may miss image-only posts or misclassify text.
- The 3-in-10 Auto Reply rule is process-memory based and resets when the server restarts.
- Folder selection depends on browser support for directory uploads.
- Termux/Android battery management may stop the server; continuous 24/7 uptime is not guaranteed.
- Keep the dashboard local. Do not expose it to the public internet without additional hardening, HTTPS, rate limiting, and review.
- Never commit .env, data/, users/, WhatsApp session files, passwords, or API keys.