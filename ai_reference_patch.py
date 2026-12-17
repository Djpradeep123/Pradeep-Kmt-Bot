from pathlib import Path
from datetime import datetime
import subprocess
import sys

p = Path("server.js")
s = p.read_text()

def count_once(token, label):
    n = s.count(token)
    if n != 1:
        raise SystemExit(f"STOP: {label}: found {n}, expected exactly 1. No changes made.")

# Verify all anchors before modifying anything.
count_once('const telegramPendingGeminiKeys = new Map();', 'Telegram state')
count_once('[{text:"🔑 Gemini API Keys",callback_data:"nav:gemini"}],', 'Main menu')
count_once('if(page==="gemini")', 'Gemini page')
count_once('if(action==="gemini:add")', 'Callback handler')
count_once('if(owner && await telegramProcessImportMessage(msg,owner.id))return;', 'Message handler')

def insert_before(token, addition):
    global s
    s = s.replace(token, addition + token, 1)

# 1. Pending reference state
s = s.replace(
    'const telegramPendingGeminiKeys = new Map();',
    'const telegramPendingGeminiKeys = new Map();\nconst telegramPendingAiReference = new Map();',
    1
)

# 2. Main menu button
s = s.replace(
    '[{text:"🔑 Gemini API Keys",callback_data:"nav:gemini"}],',
    '[{text:"🎨 AI Photo Content",callback_data:"nav:ai-content"}],\n   [{text:"🔑 Gemini API Keys",callback_data:"nav:gemini"}],',
    1
)

# 3. AI content page
ai_page = r'''
if(page==="ai-content") {
  const cfg=settings.autoPosting||{};
  const mode=["shayari","jokes","mix"].includes(cfg.aiContentMode)?cfg.aiContentMode:"mix";
  const modeName={shayari:"🌹 Only Shayari",jokes:"😂 Only Jokes",mix:"🌹😂 Mix Mode"}[mode];
  const reference=String(cfg.aiReferenceFormat||"").trim();
  return {
   text:[
    "🎨 AI PHOTO CONTENT SETTINGS","",
    "Current Mode: "+modeName,
    "Reference: "+(reference?"✅ Active":"❌ Not Set"),
    "",
    "Gallery की पोस्ट होने वाली फोटो ही मुख्य आधार होगी।",
    "Reference केवल लिखने का Format सिखाएगा।",
    "नया Reference सफलतापूर्वक सेव होने पर पुराना Replace होगा।",
    "",
    reference?"Saved Format:\n"+reference.slice(0,900):"अभी कोई Reference Format सेव नहीं है।"
   ].join("\n"),
   keyboard:[
    [{text:mode==="shayari"?"✅ Only Shayari":"🌹 Only Shayari",callback_data:"ai:mode:shayari"}],
    [{text:mode==="jokes"?"✅ Only Jokes":"😂 Only Jokes",callback_data:"ai:mode:jokes"}],
    [{text:mode==="mix"?"✅ Mix Mode":"🌹😂 Mix Mode",callback_data:"ai:mode:mix"}],
    [{text:"📝 Set Text Reference",callback_data:"ai:reference:text"}],
    [{text:"📷 Set Screenshot Reference",callback_data:"ai:reference:photo"}],
    [{text:"🗑️ Clear Reference",callback_data:"ai:reference:clear"}],
    [{text:"🔄 Refresh",callback_data:"nav:ai-content"}],
    [{text:"⬅️ Main Menu",callback_data:"nav:main"}]
   ]
  };
}
'''
insert_before('if(page==="gemini")', ai_page)

# 4. Callback actions
actions = r'''
if(action.startsWith("ai:mode:")) {
  const selected=action.slice("ai:mode:".length);
  if(!["shayari","jokes","mix"].includes(selected))throw new Error("Invalid AI content mode.");
  const d=readData(uid);d.settings=d.settings||{};
  const cfg=d.settings.autoPosting=d.settings.autoPosting||{};
  cfg.aiContentMode=selected;
  if(selected==="mix")cfg.aiCaptionTurn="shayari";
  writeData(uid,d);
  page="ai-content";
} else if(action==="ai:reference:text"||action==="ai:reference:photo") {
  if(chat.type!=="private")throw new Error("Private admin chat only.");
  telegramPendingAiReference.set(String(chat.id),{
   type:action.endsWith(":text")?"text":"photo",
   at:Date.now()
  });
  await telegramApi("sendMessage",{
   chat_id:chat.id,
   text:action.endsWith(":text")
    ?"📝 उदाहरण वाली शायरी या जोक TEXT में भेजें। AI केवल उसका Format सीखेगा, शब्द Copy नहीं करेगा।"
    :"📷 शायरी या जोक का Screenshot/Photo भेजें। AI केवल उसका Format सीखेगा।",
   reply_markup:{force_reply:true,selective:true}
  });
  page="ai-content";
} else if(action==="ai:reference:clear") {
  const d=readData(uid);d.settings=d.settings||{};
  const cfg=d.settings.autoPosting=d.settings.autoPosting||{};
  delete cfg.aiReferenceFormat;
  writeData(uid,d);
  page="ai-content";
}
'''
insert_before('if(action==="gemini:add")', actions)

