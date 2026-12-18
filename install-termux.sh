#!/data/data/com.termux/files/usr/bin/bash
set -e
BOT_DIR="$HOME/Pradeep-Kmt-Bot"
BASHRC="$HOME/.bashrc"
if [ ! -f "$BOT_DIR/termux-bot.sh" ]; then
  echo "termux-bot.sh not found. First update/clone Pradeep-Kmt-Bot."
  exit 1
fi
chmod +x "$BOT_DIR/termux-bot.sh"
LINE='bot() { bash "$HOME/Pradeep-Kmt-Bot/termux-bot.sh" "$@"; }'
touch "$BASHRC"
if ! grep -Fq 'termux-bot.sh' "$BASHRC"; then
  printf '\n%s\n' "$LINE" >> "$BASHRC"
fi
echo "Installed. Close and reopen Termux, then use: bot"
