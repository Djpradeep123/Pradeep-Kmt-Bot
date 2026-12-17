from pathlib import Path
from datetime import datetime
import shutil

p = Path("server.js")
s = p.read_text()

start = "// TELEGRAM INLINE DASHBOARD · Admin-only control"
end = "// END TELEGRAM INLINE DASHBOARD"

if start not in s or end not in s:
    raise SystemExit("ERROR: Telegram block markers not found. No changes made.")

backup = p.with_name("server.js.backup-before-telegram-menu-" + datetime.now().strftime("%Y%m%d-%H%M%S"))
shutil.copy2(p, backup)

block = r'''
// TELEGRAM INLINE DASHBOARD · Admin-only control
const telegramOffset = { value: 0 };
let telegramPolling = false;

async function telegramApi(method, payload = {}) {
 const token = process.env.TELEGRAM_BOT_TOKEN || "";
 if (!token) throw new Error("Telegram token is not configured.");
 const response = await fetch("https://api.telegram.org/bot"+token+"/"+method,{
  method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify(payload),signal:AbortSignal.timeout(35000)
 });
 const result = await response.json();
 if (!response.ok || !result.ok) throw new Error(result.description || "Telegram API request failed.");
 return result.result;
}

function telegramAdminAllowed(from,chat) {
 return String(from?.id||"")===String(process.env.TELEGRAM_ADMIN_ID||"") && chat?.type==="private";
}
function telegramOwner() {
 return readStore().users.find(u=>u.role==="admin"&&u.enabled);
}
function telegramYes(v){return v?"ON 🟢":"OFF 🔴";}

async function telegramGetGroups(uid) {
 const sock=sockets.get(uid);
 if(!sock?.user) return [];
 const raw=await getParticipatingGroups(uid,sock);
 return Object.entries(raw||{}).map(([id,g])=>({
  id,name:g.subject||g.name||"WhatsApp group",
  participants:Array.isArray(g.participants)?g.participants.length:0
 })).sort((a,b)=>a.name.localeCompare(b.name));
}

async function telegramBuildView(uid,page="main",pageNo=0) {
 const d=readData(uid),settings=d.settings||{},post=settings.autoPosting||{},reply=settings.autoReply||{};
 const status=await getStatus(uid);
 const photoCount=fs.readdirSync(galleryDir(uid)).filter(n=>/\.(png|jpe?g|webp)$/i.test(n)).length;
 const shayariCount=Array.isArray(d.shayari)?d.shayari.length:0;
 const jokeCount=Array.isArray(d.jokes)?d.jokes.length:0;
 const groupsPage=async(kind)=>{
  const groups=await telegramGetGroups(uid);
  const selected=kind==="auto"?(post.groupIds||[]):(reply.groupIds||[]);
  const size=8,total=Math.max(1,Math.ceil(groups.length/size));
  const pageIndex=Math.max(0,Math.min(Number(pageNo)||0,total-1));
  const slice=groups.slice(pageIndex*size,(pageIndex+1)*size);
  const rows=slice.map(g=>[{
   text:(selected.includes(g.id)?"✅ ":"⬜ ")+g.name.slice(0,35),
   callback_data:"grp:"+kind+":"+groups.indexOf(g)
  }]);
  const nav=[];
  if(pageIndex>0)nav.push({text:"⬅️ Previous",callback_data:"nav:groups:"+kind+":"+(pageIndex-1)});
  if(pageIndex+1<total)nav.push({text:"Next ➡️",callback_data:"nav:groups:"+kind+":"+(pageIndex+1)});
  if(nav.length)rows.push(nav);
  rows.push([{text:"🔄 Refresh Groups",callback_data:"nav:groups:"+kind+":"+pageIndex}]);
  rows.push([{text:"⬅️ Main Menu",callback_data:"nav:main"}]);
  return {
   text:"👥 "+(kind==="auto"?"AUTO POSTING GROUPS":"AUTO REPLY GROUPS")+
    "\n\nSelected: "+selected.length+"\nAvailable: "+groups.length+
    "\nPage: "+(pageIndex+1)+"/"+total+
    "\n\nTap a group to select or unselect it.",
   keyboard:rows
  };
 };

 if(page==="main") return {
  text:[
   "🤖 PRADEEP KMT DASHBOARD","",
   "WhatsApp: "+(status.connected?"Connected 🟢":status.connecting?"Connecting 🟡":"Disconnected 🔴"),
   "Number: "+(status.phone||"Not connected"),"",
   "Manual Posting: "+telegramYes(!!post.manualEnabled),
   "AI Posting: "+telegramYes(!!post.aiEnabled),
   "Auto Reply: "+telegramYes(!!reply.enabled),
   "Watermark: "+telegramYes(!!settings.watermarkEnabled),"",
   "🌹 Shayari: "+shayariCount,
   "😂 Jokes: "+jokeCount,
   "🖼️ Gallery Photos: "+photoCount
  ].join("\n"),
  keyboard:[
   [{text:"📱 WhatsApp",callback_data:"nav:whatsapp"},{text:"📤 Posting",callback_data:"nav:posting"}],
   [{text:"👥 Groups",callback_data:"nav:groups:auto:0"},{text:"💬 Auto Reply",callback_data:"nav:reply"}],
   [{text:"📚 Content",callback_data:"nav:content"},{text:"🖼️ Gallery",callback_data:"nav:gallery"}],
   [{text:"⚙️ Bot Settings",callback_data:"nav:settings"}],
   [{text:"🔄 Refresh",callback_data:"nav:main"}]
  ]
 };
 if(page==="whatsapp") return {
  text:"📱 WHATSAPP STATUS\n\nStatus: "+(status.connected?"Connected 🟢":status.connecting?"Connecting 🟡":"Disconnected 🔴")+
   "\nNumber: "+(status.phone||"Not connected")+
   "\n\nPairing and disconnect controls will be added after the current connection flow is verified.",
  keyboard:[[{text:"🔄 Refresh",callback_data:"nav:whatsapp"}],[{text:"⬅️ Main Menu",callback_data:"nav:main"}]]
 };
 if(page==="posting") return {
  text:"📤 POSTING CONTROLS\n\nManual Posting: "+telegramYes(!!post.manualEnabled)+
   "\nAI Posting: "+telegramYes(!!post.aiEnabled)+
   "\nPosting Gap: "+(Number(post.intervalSeconds)||0)+" seconds"+
   "\nSelected Groups: "+(post.groupIds||[]).length,
  keyboard:[
   [{text:post.manualEnabled?"⏹ Manual OFF":"▶ Manual ON",callback_data:"toggle:manual"}],
   [{text:post.aiEnabled?"⏹ AI OFF":"🤖 AI ON",callback_data:"toggle:ai"}],
   [{text:"👥 Select Posting Groups",callback_data:"nav:groups:auto:0"}],
   [{text:"⬅️ Main Menu",callback_data:"nav:main"}]
  ]
 };
 if(page==="reply") return {
  text:"💬 AUTO REPLY\n\nStatus: "+telegramYes(!!reply.enabled)+
   "\nSelected Groups: "+(reply.groupIds||[]).length+
   "\nComments: "+(Array.isArray(reply.comments)?reply.comments.length:0),
  keyboard:[
   [{text:reply.enabled?"⏹ Auto Reply OFF":"▶ Auto Reply ON",callback_data:"toggle:reply"}],
   [{text:"👥 Select Reply Groups",callback_data:"nav:groups:reply:0"}],
   [{text:"⬅️ Main Menu",callback_data:"nav:main"}]
  ]
 };
 if(page==="content") return {
  text:"📚 CONTENT LIBRARY\n\n🌹 Shayari: "+shayariCount+
   "\n😂 Jokes: "+jokeCount+
   "\n\nContent import and editing remain available in the Website Dashboard.",
  keyboard:[[{text:"🔄 Refresh",callback_data:"nav:content"}],[{text:"⬅️ Main Menu",callback_data:"nav:main"}]]
 };
 if(page==="gallery") return {
  text:"🖼️ PHOTO GALLERY\n\nTotal Photos: "+photoCount+
   "\n\nPhoto import and deletion remain available in the Website Dashboard.",
  keyboard:[[{text:"🔄 Refresh",callback_data:"nav:gallery"}],[{text:"⬅️ Main Menu",callback_data:"nav:main"}]]
 };
 if(page==="settings") return {
  text:"⚙️ BOT SETTINGS\n\nWatermark: "+telegramYes(!!settings.watermarkEnabled)+
   "\nWatermark Text: "+(settings.watermark||"Pradeep kmt")+
   "\n\nGemini Keys: "+(Array.isArray(settings.geminiApiKeys)?settings.geminiApiKeys.length:0),
  keyboard:[
   [{text:settings.watermarkEnabled?"🔴 Watermark OFF":"🟢 Watermark ON",callback_data:"toggle:watermark"}],
   [{text:"⬅️ Main Menu",callback_data:"nav:main"}]
  ]
 };
 if(page.startsWith("groups:")) return groupsPage(page.split(":")[1]||"auto");
 return {text:"Dashboard",keyboard:[[{text:"⬅️ Main Menu",callback_data:"nav:main"}]]};
}

async function telegramShowDashboard(chatId,uid,messageId=null,page="main",pageNo=0) {
 const view=await telegramBuildView(uid,page,pageNo);
 const payload={chat_id:chatId,text:view.text,reply_markup:{inline_keyboard:view.keyboard}};
 if(messageId) {
  try {
   await telegramApi("editMessageText",{...payload,message_id:messageId});
   return;
  } catch(e) {
   if(String(e.message).includes("message is not modified"))return;
  }
 }
 await telegramApi("sendMessage",payload);
}

async function telegramHandleUpdate(update) {
 if(update.callback_query) {
  const q=update.callback_query,chat=q.message?.chat;
  if(!telegramAdminAllowed(q.from,chat)) {
   await telegramApi("answerCallbackQuery",{callback_query_id:q.id,text:"Not authorized."});return;
  }
  const owner=telegramOwner();
  if(!owner){await telegramApi("answerCallbackQuery",{callback_query_id:q.id,text:"Admin unavailable."});return;}
  const uid=owner.id,action=String(q.data||"");
  await telegramApi("answerCallbackQuery",{callback_query_id:q.id});
  let page="main",pageNo=0;

  if(action==="toggle:manual"||action==="toggle:ai") {
   const d=readData(uid);d.settings=d.settings||{};
   const cfg=d.settings.autoPosting=d.settings.autoPosting||{};
   const field=action==="toggle:manual"?"manualEnabled":"aiEnabled";
   cfg[field]=!cfg[field];cfg.enabled=!!cfg.manualEnabled||!!cfg.aiEnabled;
   if(cfg[field]) {
    delete cfg[field==="manualEnabled"?"manualStopReason":"aiStopReason"];
    delete cfg[field==="manualEnabled"?"manualStoppedAt":"aiStoppedAt"];
   }
   writeData(uid,d);resetScheduler(uid,!!cfg[field]);page="posting";
  } else if(action==="toggle:reply") {
   const d=readData(uid);d.settings=d.settings||{};
   d.settings.autoReply=d.settings.autoReply||{};
   d.settings.autoReply.enabled=!d.settings.autoReply.enabled;
   writeData(uid,d);page="reply";
  } else if(action==="toggle:watermark") {
   const d=readData(uid);d.settings=d.settings||{};
   d.settings.watermarkEnabled=!d.settings.watermarkEnabled;
   writeData(uid,d);page="settings";
  } else if(action.startsWith("nav:groups:")) {
   const a=action.split(":");page="groups:"+a[2];pageNo=Number(a[3])||0;
  } else if(action.startsWith("grp:")) {
   const a=action.split(":");const kind=a[1],index=Number(a[2]);
   if(!["auto","reply"].includes(kind)||!Number.isInteger(index)||index<0)throw new Error("Invalid group selection.");
   const groups=await telegramGetGroups(uid),group=groups[index];
   if(!group)throw new Error("Group list changed. Refresh groups and try again.");
   const d=readData(uid);d.settings=d.settings||{};
   const target=kind==="auto"?"autoPosting":"autoReply";
   const cfg=d.settings[target]=d.settings[target]||{};
   cfg.groupIds=Array.isArray(cfg.groupIds)?cfg.groupIds:[];
   cfg.groupIds=cfg.groupIds.includes(group.id)?cfg.groupIds.filter(x=>x!==group.id):[...cfg.groupIds,group.id];
   writeData(uid,d);
   if(kind==="auto")resetScheduler(uid);
   page="groups:"+kind;
  } else if(action.startsWith("nav:")) {
   page=action.slice(4);
  }
  await telegramShowDashboard(chat.id,uid,q.message?.message_id||null,page,pageNo);
  return;
 }

 const msg=update.message;
 if(!msg||!msg.chat)return;
 if(!telegramAdminAllowed(msg.from,msg.chat)) {
  if(msg.chat.type==="private")await telegramApi("sendMessage",{chat_id:msg.chat.id,text:"Access denied."});
  return;
 }
 const command=String(msg.text||"").trim().split(/\s+/)[0].toLowerCase();
 if(command==="/start"||command==="/menu") {
  const owner=telegramOwner();
  if(!owner){await telegramApi("sendMessage",{chat_id:msg.chat.id,text:"Admin account unavailable."});return;}
  await telegramShowDashboard(msg.chat.id,owner.id);
 }
}

async function startTelegramDashboard() {
 if(telegramPolling)return;
 if(!process.env.TELEGRAM_BOT_TOKEN||!/^\d+$/.test(process.env.TELEGRAM_ADMIN_ID||"")) {
  termLog("WARN","Telegram dashboard disabled · token or admin ID missing.");return;
 }
 telegramPolling=true;
 try {
  const bot=await telegramApi("getMe");
  termLog("OK","Telegram dashboard connected · @"+bot.username);
 } catch(e) {
  telegramPolling=false;termLog("ERROR","Telegram startup failed · "+e.message);return;
 }
 while(telegramPolling) {
  try {
   const updates=await telegramApi("getUpdates",{
    offset:telegramOffset.value,timeout:25,allowed_updates:["message","callback_query"]
   });
   for(const update of updates) {
    telegramOffset.value=update.update_id+1;
    try{await telegramHandleUpdate(update);}
    catch(e){termLog("WARN","Telegram update failed · "+e.message);}
   }
  } catch(e) {
   termLog("WARN","Telegram polling error · "+e.message);
   await new Promise(resolve=>setTimeout(resolve,5000));
  }
 }
}
// END TELEGRAM INLINE DASHBOARD
'''

new = s[:s.index(start)] + block + s[s.index(end)+len(end):]
p.write_text(new)
print("PATCH APPLIED")
print("Backup:", backup.name)