# 5. Receive text or screenshot reference before Gallery import handling
handler = r'''
const pendingReference=telegramPendingAiReference.get(String(msg.chat.id));
if(pendingReference) {
  if(Date.now()-pendingReference.at>10*60*1000) {
   telegramPendingAiReference.delete(String(msg.chat.id));
   await telegramApi("sendMessage",{chat_id:msg.chat.id,text:"⌛ Reference request expire हो गई। दोबारा Reference बटन दबाएँ।"});
   return;
  }
  try {
   let formatInstructions="";
   if(pendingReference.type==="text") {
    if(typeof msg.text!=="string"||!msg.text.trim())throw new Error("कृपया उदाहरण वाला Text भेजें।");
    const sample=msg.text.trim().slice(0,12000);
    formatInstructions=await geminiText(owner.id,
     "नीचे दिए गए उदाहरण से केवल लिखने का FORMAT समझो। पंक्तियों की संख्या, line breaks, खाली जगह, emoji की जगह और संख्या, punctuation, decorative symbols और bold/formatting का वर्णन करो। उदाहरण के शब्द, विचार, विषय, शायरी या जोक कॉपी या summarize मत करना। केवल संक्षिप्त हिंदी format instructions दो।\n\nREFERENCE SAMPLE:\n"+sample,
     null,null);
   } else {
    let fileId="",mime="image/jpeg";
    if(Array.isArray(msg.photo)&&msg.photo.length) {
     fileId=msg.photo[msg.photo.length-1].file_id;
    } else if(msg.document&&String(msg.document.mime_type||"").startsWith("image/")) {
     fileId=msg.document.file_id;
     mime=msg.document.mime_type;
    }
    if(!fileId)throw new Error("कृपया Screenshot या Image भेजें।");
    const raw=await telegramDownloadFile(fileId);
    formatInstructions=await geminiText(owner.id,
     "इस reference image से केवल लिखने का FORMAT समझो। पंक्तियों की संख्या, line breaks, खाली जगह, emoji की जगह और संख्या, punctuation, decorative symbols और bold/formatting का वर्णन करो। दिखाई दे रहे शब्द, विचार, विषय, शायरी या जोक कॉपी मत करना। केवल संक्षिप्त हिंदी format instructions दो।",
     raw,mime);
   }
   formatInstructions=String(formatInstructions||"").trim().slice(0,3000);
   if(!formatInstructions)throw new Error("Reference Format समझ नहीं आया। दूसरा उदाहरण भेजें।");
   const d=readData(owner.id);d.settings=d.settings||{};
   const cfg=d.settings.autoPosting=d.settings.autoPosting||{};
   cfg.aiReferenceFormat=formatInstructions;
   writeData(owner.id,d);
   telegramPendingAiReference.delete(String(msg.chat.id));
   await telegramApi("sendMessage",{chat_id:msg.chat.id,text:"✅ नया Reference Format सेव हो गया। पुराना Reference Replace कर दिया गया है।"});
   await telegramShowDashboard(msg.chat.id,owner.id,null,"ai-content");
  } catch(e) {
   await telegramApi("sendMessage",{chat_id:msg.chat.id,text:"⚠️ Reference सेव नहीं हुआ: "+String(e.message||e).slice(0,250)+"\nपुराना Reference सुरक्षित है।"});
  }
  return;
}
'''
insert_before('if(owner && await telegramProcessImportMessage(msg,owner.id))return;', handler)

# Backup and write only after all anchors and edits succeeded.
backup = Path("server-before-ai-reference-" + datetime.now().strftime("%Y%m%d-%H%M%S") + ".js")
backup.write_text(p.read_text())
p.write_text(s)

print("PATCH WRITTEN")
print("Backup:", backup)

check = subprocess.run(["node", "--check", "server.js"])
if check.returncode:
    p.write_text(backup.read_text())
    print("SYNTAX ERROR: original server.js restored from backup.")
    sys.exit(check.returncode)

print("SYNTAX CHECK PASSED")
