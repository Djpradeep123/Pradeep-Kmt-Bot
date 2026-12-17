from pathlib import Path
from datetime import datetime
import shutil

p = Path("server.js")
s = p.read_text()

backup = p.with_name("server.js.backup-before-telegram-import-" + datetime.now().strftime("%Y%m%d-%H%M%S"))

if "// TELEGRAM INLINE DASHBOARD · Admin-only control" not in s:
    raise SystemExit("Telegram block not found. No changes made.")

if "telegramImportModes" in s:
    raise SystemExit("Import upgrade already appears installed. No changes made.")

shutil.copy2(p, backup)

# 1. Add import-mode storage
needle = 'const telegramOffset = { value: 0 };'
s = s.replace(needle, needle + '\nconst telegramImportModes = new Map();', 1)

# 2. Put direct controls on the main menu
old = '''   [{text:"⚙️ Bot Settings",callback_data:"nav:settings"}],
   [{text:"🔄 Refresh",callback_data:"nav:main"}]'''

new = '''   [{text:post.manualEnabled?"⏹ Manual OFF":"▶ Manual ON",callback_data:"toggle:manual"},
    {text:post.aiEnabled?"⏹ AI OFF":"🤖 AI ON",callback_data:"toggle:ai"}],
   [{text:reply.enabled?"⏹ Reply OFF":"💬 Reply ON",callback_data:"toggle:reply"},
    {text:settings.watermarkEnabled?"🔴 Watermark OFF":"🟢 Watermark ON",callback_data:"toggle:watermark"}],
   [{text:"🌹 Add Shayari",callback_data:"import:shayari"},
    {text:"😂 Add Jokes",callback_data:"import:jokes"}],
   [{text:"🖼️ Import Photos",callback_data:"import:photo"},
    {text:"📄 Import TXT/CSV",callback_data:"import:file"}],
   [{text:"⚙️ Bot Settings",callback_data:"nav:settings"}],
   [{text:"🔄 Refresh",callback_data:"nav:main"}]'''

if old not in s:
    raise SystemExit("Main menu keyboard pattern not found. No changes made.")
s = s.replace(old, new, 1)

# 3. Update toggle callbacks to return to main menu
s = s.replace('writeData(uid,d);resetScheduler(uid,!!cfg[field]);page="posting";',
              'writeData(uid,d);resetScheduler(uid,!!cfg[field]);page="main";', 1)
s = s.replace('writeData(uid,d);page="reply";',
              'writeData(uid,d);page="main";', 1)
s = s.replace('writeData(uid,d);page="settings";',
              'writeData(uid,d);page="main";', 1)

