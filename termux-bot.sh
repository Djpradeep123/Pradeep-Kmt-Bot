#!/data/data/com.termux/files/usr/bin/bash
set -u
BOT_DIR="$HOME/Pradeep-Kmt-Bot"
PID_FILE="$BOT_DIR/.bot.pid"
LOG_DIR="$BOT_DIR/logs"
LOG_FILE="$LOG_DIR/termux.log"
mkdir -p "$LOG_DIR"

is_running() {
  [ -f "$PID_FILE" ] || return 1
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}

start_bot() {
  if is_running; then
    echo "PRADEEP KMT BOT is already running (PID $(cat "$PID_FILE"))."
    return
  fi
  rm -f "$PID_FILE"
  cd "$BOT_DIR" || exit 1
  nohup node server.js >> "$LOG_FILE" 2>&1 </dev/null &
  echo $! > "$PID_FILE"
  sleep 2
  if is_running; then
    echo "BOT STARTED • Dashboard: http://127.0.0.1:3000"
    echo "Live logs: bot logs"
  else
    rm -f "$PID_FILE"
    echo "Bot did not stay running. Recent logs:"
    tail -n 35 "$LOG_FILE"
    return 1
  fi
}

stop_bot() {
  if ! is_running; then
    rm -f "$PID_FILE"
    echo "Bot is not running."
    return
  fi
  local pid
  pid="$(cat "$PID_FILE")"
  kill "$pid" 2>/dev/null || true
  for _ in 1 2 3 4 5; do
    kill -0 "$pid" 2>/dev/null || break
    sleep 1
  done
  kill -9 "$pid" 2>/dev/null || true
  rm -f "$PID_FILE"
  echo "BOT STOPPED."
}

show_status() {
  if is_running; then
    echo "● BOT ONLINE • PID $(cat "$PID_FILE")"
    echo "Dashboard: http://127.0.0.1:3000"
  else
    rm -f "$PID_FILE"
    echo "● BOT OFFLINE"
  fi
}

update_bot() {
  local was_running=0
  is_running && was_running=1
  [ "$was_running" -eq 1 ] && stop_bot
  cd "$BOT_DIR" || exit 1
  echo "Updating from GitHub..."
  git pull --ff-only || { echo "Update failed. Local files were not reset."; return 1; }
  echo "Checking dependencies..."
  npm install || { echo "Dependency installation failed."; return 1; }
  echo "UPDATE COMPLETE."
  [ "$was_running" -eq 1 ] && start_bot
}

case "${1:-menu}" in
  start) start_bot ;;
  stop) stop_bot ;;
  restart) stop_bot; start_bot ;;
  status) show_status ;;
  logs) touch "$LOG_FILE"; tail -n 80 -f "$LOG_FILE" ;;
  update) update_bot ;;
  menu|help|-h|--help)
    echo "PRADEEP KMT BOT CONTROL"
    echo "bot start   - Start bot"
    echo "bot stop    - Stop bot"
    echo "bot restart - Restart bot"
    echo "bot update  - GitHub pull + npm install (restarts if it was running)"
    echo "bot status  - Check status"
    echo "bot logs    - Live logs"
    ;;
  *) echo "Unknown command. Use: bot"; exit 2 ;;
esac
