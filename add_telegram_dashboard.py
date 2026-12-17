from pathlib import Path
from datetime import datetime
import shutil

p = Path("server.js")
s = p.read_text()

marker = "app.listen(PORT,()=>{"
startup = 'restoreSavedSessions().catch(e=>termLog("ERROR","Saved session restore failed · "+e.message));'

if s.count(marker) != 1:
    raise SystemExit("STOP: app.listen marker missing or duplicated.")
if s.count(startup) != 1:
    raise SystemExit("STOP: startup marker missing or duplicated.")
if "TELEGRAM INLINE DASHBOARD" in s:
    raise SystemExit("STOP: Telegram patch already exists.")

code = r'''
// TELEGRAM INLINE DASHBOARD · Admin-only control
const telegramOffset = { value: 0 };
let telegramPolling = false;

async function telegramApi(method, payload = {}) {
 const token = process.env.TELEGRAM_BOT_TOKEN || "";
 if (!token) throw new Error("Telegram token is not configured.");
 const response = await fetch("https://api.telegram.org/bot"+token+"/"+method, {
  method:"POST",
  headers:{"content-type":"application/json"},
  body:JSON.stringify(payload),
  signal:AbortSignal.timeout(35000)
 });
 const result = await response.json();
 if (!response.ok || !result.ok) throw new Error(result.description || "Telegram API request failed.");
 return result.result;
}

function telegramAdminAllowed(from, chat) {
 return String(from?.id || "") === String(process.env.TELEGRAM_ADMIN_ID || "")
  && chat?.type === "private";
}

function telegramOwner() {
 return readStore().users.find(u => u.role === "admin" && u.enabled);
}

async function telegramDashboard(uid) {
 const status = await getStatus(uid);
 const data = readData(uid);
 const cfg = data.settings?.autoPosting || {};
 const yes = v => v ? "ON 🟢" : "OFF 🔴";
 const text = [
  "🤖 PRADEEP KMT DASHBOARD",
  "",
  "WhatsApp: " + (status.connected ? "Connected 🟢" : status.connecting ? "Connecting 🟡" : "Disconnected 🔴"),
  "Number: " + (status.phone || "Not connected"),
  "",
  "Manual Posting: " + yes(!!cfg.manualEnabled),
  "AI Posting: " + yes(!!cfg.aiEnabled),
  "",
  "Choose a control below."
 ].join("\n");

 return {
  text,
  reply_markup:{
   inline_keyboard:[
    [{text:"🔄 Refresh",callback_data:"dashboard:refresh"}],
    [
     {text:cfg.manualEnabled ? "⏹ Manual OFF" : "▶ Manual ON",callback_data:"toggle:manual"},
     {text:cfg.aiEnabled ? "⏹ AI OFF" : "🤖 AI ON",callback_data:"toggle:ai"}
    ]
   ]
  }
 };
}

async function telegramShowDashboard(chatId, uid, messageId = null) {
 const view = await telegramDashboard(uid);
 if (messageId) {
  try {
   await telegramApi("editMessageText",{
    chat_id:chatId,
    message_id:messageId,
    text:view.text,
    reply_markup:view.reply_markup
   });
   return;
  } catch(e) {
   if (!String(e.message).includes("message is not modified")) throw e;
   return;
  }
 }
 await telegramApi("sendMessage",{
  chat_id:chatId,
  text:view.text,
  reply_markup:view.reply_markup
 });
}

async function telegramHandleUpdate(update) {
 if (update.callback_query) {
  const q = update.callback_query;
  const chat = q.message?.chat;
  if (!telegramAdminAllowed(q.from, chat)) {
   await telegramApi("answerCallbackQuery",{callback_query_id:q.id,text:"Not authorized."});
   return;
  }
  const owner = telegramOwner();
  if (!owner) {
   await telegramApi("answerCallbackQuery",{callback_query_id:q.id,text:"Admin account unavailable."});
   return;
  }
  const uid = owner.id;
  const action = String(q.data || "");
  await telegramApi("answerCallbackQuery",{callback_query_id:q.id});
  if (action === "toggle:manual" || action === "toggle:ai") {
   const data = readData(uid);
   data.settings = data.settings || {};
   const cfg = data.settings.autoPosting = data.settings.autoPosting || {};
   const field = action === "toggle:manual" ? "manualEnabled" : "aiEnabled";
   cfg[field] = !cfg[field];
   cfg.enabled = !!cfg.manualEnabled || !!cfg.aiEnabled;
   if (cfg[field]) {
    if (field === "manualEnabled") {
     delete cfg.manualStopReason;
     delete cfg.manualStoppedAt;
    } else {
     delete cfg.aiStopReason;
     delete cfg.aiStoppedAt;
    }
   }
   writeData(uid,data);
   resetScheduler(uid,!!cfg[field]);
  }
  await telegramShowDashboard(chat.id,uid,q.message?.message_id || null);
  return;
 }

 const msg = update.message;
 if (!msg || !msg.chat) return;
 if (!telegramAdminAllowed(msg.from,msg.chat)) {
  if (msg.chat.type === "private") {
   await telegramApi("sendMessage",{chat_id:msg.chat.id,text:"Access denied."});
  }
  return;
 }
 const command = String(msg.text || "").trim().split(/\s+/)[0].toLowerCase();
 if (command === "/start" || command === "/menu") {
  const owner = telegramOwner();
  if (!owner) {
   await telegramApi("sendMessage",{chat_id:msg.chat.id,text:"Admin account is not available."});
   return;
  }
  await telegramShowDashboard(msg.chat.id,owner.id);
 }
}

async function startTelegramDashboard() {
 if (telegramPolling) return;
 if (!process.env.TELEGRAM_BOT_TOKEN || !/^\d+$/.test(process.env.TELEGRAM_ADMIN_ID || "")) {
  termLog("WARN","Telegram dashboard disabled · token or admin ID missing.");
  return;
 }
 telegramPolling = true;
 try {
  const bot = await telegramApi("getMe");
  termLog("OK","Telegram dashboard connected · @"+bot.username);
 } catch(e) {
  telegramPolling = false;
  termLog("ERROR","Telegram startup failed · "+e.message);
  return;
 }

 while (telegramPolling) {
  try {
   const updates = await telegramApi("getUpdates",{
    offset:telegramOffset.value,
    timeout:25,
    allowed_updates:["message","callback_query"]
   });
   for (const update of updates) {
    telegramOffset.value = update.update_id + 1;
    try {
     await telegramHandleUpdate(update);
    } catch(e) {
     termLog("WARN","Telegram update failed · "+e.message);
    }
   }
  } catch(e) {
   termLog("WARN","Telegram polling error · "+e.message);
   await new Promise(resolve => setTimeout(resolve,5000));
  }
 }
}
// END TELEGRAM INLINE DASHBOARD
'''

backup = Path("server.js.backup-before-telegram-" + datetime.now().strftime("%Y%m%d-%H%M%S"))
shutil.copy2(p,backup)

s = s.replace(marker, code + "\n" + marker, 1)
s = s.replace(startup, startup + '\n  startTelegramDashboard().catch(e=>termLog("ERROR","Telegram dashboard stopped · "+e.message));', 1)

p.write_text(s)
print("PATCH APPLIED")
print("Backup:", backup)