# 4. Insert Telegram import helpers before update handler
marker = 'async function telegramHandleUpdate(update) {'
helpers = r'''
async function telegramDownloadFile(fileId) {
 const info=await telegramApi("getFile",{file_id:fileId});
 const token=process.env.TELEGRAM_BOT_TOKEN;
 const url="https://api.telegram.org/file/bot"+token+"/"+info.file_path;
 const response=await fetch(url,{signal:AbortSignal.timeout(45000)});
 if(!response.ok)throw new Error("Telegram file download failed.");
 const declared=Number(response.headers.get("content-length")||0);
 if(declared>8*1024*1024)throw new Error("File must be under 8 MB.");
 const buffer=Buffer.from(await response.arrayBuffer());
 if(!buffer.length||buffer.length>8*1024*1024)throw new Error("File is empty or larger than 8 MB.");
 return buffer;
}

async function telegramAddContent(uid,type,entries) {
 if(!["shayari","jokes"].includes(type))throw new Error("Invalid content type.");
 const d=readData(uid);
 d[type]=Array.isArray(d[type])?d[type]:[];
 const existing=new Set(d[type].map(x=>String(x.text||"").trim()).filter(Boolean));
 let added=0,duplicates=0;
 for(const raw of entries.slice(0,1000)) {
  const text=String(raw||"").trim();
  if(!text)continue;
  if(existing.has(text)){duplicates++;continue;}
  d[type].push({id:id(),text,createdAt:new Date().toISOString()});
  existing.add(text);added++;
 }
 if(added)writeData(uid,d);
 return {added,duplicates};
}

async function telegramImportPhoto(uid,fileId) {
 const raw=await telegramDownloadFile(fileId);
 const normalized=await normalizeWhatsAppImage(raw);
 const digest=crypto.createHash("sha256").update(normalized).digest("hex");
 const dir=galleryDir(uid);
 for(const name of fs.readdirSync(dir)) {
  try {
   const existing=fs.readFileSync(path.join(dir,name));
   if(crypto.createHash("sha256").update(existing).digest("hex")===digest)
    return {duplicate:true};
  } catch {}
 }
 const name=crypto.randomUUID()+".jpg";
 fs.writeFileSync(path.join(dir,name),normalized,{flag:"wx"});
 const d=readData(uid);
 d.settings=d.settings||{};
 d.settings.photoCategories=d.settings.photoCategories||{};
 d.settings.photoCategories[name]="other";
 writeData(uid,d);
 return {added:true,name};
}

async function telegramProcessImportMessage(msg,uid) {
 const chatId=msg.chat.id;
 const mode=telegramImportModes.get(String(chatId));
 if(!mode)return false;

 try {
  if(mode==="photo") {
   if(!Array.isArray(msg.photo)||!msg.photo.length) {
    await telegramApi("sendMessage",{chat_id:chatId,text:"🖼️ अब फोटो भेजें। एक बार में एक फोटो भेजें।"});
    return true;
   }
   const photo=msg.photo[msg.photo.length-1];
   const result=await telegramImportPhoto(uid,photo.file_id);
   await telegramApi("sendMessage",{chat_id:chatId,text:result.duplicate?
    "⚠️ यह फोटो पहले से Gallery में मौजूद है।":
    "✅ फोटो Gallery में सेव हो गई।"});
   return true;
  }

  if(mode==="file") {
   if(!msg.document) {
    await telegramApi("sendMessage",{chat_id:chatId,text:"📄 कृपया TXT या CSV फाइल भेजें।"});
    return true;
   }
   const name=String(msg.document.file_name||"").toLowerCase();
   if(!/\.(txt|csv)$/.test(name)) {
    await telegramApi("sendMessage",{chat_id:chatId,text:"❌ अभी केवल TXT और CSV फाइल समर्थित हैं।"});
    return true;
   }
   const buffer=await telegramDownloadFile(msg.document.file_id);
   const raw=buffer.toString("utf8");
   const result=classifyPastedContent(raw);
   const a=await telegramAddContent(uid,"shayari",result.shayari);
   const b=await telegramAddContent(uid,"jokes",result.jokes);
   telegramImportModes.delete(String(chatId));
   await telegramApi("sendMessage",{chat_id:chatId,text:
    "📄 IMPORT REPORT\n\n🌹 Shayari Added: "+a.added+
    "\n😂 Jokes Added: "+b.added+
    "\n♻️ Duplicates: "+(a.duplicates+b.duplicates)+
    "\n\n✅ Import complete."});
   return true;
  }

  if(mode==="shayari"||mode==="jokes") {
   if(typeof msg.text!=="string"||!msg.text.trim()) {
    await telegramApi("sendMessage",{chat_id:chatId,text:"कृपया टेक्स्ट मैसेज भेजें।"});
    return true;
   }
   const entries=splitContentEntries(msg.text);
   const result=await telegramAddContent(uid,mode,entries);
   await telegramApi("sendMessage",{chat_id:chatId,text:
    "✅ "+(mode==="shayari"?"SHAYARI":"JOKES")+" IMPORT REPORT\n\n"+
    "Added: "+result.added+"\nDuplicates: "+result.duplicates+
    "\n\nऔर जोड़ने के लिए अगला मैसेज भेजें।"});
   return true;
  }
 } catch(e) {
  await telegramApi("sendMessage",{chat_id:chatId,text:"❌ Import failed: "+String(e.message||e).slice(0,300)});
  return true;
 }
 return false;
}

'''
if marker not in s:
    raise SystemExit("Telegram handler marker not found. No changes made.")
s = s.replace(marker, helpers + marker, 1)

# 5. Add import button handling inside callback handler
needle = '  let page="main",pageNo=0;'
replacement = '''  let page="main",pageNo=0;
  if(action.startsWith("import:")) {
   const mode=action.slice(7);
   if(!["shayari","jokes","photo","file"].includes(mode))throw new Error("Invalid import mode.");
   telegramImportModes.set(String(chat.id),mode);
   const prompts={
    shayari:"🌹 Shayari Import Mode चालू है। अब अपनी Shayari भेजें। कई Shayari भी भेज सकते हैं।",
    jokes:"😂 Jokes Import Mode चालू है। अब अपने Jokes भेजें।",
    photo:"🖼️ Photo Import Mode चालू है। अब फोटो भेजें। एक बार में एक फोटो भेजें।",
    file:"📄 File Import Mode चालू है। अब TXT या CSV फाइल भेजें।"
   };
   await telegramApi("sendMessage",{chat_id:chat.id,text:prompts[mode]});
   await telegramShowDashboard(chat.id,uid,q.message?.message_id||null,"main");
   return;
  }'''
if needle not in s:
    raise SystemExit("Callback insertion point not found. No changes made.")
s = s.replace(needle,replacement,1)

# 6. Process incoming admin messages/documents/photos before /start handling
needle = ' const command=String(msg.text||"").trim().split(/\\s+/)[0].toLowerCase();'
replacement = ''' const owner=telegramOwner();
 if(owner && await telegramProcessImportMessage(msg,owner.id))return;
 const command=String(msg.text||"").trim().split(/\\s+/)[0].toLowerCase();'''
if needle not in s:
    raise SystemExit("Message handler insertion point not found. No changes made.")
s = s.replace(needle,replacement,1)

p.write_text(s)
print("PATCH APPLIED")
print("Backup:",backup.name)
