require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const pino = require("pino");
const { Jimp } = require("jimp");
const os = require("os");
const { spawnSync } = require("child_process");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const ROOT = __dirname;
const USERS_DIR = path.join(ROOT, "data", "users");
const STORE_FILE = path.join(ROOT, "data", "store.json");
const GEMINI_KEY_FILE = path.join(ROOT, "data", "gemini-key.json");
const SESSION_SECRET = process.env.SESSION_SECRET || "";
const sessions = new Map();
const sockets = new Map();
const pendingSelfChatReports = new Map();
const pairing = new Set();
const waReconnectTimers = new Map();
const waReconnectSuppressed = new Set();
// Coalesce simultaneous startup requests so pairing, boot recovery and reconnect cannot create competing sockets.
const waStartPromises = new Map();
function cancelWhatsAppReconnect(uid){const timer=waReconnectTimers.get(uid);if(timer)clearTimeout(timer);waReconnectTimers.delete(uid);}
function scheduleWhatsAppReconnect(uid,delay=7000){
 if(waReconnectSuppressed.has(uid)||waReconnectTimers.has(uid))return;
 const user=readStore().users.find(x=>x.id===uid);if(!user?.enabled)return;
 const timer=setTimeout(async()=>{
  waReconnectTimers.delete(uid);
  if(waReconnectSuppressed.has(uid)||sockets.has(uid))return;
  try{termLog("INFO","WhatsApp auto reconnect attempt · "+user.displayName);await startWhatsApp(uid);}
  catch(e){termLog("WARN","Reconnect attempt failed · retrying in 7 seconds · "+e.message);scheduleWhatsAppReconnect(uid,7000);}
 },delay);
 waReconnectTimers.set(uid,timer);
}
const suppressWelcomeForUid = new Set();
const timers = new Map();
const activePostingCycles = new Set();
const schedulerGeneration = new Map();
const replySeen = new Set();
// Throttle informational logs for real inbound messages; do not throttle message processing.
const incomingEventLogLastAt = new Map();
const aiReplyRecent = new Map();
const aiGroupConversation = new Map();
const autoReplySpamCooldown = new Map();
const pendingPostReplies = new Map();
const replyCommentedSenders = new Map();
const autoReplySendQueues = new Map();
const autoReplyLastSentAt = new Map();
const postSkipNotices = new Map();
// In-memory photo counters are scoped to one WhatsApp connection; reconnect starts a fresh session.
const photoPostingSessions = new Map();
function beginPhotoPostingSession(uid){const total=fs.readdirSync(galleryDir(uid)).filter(n=>/\.(png|jpe?g|webp)$/i.test(n)).length;photoPostingSessions.set(uid,{total,posted:0,startedAt:new Date().toISOString()});}
function getPhotoPostingSession(uid){let session=photoPostingSessions.get(uid);if(!session&&sockets.get(uid)?.user){beginPhotoPostingSession(uid);session=photoPostingSessions.get(uid);}if(!session)return {total:0,posted:0,remaining:0,percent:0};const total=Math.max(0,Number(session.total)||0),posted=Math.min(total,Math.max(0,Number(session.posted)||0));return {total,posted,remaining:Math.max(0,total-posted),percent:total?Math.round(posted/total*100):0,startedAt:session.startedAt};}
function logPostSkip(uid,mode,reason){
 const key=uid+":"+mode,signature=String(reason);
 if(postSkipNotices.get(key)===signature)return;
 postSkipNotices.set(key,signature);
 termLog("INFO",mode.toUpperCase()+" posting waiting: "+signature+" · check Dashboard");
}
function clearPostSkip(uid,mode){postSkipNotices.delete(uid+":"+mode);}
function isPostingModeEnabled(uid,mode){const cfg=readData(uid).settings?.autoPosting||{};return mode==="manual"?!!cfg.manualEnabled:!!cfg.aiEnabled;}
function stopPostingMode(uid,mode,reason){
 const d=readData(uid);d.settings=d.settings||{};const cfg=d.settings.autoPosting=d.settings.autoPosting||{};
 const flag=mode==="manual"?"manualEnabled":"aiEnabled";const wasEnabled=!!cfg[flag];cfg[flag]=false;cfg.enabled=!!(cfg.manualEnabled||cfg.aiEnabled);
 cfg[mode+"StopReason"]=String(reason||"Posting requirement failed.");cfg[mode+"StoppedAt"]=new Date().toISOString();
 writeData(uid,d);if(wasEnabled)sendSelfChatNotice(uid,(mode==="manual"?"⏹️ *MANUAL PHOTO POSTING STOPPED*":"⏹️ *AI PHOTO POSTING STOPPED*")+"\nReason: "+cfg[mode+"StopReason"]).catch(e=>termLog("WARN","Auto-stop notice failed · "+e.message));logPostSkip(uid,mode,"STOPPED: "+cfg[mode+"StopReason"]);
}


fs.mkdirSync(path.dirname(STORE_FILE), {recursive:true});
fs.mkdirSync(USERS_DIR,{recursive:true});
if(!fs.existsSync(STORE_FILE)) fs.writeFileSync(STORE_FILE, JSON.stringify({users:[]},null,2));

app.disable("x-powered-by");
app.use(helmet({contentSecurityPolicy:false}));
app.use((req,res,next)=>{
 const allowedOrigin="https://pradeep-kmt-bot.vercel.app";
 const origin=req.headers.origin;
 if(origin===allowedOrigin){
  res.setHeader("Access-Control-Allow-Origin",allowedOrigin);
  res.setHeader("Vary","Origin");
  res.setHeader("Access-Control-Allow-Methods","GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers","Content-Type,Authorization");
  res.setHeader("Access-Control-Max-Age","600");
 }
 if(req.method==="OPTIONS"){
  if(origin!==allowedOrigin)return res.sendStatus(403);
  return res.sendStatus(204);
 }
 next();
});
app.use((req,res,next)=>{
 if(req.method==="POST"&&req.path==="/api/gallery/batch")return next();
 if(req.method==="POST"&&req.path==="/api/media-queues/batch")return express.json({limit:"150mb"})(req,res,next);
 express.json({limit:"18mb"})(req,res,next);
});
app.use(express.static(path.join(ROOT,"public")));

const termGroupLabels=new Map();
function compactTermMessage(value){
 let message=String(value??"").replace(/\r?\n/g," ").replace(/\s+/g," ").trim();
 message=message.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi,"user");
 message=message.replace(/\b(\d{8,})@(g\.us|s\.whatsapp\.net)\b/gi,(match)=>{if(!termGroupLabels.has(match))termGroupLabels.set(match,"Group "+(termGroupLabels.size+1));return termGroupLabels.get(match);});
 message=message.replace(/\b[0-9a-f]{8}-[0-9a-f-]{20,}\.(?:jpe?g|png|webp)\b/gi,"photo");
 message=message.replace(/\b(?:[A-Za-z0-9_-]{28,})\.(?:jpe?g|png|webp)\b/gi,"photo");
 return message.length>66?message.slice(0,63)+"...":message;
}
function termLog(level,message){
 const colors={INFO:"\x1b[36m",OK:"\x1b[32m",WARN:"\x1b[33m",ERROR:"\x1b[31m",BOT:"\x1b[35m"};
 const reset="\x1b[0m",time=new Date().toLocaleTimeString("en-IN",{hour12:false});
 const label=String(level||"INFO").toUpperCase();
 console.log("\x1b[90m["+time+"]\x1b[0m "+(colors[label]||colors.INFO)+"["+label+"]"+reset+" "+compactTermMessage(message));
}
function termBanner(){
 const line="═".repeat(54);
 console.log("\n\x1b[36m╔"+line+"╗\x1b[0m");
 console.log("\x1b[36m║\x1b[0m       \x1b[1m\x1b[35mPRADEEP KMT  •  WHATSAPP BOT\x1b[0m              \x1b[36m║\x1b[0m");
 console.log("\x1b[36m╠"+line+"╣\x1b[0m");
 console.log("\x1b[36m║\x1b[0m  Runtime : Node.js "+process.version+"                         \x1b[36m║\x1b[0m");
 console.log("\x1b[36m║\x1b[0m  Mode    : Multi-user • Auto Posting • Auto Reply \x1b[36m║\x1b[0m");
 console.log("\x1b[36m╚"+line+"╝\x1b[0m");
}

function readStore(){try{return JSON.parse(fs.readFileSync(STORE_FILE,"utf8"));}catch{return {users:[]};}}
function writeStore(s){const t=STORE_FILE+".tmp";fs.writeFileSync(t,JSON.stringify(s,null,2));fs.renameSync(t,STORE_FILE);}
function getSharedPostFormat(){return String(readStore().sharedPostFormat||"").toUpperCase();}
function setSharedPostFormat(mode){const store=readStore();store.sharedPostFormat=mode;writeStore(store);}
function id(){return crypto.randomUUID();}
function hashPassword(p,salt=crypto.randomBytes(16).toString("hex")){return {salt,hash:crypto.scryptSync(String(p),salt,64).toString("hex")};}
function checkPassword(p,u){try{return crypto.timingSafeEqual(Buffer.from(hashPassword(p,u.salt).hash,"hex"),Buffer.from(u.passwordHash,"hex"));}catch{return false;}}
function whatsappLinkedName(sock){const candidates=[sock?.user?.name,sock?.__waMe?.name,sock?.__waCreds?.me?.name];for(const value of candidates){const name=String(value||"").trim();if(name)return name;}return null;}
function cleanUser(u){const sock=sockets.get(u.id);return {id:u.id,login:u.login,displayName:u.displayName,role:u.role,enabled:u.enabled,createdAt:u.createdAt,whatsapp:{connected:!!sock?.user,connecting:!!sock?.__connecting,phone:sock?.user?.id?.split(":")[0]||sock?.__waMe?.id?.split(":")[0]||null,name:whatsappLinkedName(sock),identitySource:whatsappLinkedName(sock)?"whatsapp-linked-profile":"unavailable",pairing:pairing.has(u.id)}};}
function userDir(uid){return path.join(USERS_DIR,uid);}
function userDataFile(uid){return path.join(userDir(uid),"data.json");}
function galleryDir(uid){return path.join(userDir(uid),"uploads");}
function mediaQueueDir(uid,type){return path.join(userDir(uid),type==="sp"?"sp-photos":"vc-media");}
function ensureUserFiles(uid){fs.mkdirSync(galleryDir(uid),{recursive:true});fs.mkdirSync(mediaQueueDir(uid,"sp"),{recursive:true});fs.mkdirSync(mediaQueueDir(uid,"vc"),{recursive:true});if(!fs.existsSync(userDataFile(uid)))fs.writeFileSync(userDataFile(uid),JSON.stringify({shayari:[],jokes:[],settings:{watermark:"Pradeep kmt",watermarkEnabled:true,autoPosting:{enabled:false,manualEnabled:false,aiEnabled:false,intervalSeconds:0,groupIds:[]},autoReply:{enabled:false,groupIds:[],comments:["Wow","Super","Nyc"]},commentGroups:[]}},null,2));}
function readData(uid){
 ensureUserFiles(uid);
 try{
  const d=JSON.parse(fs.readFileSync(userDataFile(uid),"utf8"));delete d.trash;
  d.shayari=Array.isArray(d.shayari)?d.shayari:[];
  d.jokes=Array.isArray(d.jokes)?d.jokes:[];
  const autoCfg=d.settings?.autoPosting;
  if(autoCfg){let removed=false;for(const key of ["aiReferenceFormat","aiReferenceTextFormat","aiReferenceImageFormat","aiReferenceTextTemplate","aiReferenceImageTemplate","aiReferenceTextSample"]){if(Object.prototype.hasOwnProperty.call(autoCfg,key)){delete autoCfg[key];removed=true;}}if(removed)fs.writeFileSync(userDataFile(uid),JSON.stringify(d,null,2));}
  return d;
 }catch{return {shayari:[],jokes:[],settings:{}};}
}
function writeData(uid,d){ensureUserFiles(uid);delete d.trash;const p=userDataFile(uid),t=p+".tmp";fs.writeFileSync(t,JSON.stringify(d,null,2));fs.renameSync(t,p);}
function auth(req,res,next){
 const token=req.headers.authorization?.replace(/^Bearer\s+/i,"")||req.headers.cookie?.split(";").map(x=>x.trim()).find(x=>x.startsWith("pk_session="))?.slice(11);
 const uid=token?sessions.get(token):null;const u=uid?readStore().users.find(x=>x.id===uid&&x.enabled&&x.role==="admin"):null;
 if(!u)return res.status(401).json({ok:false,error:"Please log in again."});
 req.user=u;req.token=token;req.controlUserId=u.id;next();
}
// Enforce authentication for every API route by default. Only health, first-time setup, login and password recovery are public.
app.use("/api",(req,res,next)=>{
 const publicPaths=new Set(["/health","/setup/status","/setup/admin","/auth/login","/auth/recovery/reset","/auth/local"]);
 const apiPath=String(req.originalUrl||req.url||"").split("?")[0].replace(/^\/api(?=\/|$)/,"")||"/";
 if(publicPaths.has(apiPath))return next();
 return auth(req,res,next);
});
function requireWA(req,res){const s=sockets.get(req.controlUserId||req.user.id);if(!s||!s.user){res.status(409).json({ok:false,error:"Your WhatsApp account is not connected."});return null;}return s;}
async function getStatus(uid){const s=sockets.get(uid);const me=s?.user||s?.__waMe||s?.__waCreds?.me||null;const rawName=whatsappLinkedName(s);const jid=me?.id||s?.user?.id||null;const connected=!!s&&(s.__connectionState==="open"||!!s.user);const connecting=!!s&&(s.__connectionState==="connecting"||!!s.__connecting)&&!connected;let profilePic=null;if(s&&jid&&connected){try{profilePic=await s.profilePictureUrl(jid,"image");}catch{}}return {connected,connecting,phone:jid?.split(":")[0]?.split("@")[0]||null,name:rawName,profilePic,identitySource:rawName?"whatsapp-linked-profile":"unavailable",accountType:s?.__accountType||"detecting",pairing:pairing.has(uid)};}

async function createWhatsAppSocket(uid){
 if(sockets.get(uid))return sockets.get(uid);
 cancelWhatsAppReconnect(uid);
 const baileys=await import("@whiskeysockets/baileys");
 const {default:makeWASocket,useMultiFileAuthState,Browsers,DisconnectReason}=baileys;
 const dir=path.join(userDir(uid),"session");fs.mkdirSync(dir,{recursive:true});
 const {state,saveCreds}=await useMultiFileAuthState(dir);
 const sock=makeWASocket({auth:state,logger:pino({level:"silent"}),printQRInTerminal:false,browser:Browsers.macOS("Google Chrome"),markOnlineOnConnect:false,syncFullHistory:false});
 sock.__waCreds=state.creds;sock.__waMe=state.creds?.me||null;
 const businessPlatform=typeof baileys.isWABusinessPlatform==="function"?baileys.isWABusinessPlatform(state.creds?.platform):/business|smb/i.test(String(state.creds?.platform||""));
 sock.__accountType=state.creds?.platform?(businessPlatform?"business":"personal"):"detecting";
 sock.__connecting=true;sock.__connectionState="connecting";sockets.set(uid,sock);
 let resolveReady,rejectReady,settled=false;
 sock.pairingReady=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;setTimeout(()=>{if(!settled){settled=true;reject(new Error("WhatsApp handshake timed out. Please try again later."));}},25000);});
sock.pairingReady.catch(()=>{}); // Prevent unhandled rejection when WhatsApp disconnects outside the pairing API.
 sock.ev.on("creds.update",saveCreds);
 sock.ev.on("connection.update",u=>{
  if(u.qr&&!settled){settled=true;resolveReady();}
  if(u.connection==="open"){sock.__connecting=false;sock.__connectionState="open";beginPhotoPostingSession(uid);cancelWhatsAppReconnect(uid);
   // A newly linked/reconnected WhatsApp number must not inherit the previous group's cached list.
   const groupData=readData(uid);groupData.settings=groupData.settings||{};delete groupData.settings.participatingGroupsCache;writeData(uid,groupData);setTimeout(()=>{void flushPendingSelfChatReports(uid);},6500);termLog("INFO","WhatsApp account type detected · "+(sock.__accountType==="business"?"Business":sock.__accountType==="personal"?"Personal":"Unknown")+" · "+uid);pairing.delete(uid);if(!settled){settled=true;resolveReady();}termLog("OK","Aapka WhatsApp Bot successfully connect ho gaya.");resetScheduler(uid);const savedLiveRun=readData(uid).liveContentManager?.runState;if(savedLiveRun?.running){setTimeout(()=>{termLog("INFO","Resuming saved Live Content run after WhatsApp reconnect · "+uid);void runLiveContentWorker(uid);},2500);}
   if(suppressWelcomeForUid.has(uid)&&!state.creds.registered){termLog("INFO","New-number pairing is not complete yet · Self Chat welcome will wait.");}
    else{
   const welcomeBase=["👑 *PRADEEP KMT  |  BOT CONNECTED*","🟢 WhatsApp is online. Your Creator Studio is ready."].join("\n");
   const rawPnJid=String(sock.user?.id||"");
   const rawOwnLid=String(sock.user?.lid||"");
   const pnJid=baileys.jidNormalizedUser?baileys.jidNormalizedUser(rawPnJid):rawPnJid.replace(/:\d+(?=@)/,"");
   const ownLid=baileys.jidNormalizedUser?baileys.jidNormalizedUser(rawOwnLid):rawOwnLid.replace(/:\d+(?=@)/,"");
   if(pnJid||ownLid){
    setTimeout(async()=>{
     const welcome=[welcomeBase,"✨ *Premium Control Panel*"].join("\n");
     let mappedLid="";
     try{
      if(pnJid&&sock.signalRepository?.lidMapping?.getLIDForPN){
       mappedLid=String(await sock.signalRepository.lidMapping.getLIDForPN(pnJid)||"");
       if(mappedLid&&baileys.jidNormalizedUser)mappedLid=baileys.jidNormalizedUser(mappedLid);
      }
     }catch(e){termLog("WARN","Self Chat mapping check failed · "+e.message);}
     // Prefer the normalized phone JID. Baileys v7 resolves PN to LID internally when a mapping exists.
     const target=pnJid||mappedLid||ownLid;
     try{
      const sent=await sock.sendMessage(target,{text:welcome});
      if(sent?.key?.id)termLog("OK","Bot Connected notice sent in Self Chat · delivery unconfirmed.");
      else termLog("ERROR","Self Chat send request returned no message ID.");
     }catch(e){
      termLog("ERROR","Self Chat send failed · "+e.message);
      const fallback=ownLid&&target!==ownLid?ownLid:"";
      if(fallback){
       try{
        const sent=await sock.sendMessage(fallback,{text:welcome});
        if(sent?.key?.id)termLog("OK","Self Chat fallback request accepted via LID · delivery unconfirmed.");
       }catch(err){termLog("ERROR","Self Chat LID fallback failed · "+err.message);}
      }
     }
    },5000);
   }else termLog("ERROR","Self Chat send skipped: own WhatsApp ID missing");
   }
  }
  if(u.connection==="connecting"){sock.__connecting=true;termLog("INFO","WhatsApp connecting · user "+uid);}
  if(u.connection==="close"){
   sock.__connectionState="closed";photoPostingSessions.delete(uid);
   sock.__connecting=false;const e=u.lastDisconnect?.error;const code=e?.output?.statusCode||e?.statusCode;
   if(!settled){settled=true;rejectReady(new Error(e?.message||"WhatsApp connection closed."));}
   if(sockets.get(uid)===sock)sockets.delete(uid);termLog("WARN","WhatsApp disconnected · user "+uid+" · "+(e?.message||"connection closed"));
   if(code===DisconnectReason.loggedOut){waReconnectSuppressed.add(uid);cancelWhatsAppReconnect(uid);termLog("WARN","WhatsApp session logged out · reconnect stopped · pair this number again from Dashboard.");}
   else if(state.creds.registered&&!waReconnectSuppressed.has(uid)){termLog("INFO","Network/session interruption · next reconnect in 7 seconds.");scheduleWhatsAppReconnect(uid,7000);}
  }
 });
 sock.ev.on("messages.upsert",ev=>handleIncoming(uid,ev).catch(e=>termLog("ERROR","Auto reply failed · "+e.message)));
 return sock;
}
function startWhatsApp(uid){
 const existing=sockets.get(uid);
 if(existing)return Promise.resolve(existing);
 const pending=waStartPromises.get(uid);
 if(pending)return pending;
 const task=createWhatsAppSocket(uid).finally(()=>{
  if(waStartPromises.get(uid)===task)waStartPromises.delete(uid);
 });
 waStartPromises.set(uid,task);
 return task;
}
const selfChatFormatPending = new Map();
function formatImportantWords(text){
 const stop=new Set(["और","लेकिन","मगर","तुम","तेरी","तेरा","तेरे","मेरी","मेरा","मेरे","है","हैं","था","थी","थे","को","की","का","के","से","में","पर","जो","ये","यह","वो","वह","हम","मैं","हूँ","हो","भी","तो","एक","नहीं","न","ही","अपनी","अपने","अपना","लिए","जब","तक","अगर","कभी","बहुत","जैसे","जिस","उस","उन","इस","उनकी","उनका","उनके"]);
 // Keep Devanagari combining marks (matras and halant) attached to their letters.
 const wordPattern=/[\p{L}\p{M}\p{N}]+/gu;
 const matches=[...String(text).matchAll(wordPattern)];
 const candidates=matches.filter(m=>[...m[0]].filter(ch=>/[\p{L}\p{N}]/u.test(ch)).length>2&&!stop.has(m[0].toLowerCase()));
 const chosen=candidates.sort((a,b)=>[...b[0]].length-[...a[0]].length).slice(0,4);
 const starts=new Set(chosen.map(m=>m.index));
 return String(text).replace(wordPattern,(word,offset)=>starts.has(offset)?"*"+word+"*":word);
}
const autoReplyFontLast=new Map();
function mapAutoReplyFont(text,style){
 const serifUpper="𝐀𝐁𝐂𝐃𝐄𝐅𝐆𝐇𝐈𝐉𝐊𝐋𝐌𝐍𝐎𝐏𝐐𝐑𝐒𝐓𝐔𝐕𝐖𝐗𝐘𝐙";
 const serifLower="𝐚𝐛𝐜𝐝𝐞𝐟𝐠𝐡𝐢𝐣𝐤𝐥𝐦𝐧𝐨𝐩𝐪𝐫𝐬𝐭𝐮𝐯𝐰𝐱𝐲𝐳";
 const highUpper={A:"ᴬ",B:"ᴮ",C:"ᶜ",D:"ᴰ",E:"ᴱ",F:"ᶠ",G:"ᴳ",H:"ᴴ",I:"ᴵ",J:"ᴶ",K:"ᴷ",L:"ᴸ",M:"ᴹ",N:"ᴺ",O:"ᴼ",P:"ᴾ",R:"ᴿ",S:"ˢ",T:"ᵀ",U:"ᵁ",V:"ⱽ",W:"ᵂ",X:"ˣ",Y:"ʸ",Z:"ᶻ"};
 const highLower={a:"ᵃ",b:"ᵇ",c:"ᶜ",d:"ᵈ",e:"ᵉ",f:"ᶠ",g:"ᵍ",h:"ʰ",i:"ⁱ",j:"ʲ",k:"ᵏ",l:"ˡ",m:"ᵐ",n:"ⁿ",o:"ᵒ",p:"ᵖ",r:"ʳ",s:"ˢ",t:"ᵗ",u:"ᵘ",v:"ᵛ",w:"ʷ",x:"ˣ",y:"ʸ",z:"ᶻ"};
 const highDigits={"0":"⁰","1":"¹","2":"²","3":"³","4":"⁴","5":"⁵","6":"⁶","7":"⁷","8":"⁸","9":"⁹"};
 return Array.from(String(text||"")).map(ch=>{
  const code=ch.charCodeAt(0);
  if(style==="GRAVEL"&&((code>=65&&code<=90)||(code>=97&&code<=122)||(code>=48&&code<=57)))return String.fromCharCode(code+0xFEE0);
  if(style==="SERIF"){
   if(code>=65&&code<=90)return Array.from(serifUpper)[code-65];
   if(code>=97&&code<=122)return Array.from(serifLower)[code-97];
   if(code>=48&&code<=57)return String.fromCodePoint(0x1D7CE+code-48);
  }
  if(style==="HIGH")return highUpper[ch]||highLower[ch]||highDigits[ch]||ch;
  return ch;
 }).join("");
}
function formatAutoReplyFont(text,uid){
 const styles=["SERIF","HIGH","GRAVEL"];
 const previous=autoReplyFontLast.get(uid)||"";
 const choices=styles.filter(x=>x!==previous);
 const selected=choices[Math.floor(Math.random()*choices.length)]||styles[0];
 autoReplyFontLast.set(uid,selected);
 return mapAutoReplyFont(text,selected);
}
function applySelfChatFormat(text,mode){
 const value=String(text||"").replace(/\r\n?/g,"\n").trim();
 if(!value)return value;
 // WhatsApp markdown delimiters are applied to each actual text line.
 // Keeping opening/closing markers on the same line avoids broken multi-line formatting.
 const lines=value.split("\n");
 if(mode==="B")return lines.map(line=>line.trim()? "*"+line.trim()+"*" : "").join("\n");
 if(mode==="I")return lines.map(line=>line.trim()? "_"+line.trim()+"_" : "").join("\n");
 if(mode==="M")return lines.map(line=>line.trim()? "```"+line.trim()+"```" : "").join("\n");
 // F uses single backticks; M uses triple backticks.
 if(mode==="F")return lines.map(line=>line.trim()? "`"+line.trim()+"`" : "").join("\n");
 if(mode==="Q")return lines.map(line=>line.trim()? "> "+formatImportantWords(line.trim()) : "").join("\n");
 if(mode==="N")return "~*-    ‷"+value.replace(/\s+/g," ").trim()+"‴    -*~";
 if(mode==="H")return lines.map(line=>line.trim()? formatImportantWords(line.trim()) : "").join("\n");
 return value;
}
function addEmojiAfterWordPairs(text,kind="shayari",mood=""){
 const base={
  shayari:["❤️","🥀","🌹","💞","✨","🌙","🦋","🤍","🌸","💖","🌷","💕","💫","🫶"],
  jokes:["😂","🤣","😜","🤭","😆","🙈","😹","😅","😁","🤪","🎭","😝"],
  religious:["🙏","🪔","🌺","✨","🌼","🕉️","🌸","💐","🛕"]
 };
 const m=String(mood||"").toLowerCase();
 const moodPalettes=[];
 const isJoke=kind==="jokes";
 if(/love|romance|romantic|मोहब्बत|प्यार|प्रेम/.test(m))moodPalettes.push(...(isJoke?["🥰","😉","❤️","💘"]:["❤️","🥰","🌹","💞","🫶","💖","💕"]));
 if(/sad|दुख|दर्द|उदास|गम|विरह|breakup|heart.?break/.test(m))moodPalettes.push(...(isJoke?["😅","🙃","🤭"]:["🥀","💔","😔","🌧️","🖤","🌙"]));
 if(/attitude|swag|royal|bold|dabangg/.test(m))moodPalettes.push(...(isJoke?["😎","😏","😂"]:["😎","🔥","👑","⚡","🖤"]));
 if(/motivat|inspir|success|मेहनत|हौसला|जीत/.test(m))moodPalettes.push(...(isJoke?["😄","💪","😜"]:["💪","🔥","🌟","🚀","🏆"]));
 if(/fun|comedy|funny|मस्ती|हंसी|खुशी|happy|joy/.test(m))moodPalettes.push(...(isJoke?["😂","🤣","😜","🤭","😆","🙈"]:["😄","😉","✨","💛","🦋","🥰"]));
 const moodPalette=[...new Set(moodPalettes)];
 const palette=kind==="religious"?base.religious:(moodPalette.length?moodPalette:(base[kind]||base.shayari));
 let pair=0;
 return String(text||"").split("\n").map(line=>{
  const words=line.trim().split(/\s+/).filter(Boolean);
  if(!words.length)return "";
  const out=[];
  for(let i=0;i<words.length;i++){
   out.push(words[i]);
   if(i%2===1||i===words.length-1){out.push(palette[pair%palette.length]);pair++;}
  }
  return out.join(" ");
 }).join("\n");
}
function isLikelyShayari(text){const t=String(text||"").trim();if(t.length<18)return false;const words=t.split(/\s+/).filter(Boolean);return t.includes("\n")||t.split(/[.!?।]/).filter(x=>x.trim()).length>=2||/[❤️💔🌹🥀✨]/u.test(t)||words.length>=4;}

const selfChatPhotoImports = new Map();
const selfChatVcBatches = new Map();
const selfChatSpBatches = new Map();
const dashboardMediaJobs = new Map();
const processedSelfChatMessageIds = new Map();
const selfChatBotSentMessageIds = new Map();
const selfChatPhotoFlushTimers = new Map();
const selfChatPhotoIdleTimers = new Map();
function selfChatJids(sock){
 const clean=value=>String(value||"").replace(/:\d+(?=@)/,"");
 return [...new Set([clean(sock?.user?.id),clean(sock?.user?.lid)].filter(Boolean))];
}
async function sendSelfChatNotice(uid,text){
 const sock=sockets.get(uid);if(!sock?.user)return false;
 for(const target of selfChatJids(sock)){
  try{
   const sent=await sock.sendMessage(target,{text});
   if(sent?.key?.id){
    let ids=selfChatBotSentMessageIds.get(uid);if(!ids){ids=new Set();selfChatBotSentMessageIds.set(uid,ids);}
    ids.add(sent.key.id);if(ids.size>5000)selfChatBotSentMessageIds.set(uid,new Set([...ids].slice(-2500)));
    return true;
   }
  }catch(e){termLog("WARN","Self Chat notice send failed · "+e.message);}
 }
 return false;
}
async function flushPendingSelfChatReports(uid){
 const queued=pendingSelfChatReports.get(uid);if(!queued?.length)return;
 const sock=sockets.get(uid);if(!sock?.user)return;
 while(queued.length){
  const report=queued[0];let sent=false;
  for(const target of selfChatJids(sock)){
   try{const result=await sock.sendMessage(target,{text:report});if(result?.key?.id){sent=true;break;}}
   catch(e){termLog("WARN","Queued TXT report send failed · "+e.message);}
  }
  if(!sent){setTimeout(()=>{void flushPendingSelfChatReports(uid);},10000);return;}
  queued.shift();
 }
 pendingSelfChatReports.delete(uid);
 termLog("OK","Queued Self Chat TXT import report delivered · user "+uid);
}
function clearSelfChatPhotoTimers(uid){
 for(const map of [selfChatPhotoFlushTimers,selfChatPhotoIdleTimers]){
  const timer=map.get(uid);if(timer)clearTimeout(timer);map.delete(uid);
 }
}
async function flushSelfChatPhotoSummary(uid){
 const state=selfChatPhotoImports.get(uid);
 if(!state||(!state.pendingAdded&&!state.pendingDuplicates&&!state.pendingFailed))return;
 const added=state.pendingAdded,duplicates=state.pendingDuplicates,failed=state.pendingFailed;
 state.pendingAdded=0;state.pendingDuplicates=0;state.pendingFailed=0;
 const total=fs.readdirSync(galleryDir(uid)).filter(n=>/\.(png|jpe?g|webp)$/i.test(n)).length;
 const lines=["📸 *PHOTO STUDIO • SELF CHAT IMPORT*","✅ Added: *"+added+"*","♻️ Duplicate skipped: *"+duplicates+"*"];
 if(failed)lines.push("⚠️ Failed: *"+failed+"*");
 lines.push("🖼️ Total photos in gallery: *"+total+"*");
 await sendSelfChatNotice(uid,lines.join("\n"));
}
async function armSelfChatPhotoImport(uid){
 const previous=selfChatPhotoImports.get(uid);
 clearSelfChatPhotoTimers(uid);
 if(previous)await flushSelfChatPhotoSummary(uid);
 const dir=galleryDir(uid),hashes=new Set();
 for(const name of fs.readdirSync(dir)){
  if(!/\.(png|jpe?g|webp)$/i.test(name))continue;
  try{hashes.add(crypto.createHash("sha256").update(fs.readFileSync(path.join(dir,name))).digest("hex"));}catch{}
 }
 selfChatPhotoImports.set(uid,{armed:true,hashes,pendingAdded:0,pendingDuplicates:0,pendingFailed:0,lastPhotoAt:Date.now()});
 clearSelfChatPhotoTimers(uid);
 await sendSelfChatNotice(uid,"📥 *SELF CHAT PHOTO IMPORT READY*\nअब इसी Self Chat में फोटो भेजें।\nडुप्लीकेट फोटो अपने आप skip होंगी।\nकाम पूरा होने पर *DONE* भेजें।");
}
async function handleSelfChatPhotoImport(uid,ev,sock){
 const own=new Set(selfChatJids(sock));
 if(!own.size||readStore().users.find(x=>x.id===uid)?.role!=="admin")return;
 for(const m of ev.messages||[]){
  const key=m.key||{},jid=String(key.remoteJid||"").replace(/:\d+(?=@)/,"");
  if(!key.fromMe||!own.has(jid))continue;
  const body=m.message||{};
  const command=String(body.conversation||body.extendedTextMessage?.text||"").trim();
  if(/^ADD$/i.test(command)){await armSelfChatPhotoImport(uid);continue;}
  if(/^DONE$/i.test(command)){
   const state=selfChatPhotoImports.get(uid);
   if(state?.armed){
    state.armed=false;clearSelfChatPhotoTimers(uid);
    await flushSelfChatPhotoSummary(uid);
    await sendSelfChatNotice(uid,"🔒 Self Chat photo import बंद कर दिया गया। अगली बार फोटो जोड़ने के लिए *ADD* भेजें।");
   }
   continue;
  }
  let message=body;
  while(message?.ephemeralMessage?.message||message?.viewOnceMessage?.message||message?.viewOnceMessageV2?.message||message?.documentWithCaptionMessage?.message){
   message=message.ephemeralMessage?.message||message.viewOnceMessage?.message||message.viewOnceMessageV2?.message||message.documentWithCaptionMessage?.message;
  }
  if(!message?.imageMessage)continue;
  const state=selfChatPhotoImports.get(uid);
  if(!state?.armed)continue;
  try{
   const baileys=await import("@whiskeysockets/baileys");
   const raw=await baileys.downloadMediaMessage(m,"buffer",{},{logger:pino({level:"silent"}),reuploadRequest:sock.updateMediaMessage});
   if(!Buffer.isBuffer(raw)||!raw.length)throw new Error("Empty image data");
   if(raw.length>16*1024*1024)throw new Error("Photo exceeds 16 MB");
   const normalized=await normalizeWhatsAppImage(raw);
   const digest=crypto.createHash("sha256").update(normalized).digest("hex");
   if(state.hashes.has(digest))state.pendingDuplicates++;
   else{
    const name=crypto.randomUUID()+".jpg";
    fs.writeFileSync(path.join(galleryDir(uid),name),normalized,{flag:"wx"});
    state.hashes.add(digest);state.pendingAdded++;state.lastPhotoAt=Date.now();
    const data=readData(uid);data.settings=data.settings||{};data.settings.photoCategories=data.settings.photoCategories||{};
    data.settings.photoCategories[name]="other";writeData(uid,data);
    termLog("OK","Self Chat photo imported · "+name+" · user "+uid);
   }
  }catch(e){state.pendingFailed++;termLog("WARN","Self Chat photo import failed · "+(e.message||String(e)));}
  const oldFlush=selfChatPhotoFlushTimers.get(uid);if(oldFlush)clearTimeout(oldFlush);
  selfChatPhotoFlushTimers.set(uid,setTimeout(()=>{selfChatPhotoFlushTimers.delete(uid);flushSelfChatPhotoSummary(uid).catch(e=>termLog("ERROR","Self Chat photo summary failed · "+e.message));},8000));
  const oldIdle=selfChatPhotoIdleTimers.get(uid);if(oldIdle)clearTimeout(oldIdle);
  selfChatPhotoIdleTimers.set(uid,setTimeout(async()=>{
   selfChatPhotoIdleTimers.delete(uid);const latest=selfChatPhotoImports.get(uid);if(!latest?.armed)return;
   latest.armed=false;await flushSelfChatPhotoSummary(uid);
   await sendSelfChatNotice(uid,"🔒 Photo import automatically बंद कर दिया गया। नई photos के लिए *ADD* भेजें।");
  },10*60*1000));
 }
}

const selfChatTextImportMaxBytes=3*1024*1024;
function unwrapWhatsAppMessage(message){
 let current=message||{};
 for(let i=0;i<6;i++){
  const next=current.ephemeralMessage?.message||current.viewOnceMessage?.message||current.viewOnceMessageV2?.message||current.documentWithCaptionMessage?.message;
  if(!next)break;current=next;
 }
 return current;
}
function splitImportedText(text){
 const source=String(text||"").replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n");
 const lines=source.split("\n"),entries=[];let current=[],numbered=false,lastNumber=0;
 const asciiDigits=value=>String(value).replace(/[０-９]/gu,ch=>String(ch.charCodeAt(0)-0xFF10));
 const push=()=>{const value=current.join("\n").replace(/\n{3,}/g,"\n\n").trim();if(value)entries.push(value);current=[];};
 const heading=/^\s*(?:shayari|शायरी|joke|jokes|जोक्स?)\s*(?:no\.?|number|नंबर|क्रमांक|#)?\s*[:#-]?\s*\d{1,5}\s*$/iu;
 for(const raw of lines){
  const line=raw.trim();if(!line){if(current.length&&current[current.length-1]!=="")current.push("");continue;}
  if(heading.test(line))continue;
  const v=asciiDigits(line);
  const only=v.match(/^\s*(?:\((\d{1,5})\)|(\d{1,5})\s*[.)、:：—–-]?|([0-9]{1,5})[\uFE0F]?\u20E3)\s*$/u);
  const inline=v.match(/^\s*(?:\((\d{1,5})\)\s*|([0-9]{1,5})\s*(?:[.)、:：—–-]\s*|[\uFE0F]?\u20E3\s*|\s+))(.+)$/u);
  const nOnly=only?Number(only[1]||only[2]||only[3]):0;
  const nInline=inline?Number(inline[1]||inline[2]):0;
  // Accept increasing numbering even if a number is missing or the sequence restarts at 1.
  if(nOnly>=1&&nOnly<=5000&&(nOnly>lastNumber||nOnly===1)){
   if(current.some(x=>x.trim()))push();numbered=true;lastNumber=nOnly;continue;
  }
  if(inline&&inline[3]?.trim()&&nInline>=1&&nInline<=5000&&(nInline>lastNumber||nInline===1)){
   if(current.some(x=>x.trim()))push();numbered=true;lastNumber=nInline;current.push(inline[3].trim());continue;
  }
  current.push(line);
 }
 push();
 let result=entries.filter(x=>x.length>=2);
 if(!numbered)result=source.split(/\n\s*(?:[-_=]{3,}|[•·]{3,})\s*\n|\n{2,}/u).map(x=>x.trim()).filter(Boolean);
 // Keep every numbered entry here. Duplicate detection belongs in importTextContent,
 // so the report can count all 500 source entries and show skipped duplicates accurately.
 return result.slice(0,5000);
}
function classifyImportedText(value){
 const t=String(value||"").trim();
 if(!t||t.length<8||t.length>1800)return "unclassified";
 const jokeSignals=/(चुटकुल|जोक|जोक्स|हंस|हँस|😂|🤣|😜|😆|😅|🤭|funny|joke|punchline|पति.?पत्नी|पत्नी.?पति|टीचर.?स्टूडेंट|डॉक्टर.?मरीज|संता|बंता|पप्पू|गप्पू|सवाल|जवाब|प्रश्न|उत्तर|क्यों\?|किसने|बोला|कहा कि|एक आदमी|एक बार|दोस्तों?\s*के बीच)/iu.test(t);
 if(jokeSignals)return "jokes";
 const dialogueSignals=/(?:^|\n)\s*(?:पति|पत्नी|टीचर|स्टूडेंट|डॉक्टर|मरीज|पप्पू|संता|बंता|दोस्त|बॉस|कर्मचारी|माँ|पिता|बेटा|बेटी)\s*[:：-]/iu.test(t);
 if(dialogueSignals)return "jokes";
 return "shayari";
}
function normalizeImportedText(value){
 return String(value||"").normalize("NFKC").toLocaleLowerCase("hi-IN").replace(/[\p{P}\p{S}\s_]+/gu,"").trim();
}
function importedTextGrams(value){
 const out=new Set();for(let i=0;i<value.length-2;i++)out.add(value.slice(i,i+3));return out;
}
function importedTextSimilarityFromGrams(a,b){
 if(!a||!b)return 0;if(a.normalized===b.normalized)return 1;
 if(Math.min(a.normalized.length,b.normalized.length)<24)return 0;
 let common=0;for(const gram of a.grams)if(b.grams.has(gram))common++;
 return common/Math.max(1,Math.min(a.grams.size,b.grams.size));
}
function importTextContent(uid,entries){
 const d=readData(uid);d.shayari=Array.isArray(d.shayari)?d.shayari:[];d.jokes=Array.isArray(d.jokes)?d.jokes:[];
 const result={shayari:0,jokes:0,comments:0,duplicates:0,exactDuplicates:0,similarText:0,repeatedLines:0,sameMeaning:0,samePunchline:0,unclassified:0,failed:0,skippedSamples:[],unclassifiedSamples:[],savedShayari:0,savedJokes:0};
 // Duplicate checks are scoped ONLY to this incoming file/batch. Existing saved content is never scanned or removed.
 const accepted={shayari:[],jokes:[]};
 const makeProfile=value=>{const normalized=normalizeImportedText(value);return {normalized,grams:importedTextGrams(normalized)};};
 const similarity=(left,right)=>{
  if(!left.normalized||!right.normalized)return 0;
  if(left.normalized===right.normalized)return 1;
  if(Math.min(left.normalized.length,right.normalized.length)<24)return 0;
  let common=0;for(const gram of left.grams)if(right.grams.has(gram))common++;
  return common/Math.max(left.grams.size,right.grams.size,1);
 };
 const punchlineOf=value=>{
  const lines=String(value||"").trim().split(/\n+/u).map(x=>x.trim()).filter(Boolean);
  const tail=lines.length>1?lines[lines.length-1]:String(value||"").trim();
  const parts=tail.split(/[.!?।॥]+/u).map(x=>x.trim()).filter(Boolean);
  return normalizeImportedText(parts.length?parts[parts.length-1]:tail);
 };
 let processed=0;
 for(const raw of entries){
  const item=String(raw||"").trim();
  if(!item||!normalizeImportedText(item)){result.failed++;continue;}
  const type=classifyImportedText(item)==="jokes"?"jokes":"shayari";
  const profile=makeProfile(item);
  let duplicate=false,reason="exactDuplicates";
  for(const prior of accepted[type]){
   if(profile.normalized===prior.profile.normalized){duplicate=true;reason="exactDuplicates";break;}
   if(similarity(profile,prior.profile)>=0.90){duplicate=true;reason="similarText";break;}
   if(type==="jokes"){
    const punch=punchlineOf(item),oldPunch=prior.punchline;
    if(punch.length>=12&&oldPunch.length>=12){
     const pp=makeProfile(punch),op=makeProfile(oldPunch);
     if(pp.normalized===op.normalized||similarity(pp,op)>=0.90){duplicate=true;reason="samePunchline";break;}
    }
   }
  }
  if(duplicate){result.duplicates++;result[reason]++;continue;}
  const entry={id:id(),text:item,createdAt:new Date().toISOString()};
  if(type==="jokes")d.jokes.push(entry);else d.shayari.push(entry);
  accepted[type].push({profile,punchline:type==="jokes"?punchlineOf(item):""});
  result[type]++;processed++;
  if(processed%25===0)writeData(uid,d);
 }
 writeData(uid,d);
 const saved=readData(uid);
 result.savedShayari=saved.shayari.length;result.savedJokes=saved.jokes.length;
 result.savedTotal=result.savedShayari+result.savedJokes;
 return result;
}
async function handleSelfChatTextDocumentImport(uid,m,sock){
 const message=unwrapWhatsAppMessage(m.message||{}),doc=message.documentMessage;
 if(!doc)return false;
 const fileName=String(doc.fileName||"").trim();
 if(!/\.txt$/i.test(fileName)||(!/text\/plain/i.test(String(doc.mimetype||""))&&!/\.txt$/i.test(fileName)))return false;
 const size=Number(doc.fileLength||0);
 if(size>selfChatTextImportMaxBytes){await sendSelfChatNotice(uid,"⚠️ TXT फाइल 3 MB से बड़ी है। कृपया छोटी TXT फाइल भेजें।");return true;}
 try{
  const baileys=await import("@whiskeysockets/baileys");
  const raw=await baileys.downloadMediaMessage(m,"buffer",{},{logger:pino({level:"silent"}),reuploadRequest:sock.updateMediaMessage});
  if(!Buffer.isBuffer(raw)||!raw.length||raw.length>selfChatTextImportMaxBytes)throw new Error("TXT file is empty or exceeds 3 MB.");
  const entries=splitImportedText(raw.toString("utf8"));
  const counts=importTextContent(uid,entries);
  const lines=["📄 *TXT CONTENT IMPORT REPORT*","✍️ Shayari + Jokes added: *"+(counts.shayari+counts.jokes)+"*","💬 Comments added: *"+counts.comments+"*","♻️ Exact / close duplicates skipped: *"+counts.duplicates+"*","❔ Unclassified (not added): *"+counts.unclassified+"*"];
  if(counts.failed)lines.push("⚠️ Failed: *"+counts.failed+"*");
  lines.push("📚 Total entries checked: *"+entries.length+"*","🛡️ पुराना content सुरक्षित रखा गया; केवल नए entries जोड़े गए।");
  const report=lines.join("\n");
  const delivered=await sendSelfChatNotice(uid,report);
  if(!delivered){const queue=pendingSelfChatReports.get(uid)||[];queue.push(report);pendingSelfChatReports.set(uid,queue);termLog("WARN","Self Chat TXT report queued until WhatsApp reconnect · user "+uid);}
  termLog("OK","Self Chat TXT import · "+JSON.stringify(counts)+" · user "+uid);
 }catch(e){termLog("WARN","Self Chat TXT import failed · "+e.message);await sendSelfChatNotice(uid,"⚠️ TXT import नहीं हो पाया: "+String(e.message||e).slice(0,180));}
 return true;
}
async function handleSelfChatPostingCommand(uid,command,waSocket,jid,m){
 const numeric=String(command||"").trim();
 if(/^(?:[0-9]|1[0-9]|20)$/.test(numeric)){
  const requested=Number(numeric),minimumSeconds=0,effectiveSeconds=Math.max(0,Math.min(20,requested));
  const d=readData(uid);d.settings=d.settings||{};const cfg=d.settings.autoPosting=d.settings.autoPosting||{};
  cfg.intervalSeconds=effectiveSeconds;writeData(uid,d);resetScheduler(uid);
  await sendSelfChatNotice(uid,"⏱️ *POSTING GAP UPDATED*\nआपका नंबर: *"+requested+"*\nचुना हुआ Posting Gap: *"+effectiveSeconds+" सेकंड*\nयह एक ही Gap AI और Manual Posting दोनों पर लागू है।\n0 = बिना अतिरिक्त प्रतीक्षा; 1–20 = साइकिल पूरी होने के बाद चुने हुए सेकंड प्रतीक्षा।");
  termLog("OK","Self Chat posting gap set · requested="+requested+"s · effective="+effectiveSeconds+"s · "+uid);
  return true;
 }
 const map={AS:{mode:"ai",enabled:true,label:"AI PHOTO POSTING"},ASS:{mode:"ai",enabled:false,label:"AI PHOTO POSTING"},MS:{mode:"manual",enabled:true,label:"MANUAL PHOTO POSTING"},MSS:{mode:"manual",enabled:false,label:"MANUAL PHOTO POSTING"}};
 const action=map[String(command||"").trim().toUpperCase()];if(!action)return false;
 if(action.enabled&&!waSocket?.user){await sendSelfChatNotice(uid,"⚠️ WhatsApp connected नहीं है। पहले Dashboard से connect करें।");return true;}
 const d=readData(uid);d.settings=d.settings||{};const cfg=d.settings.autoPosting=d.settings.autoPosting||{};
 const flag=action.mode==="ai"?"aiEnabled":"manualEnabled";
 cfg[flag]=action.enabled;cfg.enabled=!!(cfg.aiEnabled||cfg.manualEnabled);
 if(action.enabled){cfg[action.mode+"StopReason"]="";cfg[action.mode+"StartedAt"]=new Date().toISOString();}
 else{cfg[action.mode+"StopReason"]="Stopped by Self Chat command.";cfg[action.mode+"StoppedAt"]=new Date().toISOString();}
 writeData(uid,d);resetScheduler(uid);
 const state=action.enabled?"🟢 STARTED":"🔴 STOPPED";
 await sendSelfChatNotice(uid,(action.enabled?"▶️":"⏹️")+" *"+action.label+" "+state+"*\nCommand: *"+String(command).toUpperCase()+"*\n"+(action.enabled?"Dashboard scheduler updated.":"यह posting mode बंद कर दिया गया है."));
 termLog("OK","Self Chat posting command · "+command+" · "+uid);
 return true;
}

async function handleIncoming(uid,ev){
 const waSocket=sockets.get(uid);
 const inboundMessages=(ev.messages||[]).filter(m=>{
  const key=m?.key||{},jid=String(key.remoteJid||"");
  return !!m?.message&&!key.fromMe&&!!jid&&jid!=="status@broadcast"&&!jid.endsWith("@newsletter");
 });
 const logNow=Date.now(),lastInboundLog=incomingEventLogLastAt.get(uid)||0;
 if(inboundMessages.length&&logNow-lastInboundLog>=30000){
  incomingEventLogLastAt.set(uid,logNow);
  termLog("INFO","WhatsApp incoming messages · count="+inboundMessages.length+" · user "+uid);
 }
 await handleSelfChatPhotoImport(uid,ev,waSocket);
 const data=readData(uid),settings=data.settings||{},cfg=settings.autoReply||{};
 const previousListCount=Array.isArray(cfg.commentLists)?cfg.commentLists.length:0;
 migrateLegacyCommentLists(cfg);
 if(cfg.commentLists.length!==previousListCount){settings.autoReply=cfg;data.settings=settings;writeData(uid,data);termLog("OK","Legacy Auto Reply comments migrated · lists="+cfg.commentLists.length+" · comments="+cfg.commentLists.reduce((n,x)=>n+(x.comments||[]).length,0)+" · user "+uid);}
 // Owner self-chat commands: "wm: text", "wm off", "wm on", "comment add: text".
 for(const m of ev.messages||[]){
  const key=m.key||{},body=m.message||{},jid=key.remoteJid||"";
  // Ignore messages authored by this bot; otherwise its own prompts can be mistaken for the user's watermark and recurse forever.
  const botSent=selfChatBotSentMessageIds.get(uid);
  if(key.id&&botSent?.has(key.id)){botSent.delete(key.id);continue;}
  // Baileys can emit the same self-chat message in multiple upsert events; process each ID once.
  if(key.id){let seen=processedSelfChatMessageIds.get(uid);if(!seen){seen=new Set();processedSelfChatMessageIds.set(uid,seen);}if(seen.has(key.id))continue;seen.add(key.id);if(seen.size>5000)processedSelfChatMessageIds.set(uid,new Set([...seen].slice(-2500)));}
  const normalizeJid=value=>String(value||"").replace(/:\d+(?=@)/,"");
  const ownJids=[normalizeJid(waSocket?.user?.id),normalizeJid(waSocket?.user?.lid)].filter(Boolean);
  const incomingJids=[normalizeJid(jid),normalizeJid(key.remoteJidAlt)].filter(Boolean);
  if(readStore().users.find(x=>x.id===uid)?.role!=="admin")continue;
  if(!key.fromMe||!waSocket?.user||!incomingJids.some(x=>ownJids.includes(x)))continue;
  const command=String(body.conversation||body.extendedTextMessage?.text||"").trim();
  if(/^SP$/i.test(command)){
   selfChatSpBatches.delete(uid);
   await sendSelfChatNotice(uid,"ℹ️ SP अब केवल Dashboard से चलाएँ। Dashboard के SP Photos कार्ड में START SP / STOP SP controls इस्तेमाल करें।");
   continue;
  }
  if(false){
   const dir=mediaQueueDir(uid,"sp");fs.mkdirSync(dir,{recursive:true});
   const queueFiles=fs.readdirSync(dir).filter(n=>/\.(png|jpe?g|webp)$/i.test(n));
   const queuedItems=queueFiles.map(name=>({buffer:fs.readFileSync(path.join(dir,name)),mimetype:/\.png$/i.test(name)?"image/png":/\.webp$/i.test(name)?"image/webp":"image/jpeg",queueName:name}));
   selfChatSpBatches.set(uid,{items:queuedItems,queueFiles,stage:"media",startedAt:Date.now()});
   await sendSelfChatNotice(uid,queuedItems.length?"🖼️ *SP QUEUE READY*\nDashboard के SP सेक्शन से *"+queuedItems.length+" photos* ली गई हैं। पोस्टिंग शुरू करने के लिए *DONE* भेजें। नई photos भी इसी batch में भेज सकते हैं।":"🖼️ *SP PHOTO BATCH READY*\nSP सेक्शन खाली है। अब WhatsApp Self Chat में photos भेजें। फोटो पूरी होने के बाद *DONE* भेजें।");
   continue;
  }
  const spBatch=selfChatSpBatches.get(uid);
  if(spBatch&&spBatch.stage==="media"&&unwrapWhatsAppMessage(body).imageMessage){
   try{
    if(spBatch.items.length>=30)throw new Error("एक SP batch में अधिकतम 30 photos भेज सकते हैं।");
    const baileys=await import("@whiskeysockets/baileys");
    const raw=await baileys.downloadMediaMessage(m,"buffer",{},{logger:pino({level:"silent"}),reuploadRequest:waSocket.updateMediaMessage});
    if(!Buffer.isBuffer(raw)||!raw.length)throw new Error("Photo download खाली मिला।");
    if(raw.length>16*1024*1024)throw new Error("Photo file size 16 MB से बड़ा है।");
    spBatch.items.push({buffer:raw,mimetype:unwrapWhatsAppMessage(body).imageMessage.mimetype||"image/jpeg"});
   }catch(e){await sendSelfChatNotice(uid,"⚠️ SP photo add नहीं हुई: "+String(e.message||e).slice(0,180));}
   continue;
  }
  if(spBatch&&spBatch.stage==="media"&&/^DONE$/i.test(command)){
   if(!spBatch.items.length){await sendSelfChatNotice(uid,"⚠️ अभी कोई photo नहीं मिली। पहले photos भेजें।");continue;}
   spBatch.stage="processing";
   const dataNow=readData(uid),spCfg=dataNow.settings?.autoPosting||{};
   const groups=[...new Set((Array.isArray(spCfg.groupIds)?spCfg.groupIds:[]).filter(x=>typeof x==="string"&&x.endsWith("@g.us")))];
   if(!groups.length){selfChatSpBatches.delete(uid);await sendSelfChatNotice(uid,"⚠️ LIVE POSTING में कोई group selected नहीं है। SP batch cancel कर दी गई।");continue;}
   const watermark=dataNow.settings?.watermarkEnabled===false?"":String(dataNow.settings?.watermark||"").trim();
   if(!getGeminiKeys(uid).length){selfChatSpBatches.delete(uid);await sendSelfChatNotice(uid,"❌ SP POSTING रुकी: Gemini API Key नहीं मिली। Dashboard में Gemini API Key जोड़कर दोबारा SP शुरू करें।");continue;}
   await sendSelfChatNotice(uid,"🤖 "+spBatch.items.length+" photos के text को AI पढ़ रहा है। Key में error आया तो कोई पोस्ट नहीं जाएगी।");
   const captions=[];
   try{
    for(let i=0;i<spBatch.items.length;i++){
     const prompt="Extract ONLY the main shayari/poem or joke text intended as the central quote on this image, preserving its original words, line breaks, punctuation and emojis. Ignore completely all watermarks, creator names, Instagram/social media handles, usernames, logos, page names, signatures, website URLs, phone numbers, promotional text, borders, labels, and any other peripheral text. Do not include or describe those elements. Do not rewrite, improve, summarize, or add any words. If there is no clearly identifiable central shayari/quote/joke, return exactly: NO_READABLE_TEXT";
     const extracted=String(await geminiText(uid,prompt,spBatch.items[i].buffer,spBatch.items[i].mimetype,undefined,900,0.1)).trim();
     if(!extracted||/^NO_READABLE_TEXT$/i.test(extracted))throw new Error("Photo "+(i+1)+" में पढ़ने योग्य Shayari/Joke text नहीं मिला।");
     const livePostFormat=getSharedPostFormat();
     const formattedCaption=livePostFormat?applySelfChatFormat(extracted,livePostFormat):extracted;
     captions.push(formattedCaption+(watermark?"\n\n"+watermark:""));
    }
   }catch(e){
    selfChatSpBatches.delete(uid);
    const message=String(e.message||e).slice(0,700);
    await sendSelfChatNotice(uid,"❌ *SP POSTING CANCELLED*\nAI से सभी photos का caption तैयार नहीं हुआ, इसलिए एक भी पोस्ट नहीं भेजी गई।\n\n*Error:* "+message+"\n\nGemini API Key/Quota ठीक करके फिर SP शुरू करें।");
    termLog("ERROR","SP AI caption preparation failed; no posts sent · "+message+" · user "+uid);
    continue;
   }
   await sendSelfChatNotice(uid,"✅ AI captions तैयार। अब "+(spBatch.items.length*groups.length)+" अलग posts भेजी जाएँगी ("+spBatch.items.length+" photos × "+groups.length+" LIVE POSTING groups)।");
   let sentPosts=0,failedPosts=0;
   const groupResults=await Promise.allSettled(groups.map(async(groupId,groupIndex)=>{
    for(let mediaIndex=0;mediaIndex<spBatch.items.length;mediaIndex++){
     const item=spBatch.items[mediaIndex],caption=captions[mediaIndex];
     let delivered=false,lastError=null;
     for(let attempt=1;attempt<=5;attempt++){
      try{if(!waSocket?.user)throw new Error("WhatsApp disconnected during SP posting.");await waSocket.sendMessage(groupId,{image:item.buffer,mimetype:item.mimetype,caption});delivered=true;sentPosts++;break;}
      catch(e){lastError=e;if(attempt<5){termLog("WARN","SP retry "+attempt+"/5 · group "+groupId+" · photo "+(mediaIndex+1)+" · "+String(e.message||e));await new Promise(resolve=>setTimeout(resolve,Math.min(30000,2000*Math.pow(2,attempt-1))));}}
     }
     if(!delivered){failedPosts++;termLog("ERROR","SP post failed after retries · "+groupId+" · photo "+(mediaIndex+1)+" · "+String(lastError?.message||lastError));}
     if(delivered)await new Promise(resolve=>setTimeout(resolve,1200));
    }
    return groupId;
   }));
   groupResults.forEach((result,index)=>{if(result.status==="rejected"){failedPosts+=spBatch.items.length;termLog("ERROR","SP group task failed · "+groups[index]+" · "+String(result.reason?.message||result.reason));}});
   const expected=spBatch.items.length*groups.length;
   if(failedPosts===0&&Array.isArray(spBatch.queueFiles)){const dir=mediaQueueDir(uid,"sp");for(const name of spBatch.queueFiles){const file=path.join(dir,path.basename(name));if(fs.existsSync(file))fs.unlinkSync(file);}}
   selfChatSpBatches.delete(uid);
   await sendSelfChatNotice(uid,"🏁 *SP BATCH RESULT*\n📸 Photos: *"+spBatch.items.length+"*\n👥 LIVE POSTING groups: *"+groups.length+"*\n📨 Expected posts: *"+expected+"*\n✅ Sent: *"+sentPosts+"*\n⚠️ Failed after 5 retries: *"+failedPosts+"*");
   termLog("OK","SP batch finished · photos="+spBatch.items.length+" · groups="+groups.length+" · sent="+sentPosts+" · failed="+failedPosts+" · user "+uid);
   continue;
  }
  if(/^VC$/i.test(command)){
   selfChatVcBatches.delete(uid);
   await sendSelfChatNotice(uid,"ℹ️ VC अब केवल Dashboard से चलाएँ। Dashboard के VC Photos & Videos कार्ड में START VC / STOP VC controls इस्तेमाल करें।");
   continue;
  }
  if(false){
   const dir=mediaQueueDir(uid,"vc");fs.mkdirSync(dir,{recursive:true});
   const queueFiles=fs.readdirSync(dir).filter(n=>/\.(png|jpe?g|webp|mp4|mov|m4v)$/i.test(n));
   const queuedItems=queueFiles.map(name=>{const video=/\.(mp4|mov|m4v)$/i.test(name);return {type:video?"video":"image",buffer:fs.readFileSync(path.join(dir,name)),mimetype:video?(/\.mov$/i.test(name)?"video/quicktime":/\.m4v$/i.test(name)?"video/x-m4v":"video/mp4"):(/\.png$/i.test(name)?"image/png":/\.webp$/i.test(name)?"image/webp":"image/jpeg"),queueName:name};});
   selfChatVcBatches.set(uid,{items:queuedItems,queueFiles,stage:"media",startedAt:Date.now()});
   await sendSelfChatNotice(uid,queuedItems.length?"🎬 *VC QUEUE READY*\nDashboard के VC सेक्शन से *"+queuedItems.length+" media files* ली गई हैं। और media जोड़ें या *DONE* भेजें।":"🎬 *VC MEDIA BATCH READY*\nVC सेक्शन खाली है। अब photos/videos भेजें। Media पूरी होने के बाद *DONE* भेजें।");
   continue;
  }
  const vcMessage=unwrapWhatsAppMessage(body);
  const vcBatch=selfChatVcBatches.get(uid);
  if(vcBatch&&vcBatch.stage==="media"&&(vcMessage.imageMessage||vcMessage.videoMessage)){
   try{
    if(vcBatch.items.length>=30)throw new Error("एक VC batch में अधिकतम 30 media items भेज सकते हैं।");
    const baileys=await import("@whiskeysockets/baileys");
    const raw=await baileys.downloadMediaMessage(m,"buffer",{},{logger:pino({level:"silent"}),reuploadRequest:waSocket.updateMediaMessage});
    if(!Buffer.isBuffer(raw)||!raw.length)throw new Error("Media download खाली मिला।");
    const isVideo=!!vcMessage.videoMessage;
    const limit=isVideo?64*1024*1024:16*1024*1024;
    if(raw.length>limit)throw new Error((isVideo?"Video":"Photo")+" file size limit से बड़ा है।");
    const videoThumbnail=isVideo?makeVideoJpegThumbnail(raw):null;
    if(isVideo&&!videoThumbnail)throw new Error("Video thumbnail नहीं बन पाया। Termux में पहले 'pkg install ffmpeg -y' चलाएँ, फिर वीडियो दोबारा भेजें।");
    vcBatch.items.push({type:isVideo?"video":"image",buffer:raw,mimetype:(isVideo?vcMessage.videoMessage:vcMessage.imageMessage).mimetype||(isVideo?"video/mp4":"image/jpeg"),...(videoThumbnail?{jpegThumbnail:videoThumbnail}:{})});
    // VC media stays temporary in memory and is never added to Gallery.
   }catch(e){await sendSelfChatNotice(uid,"⚠️ VC media add नहीं हुआ: "+String(e.message||e).slice(0,180));}
   continue;
  }
  if(vcBatch&&vcBatch.stage==="media"&&/^DONE$/i.test(command)){
   if(!vcBatch.items.length){await sendSelfChatNotice(uid,"⚠️ अभी कोई photo/video नहीं मिली। पहले media भेजें।");continue;}
   vcBatch.stage="watermark";
   const photoCount=vcBatch.items.filter(x=>x.type==="image").length;
   const videoCount=vcBatch.items.filter(x=>x.type==="video").length;
   await sendSelfChatNotice(uid,"📦 *VC MEDIA RECEIVED*\n📸 Photos: *"+photoCount+"*\n🎬 Videos: *"+videoCount+"*\n📁 Total media: *"+vcBatch.items.length+"*");
   const vcSettings=readData(uid).settings||{};
   vcBatch.watermark=vcSettings.vcWatermarkEnabled===false?"":String(vcSettings.vcWatermark||"").trim().slice(0,500);
   await sendSelfChatNotice(uid,vcBatch.watermark?"🖋️ Dashboard का अलग VC watermark लागू कर दिया गया है। पोस्टिंग शुरू करने के लिए *DONE* भेजें।":"ℹ️ VC watermark OFF है या खाली है। बिना watermark पोस्ट करने के लिए *DONE* भेजें।");
   continue;
  }
  if(vcBatch&&vcBatch.stage==="watermark"&&command){
   if(/^DONE$/i.test(command)){

    const finalCaption=vcBatch.watermark;
    const dataNow=readData(uid),postCfg=dataNow.settings?.autoPosting||{};
    const groups=[...new Set((Array.isArray(postCfg.groupIds)?postCfg.groupIds:[]).filter(x=>typeof x==="string"&&x.endsWith("@g.us")))];
    if(!groups.length){selfChatVcBatches.delete(uid);await sendSelfChatNotice(uid,"⚠️ LIVE POSTING में कोई group selected नहीं है। VC batch cancel कर दी गई।");continue;}
    if(!waSocket?.user){selfChatVcBatches.delete(uid);await sendSelfChatNotice(uid,"⚠️ WhatsApp connected नहीं है। VC batch cancel कर दी गई।");continue;}
    selfChatVcBatches.delete(uid);
    await sendSelfChatNotice(uid,"🚀 VC POSTING शुरू: *"+vcBatch.items.length+"* media × *"+groups.length+"* LIVE POSTING groups।");
    let sentPosts=0,failedPosts=0;
    const failedDetails=[];
    // Start all selected groups together; preserve item order within each group.
    const groupResults=await Promise.allSettled(groups.map(async(groupId,groupIndex)=>{
     for(let mediaIndex=0;mediaIndex<vcBatch.items.length;mediaIndex++){
      const item=vcBatch.items[mediaIndex];
      const payload=item.type==="video"?{video:item.buffer,mimetype:item.mimetype,caption:finalCaption,...(item.jpegThumbnail?{jpegThumbnail:item.jpegThumbnail}:{})}:{image:item.buffer,mimetype:item.mimetype,caption:finalCaption};
      let delivered=false,lastError=null;
      for(let attempt=1;attempt<=5;attempt++){
       try{if(!waSocket?.user)throw new Error("WhatsApp disconnected during VC posting.");await waSocket.sendMessage(groupId,payload);delivered=true;sentPosts++;break;}
       catch(e){lastError=e;if(attempt<5){termLog("WARN","VC retry "+attempt+"/5 · group "+groupId+" · media "+(mediaIndex+1)+" · "+String(e.message||e));await new Promise(resolve=>setTimeout(resolve,Math.min(30000,2000*Math.pow(2,attempt-1))));}}
      }
      if(!delivered){failedPosts++;failedDetails.push("Group "+(groupIndex+1)+" · Media "+(mediaIndex+1));termLog("ERROR","VC media failed after retries · "+groupId+" · media "+(mediaIndex+1)+" · "+String(lastError?.message||lastError));}
      if(delivered)await new Promise(resolve=>setTimeout(resolve,1200));
     }
     return groupId;
    }));
    groupResults.forEach((result,index)=>{if(result.status==="rejected"){failedPosts+=vcBatch.items.length;failedDetails.push("Group "+(index+1)+" · send task error");termLog("ERROR","VC group task failed · "+groups[index]+" · "+String(result.reason?.message||result.reason));}});
    const expectedPosts=vcBatch.items.length*groups.length;
    const complete=failedPosts===0;
    if(complete&&Array.isArray(vcBatch.queueFiles)){const dir=mediaQueueDir(uid,"vc");for(const name of vcBatch.queueFiles){const file=path.join(dir,path.basename(name));if(fs.existsSync(file))fs.unlinkSync(file);}}
    await sendSelfChatNotice(uid,"🏁 *VC BATCH RESULT*\n📦 Media: *"+vcBatch.items.length+"*\n👥 LIVE POSTING groups: *"+groups.length+"*\n📨 Expected posts: *"+expectedPosts+"*\n✅ Sent successfully: *"+sentPosts+"*\n⚠️ Failed posts after 5 retries: *"+failedPosts+"*"+(complete?"\n🎉 सभी selected groups में पूरी batch भेजी गई।": "\n❗कुछ पोस्ट अभी नहीं भेजी जा सकीं:\n"+failedDetails.slice(0,20).join("\n")));
    termLog("OK","VC batch finished · media="+vcBatch.items.length+" · groups="+groups.length+" · sent="+sentPosts+" · failed="+failedPosts+" · user "+uid);
    continue;
   }
   vcBatch.watermark=String(command);
   await sendSelfChatNotice(uid,"✅ Watermark मिल गया।\nपोस्टिंग शुरू करने के लिए अब *DONE* भेजें।");
   continue;
  }
  if(body.documentMessage||body.documentWithCaptionMessage||(!command&&unwrapWhatsAppMessage(body).documentMessage)){
   if(await handleSelfChatTextDocumentImport(uid,m,waSocket))continue;
  }
  if(!command)continue;
  if(await handleSelfChatPostingCommand(uid,command,waSocket,jid,m))continue;
  if(/^CM$/i.test(command)){
   selfChatFormatPending.set(uid,"comments");
   const current=readData(uid).settings?.autoReply?.commentFormat||"PLAIN";
   const ack=["👑 *PRADEEP KMT • COMMENT FORMAT MODE*","✅ अब B / I / M / F / Q / H / N में से कोई एक भेजें।","🔒 यह फॉर्मेट सिर्फ Auto Reply के Comments पर लागू होगा।","📌 अभी Comment Format: *"+current+"*","ℹ️ बिना CM भेजे B/I/M/F/Q/H/N भेजने पर पुराना Group Post Format ही बदलेगा।"].join("\n");
   try{await waSocket.sendMessage(jid,{text:ack},{quoted:m});}catch(e){termLog("ERROR","Comment format mode acknowledgement failed · "+e.message);}
   continue;
  }
  if(/^(B|I|M|F|Q|H|N)$/i.test(command)){
   const mode=command.toUpperCase();
   const labels={B:"Bold",I:"Italic + Smart Highlight",M:"Monospace",F:"Inline Frame",Q:"Quote + Smart Highlight",H:"Smart Highlight",N:"Single Line Frame"};
   const pendingScope=selfChatFormatPending.get(uid);
   if(pendingScope==="comments"){
    selfChatFormatPending.delete(uid);
    const d=readData(uid);d.settings=d.settings||{};d.settings.autoReply=d.settings.autoReply||{};d.settings.autoReply.commentFormat=mode;writeData(uid,d);
    const sample="बहुत खूबसूरत अंदाज़ है आपका।";
    const ack=["👑 *PRADEEP KMT • COMMENT FORMAT ON*","✅ *ACTIVE: "+mode+" — "+labels[mode]+"*","✨ *Example:*",applySelfChatFormat(sample,mode),"🔒 अब यह Format सिर्फ Auto Reply के Comments में लगेगा।","📌 नया Format बदलने के लिए Self Chat में फिर *CM* भेजें, फिर B/I/M/F/Q/H/N भेजें।","📝 Group Post का Format इससे नहीं बदलेगा।"].join("\n");
    try{await waSocket.sendMessage(jid,{text:ack},{quoted:m});}catch(e){termLog("ERROR","Comment format acknowledgement failed · "+e.message);}
    termLog("OK","Auto Reply comment format changed · "+mode+" · account "+uid);
    continue;
   }
   setSharedPostFormat(mode);
   const demo=applySelfChatFormat("कुछ यादें दिल के बहुत करीब होती हैं।",mode);
   const sample="कुछ यादें दिल के बहुत करीब होती हैं।";
   const ack=[
    "👑 *PRADEEP KMT • FORMAT ON*",
    "✅ *ACTIVE: "+mode+" — "+labels[mode]+"*",
    "✨ *इस मोड का Example:*",
    demo,
    "",
    "📌 *दूसरे Commands भी यूज करें:*",
    "B = Bold  → "+applySelfChatFormat(sample,"B"),
    "I = Italic + Highlight  → "+applySelfChatFormat(sample,"I"),
    "M = Monospace  → "+applySelfChatFormat(sample,"M"),
    "F = Frame  → "+applySelfChatFormat(sample,"F"),
    "Q = Quote  → "+applySelfChatFormat(sample,"Q"),
    "H = Highlight  → "+applySelfChatFormat(sample,"H"),
    "N = Single Line  → "+applySelfChatFormat(sample,"N"),
    "",
    "💬 Self Chat में B / I / M / F / Q / H / N भेजें।",
    "🔒 यह फॉर्मेट आपके WhatsApp के AI + Manual Posts पर लागू है।",
    "👑 *PRADEEP KMT*"
   ].join("\n");
   try{await waSocket.sendMessage(jid,{text:ack},{quoted:m});}catch(e){termLog("ERROR","Self-chat format acknowledgement failed · "+e.message);}
   termLog("OK","Shared group post format changed · "+mode+" · account "+uid);
   continue;
  }
  let changed=false;
  if(/^wm\s+off$/i.test(command)){data.settings.watermarkEnabled=false;changed=true;}
  else if(/^wm\s+on$/i.test(command)){data.settings.watermarkEnabled=true;changed=true;}
  else if(/^wm\s*:\s*/i.test(command)){data.settings.watermark=command.replace(/^wm\s*:\s*/i,"").slice(0,500);data.settings.watermarkEnabled=true;changed=true;}
  else if(/^comment\s+add\s*:\s*/i.test(command)){data.settings.autoReply=data.settings.autoReply||{};const cfg=data.settings.autoReply,list=cfg.comments=cfg.comments||[],fresh=[];const seen=new Set(list.map(x=>String(x).trim().normalize("NFKC").toLocaleLowerCase("hi-IN")));for(const line of command.replace(/^comment\s+add\s*:\s*/i,"").split(/\r?\n/)){const item=line.trim();if(!item||item.length>4000)continue;const key=item.normalize("NFKC").toLocaleLowerCase("hi-IN");if(!seen.has(key)&&list.length<1000){seen.add(key);list.push(item);fresh.push(item);}}if(fresh.length)appendCommentLibraryLists(cfg,fresh,false);changed=true;}
  else if(/^comment\s+remove\s*:\s*/i.test(command)){data.settings.autoReply=data.settings.autoReply||{};data.settings.autoReply.comments=(data.settings.autoReply.comments||[]).filter(x=>x!==command.replace(/^comment\s+remove\s*:\s*/i,"").trim());changed=true;}
  else if(/^comment\s+clear$/i.test(command)){data.settings.autoReply=data.settings.autoReply||{};data.settings.autoReply.comments=[];changed=true;}
  if(changed){
   writeData(uid,data);
   const owner=readStore().users.find(x=>x.id===uid&&x.role==="admin");
   if(owner){
    try{await waSocket.sendMessage(jid,{text:"Pradeep Kmt settings updated for your WhatsApp."},{quoted:m});}catch{}
   }
  }
 }
 if(!waSocket?.user)return;
 const postingCfg=readData(uid).settings?.autoPosting||{};
 const selectedPostingGroups=Array.isArray(postingCfg.groupIds)?postingCfg.groupIds:[];
 const ownPostIds=Array.isArray(postingCfg.ownPhotoPostIds)?postingCfg.ownPhotoPostIds:[];
 const scheduledReplyIds=new Set();
 for(const m of ev.messages||[]){
  const key=m.key||{},jid=key.remoteJid||"";
  if(!jid.endsWith("@g.us")||key.fromMe||!selectedPostingGroups.includes(jid))continue;
  const body=unwrapWhatsAppMessage(m.message||{});
  const contexts=[body.extendedTextMessage?.contextInfo,body.imageMessage?.contextInfo,body.videoMessage?.contextInfo,body.documentMessage?.contextInfo].filter(Boolean);
  const context=contexts.find(x=>x.stanzaId)||null;
  if(cfg.enabled||!context?.stanzaId||!ownPostIds.some(x=>x.groupId===jid&&x.messageId===context.stanzaId))continue;
  const replyText=String(body.conversation||body.extendedTextMessage?.text||body.imageMessage?.caption||body.videoMessage?.caption||body.documentMessage?.caption||"").trim();
  if(!isLikelyShayari(replyText))continue;
  const mid=String(key.id||"");if(!mid)continue;
  const seenKey=uid+":post-reply:"+mid;if(replySeen.has(seenKey))continue;replySeen.add(seenKey);scheduledReplyIds.add(mid);
  const queue=pendingPostReplies.get(uid)||new Map(),items=queue.get(jid)||[];
  if(items.length<20){items.push({message:m,messageId:mid});queue.set(jid,items);pendingPostReplies.set(uid,queue);termLog("INFO","Eligible shayari reply queued for next scheduled photo post · "+jid+" · user "+uid);}
 }
 const autoReplyGroups=Array.isArray(cfg.groupIds)?cfg.groupIds:[];
 if(!cfg.enabled)return;
 for(const m of ev.messages||[]){
  const key=m.key||{},jid=key.remoteJid||"";
  if(!jid.endsWith("@g.us")||key.fromMe||scheduledReplyIds.has(key.id))continue;
  const groupSelected=autoReplyGroups.includes(jid);
  if(!groupSelected)continue;
  const msg=unwrapWhatsAppMessage(m.message||{}),textBody=msg.conversation||msg.extendedTextMessage?.text||msg.imageMessage?.caption||msg.videoMessage?.caption||msg.documentMessage?.caption||"";
  const commentMode="ai"; // AI generates replies from each incoming message.
  const conversationKey=uid+":"+jid;
  const recentGroupMessages=aiGroupConversation.get(conversationKey)||[];
  const currentGroupLine=String(textBody|| (msg.imageMessage?"[image]":msg.videoMessage?"[video]":"")).replace(/\s+/g," ").trim().slice(0,350);
  if(currentGroupLine){recentGroupMessages.push(currentGroupLine);aiGroupConversation.set(conversationKey,recentGroupMessages.slice(-8));}
  const mediaPost=!!(msg.imageMessage||msg.videoMessage);
  const mediaCaption=String(msg.imageMessage?.caption||msg.videoMessage?.caption||msg.documentMessage?.caption||"").trim();
  const contextInfo=msg.extendedTextMessage?.contextInfo||msg.imageMessage?.contextInfo||msg.videoMessage?.contextInfo||msg.documentMessage?.contextInfo||{};
  const botJids=[String(waSocket.user?.id||"").replace(/:\d+(?=@)/,""),String(waSocket.user?.lid||"").replace(/:\d+(?=@)/,"")].filter(Boolean);
  const mentioned=(Array.isArray(contextInfo.mentionedJid)?contextInfo.mentionedJid:[]).some(x=>botJids.includes(String(x).replace(/:\d+(?=@)/,"")));
  const repliedToBot=!!contextInfo.stanzaId&&!!contextInfo.participant&&botJids.includes(String(contextInfo.participant).replace(/:\d+(?=@)/,""));
  const addressedToBot=mentioned||repliedToBot;
  // A media-only post with no caption is not an invitation to invent a visual compliment.
  // Reply to it only when someone explicitly mentions/replies to this bot.
  if(mediaPost&&!String(textBody||"").trim()&&!mediaCaption&&!addressedToBot){termLog("INFO","AI Auto Reply skipped media-only message without caption or direct mention · group "+jid);continue;}
  if(!String(textBody||"").trim()&&!mediaPost)continue;
  // Do not send an AI reply to a message that is only punctuation such as "?" or "...".
  if(!mediaPost&&/^[\s?؟!.…,:;،؛]+$/.test(String(textBody||"")))continue;
  const mid=key.id||crypto.createHash("sha1").update(jid+textBody).digest("hex");
  const seenKey=uid+":"+mid;if(replySeen.has(seenKey))continue;replySeen.add(seenKey);
  const senderId=String(key.participant||m.participant||"").replace(/:\d+(?=@)/,"");
  const senderKey=senderId?uid+":"+senderId:"";
  const spamKey=senderKey?uid+":"+jid+":"+senderId:"";
  const receivedAt=Date.now();
  // Per-member spam guard: each sender in each group can trigger at most one reply every 15 seconds.
  const cooldownSeconds=15;
  if(spamKey){
   const lastAcceptedAt=autoReplySpamCooldown.get(spamKey)||0;
   if(receivedAt-lastAcceptedAt<cooldownSeconds*1000){termLog("INFO","Member reply cooldown active (15s) · group "+jid+" · sender "+senderId);continue;}
   // Reserve immediately so rapid/concurrent messages from this sender cannot queue multiple AI replies.
   autoReplySpamCooldown.set(spamKey,receivedAt);
  }
  const managedLists=Array.isArray(settings.autoReply?.commentLists)?settings.autoReply.commentLists:null;
  const activeLists=managedLists?managedLists.filter(list=>list?.active&&Array.isArray(list.comments)&&list.comments.length):[];
  const comments=managedLists?activeLists.flatMap(list=>list.comments.map(x=>String(x).trim()).filter(Boolean)):(cfg.comments||["Wow","Super","Nyc"]).map(x=>String(x).trim()).filter(Boolean);
  let comment="",commentIndex=0,cycleKey="";
  if(commentMode==="ai"){

   let replyImageBuffer=null,replyImageMime=msg.imageMessage?.mimetype||msg.videoMessage?.mimetype||"image/jpeg";
   if(msg.imageMessage||msg.videoMessage){
    try{
     const baileys=await import("@whiskeysockets/baileys");
     replyImageBuffer=await baileys.downloadMediaMessage(m,"buffer",{},{logger:pino({level:"silent"}),reuploadRequest:waSocket.updateMediaMessage});
     const mediaLimit=msg.videoMessage?20*1024*1024:12*1024*1024;
     if(!Buffer.isBuffer(replyImageBuffer)||!replyImageBuffer.length||replyImageBuffer.length>mediaLimit)throw new Error((msg.videoMessage?"Video":"Image")+" is empty or exceeds "+Math.round(mediaLimit/1024/1024)+" MB.");
     if(msg.videoMessage&&!replyImageMime.startsWith("video/"))replyImageMime="video/mp4";
    }catch(e){termLog("WARN","AI Auto Reply could not read attached media; no normal comment fallback used · "+e.message+" · user "+uid);continue;}
   }
   const postText=String(textBody||mediaCaption|| (mediaPost?"(Media message: no caption provided.)":"")).replace(/\s+/g," ").trim().slice(0,2500);
   const recentAiReplies=aiReplyRecent.get(conversationKey)||[];
    const recentGroupContext=(aiGroupConversation.get(conversationKey)||[]).slice(-7,-1);
    const prompt=[
     "Write ONE reply to the latest WhatsApp group message. Sound like an ordinary Indian person chatting casually in a real WhatsApp group, not an AI assistant.",
     "Understand the actual meaning using recent group chat. Short replies like haan, achha, kyun, kahan, ok or emojis may refer to earlier messages. If there is nothing natural or useful to say, return exactly [SKIP]. Silence is better than a fake comment.",
     "Use simple spoken Hindi or Hinglish, the way people actually type. Avoid textbook Hindi, polished writing, corporate language and unnatural translations. Hindi -> casual Devanagari; Hinglish -> natural Hinglish; English -> simple English. Match the latest message.",
     "Do not make every reply praise, agreement, joke, question or reaction. Sometimes answer directly, add a relevant thought, or gently disagree if appropriate. Match the mood. Never force slang or an emoji.",
     "Never use robotic stock lines, motivational quotes, shayari, generic praise or filler. Avoid phrases like 'बिल्कुल सही', 'बहुत खूब', 'सही कहा आपने', 'वाह क्या बात है', 'आपकी बात से सहमत हूँ'. Do not repeat the sender's message in other words.",
     "Do not invent personal stories, location, activity, relationships, memories or facts. Do not pretend to be Pradeep KMT. If asked something personal that chat does not establish, say naturally that you cannot confirm it.",
     "Usually 2–10 words or one short sentence. No fixed template, no unnecessary question, at most one emoji if it genuinely fits.",
     "For a photo/video with a caption, reply to the caption's meaning, not the visual appearance. For media without a caption, return [SKIP] unless directly addressed and there is a clear detail to answer. Never invent what media shows.",
     "Recent messages in THIS group (oldest first): "+(recentGroupContext.length?recentGroupContext.join(" | "):"No useful earlier context."),
     "Recent replies already sent in THIS group (do not reuse wording, idea, opening or sentence structure): "+(recentAiReplies.length?recentAiReplies.join(" | "):"None yet."),
     "Do not reply just to keep the bot active. If a normal group member would not naturally answer, return exactly [SKIP].",
     "LATEST MESSAGE:",postText,
     "Return only the reply text, or exactly [SKIP]. No explanation, label, quotes or signature."
    ].join(String.fromCharCode(10));
    try{comment=String(await geminiText(uid,prompt,replyImageBuffer,replyImageMime,undefined,100,1.0)).trim().slice(0,260);}
    catch(e){termLog("WARN","AI Auto Reply generation failed; no normal comment fallback used · "+e.message+" · user "+uid);continue;}
    const normalizeReply=value=>String(value||"").normalize("NFKC").toLocaleLowerCase("hi-IN").replace(/[\p{P}\p{S}\s]/gu,"");
    const normalized=normalizeReply(comment);
    if(!comment||normalized==="skip"){termLog("INFO","AI Auto Reply skipped: no natural response needed · user "+uid);continue;}
    if(recentAiReplies.some(x=>normalizeReply(x)===normalized)){
     termLog("INFO","AI Auto Reply duplicate blocked · group "+jid+" · user "+uid);continue;
    }
    }else{
   if(!comments.length)continue;
   // Normal mode cycles through every saved comment without repeating until the list is exhausted.
   cycleKey=crypto.createHash("sha1").update(comments.join("\n")).digest("hex");
   const savedCursor=Number(settings.autoReply?.commentCursor)||0;
   const savedCycle=settings.autoReply?.commentCycleKey||"";
   commentIndex=savedCycle===cycleKey?Math.max(0,savedCursor)%comments.length:0;
   comment=comments[commentIndex];
  }
  const commentFormat=String(settings.autoReply?.commentFormat||"").toUpperCase();
  // AI Auto Reply uses only the three requested keyboard fonts, rotating styles without immediate repeats.
  const formattedComment=commentMode==="ai"?formatAutoReplyFont(comment,uid):(/^(B|I|M|F|Q|H|N)$/.test(commentFormat)?applySelfChatFormat(comment,commentFormat):comment);
  const previousReply=autoReplySendQueues.get(uid)||Promise.resolve();
  let releaseReply;const queuedReply=new Promise(resolve=>{releaseReply=resolve;});
  autoReplySendQueues.set(uid,queuedReply);
  await previousReply;
  try{
   const lastReplyAt=autoReplyLastSentAt.get(uid)||0;
   if(lastReplyAt)await new Promise(resolve=>setTimeout(resolve,10000+Math.floor(Math.random()*2001)));
   await waSocket.sendMessage(jid,{text:formattedComment},{quoted:m});
   if(commentMode==="ai"){const recent=aiReplyRecent.get(conversationKey)||[];recent.push(comment.replace(/\s+/g," ").trim().slice(0,160));aiReplyRecent.set(conversationKey,recent.slice(-20));}
   autoReplyLastSentAt.set(uid,Date.now());
   if(commentMode==="normal"){
    data.settings=data.settings||{};data.settings.autoReply=data.settings.autoReply||{};
    data.settings.autoReply.commentCursor=(commentIndex+1)%comments.length;
    data.settings.autoReply.commentCycleKey=cycleKey;writeData(uid,data);
   }
   termLog("BOT",(commentMode==="ai"?"AI":"Normal")+" Auto Reply sent · user "+uid);
  }finally{
   releaseReply();if(autoReplySendQueues.get(uid)===queuedReply)autoReplySendQueues.delete(uid);
  }
 }
}
const geminiRuntimeStatus=new Map();
const geminiNextRequestAt=new Map();
const geminiQueues=new Map();
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitForGeminiSlot(uid){const accountId=String(uid||"default");let release;const previous=geminiQueues.get(accountId)||Promise.resolve();const queued=new Promise(resolve=>{release=resolve;});geminiQueues.set(accountId,queued);await previous;try{const wait=Math.max(0,(geminiNextRequestAt.get(accountId)||0)-Date.now());if(wait)await sleep(wait);geminiNextRequestAt.set(accountId,Date.now()+5000);}finally{release();if(geminiQueues.get(accountId)===queued)geminiQueues.delete(accountId);}}
function geminiStatus(uid){return geminiRuntimeStatus.get(uid)||{lastError:"",lastErrorAt:null,lastSuccessAt:null,lastHttpStatus:null,lastFinishReason:null,lastBlockReason:null};}
function getGeminiKeys(uid){if(!uid)return [];try{const z=readData(uid).settings||{},a=Array.isArray(z.geminiApiKeys)?z.geminiApiKeys:[];const out=a.filter(x=>x&&typeof x.key==="string"&&x.key.trim()).map(x=>({...x,key:x.key.trim()}));if(!out.length&&typeof z.geminiApiKey==="string"&&z.geminiApiKey.trim())return [{id:"legacy",label:"Existing key",key:z.geminiApiKey.trim(),status:"unknown"}];return out;}catch{return [];}}
function getGeminiKey(uid){const now=Date.now(),keys=getGeminiKeys(uid),d=readData(uid),preferred=d.settings?.geminiActiveKeyId,ix=keys.findIndex(x=>x.id===preferred);for(let step=1;step<=keys.length;step++){const k=keys[(Math.max(ix,-1)+step)%keys.length];if(k&&(k.status==="active"||k.status==="unknown")&&(!k.quotaUntil||new Date(k.quotaUntil).getTime()<=now))return k.key;}return "";}
function publicGeminiKeys(uid){return getGeminiKeys(uid).map((x,i)=>({id:x.id||String(i),label:x.label||("Gemini Key "+(i+1)),masked:"••••••••"+String(x.key).slice(-4),status:x.status||"unknown",lastError:x.lastError||"",quotaUntil:x.quotaUntil||null}));}
function geminiStatus(uid){return geminiRuntimeStatus.get(uid)||{lastError:"",lastErrorAt:null,lastSuccessAt:null,lastHttpStatus:null,lastFinishReason:null,lastBlockReason:null};}
function geminiRetryDelay(message,status){const m=String(message||"");const sec=m.match(/retry in ([0-9.]+)s/i),hh=m.match(/(\\d+)h/i),mm=m.match(/(\\d+)m/i);if(sec)return Math.max(5000,Math.ceil(Number(sec[1])*1000)+1000);if(hh||mm)return Math.max(5000,((+(hh?.[1]||0)*3600)+(+(mm?.[1]||0)*60))*1000+1000);return status===429?60000:15000;}
async function geminiText(uid,prompt,imageBuffer,mime,keyOverride,maxOutputTokens=700,temperature=0.2){
 const keys=keyOverride?[{id:"test",key:String(keyOverride).trim()}]:getGeminiKeys(uid);
 if(!keys.length)throw new Error("Gemini API key is not configured. Add a key in Dashboard Settings.");
 const model=process.env.GEMINI_MODEL||"gemini-3.5-flash-lite",parts=[{text:prompt}];if(imageBuffer)parts.push({inline_data:{mime_type:mime||"image/jpeg",data:imageBuffer.toString("base64")}});
 const now=Date.now(),available=keys.filter(k=>(k.status==="active"||k.status==="unknown"||keyOverride)&&(!k.quotaUntil||new Date(k.quotaUntil).getTime()<=now));
 if(!available.length){const e=new Error("All saved Gemini API keys have reached quota. Wait for quota reset or add another available key.");e.httpStatus=429;geminiRuntimeStatus.set(uid,{...geminiStatus(uid),lastError:e.message,lastErrorAt:new Date().toISOString(),lastHttpStatus:429});throw e;}
 const d=readData(uid),settings=d.settings||{},saved=Array.isArray(settings.geminiApiKeys)?settings.geminiApiKeys:[],preferred=settings.geminiActiveKeyId;
 const allKeys=keys,preferredIndex=allKeys.findIndex(x=>x.id===preferred),startIndex=preferredIndex>=0?(preferredIndex+1)%allKeys.length:0,ordered=[];for(let step=0;step<allKeys.length;step++){const candidate=allKeys[(startIndex+step)%allKeys.length];if(available.some(x=>x.id===candidate.id))ordered.push(candidate);}let lastError=null;
 for(const entry of ordered){try{
  await waitForGeminiSlot(uid);
  const response=await fetch("https://generativelanguage.googleapis.com/v1beta/models/"+encodeURIComponent(model)+":generateContent?key="+encodeURIComponent(entry.key),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({contents:[{parts}],generationConfig:{temperature,maxOutputTokens}})});
  let result={};try{result=await response.json();}catch{}
  if(!response.ok){const message=result.error?.message||"Gemini request failed.",e=new Error("HTTP "+response.status+" · "+message);e.httpStatus=response.status;lastError=e;
   if(!keyOverride){const ix=saved.findIndex(x=>x.id===entry.id);if(ix>=0){if(response.status===429){saved[ix].status="quota";saved[ix].quotaUntil=new Date(Date.now()+geminiRetryDelay(message,429)).toISOString();saved[ix].lastError=message;}else if(response.status===400||response.status===403){saved[ix].status="error";saved[ix].lastError=message;}settings.geminiApiKeys=saved;d.settings=settings;writeData(uid,d);}}
   if([429,400,403].includes(response.status)){termLog("WARN","Gemini key unavailable · HTTP "+response.status+" · trying next saved key");continue;}throw e;
  }
  const c=result.candidates?.[0]||{},finish=String(c.finishReason||"UNKNOWN"),block=String(result.promptFeedback?.blockReason||""),output=c.content?.parts?.map(p=>typeof p.text==="string"?p.text:"").join("").trim()||"";
  if(!output){const detail=block?"prompt blocked: "+block:"finishReason: "+finish;const e=new Error("Gemini returned no text. "+detail);e.httpStatus=200;throw e;}
  if(!keyOverride){const ix=saved.findIndex(x=>x.id===entry.id);if(ix>=0){saved[ix].status="active";saved[ix].lastError="";saved[ix].quotaUntil=null;settings.geminiApiKeys=saved;settings.geminiActiveKeyId=entry.id;d.settings=settings;writeData(uid,d);}}
  geminiRuntimeStatus.set(uid,{lastError:"",lastErrorAt:null,lastSuccessAt:new Date().toISOString(),lastHttpStatus:200,lastFinishReason:finish,lastBlockReason:null,activeKeyId:entry.id||null});return output;
 }catch(e){lastError=e;if(![429,400,403].includes(e.httpStatus))break;}}
 const message=lastError?.message||"No available Gemini API key succeeded.";geminiRuntimeStatus.set(uid,{...geminiStatus(uid),lastError:message,lastErrorAt:new Date().toISOString(),lastHttpStatus:lastError?.httpStatus||null});throw lastError||new Error(message);
}
async function detectPersonInGalleryPhoto(uid,imageBuffer,mime="image/jpeg"){
 const prompt='Check whether at least one human person is visibly present in this image. A person may be shown fully or partially, close-up or in the background. Do not count statues, mannequins, dolls, toys, animals, silhouettes with no clear human form, or ordinary objects as a person. If a real person is clearly visible, return ONLY JSON {"person":true}. If no person is visible, return ONLY JSON {"person":false}. If the image is unclear or you cannot confidently decide, return ONLY JSON {"person":null}.';
 try{
  const raw=await geminiText(uid,prompt,imageBuffer,mime);
  const match=raw.match(/\{[\s\S]*\}/),parsed=JSON.parse(match?match[0]:raw);
  return parsed.person===true?true:parsed.person===false?false:null;
 }catch(e){
  termLog("WARN","Person detection unavailable · "+uid+" · "+e.message);
  return null;
 }
}
function choose(arr){return arr.length?arr[Math.floor(Math.random()*arr.length)]:null;}
function removePostedLibraryItem(uid,itemId){
 if(!itemId)return false;
 const d=readData(uid);
 let removed=false;
 for(const type of ["shayari","jokes"]){
  const idx=d[type].findIndex(x=>x&&typeof x==="object"&&x.id===itemId);
  if(idx>=0){d[type].splice(idx,1);removed=true;break;}
 }
 if(removed){delete d.trash;writeData(uid,d);}
 return removed;
}
function removePostedPhoto(uid,name){
 if(!name)return false;
 const safeName=path.basename(name),file=path.join(galleryDir(uid),safeName);
 if(!fs.existsSync(file))return false;
 // Remove the posted Gallery original permanently.
 const postedBytes=fs.readFileSync(file);
 fs.unlinkSync(file);
 // The one-time legacy migration copied files from ROOT/uploads. Remove only an
 // exact byte-for-byte duplicate there so a migrated original is not left behind.
 const legacyFile=path.join(ROOT,"uploads",safeName);
 if(legacyFile!==file&&fs.existsSync(legacyFile)){
  try{const legacyBytes=fs.readFileSync(legacyFile);if(legacyBytes.equals(postedBytes))fs.unlinkSync(legacyFile);}
  catch(e){termLog("WARN","Could not remove identical legacy photo copy · "+safeName+" · "+e.message);}
 }
 const data=readData(uid);
 if(data.settings?.photoCategories)delete data.settings.photoCategories[safeName];
 if(data.settings?.freePhotoCredits)delete data.settings.freePhotoCredits[safeName];
 writeData(uid,data);
 return true;
}
function markAutoQueuePhotoProcessed(uid,name){
 if(!name)return;
 const d=readData(uid);
 d.settings=d.settings||{};
 const cfg=d.settings.autoPosting=d.settings.autoPosting||{};
 const done=Array.isArray(cfg.autoQueueProcessedPhotos)?cfg.autoQueueProcessedPhotos:[];
 if(!done.includes(name)){done.push(name);cfg.autoQueueProcessedPhotos=done;writeData(uid,d);}
}
const postingModeTurn=new Map();
const groupListFetches=new Map();
const GROUP_LIST_CACHE_TTL_MS=12*60*60*1000;
async function getParticipatingGroups(uid,sock,forceRefresh=false){
 const data=readData(uid);data.settings=data.settings||{};
 const saved=data.settings.participatingGroupsCache;
 const now=Date.now();
 const validSaved=saved&&Array.isArray(saved.groups)&&Number.isFinite(Number(saved.savedAt));
 if(!forceRefresh&&validSaved&&now-Number(saved.savedAt)<GROUP_LIST_CACHE_TTL_MS)return Object.fromEntries(saved.groups.map(g=>[g.id,g]));
 if(!sock?.user)throw new Error("WhatsApp is not fully connected yet. Wait for the account to show Online, then refresh groups.");
 if(groupListFetches.has(uid))return groupListFetches.get(uid);
 const task=(async()=>{
  try{
   if(typeof sock?.groupFetchAllParticipating!=="function")throw new Error("WhatsApp group-list method unavailable");
   const raw=await sock.groupFetchAllParticipating();
   const groups=Object.entries(raw||{}).map(([id,g])=>({id,name:g.subject||g.name||"WhatsApp group",participants:Array.isArray(g.participants)?g.participants.length:0}));
   // A forced refresh must never silently replace a fresh WhatsApp response with stale saved groups.
   if(!groups.length&&validSaved&&!forceRefresh)return Object.fromEntries(saved.groups.map(g=>[g.id,g]));
   data.settings.participatingGroupsCache={groups,savedAt:Date.now()};
   writeData(uid,data);
   participatingGroupCache.set(uid,{groups,savedAt:Date.now()});
   termLog("INFO","WhatsApp group list refreshed · user "+uid+" · groups="+groups.length);
   return raw||{};
  }catch(e){
   if(validSaved&&!forceRefresh){
    termLog("WARN","Using saved WhatsApp group list; refresh limited · user "+uid+" · "+(e.message||String(e)));
    return Object.fromEntries(saved.groups.map(g=>[g.id,g]));
   }
   throw e;
  }
 })();
 groupListFetches.set(uid,task);
 try{return await task;}finally{groupListFetches.delete(uid);}
}
async function scheduledPost(uid,mode){
 const data=readData(uid),cfg=data.settings?.autoPosting||{};
 if(!isPostingModeEnabled(uid,mode)){logPostSkip(uid,mode,"posting is disabled");return;}
 const sock=sockets.get(uid);if(!sock?.user){logPostSkip(uid,mode,"WhatsApp is not connected");return;}
 const groups=[...new Set((Array.isArray(cfg.groupIds)?cfg.groupIds:[]).filter(x=>typeof x==="string"&&x.endsWith("@g.us")))];
 if(!groups.length){logPostSkip(uid,mode,"no Auto Posting Groups selected");return;}
 const photos=fs.readdirSync(galleryDir(uid)).filter(n=>/\.(png|jpe?g|webp)$/i.test(n));
 if(!photos.length){stopPostingMode(uid,mode,"Auto Posting Queue is empty. Previously processed photos remain safely in Gallery. Add new photos to continue.");return;}
 const manualItems=[
  ...(Array.isArray(data.shayari)?data.shayari:[]).map((x,index)=>({
   id:x&&typeof x==="object"?x.id:null,
   text:typeof x==="string"?x:(x&&typeof x.text==="string"?x.text:""),
   type:"shayari",sourceIndex:index
  })),
  ...(Array.isArray(data.jokes)?data.jokes:[]).map((x,index)=>({
   id:x&&typeof x==="object"?x.id:null,
   text:typeof x==="string"?x:(x&&typeof x.text==="string"?x.text:""),
   type:"jokes",sourceIndex:index
  }))
 ].filter(x=>x.text.trim());
 if(mode==="manual"&&!manualItems.length){stopPostingMode(uid,mode,"Manual queue is empty (no Shayari/Jokes). Add content and start Manual again from Dashboard.");return;}
 if(mode==="ai"&&!getGeminiKey(uid)){stopPostingMode(uid,mode,"Gemini API key is missing. Fix the key and start AI again from Dashboard.");return;}
 termLog("INFO",mode.toUpperCase()+" posting cycle · selected groups "+groups.length+" · photos "+photos.length+" · content "+manualItems.length+" · user "+uid);
 let photo=null,buf=null,caption="",chosenItem=null,aiCaptionVerbatim=false,aiAdvanceTurn=null,aiCaptionType="shayari";
 if(mode==="manual"){
  chosenItem=choose(manualItems);if(!chosenItem)return;
  photo=choose(photos);buf=fs.readFileSync(path.join(galleryDir(uid),photo));caption=String(chosenItem.text||"").trim();
 }else{
  // Generate the writing independently; the selected photo is attachment-only and is never sent to Gemini.
  photo=choose(photos);
  // Photo Studio stores images pre-normalized as JPEG; reuse the prepared bytes instead of re-encoding every cycle.
  buf=fs.readFileSync(path.join(galleryDir(uid),photo));
  const contentMode=["shayari","jokes","mix"].includes(cfg.aiContentMode)?cfg.aiContentMode:"mix";
  const moodInstruction=String(cfg.aiMoodTag||"").trim().slice(0,180);
  const selectedTurn=contentMode==="mix"?(cfg.aiCaptionTurn==="jokes"?"jokes":"shayari"):contentMode;
  aiCaptionType=selectedTurn;
  aiAdvanceTurn=contentMode==="mix"?(selectedTurn==="shayari"?"jokes":"shayari"):null;
  const writingBrief=selectedTurn==="jokes"
   ?"Write a fresh, genuinely funny Hindi joke in 2–3 short lines. Write like a naturally witty person, not like a template. Choose an everyday situation and find an unexpected, clever punchline that truly follows from it. Be playful and original; do not explain the joke."
   :"Write beautiful, heartfelt Hindi shayari in exactly 2 lines. Let the thought and feeling lead naturally. Make both lines sound as if they belong together, with pleasing rhythm and a natural rhyme if it fits. Use simple, striking words and an ending that stays with the reader. Do not force rhyme or use stock phrases.";
  let fullPrompt="You are a talented Hindi writer with your own creative voice. Don't overthink or follow a mechanical formula. Write something fresh that a person would genuinely enjoy reading or sharing. "+writingBrief+" Write in fluent, natural Devanagari Hindi. Keep the required line count. Add 3–4 suitable emojis tastefully after the words are written. Return only the writing—no title or explanation. The photo is unrelated; do not mention it.";
  const historyData=readData(uid);
  const history=Array.isArray(historyData.settings?.autoPosting?.aiCaptionHistory)?historyData.settings.autoPosting.aiCaptionHistory:[];
  const norm=value=>String(value||"").toLowerCase().replace(/[\p{Extended_Pictographic}\uFE0F]/gu," ").replace(/[^\p{L}\p{N}]+/gu," ").trim();
  const tokenSet=value=>new Set(norm(value).split(/\s+/).filter(word=>word.length>1));
  const isRecentDuplicate=value=>{
   const key=norm(value);if(!key)return true;
   const words=tokenSet(key);
   return history.some(item=>{
    const oldKey=norm(item);if(!oldKey)return false;
    if(oldKey===key)return true;
    const oldWords=tokenSet(oldKey);if(!oldWords.size||!words.size)return false;
    let common=0;for(const word of words)if(oldWords.has(word))common++;
    const dice=(2*common)/(words.size+oldWords.size);
    const shorter=Math.min(words.size,oldWords.size),containment=shorter?common/shorter:0;
    return dice>=0.72||containment>=0.88;
   });
  };
  const recentExamples=history.slice(-40).join("\n---\n");
  if(recentExamples)fullPrompt+="\n\nSTRICT ORIGINALITY — NEVER REPEAT OR PARAPHRASE THESE PREVIOUSLY POSTED CAPTIONS. Create a genuinely different idea, wording, imagery and ending.\n"+recentExamples;
  let captionAccepted=false;
  for(let attempt=1;attempt<=4;attempt++){
   const generationStartedAt=Date.now();
   const prompt=attempt===1?fullPrompt:fullPrompt+"\n\nThis is originality retry "+attempt+". Your previous draft was too similar to something already posted. Change the central idea, situation, wording, imagery and ending completely. Do not merely swap synonyms. Make the new piece natural, coherent, memorable and genuinely entertaining/moving. Return a wholly new piece.";
   const generated=await geminiText(uid,prompt,null,null,undefined,500,0.85);
   termLog("INFO","AI timing · text-only original "+selectedTurn+" generation "+((Date.now()-generationStartedAt)/1000).toFixed(2)+"s · attempt "+attempt+" · user "+uid);
   let candidate=String(generated||"").trim();
   if(!candidate)throw new Error("Gemini returned empty AI content; photo kept for retry.");
   if(candidate.includes("\uFFFD"))throw new Error("AI content has invalid text; photo kept for retry.");
   candidate=candidate.replace(/[ \t]+\n/g,"\n").replace(/\n{3,}/g,"\n\n").trim();
   if(isRecentDuplicate(candidate)){
    termLog("WARN","AI duplicate rejected before posting · "+selectedTurn+" · attempt "+attempt+" · user "+uid);
    continue;
   }
   caption=candidate;captionAccepted=true;break;
  }
  if(!captionAccepted)throw new Error("AI generated repeated or near-duplicate content four times. Nothing was posted; photo kept in Gallery. Try the next cycle later.");
  termLog("INFO","AI original text ready · "+aiCaptionType+" · photo not analyzed · user "+uid);
 }
 if(!isPostingModeEnabled(uid,mode)){termLog("INFO",mode.toUpperCase()+" posting cancelled before delivery · user "+uid);return;}
 if(!caption.trim()){stopPostingMode(uid,mode,"Posting caption is empty. Fix the content/API issue and start this mode again from Dashboard.");return;}
 const postFormat=getSharedPostFormat();
 if(postFormat&&!aiCaptionVerbatim)caption=applySelfChatFormat(caption,postFormat);
 const wm=data.settings?.watermarkEnabled===false?"":String(data.settings?.watermark||"Pradeep kmt");
 if(wm)caption=caption+"\n\n"+wm;
 let participating={};
 try{participating=await getParticipatingGroups(uid,sock);}
 catch(e){termLog("ERROR",mode.toUpperCase()+" could not load cached WhatsApp groups · "+e.message);}
 const eligible=groups.filter(groupId=>{
  if(participating[groupId])return true;
  termLog("ERROR",mode.toUpperCase()+" skipped selected group · bot not joined or group unavailable · "+groupId);
  return false;
 });
 // Send to all selected groups concurrently; the configured posting gap remains the scheduler gap between cycles.
 let sent=0,failed=groups.length-eligible.length;
 const sendStartedAt=Date.now();
 const sendResults=await Promise.allSettled(eligible.map(async groupId=>{
  const groupSendStartedAt=Date.now();
  let lastError=null;
  for(let attempt=1;attempt<=4;attempt++){
   if(!isPostingModeEnabled(uid,mode))throw new Error("Posting mode was stopped before send.");
   const replyQueue=pendingPostReplies.get(uid),pendingReply=replyQueue?.get(groupId)?.[0]||null;
   try{
    const sentMessage=pendingReply
     ?await sock.sendMessage(groupId,{image:buf,caption},{quoted:pendingReply.message})
     :await sock.sendMessage(groupId,{image:buf,caption});
    if(!sentMessage?.key?.id)throw new Error("WhatsApp returned no message ID; send acceptance could not be confirmed.");
    return {groupId,sentMessage,pendingReply,replyQueue,elapsedMs:Date.now()-groupSendStartedAt};
   }catch(error){
    lastError=error;
    const message=String(error?.message||error);
    const rateLimited=/rate.?over.?limit|rate.?limit|429|too many requests/i.test(message);
    if(attempt>=4)break;
    const delay=rateLimited?[10000,20000,40000][attempt-1]:[3000,7000,15000][attempt-1];
    termLog("WARN",mode.toUpperCase()+" group retry scheduled · "+groupId+" · attempt "+(attempt+1)+"/4 · "+(rateLimited?"WhatsApp rate limit":"send error")+" · wait "+Math.round(delay/1000)+"s");
    await new Promise(resolve=>setTimeout(resolve,delay));
   }
  }
  throw lastError||new Error("Group send failed after retries.");
 }));
 const successfulPostIds=[];
 for(let index=0;index<sendResults.length;index++){
  const result=sendResults[index],groupId=eligible[index];
  if(result.status==="rejected"){
   failed++;
   termLog("ERROR",mode.toUpperCase()+" group send failed · "+groupId+" · "+String(result.reason?.message||result.reason));
   continue;
  }
  const {sentMessage,pendingReply,replyQueue,elapsedMs}=result.value;
  sent++;
  successfulPostIds.push({groupId,messageId:sentMessage.key.id,mode,createdAt:Date.now()});
  if(pendingReply&&replyQueue){
   const list=replyQueue.get(groupId)||[];
   replyQueue.set(groupId,list.filter(x=>x.messageId!==pendingReply.messageId));
   if(!replyQueue.get(groupId).length)replyQueue.delete(groupId);
   if(!replyQueue.size)pendingPostReplies.delete(uid);
   termLog("BOT","Scheduled "+mode.toUpperCase()+" photo posted as quoted shayari reply · "+groupId+" · user "+uid);
  }
  termLog("INFO","Post timing · WhatsApp send "+(elapsedMs/1000).toFixed(2)+"s · group "+groupId);
  termLog("BOT",mode.toUpperCase()+" send request accepted · "+groupId+" ("+sent+"/"+groups.length+")");
 }
 if(successfulPostIds.length){
  const saved=readData(uid);saved.settings=saved.settings||{};saved.settings.autoPosting=saved.settings.autoPosting||{};
  const ids=Array.isArray(saved.settings.autoPosting.ownPhotoPostIds)?saved.settings.autoPosting.ownPhotoPostIds:[];
  saved.settings.autoPosting.ownPhotoPostIds=ids.concat(successfulPostIds).slice(-200);
  writeData(uid,saved);
 }
 termLog("INFO","Parallel WhatsApp send window · "+((Date.now()-sendStartedAt)/1000).toFixed(2)+"s · selected "+eligible.length+" groups · user "+uid);
 if(sent===groups.length&&failed===0){
  if(mode==="ai"&&!aiCaptionVerbatim){
   const historySaved=readData(uid);
   historySaved.settings=historySaved.settings||{};
   historySaved.settings.autoPosting=historySaved.settings.autoPosting||{};
   const captionHistory=Array.isArray(historySaved.settings.autoPosting.aiCaptionHistory)
     ?historySaved.settings.autoPosting.aiCaptionHistory:[];
   captionHistory.push(caption);
   historySaved.settings.autoPosting.aiCaptionHistory=captionHistory.slice(-200);
   writeData(uid,historySaved);
  }
  if(mode==="ai"&&aiAdvanceTurn){
   const saved=readData(uid);
   saved.settings=saved.settings||{};
   saved.settings.autoPosting=saved.settings.autoPosting||{};
   saved.settings.autoPosting.aiCaptionTurn=aiAdvanceTurn;
   writeData(uid,saved);
  }
  const photoSession=photoPostingSessions.get(uid);
  if(photoSession&&photo)photoSession.posted=Math.min(photoSession.total,photoSession.posted+1);
  // Once every selected group has accepted this photo post, permanently remove the source from Photo Studio.
  if(photo&&removePostedPhoto(uid,photo))termLog("OK",mode.toUpperCase()+" posted photo permanently deleted from Photo Studio · "+photo+" · user "+uid);
  clearPostSkip(uid,mode);
  if(chosenItem){
   if(chosenItem.id){
    removePostedLibraryItem(uid,chosenItem.id);
   }else{
    const latest=readData(uid);
    const list=latest[chosenItem.type]||[];
    const idx=list.findIndex(x=>typeof x==="string"
      ?x===chosenItem.text
      :x&&typeof x==="object"&&x.text===chosenItem.text);
    if(idx>=0){list.splice(idx,1);writeData(uid,latest);}
   }
  }
 }else{
  logPostSkip(uid,mode,"Photo was accepted by "+sent+"/"+groups.length+" selected groups. It remains in Photo Studio because at least one group failed.");
 }
 termLog("OK",mode.toUpperCase()+" posting cycle finished · WhatsApp send requests accepted "+sent+" groups · failed "+failed+" · photo deleted from Photo Studio after complete success · user "+uid);
}
async function normalizeWhatsAppImage(input){
 let source=Buffer.isBuffer(input)?input:Buffer.from(input);
 // Jimp does not decode WebP. Convert it to PNG with libwebp's dwebp first.
 const isWebp=source.length>=12&&source.toString("ascii",0,4)==="RIFF"&&source.toString("ascii",8,12)==="WEBP";
 if(isWebp){
  const tempDir=fs.mkdtempSync(path.join(os.tmpdir(),"pradeep-kmt-webp-"));
  const inputFile=path.join(tempDir,"source.webp"),outputFile=path.join(tempDir,"converted.png");
  try{
   fs.writeFileSync(inputFile,source);
   const converted=spawnSync("dwebp",["-quiet",inputFile,"-o",outputFile],{encoding:"utf8",timeout:30000,maxBuffer:16*1024*1024});
   if(converted.error)throw new Error(converted.error.code==="ENOENT"?"WEBP support is missing. In Termux run: pkg install libwebp -y":"WEBP conversion failed: "+converted.error.message);
   if(converted.status!==0||!fs.existsSync(outputFile))throw new Error("WEBP conversion failed. In Termux run: pkg install libwebp -y");
   source=fs.readFileSync(outputFile);
  }finally{
   try{fs.rmSync(tempDir,{recursive:true,force:true});}catch{}
  }
 }
 const image=await Jimp.read(source);
 image.scaleToFit({w:2000,h:2000});
 const buffer=await image.getBuffer("image/jpeg",{quality:88});
 if(!buffer?.length)throw new Error("Could not normalize photo for WhatsApp.");
 return buffer;
}
function mimeFrom(name){const ext=String(name||"").toLowerCase().split(".").pop();return ext==="png"?"image/png":ext==="webp"?"image/webp":"image/jpeg";}
function resetScheduler(uid,runImmediately=false){
 const generation=(schedulerGeneration.get(uid)||0)+1;
 schedulerGeneration.set(uid,generation);
 if(timers.has(uid)){clearTimeout(timers.get(uid));timers.delete(uid);}
 const data=readData(uid),cfg=data.settings?.autoPosting||{};
 if(cfg.enabled&&typeof cfg.manualEnabled!=="boolean"&&typeof cfg.aiEnabled!=="boolean"){cfg.manualEnabled=true;cfg.aiEnabled=true;writeData(uid,data);}
 if(!cfg.manualEnabled&&!cfg.aiEnabled){termLog("INFO","Posting scheduler idle · user "+uid);return;}
 termLog("OK","Posting scheduler armed · user "+uid+" · manual="+!!cfg.manualEnabled+" · ai="+!!cfg.aiEnabled);
 const getIntervalMs=()=>{
  const latest=readData(uid).settings?.autoPosting||{};
  const value=Number(latest.intervalSeconds);
  return Math.max(0,Math.min(20,Number.isFinite(value)?value:0))*1000;
 };
 const schedule=(delay)=>{
  if(schedulerGeneration.get(uid)!==generation)return;
  const timer=setTimeout(()=>{
   if(schedulerGeneration.get(uid)!==generation)return;
   if(timers.get(uid)===timer)timers.delete(uid);
   void run();
  },delay);
  timers.set(uid,timer);
 };
 const run=async()=>{
  if(schedulerGeneration.get(uid)!==generation)return;
  if(activePostingCycles.has(uid)){schedule(1000);return;}
  activePostingCycles.add(uid);
  let retryDelayMs=0;
  const cycleStartedAt=Date.now();
  try{
   const current=readData(uid).settings?.autoPosting||{};
   const modes=[];
   if(current.manualEnabled)modes.push("manual");
   if(current.aiEnabled)modes.push("ai");
   if(!modes.length)return;
   const last=postingModeTurn.get(uid)||"ai";
   const mode=modes.length===1?modes[0]:(last==="manual"?"ai":"manual");
   postingModeTurn.set(uid,mode);
   termLog("INFO","Posting cycle started · "+mode+" · gap="+getIntervalMs()/1000+"s · user "+uid);
   try{await scheduledPost(uid,mode);}catch(e){
    const currentSock=sockets.get(uid);
    if(!currentSock?.user){logPostSkip(uid,mode,"WhatsApp disconnected during posting; waiting for reconnect.");}
    else if(mode==="ai"&&(/HTTP (429|503)/.test(String(e.message||"")))){
     const status=e.httpStatus||Number((String(e.message||"").match(/HTTP (\d+)/)||[])[1]);
     retryDelayMs=geminiRetryDelay(e.message,status);
     logPostSkip(uid,mode,"Gemini temporary limit/service busy; retrying in "+Math.ceil(retryDelayMs/1000)+" seconds.");
    }else if(mode==="ai"&&(/fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|UND_ERR_CONNECT_TIMEOUT|network error/i.test(String(e.message||e)))){
     retryDelayMs=30000;
     logPostSkip(uid,mode,"Temporary network/API connection failure; retrying in 30 seconds. Photo remains available for retry.");
     termLog("WARN","AI temporary network failure · retrying in 30 seconds · "+e.message);
    }else stopPostingMode(uid,mode,e.message||"Posting failed.");
    termLog("ERROR",mode+" posting failed · user "+uid+" · "+(e.stack||e.message||String(e)));
   }
  }finally{
   activePostingCycles.delete(uid);
   termLog("INFO","Posting cycle duration · "+((Date.now()-cycleStartedAt)/1000).toFixed(2)+" seconds · user "+uid);
   if(schedulerGeneration.get(uid)!==generation)return;
   const latest=readData(uid).settings?.autoPosting||{};
   if(latest.manualEnabled||latest.aiEnabled){
    schedule(Math.max(retryDelayMs,getIntervalMs()));
   }else if(timers.has(uid)){
    clearTimeout(timers.get(uid));
    timers.delete(uid);
   }
  }
 };
 if(runImmediately){
  termLog("INFO","Posting start requested · launching first cycle immediately · user "+uid);
  schedule(0);
 }else schedule(getIntervalMs());
}
function initAdmin(){
 const login=process.env.ADMIN_LOGIN||"";
 const password=process.env.ADMIN_PASSWORD||"";
 if(!login||!password){console.warn("Admin bootstrap disabled: set ADMIN_LOGIN and ADMIN_PASSWORD in .env.");return;}
 const store=readStore();if(store.users.some(u=>u.role==="admin"))return;
 const p=hashPassword(password);store.users.push({id:id(),login,displayName:"Administrator",role:"admin",enabled:true,salt:p.salt,passwordHash:p.hash,createdAt:new Date().toISOString()});writeStore(store);console.log("Initial admin account created from .env.");
}
initAdmin();
function enforceSingleUserMode(){
 const store=readStore(),owner=store.users.find(u=>u.role==="admin");
 if(!owner)return;
 const removed=store.users.filter(u=>u.id!==owner.id);
 store.users=[owner];
 if(removed.length)writeStore(store);
 // Keep secondary account folders untouched as a safety backup; they are no longer active or accessible in single-user mode.
 if(removed.length)console.warn("Single-user mode: disabled "+removed.length+" secondary account(s). Their local data folders were preserved.");
}
enforceSingleUserMode();

app.get("/api/health",(_req,res)=>res.json({ok:true,app:"Pradeep Kmt",status:"running",features:{multiUser:false,singleUser:true,gemini:readStore().users.some(u=>!!getGeminiKey(u.id)),scheduler:true,autoReply:true}}));
app.get("/api/setup/status",(_req,res)=>{const store=readStore();res.json({setupRequired:!store.users.some(u=>u.role==="admin")});});
app.post("/api/setup/admin",(req,res)=>{
 const store=readStore();if(store.users.some(u=>u.role==="admin"))return res.status(409).json({ok:false,error:"Initial setup has already been completed."});
 const login=String(req.body?.login||"").trim(),password=String(req.body?.password||""),recoveryCode=String(req.body?.recoveryCode||"").trim();
 if(!/^\d{3}$/.test(login)||!/^\d{3}$/.test(password))return res.status(400).json({ok:false,error:"Login ID and password must each be exactly 3 digits."});
 if(recoveryCode.length<10||recoveryCode.length>100)return res.status(400).json({ok:false,error:"Create a recovery code with at least 10 characters."});
 const p=hashPassword(password),rp=hashPassword(recoveryCode),u={id:id(),login,displayName:"Administrator",role:"admin",enabled:true,salt:p.salt,passwordHash:p.hash,recoverySalt:rp.salt,recoveryHash:rp.hash,createdAt:new Date().toISOString()};store.users.push(u);writeStore(store);ensureUserFiles(u.id);
 // One-time migration of the earlier single-owner prototype into the first admin workspace.
 const oldSession=path.join(ROOT,"sessions","owner-v7-fresh"),newSession=path.join(userDir(u.id),"session");
 if(fs.existsSync(oldSession)&&!fs.existsSync(newSession))fs.cpSync(oldSession,newSession,{recursive:true});
 const oldContent=path.join(ROOT,"data","content.json");
 if(fs.existsSync(oldContent)){try{const legacy=JSON.parse(fs.readFileSync(oldContent,"utf8")),fresh=readData(u.id);if(!(fresh.shayari||[]).length&&Array.isArray(legacy.shayari))fresh.shayari=legacy.shayari;if(!(fresh.jokes||[]).length&&Array.isArray(legacy.jokes))fresh.jokes=legacy.jokes;writeData(u.id,fresh);}catch{}} const oldGallery=path.join(ROOT,"uploads"),newGallery=galleryDir(u.id);
 if(fs.existsSync(oldGallery)){for(const name of fs.readdirSync(oldGallery)){const from=path.join(oldGallery,name),to=path.join(newGallery,name);if(fs.statSync(from).isFile()&&!fs.existsSync(to))fs.copyFileSync(from,to);}}
 // Dashboard setup is independent from WhatsApp; pair later from the logged-in dashboard.
 res.status(201).json({ok:true,message:"Admin account created. Please sign in, then pair WhatsApp from the Dashboard."});
});
app.post("/api/auth/password/change",auth,(req,res)=>{
 const current=String(req.body?.currentPassword||""),next=String(req.body?.newPassword||"");
 if(!checkPassword(current,req.user))return res.status(401).json({ok:false,error:"Current Login Code / Password is incorrect."});
 if(next.length<12||next.length>128)return res.status(400).json({ok:false,error:"New password must be 12–128 characters."});
 if(next===current)return res.status(400).json({ok:false,error:"Choose a different password."});
 const p=hashPassword(next),store=readStore(),u=store.users.find(x=>x.id===req.user.id);
 if(!u)return res.status(404).json({ok:false,error:"Admin account not found."});
 u.salt=p.salt;u.passwordHash=p.hash;writeStore(store);
 for(const [t,uid] of sessions)if(uid===u.id&&t!==req.token)sessions.delete(t);
 res.set("Cache-Control","no-store").json({ok:true,message:"नया Login Password अपडेट हो गया। अगली बार नए Password से Login करें।"});
});
app.post("/api/auth/recovery/set",auth,(req,res)=>{
 const current=String(req.body?.currentPassword||""),recoveryCode=String(req.body?.recoveryCode||"").trim();if(!checkPassword(current,req.user))return res.status(401).json({ok:false,error:"Current password is incorrect."});if(recoveryCode.length<10||recoveryCode.length>100)return res.status(400).json({ok:false,error:"Recovery code must be 10–100 characters."});const p=hashPassword(recoveryCode),store=readStore(),u=store.users.find(x=>x.id===req.user.id);u.recoverySalt=p.salt;u.recoveryHash=p.hash;writeStore(store);res.json({ok:true,message:"Recovery code saved. Keep it somewhere safe."});
});
app.post("/api/auth/recovery/reset",(req,res)=>{
 const login=String(req.body?.login||"").trim(),recoveryCode=String(req.body?.recoveryCode||""),newPassword=String(req.body?.newPassword||"");if(!/^\d{3}$/.test(newPassword))return res.status(400).json({ok:false,error:"New password must be exactly 3 digits."});const store=readStore(),u=store.users.find(x=>x.login.toLowerCase()===login.toLowerCase()&&x.enabled&&x.role==="admin");if(!u?.recoveryHash||!checkPassword(recoveryCode,{salt:u.recoverySalt,passwordHash:u.recoveryHash}))return res.status(401).json({ok:false,error:"Login ID or recovery code is incorrect."});const p=hashPassword(newPassword);u.salt=p.salt;u.passwordHash=p.hash;writeStore(store);for(const [t,uid] of sessions)if(uid===u.id)sessions.delete(t);res.json({ok:true,message:"Password reset successful. Please sign in."});
});
const pinLoginAttempts=new Map();
app.post("/api/auth/login",(req,res)=>{
 termLog("INFO","Admin PIN login request received.");
 try{
  const ip=String(req.ip||req.socket?.remoteAddress||"unknown"),now=Date.now(),state=pinLoginAttempts.get(ip)||{count:0,until:0};
  if(state.until>now){const wait=Math.ceil((state.until-now)/1000);return res.status(429).json({ok:false,error:"बहुत बार गलत कोड डाला गया। "+wait+" सेकंड बाद फिर प्रयास करें।"});}
  if(state.until&&state.until<=now){state.count=0;state.until=0;}
  const pin=String(req.body?.pin||req.body?.password||"");
  const u=readStore().users.find(x=>x.enabled&&x.role==="admin");
  if(pin.length<3||pin.length>128||!u||!checkPassword(pin,u)){
   state.count++;if(state.count>=5){state.until=now+15*60*1000;state.count=0;}
   pinLoginAttempts.set(ip,state);termLog("WARN","Admin PIN login rejected.");return res.status(401).json({ok:false,error:"गलत Login Code या Password। फिर से प्रयास करें।"});
  }
  pinLoginAttempts.delete(ip);
  const token=crypto.randomBytes(32).toString("hex");sessions.set(token,u.id);termLog("OK","Admin PIN login successful.");return res.set("Cache-Control","no-store").json({ok:true,token,user:cleanUser(u)});
 }catch(e){termLog("ERROR","Admin PIN login failed: "+e.message);return res.status(500).json({ok:false,error:"Login service failed. Restart the dashboard and try again."});}
});
app.post("/api/auth/local",(req,res)=>{
 const host=String(req.headers.host||"").toLowerCase().split(":")[0];
 const remote=String(req.socket?.remoteAddress||"");
 const loopback=["127.0.0.1","::1","::ffff:127.0.0.1"].includes(remote);
 if(!loopback||!["localhost","127.0.0.1","::1"].includes(host))return res.status(403).set("Cache-Control","no-store").json({ok:false,error:"Localhost access only."});
 const u=readStore().users.find(x=>x.enabled&&x.role==="admin");
 if(!u)return res.status(404).set("Cache-Control","no-store").json({ok:false,error:"Enabled admin account not found."});
 const token=crypto.randomBytes(32).toString("hex");
 sessions.set(token,u.id);
 return res.set("Cache-Control","no-store").json({ok:true,token,user:cleanUser(u)});
});
app.post("/api/auth/logout",auth,(req,res)=>{sessions.delete(req.token);res.json({ok:true});});
app.get("/api/auth/me",auth,(req,res)=>res.json({ok:true,user:cleanUser(req.user)}));

app.get("/api/gemini/key",(req,res)=>{const uid=req.controlUserId,keys=getGeminiKeys(uid),st=geminiStatus(uid);res.json({configured:keys.length>0,keyCount:keys.length,keys:publicGeminiKeys(uid),activated:keys.some(k=>k.status==="active"),lastError:st.lastError||"",lastHttpStatus:st.lastHttpStatus||null});});
app.post("/api/gemini/key",async(req,res)=>{const uid=req.controlUserId,raw=String(req.body?.key||"").trim(),label=String(req.body?.label||"").trim().slice(0,40);if(!raw)return res.status(400).json({ok:false,error:"एक Gemini API Key डालें।"});if(/[\r\n,;]/.test(raw)||raw.length<20)return res.status(400).json({ok:false,error:"Gemini API Key अधूरी या गलत लग रही है।"});const d=readData(uid);d.settings=d.settings||{};const list=Array.isArray(d.settings.geminiApiKeys)?d.settings.geminiApiKeys:[];if(d.settings.geminiApiKey&&!list.some(x=>x.id==="legacy"))list.unshift({id:"legacy",label:"Existing saved key",key:d.settings.geminiApiKey,status:"unknown",quotaUntil:null,lastError:""});if(list.some(x=>x.key===raw))return res.status(409).json({ok:false,error:"यह API Key पहले से जोड़ी गई है।"});if(list.length>=10)return res.status(400).json({ok:false,error:"इस Dashboard slot में अधिकतम 10 Gemini API Keys ही जोड़ी जा सकती हैं। पहले कोई Key हटाएँ।"});const newId=crypto.randomUUID();list.push({id:newId,label:label||("Gemini Key "+(list.length+1)),key:raw,status:"checking",quotaUntil:null,lastError:""});d.settings.geminiApiKeys=list;delete d.settings.geminiApiKey;writeData(uid,d);try{await geminiText(uid,"Reply with exactly: GEMINI_OK",null,null,raw);const fresh=readData(uid),arr=fresh.settings?.geminiApiKeys||[],ix=arr.findIndex(x=>x.id===newId);if(ix>=0){arr[ix].status="active";arr[ix].lastError="";fresh.settings.geminiApiKeys=arr;writeData(uid,fresh);}res.json({ok:true,message:"This exact Gemini API Key is verified.",keys:publicGeminiKeys(uid)});}catch(e){const fresh=readData(uid),arr=fresh.settings?.geminiApiKeys||[],ix=arr.findIndex(x=>x.id===newId);if(ix>=0){arr[ix].status=e.httpStatus===429?"quota":"error";arr[ix].lastError=String(e.message||"Verification failed");if(e.httpStatus===429)arr[ix].quotaUntil=new Date(Date.now()+geminiRetryDelay(e.message,429)).toISOString();fresh.settings.geminiApiKeys=arr;writeData(uid,fresh);}res.status(502).json({ok:false,error:e.message,keys:publicGeminiKeys(uid)});}});
app.post("/api/gemini/key/add", (req,res)=>{const uid=req.controlUserId,raw=String(req.body?.key||"").trim();if(!raw)return res.status(400).json({ok:false,error:"एक Gemini API Key डालें।"});if(/[\r\n,;]/.test(raw)||raw.length<20)return res.status(400).json({ok:false,error:"Gemini API Key अधूरी या गलत लग रही है।"});const d=readData(uid);d.settings=d.settings||{};const list=Array.isArray(d.settings.geminiApiKeys)?d.settings.geminiApiKeys:[];if(d.settings.geminiApiKey&&!list.some(x=>x.id==="legacy"))list.unshift({id:"legacy",label:"Existing saved key",key:d.settings.geminiApiKey,status:"unknown",quotaUntil:null,lastError:""});if(list.some(x=>x.key===raw))return res.status(409).json({ok:false,error:"यह API Key पहले से जोड़ी गई है।"});if(list.length>=10)return res.status(400).json({ok:false,error:"अधिकतम 10 API Keys जोड़ी जा सकती हैं।"});list.push({id:crypto.randomUUID(),label:"",key:raw,status:"pending",quotaUntil:null,lastError:""});d.settings.geminiApiKeys=list;delete d.settings.geminiApiKey;writeData(uid,d);res.json({ok:true,keys:publicGeminiKeys(uid),message:"Key saved. Verify All दबाकर सभी Keys जाँचें।"});});
app.post("/api/gemini/key/verify-all",async(req,res)=>{
 const uid=req.controlUserId,initial=readData(uid);initial.settings=initial.settings||{};
 const snapshot=Array.isArray(initial.settings.geminiApiKeys)?initial.settings.geminiApiKeys.map(x=>({...x})):[],
 model=process.env.GEMINI_MODEL||"gemini-3.5-flash-lite",results=[];
 if(!snapshot.length)return res.status(400).json({ok:false,error:"पहले API Keys जोड़ें।",keys:publicGeminiKeys(uid)});
 for(const candidate of snapshot){
  try{
   await waitForGeminiSlot(uid);
   const response=await fetch("https://generativelanguage.googleapis.com/v1beta/models/"+encodeURIComponent(model)+":generateContent",{method:"POST",headers:{"Content-Type":"application/json","x-goog-api-key":candidate.key},body:JSON.stringify({contents:[{parts:[{text:"Reply with exactly: GEMINI_OK"}]}],generationConfig:{maxOutputTokens:8}})});
   let body={};try{body=await response.json();}catch{}
   let status="active",error="";
   if(!response.ok){
    const message=body.error?.message||"HTTP "+response.status,apiStatus=String(body.error?.status||""),
    quota=response.status===429||apiStatus==="RESOURCE_EXHAUSTED"||/quota|rate.?limit|resource exhausted/i.test(message),
    invalid=response.status===401||response.status===403||/api key not valid|invalid api key|permission denied/i.test(message);
    status=quota?"quota":"error";
    error=(quota?"QUOTA / LIMIT · ":invalid?"INVALID KEY / PERMISSION · ":"API / MODEL ERROR · ")+"HTTP "+response.status+" · "+message;
   }
   const fresh=readData(uid);fresh.settings=fresh.settings||{};
   const current=Array.isArray(fresh.settings.geminiApiKeys)?fresh.settings.geminiApiKeys:[];
   const ix=current.findIndex(x=>x.id===candidate.id);
   // A key removed while verification was running must never be re-created from this old snapshot.
   if(ix>=0){
    current[ix].status=status;current[ix].lastError=error;
    if(status==="quota")current[ix].quotaUntil=new Date(Date.now()+geminiRetryDelay(error,429)).toISOString();
    else current[ix].quotaUntil=null;
    fresh.settings.geminiApiKeys=current;writeData(uid,fresh);
   }
   results.push({id:candidate.id,status,error,removed:ix<0});
  }catch(e){
   const fresh=readData(uid);fresh.settings=fresh.settings||{};
   const current=Array.isArray(fresh.settings.geminiApiKeys)?fresh.settings.geminiApiKeys:[];
   const ix=current.findIndex(x=>x.id===candidate.id);
   if(ix>=0){current[ix].status="error";current[ix].lastError="NETWORK / SERVER ERROR · "+String(e.message||"Verification failed");current[ix].quotaUntil=null;fresh.settings.geminiApiKeys=current;writeData(uid,fresh);}
   results.push({id:candidate.id,status:"error",error:"NETWORK / SERVER ERROR · "+String(e.message||"Verification failed"),removed:ix<0});
  }
 }
 const latest=readData(uid),remaining=Array.isArray(latest.settings?.geminiApiKeys)?latest.settings.geminiApiKeys:[];
 const good=remaining.filter(x=>x.status==="active").length;
 res.json({ok:good>0,verified:good,total:remaining.length,results,keys:publicGeminiKeys(uid),message:good+" / "+remaining.length+" keys verified · "+(snapshot.length-remaining.length)+" removed during verification"});
});
app.delete("/api/gemini/keys",(req,res)=>{const uid=req.controlUserId,d=readData(uid);d.settings=d.settings||{};const previous=Array.isArray(d.settings.geminiApiKeys)?d.settings.geminiApiKeys:[],legacy=typeof d.settings.geminiApiKey==="string"&&d.settings.geminiApiKey.trim().length>0;d.settings.geminiApiKeys=[];delete d.settings.geminiApiKey;delete d.settings.geminiActiveKeyId;writeData(uid,d);res.set("Cache-Control","no-store").json({ok:true,deletedCount:previous.length+(legacy&&!previous.some(x=>x.id==="legacy")?1:0),keyCount:0,keys:[]});});
app.delete("/api/gemini/key/:id",(req,res)=>{const uid=req.controlUserId,id=String(req.params.id||""),d=readData(uid);d.settings=d.settings||{};const list=Array.isArray(d.settings.geminiApiKeys)?d.settings.geminiApiKeys:[],index=list.findIndex((x,i)=>String(x?.id??i)===id),next=list.filter((x,i)=>i!==index);let removed=index>=0;if(removed)d.settings.geminiApiKeys=next;if(id==="legacy"&&typeof d.settings.geminiApiKey==="string"&&d.settings.geminiApiKey.trim()){delete d.settings.geminiApiKey;removed=true;}if(!removed)return res.status(404).json({ok:false,error:"Gemini API Key not found.",keys:publicGeminiKeys(uid)});if(next.length===0)delete d.settings.geminiApiKey;if(d.settings.geminiActiveKeyId===id||next.length===0)delete d.settings.geminiActiveKeyId;writeData(uid,d);const keys=publicGeminiKeys(uid);res.set("Cache-Control","no-store").json({ok:true,deletedId:id,keyCount:keys.length,keys});});
app.post("/api/gemini/key/test",async(req,res)=>{const uid=req.controlUserId;try{await geminiText(uid,"Reply with exactly: GEMINI_OK",null,null);res.json({ok:true,activated:true,message:"Gemini connection successful.",keys:publicGeminiKeys(uid)});}catch(e){res.status(502).json({ok:false,error:e.message,activated:false,status:geminiStatus(uid),keys:publicGeminiKeys(uid)});}});
app.get("/api/whatsapp/status",async(req,res)=>{const uid=req.controlUserId;const status=await getStatus(uid);status.photoPosting=getPhotoPostingSession(uid);const names=fs.readdirSync(galleryDir(uid)).filter(n=>/\.(png|jpe?g|webp)$/i.test(n));const d=readData(uid),done=Array.isArray(d.settings?.autoPosting?.autoQueueProcessedPhotos)?d.settings.autoPosting.autoQueueProcessedPhotos:[];const used=names.filter(n=>done.includes(n)).length;status.autoQueue={total:names.length,used,remaining:Math.max(0,names.length-used)};res.json(status);});
app.post("/api/whatsapp/profile-name",async(req,res)=>{
 const sock=requireWA(req,res);if(!sock)return;
 const name=String(req.body?.name||"").trim();
 const chars=[...name].length;
 if(!name||chars>25)return res.status(400).json({ok:false,error:"WhatsApp profile name must be between 1 and 25 characters."});
 try{
  if(typeof sock.updateProfileName!=="function")return res.status(501).json({ok:false,error:"Profile-name update is unavailable in this WhatsApp connection. Please update Baileys or reconnect."});
  const result=await sock.updateProfileName(name);
  if(result&&typeof result==="object"&&(Number(result.status)>=400||Number(result.statusCode)>=400))throw new Error("WhatsApp rejected the Push Name update (HTTP "+(result.status||result.statusCode)+").");
  console.info("[WHATSAPP PUSH NAME] update request acknowledged for",req.controlUserId);
  res.json({ok:true,name,message:"WhatsApp accepted the Push Name update request. Confirm it from a contact who has not saved this number."});
 }catch(e){
  const detail=String(e?.message||e||"Unknown error");
  console.error("[WHATSAPP PUSH NAME] update failed for",req.controlUserId,detail);
  let hint="";
  if(/myAppStateKey|app.state.key|app.?state.*not present|sync.*key/i.test(detail))hint=" This linked session is missing a WhatsApp App State Sync key. Reconnect this account by removing the linked device and pairing it again, then retry.";
  else if(/not.?authorized|forbidden|401|403/i.test(detail))hint=" WhatsApp did not authorize this profile change.";
  else if(/closed|timed.?out|connection/i.test(detail))hint=" The WhatsApp connection may not be ready; keep it online and retry.";
  res.status(500).json({ok:false,error:"WhatsApp Push Name update failed: "+detail+"."+hint});
 }
});
app.post("/api/whatsapp/pair",async(req,res)=>{
 const uid=req.controlUserId,phone=String(req.body?.phone||"").replace(/\D/g,"");
 waReconnectSuppressed.delete(uid);cancelWhatsAppReconnect(uid);
 if(!/^\d{7,15}$/.test(phone))return res.status(400).json({ok:false,error:"Enter 7–15 digits including country code."});
 if(getStatus(uid).connected)return res.status(409).json({ok:false,error:"This user already has a connected WhatsApp account."});
 if(pairing.has(uid))return res.status(409).json({ok:false,error:"Pairing already in progress."});
 pairing.add(uid);
 try{const sock=await startWhatsApp(uid);await sock.pairingReady;const code=await sock.requestPairingCode(phone);pairing.delete(uid);res.json({ok:true,code,phone,message:"WhatsApp → Linked devices → Link a device → Link with phone number instead."});}
 catch(e){pairing.delete(uid);const failed=sockets.get(uid);if(failed&&!failed.user){try{failed.end(undefined);}catch{}if(sockets.get(uid)===failed)sockets.delete(uid);}res.status(500).json({ok:false,error:e.message});}
});
app.post("/api/whatsapp/disconnect",(req,res)=>{
 const uid=req.controlUserId,s=sockets.get(uid);waReconnectSuppressed.add(uid);cancelWhatsAppReconnect(uid);if(s){s.logout().catch(()=>{});sockets.delete(uid);}pairing.delete(uid);res.json({ok:true});
});
app.post("/api/whatsapp/change-number",async(req,res)=>{
 const uid=req.controlUserId,s=sockets.get(uid);
 waReconnectSuppressed.add(uid);cancelWhatsAppReconnect(uid);
 pairing.delete(uid);schedulerGeneration.set(uid,(schedulerGeneration.get(uid)||0)+1);if(timers.has(uid)){clearTimeout(timers.get(uid));timers.delete(uid);}
 if(s){try{await s.logout();}catch{}try{s.end(undefined);}catch{}sockets.delete(uid);}
 const sessionDir=path.join(userDir(uid),"session");fs.rmSync(sessionDir,{recursive:true,force:true});
 termLog("INFO","WhatsApp number reset · new pairing is ready · account "+uid);res.json({ok:true,message:"Old WhatsApp session cleared. Enter the new number and pair it now."});
});
app.get("/api/content",(req,res)=>res.json(readData(req.controlUserId)));

app.get("/api/live-content-manager",(req,res)=>{
 const d=readData(req.controlUserId),box=d.liveContentManager||{shayari:[],jokes:[],photoTitle:""};
 // Recover a stale RUNNING/STOPPING state after a server restart or orphaned worker.
 // A fresh worker is registered synchronously by the start route before another request can poll.
 const activeWorker=liveContentWorkers.has(req.controlUserId);
 const priorRun=box.runState||{};
 if(!activeWorker&&(priorRun.running||priorRun.status==="stopping"||priorRun.stopRequested)){
  box.runState={...priorRun,running:false,stopRequested:false,status:"stopped",message:"Stopped · no active worker is running. You can START again.",finishedAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
  d.liveContentManager=box;writeData(req.controlUserId,d);
 }
 const completed=new Set(Array.isArray(box.completedIds)?box.completedIds:[]);
 if(completed.size){
  const prune=(items)=>Array.isArray(items)?items.filter((item,index)=>!completed.has(typeof item==="string"?String(index):String(item?.id||index))):[];
  box.shayari=prune(box.shayari);box.jokes=prune(box.jokes);box.completedIds=[];
  d.liveContentManager=box;writeData(req.controlUserId,d);
 }
 const shayari=Array.isArray(box.shayari)?box.shayari:[],jokes=Array.isArray(box.jokes)?box.jokes:[];
 const run=box.runState||{running:false,status:"idle",sent:0,failed:0,total:0};
 res.json({ok:true,shayari,jokes,photoTitle:String(box.photoTitle||""),posterCategory:box.posterCategory||"shayari",posterImage:String(box.posterImage||""),completedIds:[],runState:{...run,workerActive:activeWorker},counts:{shayari:shayari.length,jokes:jokes.length,total:shayari.length+jokes.length,savedShayari:shayari.length,savedJokes:jokes.length}});
});
function splitLiveNumberedEntries(raw){
 const source=String(raw||"").replace(/\r/g,""),lines=source.split("\n"),entries=[];let current="",started=false;
 const inline=/^\s*(?:\(\d{1,5}\)|\d{1,5})\s*[.)、:-]\s*(.*)$/;
 const standalone=/^\s*(?:\(\d{1,5}\)|\d{1,5})\s*[.)、:-]?\s*$/;
 for(const line of lines){
  const match=line.match(inline),isStandalone=standalone.test(line);
  if(match||isStandalone){if(current.trim())entries.push(current.trim());current=match?match[1].trim():"";started=true;continue;}
  if(!line.trim()){if(current)current+="\n";continue;}
  if(current)current+="\n";current+=line.trim();
 }
 if(current.trim())entries.push(current.trim());
 if(!started)return [];
 return entries.filter(x=>x.length>=2&&x.length<=1800).slice(0,1000);
}
app.post("/api/live-content-manager/settings",(req,res)=>{
 const d=readData(req.controlUserId);d.liveContentManager=d.liveContentManager||{shayari:[],jokes:[],photoTitle:""};
 const box=d.liveContentManager;
 if(req.body?.photoTitle!==undefined)box.photoTitle=String(req.body.photoTitle||"").trim().slice(0,80);
 if(["shayari","jokes"].includes(String(req.body?.posterCategory||"")))box.posterCategory=String(req.body.posterCategory);
 if(req.body?.posterImage!==undefined){
  const posterImage=String(req.body.posterImage||"");
  if(posterImage){
   const imageMatch=posterImage.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/);
   if(!imageMatch)return res.status(400).json({ok:false,error:"Poster image invalid है।"});
   if(Buffer.from(imageMatch[2],"base64").length>5*1024*1024)return res.status(413).json({ok:false,error:"Poster image 5 MB से कम रखें।"});
  }
  box.posterImage=posterImage;
 }
 d.liveContentManager=box;writeData(req.controlUserId,d);
 res.json({ok:true,photoTitle:String(box.photoTitle||""),posterCategory:box.posterCategory||"shayari",posterImage:String(box.posterImage||"")});
});
app.post("/api/live-content-manager/detect",(req,res)=>{
 const raw=String(req.body?.text||"");if(!raw.trim())return res.status(400).json({ok:false,error:"पहले नंबर के साथ अपना कंटेंट पेस्ट करें।"});
 const entries=splitLiveNumberedEntries(raw);if(!entries.length)return res.status(400).json({ok:false,error:"1., 2., 3. जैसे नंबर के नीचे कंटेंट लिखें। हर नंबर नई एंट्री शुरू करेगा।"});
 const detected=entries.map((text,index)=>({number:index+1,text,type:classifyImportedText(text)}));
 res.json({ok:true,detected,counts:{total:detected.length,shayari:detected.filter(x=>x.type==="shayari").length,jokes:detected.filter(x=>x.type==="jokes").length,unclassified:detected.filter(x=>!["shayari","jokes"].includes(x.type)).length}});
});
app.post("/api/live-content-manager/save",(req,res)=>{
 const incoming=Array.isArray(req.body?.items)?req.body.items:[];if(!incoming.length||incoming.length>1000)return res.status(400).json({ok:false,error:"1 से 1000 कंटेंट एंट्री सेव करें।"});
 const d=readData(req.controlUserId);d.liveContentManager=d.liveContentManager||{shayari:[],jokes:[],photoTitle:""};
 const box=d.liveContentManager;box.shayari=Array.isArray(box.shayari)?box.shayari:[];box.jokes=Array.isArray(box.jokes)?box.jokes:[];
 const seen=new Set([...box.shayari,...box.jokes].map(x=>normalizeImportedText(typeof x==="string"?x:x?.text||"")).filter(Boolean));
 let addedShayari=0,addedJokes=0,duplicates=0,skipped=0;
 for(const entry of incoming){
  const text=String(entry?.text||"").trim(),type=String(entry?.type||"");
  if(!text||text.length>1800||!["shayari","jokes"].includes(type)){skipped++;continue;}
  const key=normalizeImportedText(text);if(!key){skipped++;continue;}if(seen.has(key)){duplicates++;continue;}
  box[type].push({id:id(),text,createdAt:new Date().toISOString()});seen.add(key);
  if(type==="shayari")addedShayari++;else addedJokes++;
 }
 if(req.body?.photoTitle!==undefined)box.photoTitle=String(req.body.photoTitle||"").trim().slice(0,80);
 d.liveContentManager=box;writeData(req.controlUserId,d);
 const completed=new Set(Array.isArray(box.completedIds)?box.completedIds:[]),remaining=(items)=>items.filter((x,i)=>!completed.has(typeof x==="string"?String(i):String(x?.id||i))).length;
 res.json({ok:true,addedShayari,addedJokes,duplicates,skipped,counts:{shayari:remaining(box.shayari),jokes:remaining(box.jokes),total:remaining(box.shayari)+remaining(box.jokes),savedShayari:box.shayari.length,savedJokes:box.jokes.length},photoTitle:box.photoTitle});
});

const liveContentSendQueues=new Map();
const liveContentWorkers=new Map();
const liveContentLastRoundAt=new Map();
async function waitLiveContentGap(uid){
 // Read the latest Live Posting gap before every Content Manager round.
 const latest=readData(uid).settings?.autoPosting||{};
 const raw=Number(latest.intervalSeconds);
 const seconds=Math.max(0,Math.min(20,Number.isFinite(raw)?raw:0));
 const previousRoundFinishedAt=liveContentLastRoundAt.get(uid)||0;
 const remaining=Math.max(0,seconds*1000-(Date.now()-previousRoundFinishedAt));
 if(remaining)await new Promise(resolve=>setTimeout(resolve,remaining));
 return seconds;
}
function saveLiveRunState(uid,patch){
 const d=readData(uid);d.liveContentManager=d.liveContentManager||{shayari:[],jokes:[],photoTitle:""};
 d.liveContentManager.runState={...(d.liveContentManager.runState||{}),...patch,updatedAt:new Date().toISOString()};
 writeData(uid,d);return d.liveContentManager.runState;
}
async function runLiveContentWorker(uid){
 if(liveContentWorkers.has(uid))return liveContentWorkers.get(uid);
 const task=(async()=>{
  let d=readData(uid),box=d.liveContentManager||{},run=box.runState||{};
  const runId=String(run.runId||"");
  const type=run.type==="jokes"?"jokes":"shayari";
  const selected=Array.isArray(run.selectedIds)&&run.selectedIds.length?new Set(run.selectedIds):null;
  const sock=sockets.get(uid);
  const cfg=d.settings?.autoPosting||{};
  const groups=Array.isArray(cfg.groupIds)?[...new Set(cfg.groupIds.filter(x=>typeof x==="string"&&x.endsWith("@g.us")))]:[];
  const imageText=String(box.posterImage||"");
  const match=imageText.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/);
  if(!sock?.user||!groups.length||!match){
   saveLiveRunState(uid,{running:false,stopRequested:false,status:"error",message:!sock?.user?"WhatsApp disconnected":!groups.length?"No posting groups selected":"Poster image missing or invalid",finishedAt:new Date().toISOString()});
   return;
  }
  const image=Buffer.from(match[2],"base64");
  if(!image.length||image.length>5*1024*1024){
   saveLiveRunState(uid,{running:false,stopRequested:false,status:"error",message:"Poster image must be under 5 MB",finishedAt:new Date().toISOString()});return;
  }
  d=readData(uid);box=d.liveContentManager||{};
  // A Stop/Force Stop may have invalidated this worker while its setup was running.
  // Never let an old worker overwrite the newer OFF state with RUNNING.
  const latestBeforeStart=box.runState||{};
  if(String(latestBeforeStart.runId||"")!==runId||latestBeforeStart.stopRequested||latestBeforeStart.status==="stopped")return;
  const initial=(Array.isArray(box[type])?box[type]:[]).filter((x,i)=>!selected||selected.has(String(x?.id||i)));
  let sent=Number(run.sent)||0,failed=Number(run.failed)||0;
  saveLiveRunState(uid,{running:true,stopRequested:false,status:"running",type,total:initial.length,sent,failed,message:"Posting is running on the server."});
  try{
   for(const item of initial){
    d=readData(uid);box=d.liveContentManager||{};run=box.runState||{};
    if(run.stopRequested||String(run.runId||"")!==runId)break;
    const list=Array.isArray(box[type])?box[type]:[];
    const current=list.find((x,i)=>String(x?.id||i)===String(item?.id||""));
    if(!current)continue;
    const rawCaption=String(current?.text||current||"").trim().slice(0,1200);
    const postFormat=getSharedPostFormat();
    const formattedCaption=postFormat?applySelfChatFormat(rawCaption,postFormat):rawCaption;
    const watermark=d.settings?.watermarkEnabled===false?"":String(d.settings?.watermark||"").trim().slice(0,500);
    const caption=[formattedCaption,watermark].filter(Boolean).join("\n\n");
    const itemKey=String(item?.id||crypto.createHash("sha1").update(runId+"|"+rawCaption).digest("hex"));
    let freshLedger={},lastFailures=[];
    // Retry only unconfirmed groups; confirmed groups are never sent the same item twice.
    for(let attempt=1;attempt<=1;attempt++){
     const state=readData(uid).liveContentManager?.runState||{};
     if(state.stopRequested||String(state.runId||"")!==runId)break;
     const latestBox=readData(uid).liveContentManager||{};
     const allLedger=latestBox.deliveryLedger&&typeof latestBox.deliveryLedger==="object"?latestBox.deliveryLedger:{};
     const savedLedger=allLedger[itemKey]&&typeof allLedger[itemKey]==="object"?allLedger[itemKey]:{};
     freshLedger=Object.fromEntries(groups.filter(groupId=>savedLedger[groupId]).map(groupId=>[groupId,savedLedger[groupId]]));
     const pendingGroups=groups.filter(groupId=>!freshLedger[groupId]);
     if(!pendingGroups.length)break;
     if(attempt>1){
      const previousHadRateLimit=lastFailures.some(message=>/rate.?over.?limit|rate.?limit|429|too many requests/i.test(message));
      const retrySchedule=previousHadRateLimit?[10000,20000,40000]:[3000,7000,15000];
      const retryDelay=retrySchedule[attempt-2]||retrySchedule[retrySchedule.length-1];
      termLog("WARN","Live Content retry "+(attempt-1)+"/3 · "+pendingGroups.length+" unconfirmed groups · "+(previousHadRateLimit?"WhatsApp rate limit":"send error")+" · waiting "+Math.round(retryDelay/1000)+"s · "+uid);
      await new Promise(resolve=>setTimeout(resolve,retryDelay));
      const retryState=readData(uid).liveContentManager?.runState||{};
      if(retryState.stopRequested||String(retryState.runId||"")!==runId)break;
     }
     // Apply the configured posting gap once per content item, not again for each retry.
      const gapSeconds=attempt===1?await waitLiveContentGap(uid):Number(readData(uid).settings?.autoPosting?.intervalSeconds)||0;
     // Start-to-start pacing avoids adding the previous send duration to the configured gap.
     if(attempt===1)liveContentLastRoundAt.set(uid,Date.now());
     // Match Live Posting: every pending group gets its own concurrent send/retry loop.
     // A slow or failed group never blocks the first send attempt to the other groups.
     const settledResults=await Promise.allSettled(pendingGroups.map(async groupId=>{
      let lastError=null;
      for(let groupAttempt=1;groupAttempt<=4;groupAttempt++){
       const sendState=readData(uid).liveContentManager?.runState||{};
       if(sendState.stopRequested||String(sendState.runId||"")!==runId)throw new Error("Posting stopped before next group send attempt.");
       if(sockets.get(uid)!==sock||!sock.user)throw new Error("WhatsApp disconnected");
       try{
        // Wait for the actual WhatsApp response; never start a retry while this send is still in flight.
        const delivery=await sock.sendMessage(groupId,{image,caption});
        if(!delivery?.key?.id)throw new Error("WhatsApp returned no message ID; send acceptance could not be confirmed.");
        return {groupId,ok:true,messageId:delivery.key.id,error:""};
       }catch(e){
        lastError=e;
        const message=String(e?.message||e);
        const rateLimited=/rate.?over.?limit|rate.?limit|429|too many requests/i.test(message);
        if(groupAttempt>=4)break;
        const delay=rateLimited?[10000,20000,40000][groupAttempt-1]:[3000,7000,15000][groupAttempt-1];
        termLog("WARN","Live Content group retry scheduled · "+groupId+" · attempt "+(groupAttempt+1)+"/4 · "+(rateLimited?"WhatsApp rate limit":"send error")+" · wait "+Math.round(delay/1000)+"s · "+uid);
        await new Promise(resolve=>setTimeout(resolve,delay));
       }
      }
      throw lastError||new Error("Group send failed after retries.");
     }));
     const results=settledResults.map((result,index)=>result.status==="fulfilled"
      ?result.value
      :{groupId:pendingGroups[index],ok:false,error:String(result.reason?.message||result.reason||"Group send failed").slice(0,240)});
     const fresh=readData(uid);fresh.liveContentManager=fresh.liveContentManager||{};
     fresh.liveContentManager.deliveryLedger=fresh.liveContentManager.deliveryLedger&&typeof fresh.liveContentManager.deliveryLedger==="object"?fresh.liveContentManager.deliveryLedger:{};
     const persistedLedger=fresh.liveContentManager.deliveryLedger[itemKey]&&typeof fresh.liveContentManager.deliveryLedger[itemKey]==="object"?fresh.liveContentManager.deliveryLedger[itemKey]:{};
     freshLedger=Object.fromEntries(groups.filter(groupId=>persistedLedger[groupId]).map(groupId=>[groupId,persistedLedger[groupId]]));
     for(const result of results)if(result.ok)freshLedger[result.groupId]={messageId:result.messageId,confirmedAt:new Date().toISOString()};
     fresh.liveContentManager.deliveryLedger[itemKey]=freshLedger;
     fresh.liveContentManager.runState={...(fresh.liveContentManager.runState||{}),deliveryProgress:Object.keys(freshLedger).length,deliveryTotal:groups.length};
     writeData(uid,fresh);
     lastFailures=results.filter(x=>!x.ok).map(x=>String(x.groupId||"unknown")+"="+String(x.error||"unknown error"));
     for(const failure of results.filter(x=>!x.ok))termLog("WARN","Live Content send failed · group="+String(failure.groupId||"unknown")+" · "+String(failure.error||"unknown error").slice(0,240)+" · "+uid);
     termLog("INFO","Live Content delivery progress · "+Object.keys(freshLedger).length+"/"+groups.length+" groups confirmed · configured gap="+gapSeconds+"s · "+uid);
    }
    const latestRun=readData(uid).liveContentManager?.runState||{};
    if(String(latestRun.runId||"")!==runId)return;
    if(latestRun.stopRequested)break;
    if(Object.keys(freshLedger).length===groups.length){
     d=readData(uid);box=d.liveContentManager||{};
     box[type]=(Array.isArray(box[type])?box[type]:[]).filter(x=>String(x?.id||"")!==String(item?.id||""));
     if(box.deliveryLedger)delete box.deliveryLedger[itemKey];
     sent++;box.runState={...(box.runState||{}),running:true,sent,failed,total:initial.length,nowText:rawCaption.slice(0,90),message:"Sent successfully · "+sent+"/"+initial.length,updatedAt:new Date().toISOString()};
     d.liveContentManager=box;writeData(uid,d);
     termLog("OK","Live Content item completed and confirmed in all "+groups.length+" groups · "+uid);
    }else{
     failed++;
     const delivered=Object.keys(freshLedger).length;
     const failures=lastFailures.join(" | ").slice(0,900);
     saveLiveRunState(uid,{running:true,sent,failed,total:initial.length,message:"Not all groups confirmed after 4 attempts: "+delivered+"/"+groups.length+" confirmed. Unconfirmed groups remain pending. "+failures});
     termLog("ERROR","Live Content item remains pending after 4 attempts · "+delivered+"/"+groups.length+" groups confirmed · "+failures+" · "+uid);
    }
   }
  }catch(e){
   const latest=readData(uid).liveContentManager?.runState||{};
   if(String(latest.runId||"")!==runId)return;
   saveLiveRunState(uid,{running:false,stopRequested:false,status:"error",sent,failed,message:e.message,finishedAt:new Date().toISOString()});
   termLog("ERROR","Live Content worker failed · "+e.message);return;
  }
  d=readData(uid);box=d.liveContentManager||{};
  if(String(box.runState?.runId||"")!==runId)return;
  const stopped=!!box.runState?.stopRequested;
  saveLiveRunState(uid,{running:false,stopRequested:false,status:stopped?"stopped":"completed",sent,failed,total:initial.length,message:stopped?"Stopped by user":"Posting finished",finishedAt:new Date().toISOString()});
 })().finally(()=>{if(liveContentWorkers.get(uid)===task)liveContentWorkers.delete(uid);});
 liveContentWorkers.set(uid,task);return task;
}
app.post("/api/live-content-manager/clear-jokes",(req,res)=>{
 const uid=req.controlUserId,d=readData(uid),box=d.liveContentManager||{};
 const run=box.runState||{};
 if(run.running&&run.type==="jokes")return res.status(409).json({ok:false,error:"Jokes posting अभी चल रही है। पहले STOP करें, फिर Clear All करें।"});
 const removed=Array.isArray(box.jokes)?box.jokes.length:0;
 box.jokes=[];box.completedIds=[];
 d.liveContentManager=box;writeData(uid,d);
 res.json({ok:true,removed,counts:{shayari:Array.isArray(box.shayari)?box.shayari.length:0,jokes:0,total:Array.isArray(box.shayari)?box.shayari.length:0}});
});
app.post("/api/live-content-manager/start",async(req,res)=>{
 const uid=req.controlUserId,d=readData(uid),box=d.liveContentManager||{};
 // A persisted RUNNING flag without an in-memory worker is stale (e.g. after a
 // restart or an interrupted worker). Clear it so START is not locked forever.
 if(box.runState?.running&&!liveContentWorkers.has(uid)){
  box.runState={...(box.runState||{}),running:false,stopRequested:false,status:"stopped",message:"Previous run was interrupted. Ready to start again.",finishedAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
  d.liveContentManager=box;writeData(uid,d);
 }
 if(liveContentWorkers.has(uid))return res.status(409).json({ok:false,error:"Live Content posting is already running. Wait for the current send to finish or use STOP."});
 const type=req.body?.type==="jokes"?"jokes":"shayari";
 const selectedIds=Array.isArray(req.body?.selectedIds)?req.body.selectedIds.map(String).slice(0,1000):[];
 const items=Array.isArray(box[type])?box[type]:[];
 const chosen=selectedIds.length?items.filter((x,i)=>selectedIds.includes(String(x?.id||i))):items;
 if(!chosen.length)return res.status(400).json({ok:false,error:"इस category में भेजने के लिए कोई content नहीं है।"});
 const cfg=d.settings?.autoPosting||{},groups=Array.isArray(cfg.groupIds)?cfg.groupIds.filter(x=>typeof x==="string"&&x.endsWith("@g.us")):[];
 if(!groups.length)return res.status(400).json({ok:false,error:"पहले Auto Posting settings में WhatsApp groups select करें।"});
 if(!sockets.get(uid)?.user)return res.status(409).json({ok:false,error:"WhatsApp connected नहीं है।"});
 if(!String(box.posterImage||"").startsWith("data:image/"))return res.status(400).json({ok:false,error:"पहले Poster Sample Image save करें।"});
 box.runState={runId:crypto.randomUUID(),running:true,stopRequested:false,status:"running",type,selectedIds,sent:0,failed:0,total:chosen.length,message:"Posting is running on the server.",startedAt:new Date().toISOString()};
 d.liveContentManager=box;writeData(uid,d);
 res.json({ok:true,runState:box.runState});
 void runLiveContentWorker(uid);
});
app.post("/api/live-content-manager/force-stop",(req,res)=>{
 const uid=req.controlUserId,d=readData(uid),box=d.liveContentManager||{},run=box.runState||{};
 const stoppedAt=new Date().toISOString();
 box.runState={...run,runId:crypto.randomUUID(),running:false,stopRequested:false,status:"stopped",message:"Force stopped by dashboard · no further queued posts will start.",finishedAt:stoppedAt,updatedAt:stoppedAt};
 d.liveContentManager=box;writeData(uid,d);
 // Do not delete a still-settling promise: the start endpoint remains locked until its in-flight send settles.
 return res.json({ok:true,forced:true,runState:box.runState});
});
app.post("/api/live-content-manager/stop",(req,res)=>{
 const uid=req.controlUserId,d=readData(uid),box=d.liveContentManager||{},run=box.runState||{};
 if(run.status==="stopping"||req.body?.force===true){
  // Invalidate the old worker token so it cannot start another group/item after its pending send settles.
  box.runState={...run,runId:crypto.randomUUID(),running:false,stopRequested:false,status:"stopped",message:"Force stopped · no further groups or items will be started.",finishedAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
  d.liveContentManager=box;writeData(uid,d);
  liveContentWorkers.delete(uid);
  return res.json({ok:true,forced:true,runState:box.runState});
 }
 if(!run.running)return res.json({ok:true,runState:run});
 box.runState={...run,stopRequested:true,status:"stopping",message:"STOPPING · current WhatsApp delivery will finish; tap FORCE STOP if it remains stuck.",updatedAt:new Date().toISOString()};
 d.liveContentManager=box;writeData(uid,d);res.json({ok:true,runState:box.runState});
});
app.post("/api/live-content-manager/send-one",async(req,res)=>{
 const uid=req.controlUserId,sock=requireWA(req,res);if(!sock)return;
 const d=readData(uid),cfg=d.settings?.autoPosting||{},groups=Array.isArray(cfg.groupIds)?[...new Set(cfg.groupIds.filter(x=>typeof x==="string"&&x.endsWith("@g.us")))]:[];
 if(!groups.length)return res.status(400).json({ok:false,error:"पहले Auto Posting settings में WhatsApp groups select करें।"});
 const dataUrl=String(req.body?.image||""),match=dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/);
 if(!match)return res.status(400).json({ok:false,error:"Poster image invalid है।"});
 const image=Buffer.from(match[2],"base64");if(!image.length||image.length>5*1024*1024)return res.status(413).json({ok:false,error:"Poster image 5 MB से कम रखें।"});
 const rawCaption=String(req.body?.caption||"").trim().slice(0,1200);
 const postFormat=getSharedPostFormat();
 const formattedCaption=postFormat?applySelfChatFormat(rawCaption,postFormat):rawCaption;
 const watermark=d.settings?.watermarkEnabled===false?"":String(d.settings?.watermark||"").trim().slice(0,500);
 const caption=[formattedCaption,watermark].filter(Boolean).join("\n\n");
 // Serialize Live Content requests per WhatsApp account so rapid UI/API triggers cannot overlap.
 const previous=liveContentSendQueues.get(uid)||Promise.resolve();
 let releaseQueue;
 const queueGate=new Promise(resolve=>{releaseQueue=resolve;});
 liveContentSendQueues.set(uid,queueGate);
 await previous;
 try{
  // Use the same configured posting gap as Live Posting between Content Manager rounds.
  const gapSeconds=await waitLiveContentGap(uid);
  if(sockets.get(uid)!==sock||!sock.user)return res.status(503).json({ok:false,error:"WhatsApp disconnected before Live Content send."});
  // Start-to-start pacing avoids adding the previous send duration to the configured gap.
  liveContentLastRoundAt.set(uid,Date.now());
  const results=await Promise.all(groups.map(async(groupId)=>{
   if(sockets.get(uid)!==sock||!sock.user)return {groupId,ok:false,error:"WhatsApp disconnected"};
   try{const sent=await sock.sendMessage(groupId,{image,caption});return {groupId,ok:!!sent?.key?.id};}
   catch(e){return {groupId,ok:false,error:String(e?.message||e).slice(0,180)};}
  }));
  const ok=results.filter(x=>x.ok).length;
  const entryId=String(req.body?.entryId||"").slice(0,100);
  if(entryId&&ok===groups.length&&results.length===groups.length){
   const latest=readData(uid);latest.liveContentManager=latest.liveContentManager||{};
   latest.liveContentManager.completedIds=Array.isArray(latest.liveContentManager.completedIds)?latest.liveContentManager.completedIds:[];
   if(!latest.liveContentManager.completedIds.includes(entryId))latest.liveContentManager.completedIds.push(entryId);
   writeData(uid,latest);
  }
  termLog(ok?"OK":"WARN","Live Content poster send · "+ok+"/"+groups.length+" groups · gap="+gapSeconds+"s · user "+uid);
  const finalBox=readData(uid).liveContentManager||{},done=new Set(finalBox.completedIds||[]);
  const left=(arr)=>Array.isArray(arr)?arr.filter((x,i)=>!done.has(typeof x==="string"?String(i):String(x?.id||i))).length:0;
  return res.json({ok:ok>0,results,sent:ok,failed:results.length-ok,total:groups.length,counts:{shayari:left(finalBox.shayari),jokes:left(finalBox.jokes)},gapSeconds});
 }finally{
  releaseQueue();
  if(liveContentSendQueues.get(uid)===queueGate)liveContentSendQueues.delete(uid);
 }
});
app.post("/api/live-content-manager/clear-completed",(req,res)=>{
 const d=readData(req.controlUserId),box=d.liveContentManager||{};
 const completed=new Set(Array.isArray(box.completedIds)?box.completedIds:[]);
 const prune=(items)=>Array.isArray(items)?items.filter((item,index)=>!completed.has(typeof item==="string"?String(index):String(item?.id||index))):[];
 box.shayari=prune(box.shayari);box.jokes=prune(box.jokes);box.completedIds=[];
 d.liveContentManager=box;writeData(req.controlUserId,d);
 res.json({ok:true,removed:completed.size,counts:{shayari:box.shayari.length,jokes:box.jokes.length,total:box.shayari.length+box.jokes.length}});
});
function splitContentEntries(raw){
 const source=String(raw||"").replace(/\r/g,"");
 const header=/^\s*(?:(?:shayari|शायरी)\s*(?:no\.?|number|नंबर|क्रमांक|#)?\s*[:#-]?\s*\d{1,5}|\d{1,5}\s*[-–:]?\s*(?:shayari|शायरी))\s*$/i;
 const lines=source.split("\n").filter(line=>!header.test(line)&&!/^\s*\d{1,5}\s*$/.test(line));
 const numbered=[];let current="",numberedCount=0;
 const inline=/^\s*(?:\(?\d{1,4}\)?[.)、:\-]\s+|\(\d{1,4}\)\s*)/;
 const standalone=/^\s*\(?\d{1,4}\)?[.)、:\-]?\s*$/;
 for(const line of lines){
  const trimmed=line.trim();
  if(!trimmed){if(current)current+="\n";continue;}
  const isInline=inline.test(line),isStandalone=standalone.test(line);
  if(isInline||isStandalone){
   if(current.trim())numbered.push(current.trim());
   current=isInline?line.replace(inline,"").trim():"";
   numberedCount++;
  }else{
   if(current)current+="\n";
   current+=trimmed;
  }
 }
 if(current.trim())numbered.push(current.trim());
 if(numberedCount>=1)return numbered.filter(Boolean);
 return lines.join("\n").split(/\n\s*\n+/).map(x=>x.trim()).filter(Boolean);
}
function classifyPastedContent(raw){
 const blocks=splitContentEntries(raw);
 return {shayari:blocks,jokes:[],total:blocks.length};
}
app.post("/api/content/detect-paste",(req,res)=>{
 const raw=String(req.body?.text||"");
 if(!raw.trim())return res.status(400).json({ok:false,error:"Paste your Shayari and Jokes first."});
 try{
  const entries=splitImportedText(raw);
  if(!entries.length)return res.status(400).json({ok:false,error:"No content entries found. Use blank lines or numbering between entries."});
  const result=importTextContent(req.controlUserId,entries);
  res.json({ok:true,total:entries.length,...result});
 }catch(e){termLog("ERROR","Pasted content import failed · "+(e.message||String(e)));res.status(500).json({ok:false,error:"Import failed: "+(e.message||String(e))});}
});
app.post("/api/content/:type(shayari|jokes)",(req,res)=>{
 const type=req.params.type;if(!["shayari","jokes"].includes(type))return res.status(400).json({ok:false,error:"Unknown content type."});
 const text=String(req.body?.text||"");if(!text.trim())return res.status(400).json({ok:false,error:"Content cannot be empty."});
 const d=readData(req.controlUserId),item={id:id(),text,createdAt:new Date().toISOString()};d[type].push(item);writeData(req.controlUserId,d);res.status(201).json({ok:true,item});
});
app.post("/api/content/import-file",async(req,res)=>{
 const name=String(req.body?.name||"").toLowerCase(),dataUrl=String(req.body?.data||"");
 const match=dataUrl.match(/^data:[^;]*;base64,(.+)$/);if(!match)return res.status(400).json({ok:false,error:"Invalid import file."});
 const buffer=Buffer.from(match[1],"base64");if(!buffer.length||buffer.length>8*1024*1024)return res.status(413).json({ok:false,error:"Import file must be under 8 MB."});
 let raw="";
 try{
  if(/\.docx$/.test(name)){const mammoth=require("mammoth");raw=(await mammoth.extractRawText({buffer})).value||"";}
  else if(/\.xlsx$/.test(name)){const ExcelJS=require("exceljs");const book=new ExcelJS.Workbook();await book.xlsx.load(buffer);raw=book.worksheets.map(sheet=>{const rows=[];sheet.eachRow({includeEmpty:false},row=>rows.push(row.values.slice(1).map(v=>typeof v==="object"&&v?.text?v.text:String(v??"")).join(" ")));return rows.join("\n");}).join("\n\n");}
  else if(/\.(txt|csv)$/.test(name))raw=buffer.toString("utf8");
  else return res.status(400).json({ok:false,error:"Supported formats: TXT, CSV, DOCX and XLSX."});
 }catch(e){return res.status(400).json({ok:false,error:"Could not read this file: "+e.message});}
 const entries=splitImportedText(raw);
 if(!entries.length)return res.status(400).json({ok:false,error:"No content entries found in this file. Use blank lines or numbering between entries."});
 try{
  const result=importTextContent(req.controlUserId,entries);
  res.json({ok:true,total:entries.length,...result});
 }catch(e){termLog("ERROR","File content import failed · "+(e.message||String(e)));res.status(500).json({ok:false,error:"Import failed: "+(e.message||String(e))});}
});
app.post("/api/content/bulk",(req,res)=>{
 const entries=Array.isArray(req.body?.entries)?req.body.entries:[];
 if(!entries.length||entries.length>1000)return res.status(400).json({ok:false,error:"Import 1–1000 entries at a time."});
 try{const result=importTextContent(req.controlUserId,entries);res.json({ok:true,total:entries.length,...result});}
 catch(e){termLog("ERROR","Bulk content import failed · "+(e.message||String(e)));res.status(500).json({ok:false,error:"Import failed: "+(e.message||String(e))});}
});
app.put("/api/content/:type/:itemId",(req,res)=>{
 const type=req.params.type;if(!["shayari","jokes"].includes(type))return res.status(400).json({ok:false,error:"Unknown content type."});
 const text=String(req.body?.text??"");if(!text.trim())return res.status(400).json({ok:false,error:"Content cannot be empty."});
 const d=readData(req.controlUserId),item=d[type].find(x=>x.id===req.params.itemId);if(!item)return res.status(404).json({ok:false,error:"Item not found."});
 item.text=text;item.updatedAt=new Date().toISOString();writeData(req.controlUserId,d);res.json({ok:true,item});
});
app.delete("/api/content/:type/:itemId",(req,res)=>{
 const type=req.params.type;if(!["shayari","jokes"].includes(type))return res.status(400).json({ok:false,error:"Unknown content type."});
 const d=readData(req.controlUserId),idx=d[type].findIndex(x=>x.id===req.params.itemId);if(idx<0)return res.status(404).json({ok:false,error:"Item not found."});
 d[type].splice(idx,1);delete d.trash;writeData(req.controlUserId,d);res.json({ok:true});
});
app.post("/api/content/:type/clear",(req,res)=>{
 const type=req.params.type;if(!["shayari","jokes"].includes(type))return res.status(400).json({ok:false,error:"Unknown content type."});
 const d=readData(req.controlUserId);const count=d[type].length;d[type]=[];delete d.trash;writeData(req.controlUserId,d);res.json({ok:true,count});
});
const participatingGroupCache=new Map();
app.get("/api/groups",async(req,res)=>{
 const uid=req.controlUserId||req.user?.id,sock=requireWA(req,res);if(!sock)return;
 try{
  const forceRefresh=String(req.query.refresh||"")==="1";
  const raw=await getParticipatingGroups(uid,sock,forceRefresh);
  const list=Object.entries(raw||{}).map(([id,g])=>({id,name:g.subject||g.name||"WhatsApp group",participants:Array.isArray(g.participants)?g.participants.length:0})).sort((a,b)=>a.name.localeCompare(b.name));
  participatingGroupCache.set(uid,{groups:list,savedAt:Date.now()});
  res.json({ok:true,connected:true,userId:uid,count:list.length,groups:list,cached:!forceRefresh,message:list.length?(forceRefresh?"WhatsApp groups refreshed successfully.":"Saved WhatsApp groups loaded."):"WhatsApp returned no participating groups for this account. If this number was just connected, wait until it is fully Online and refresh again."});
 }catch(e){
  termLog("WARN","Group list unavailable · user "+uid+" · "+(e.message||String(e)));
  res.status(429).json({ok:false,connected:!!sock.user,userId:uid,error:"WhatsApp has temporarily rate-limited the first group-list request. The app will reuse saved groups and avoid repeated requests; wait for WhatsApp to allow a fresh list."});
 }
});
const freePhotoSearchCache=new Map();
app.get("/api/gallery/free/search",async(req,res)=>{
 const category=String(req.query.category||"");
 const queries={girls:"woman portrait",boys:"man portrait",couples:"couple portrait",funny:"funny cartoon"};
 if(!Object.prototype.hasOwnProperty.call(queries,category))return res.status(400).json({ok:false,error:"Choose a valid photo category."});
 try{
  const d=readData(req.controlUserId),credits=d.settings?.freePhotoCredits||{};
  const seenPages=new Set(Object.values(credits).map(x=>String(x?.sourcePage||"")).filter(Boolean));
  const seenTitles=new Set(Object.values(credits).map(x=>String(x?.title||"").trim().toLowerCase()).filter(Boolean));
  const clean=x=>String(x||"").replace(/<[^>]*>/g," ").replace(/&amp;/g,"&").replace(/&#39;/g,"'").replace(/&quot;/g,'"').replace(/&nbsp;/gi," ").replace(/\s+/g," ").trim().slice(0,300);
  let cached=freePhotoSearchCache.get(category);
  if(!cached||Date.now()-cached.savedAt>3*60*1000){
   const params=new URLSearchParams({action:"query",generator:"search",gsrsearch:queries[category],gsrnamespace:"6",gsrlimit:"50",gsrsort:"relevance",prop:"imageinfo",iiprop:"url|extmetadata",iiurlwidth:"640",format:"json",formatversion:"2"});
   const response=await fetch("https://commons.wikimedia.org/w/api.php?"+params.toString(),{headers:{"User-Agent":"PradeepKmtBot/1.0 (free reusable image gallery)","Accept":"application/json"}});
   if(response.status===429)return res.status(503).json({ok:false,error:"Wikimedia is temporarily busy. Please wait 60 seconds and retry."});
   if(!response.ok)throw new Error("Wikimedia returned HTTP "+response.status);
   const data=await response.json();
   if(data.error)throw new Error(data.error.info||data.error.code||"Wikimedia API error");
   const rawPages=Array.isArray(data.query?.pages)?data.query.pages:Object.values(data.query?.pages||{});
   const candidates=[];
   for(const page of rawPages){
    const info=page.imageinfo?.[0],meta=info?.extmetadata||{};
    if(!info?.thumburl||!info?.url||!info?.descriptionurl)continue;
    const license=clean(meta.LicenseShortName?.value||meta.UsageTerms?.value||"");
    const permitted=/^(CC0|CC BY(?:-SA)?(?:\s|$)|CC-BY(?:-SA)?(?:\s|$)|Creative Commons Attribution(?:-ShareAlike)?|Attribution(?:-ShareAlike)?|Public domain|PD(?:\s|$))/i.test(license);
    const width=Number(info.width||0),height=Number(info.height||0);
    if(!permitted||width<200||height<200||width*height<90000)continue;
    candidates.push({title:clean(page.title?.replace(/^File:/,"")),thumbnail:info.thumburl,original:info.url,author:clean(meta.Artist?.value||meta.Credit?.value||"Author not listed"),license,sourcePage:String(info.descriptionurl)});
   }
   cached={savedAt:Date.now(),photos:candidates,rawCount:rawPages.length};
   freePhotoSearchCache.set(category,cached);
  }
  const photos=cached.photos.filter(p=>!seenPages.has(p.sourcePage)&&!seenTitles.has(p.title.toLowerCase())).slice(0,30);
  res.json({ok:true,photos,diagnostics:photos.length?undefined:{searched:cached.rawCount,licenseRejected:Math.max(0,cached.rawCount-cached.photos.length),alreadyAdded:cached.photos.length-photos.length}});
 }catch(e){res.status(502).json({ok:false,error:"Free photo search is temporarily unavailable. "+e.message});}
});
app.post("/api/gallery/free/import",async(req,res)=>{
 const url=String(req.body?.url||"");
 let parsed;try{parsed=new URL(url);}catch{return res.status(400).json({ok:false,error:"Invalid photo source URL."});}
 if(parsed.protocol!=="https:"||!["upload.wikimedia.org","commons.wikimedia.org"].includes(parsed.hostname))return res.status(400).json({ok:false,error:"Only Wikimedia Commons photo URLs are accepted."});
 try{
  const response=await fetch(parsed.toString(),{headers:{"User-Agent":"PradeepKmtBot/1.0 (free photo gallery)"}});
  if(!response.ok)throw new Error("Photo download returned HTTP "+response.status);
  const type=String(response.headers.get("content-type")||"").split(";")[0].toLowerCase();
  if(!["image/jpeg","image/png","image/webp"].includes(type))return res.status(415).json({ok:false,error:"This file is not a supported image."});
  const declared=Number(response.headers.get("content-length")||0);if(declared>8*1024*1024)return res.status(413).json({ok:false,error:"This photo is larger than 8 MB."});
  const raw=Buffer.from(await response.arrayBuffer());if(!raw.length||raw.length>8*1024*1024)return res.status(413).json({ok:false,error:"This photo is empty or larger than 8 MB."});
  const normalized=await normalizeWhatsAppImage(raw),digest=crypto.createHash("sha256").update(normalized).digest("hex"),dir=galleryDir(req.controlUserId);
  const d=readData(req.controlUserId);d.settings=d.settings||{};d.settings.freePhotoCredits=d.settings.freePhotoCredits||{};const sourcePage=String(req.body?.sourcePage||"").slice(0,1000),title=String(req.body?.title||"").slice(0,300);if(sourcePage&&Object.values(d.settings.freePhotoCredits).some(x=>x?.sourcePage===sourcePage))return res.json({ok:true,duplicate:true,reason:"source"});
  for(const name of fs.readdirSync(dir)){try{if(crypto.createHash("sha256").update(fs.readFileSync(path.join(dir,name))).digest("hex")===digest)return res.json({ok:true,duplicate:true,name});}catch{}}
  const name=crypto.randomUUID()+".jpg";fs.writeFileSync(path.join(dir,name),normalized,{flag:"wx"});
  d.settings.freePhotoCredits[name]={title,author:String(req.body?.author||"").slice(0,300),license:String(req.body?.license||"").slice(0,100),sourcePage};
  writeData(req.controlUserId,d);res.status(201).json({ok:true,name});
 }catch(e){res.status(502).json({ok:false,error:"Could not prepare this photo for WhatsApp. "+e.message});}
});

function makeVideoJpegThumbnail(buffer){
 const candidates=[process.env.FFMPEG_PATH,process.env.PREFIX?path.join(process.env.PREFIX,"bin","ffmpeg"):null,"ffmpeg"].filter(Boolean);
 const seeks=["0.5","1","0"];
 let lastReason="",inputFile="";
 try{
  // Use a temporary input file instead of stdin. Some Android/Termux FFmpeg builds
  // close stdin early while probing MP4 files, causing spawnSync EPIPE.
  inputFile=path.join(ROOT,".vc-thumb-"+crypto.randomUUID()+".mp4");
  fs.writeFileSync(inputFile,buffer,{flag:"wx"});
  for(const command of [...new Set(candidates)]){
   for(const seek of seeks){
    try{
     const args=["-hide_banner","-loglevel","error","-ss",seek,"-i",inputFile,"-map","0:v:0","-an","-sn","-dn","-frames:v","1","-vf","scale=320:-2","-q:v","5","-f","image2pipe","-vcodec","mjpeg","pipe:1"];
     const result=spawnSync(command,args,{encoding:null,timeout:30000,maxBuffer:8*1024*1024});
     if(!result.error&&result.status===0&&result.stdout?.length>1000)return Buffer.from(result.stdout);
     lastReason=result.error?.message||String(result.stderr||"").trim()||("ffmpeg exit "+result.status);
     if(result.error?.code==="ENOENT")break;
    }catch(e){lastReason=e.message||String(e);}
   }
  }
 }catch(e){lastReason=e.message||String(e);}
 finally{if(inputFile){try{fs.unlinkSync(inputFile);}catch{}}}
 termLog("ERROR","Video thumbnail generation failed · "+String(lastReason).slice(0,240));
 return null;
}
function dashboardMediaJobKey(uid,type){return String(uid)+":"+String(type);}
async function runDashboardMediaQueue(uid,type,job){
 const dir=mediaQueueDir(uid,type),update=patch=>Object.assign(job,patch,{updatedAt:Date.now()});
 try{
  const data=readData(uid),settings=data.settings||{},postCfg=settings.autoPosting||{};
  const groups=[...new Set((Array.isArray(postCfg.groupIds)?postCfg.groupIds:[]).filter(x=>typeof x==="string"&&x.endsWith("@g.us")))];
  if(!groups.length)throw new Error("LIVE POSTING में कोई group selected नहीं है।");
  const sock=sockets.get(uid);if(!sock?.user)throw new Error("WhatsApp connected नहीं है।");
  const participating=await getParticipatingGroups(uid,sock,true);
  const missing=groups.filter(id=>!participating[id]);
  if(missing.length)throw new Error("Selected groups में bot member नहीं है या group unavailable है: "+missing.length+" group(s). पहले Dashboard group selection ठीक करें।");
  if(type==="sp"&&!getGeminiKeys(uid).length)throw new Error("SP के लिए Gemini API Key नहीं मिली।");
  const names=fs.readdirSync(dir).filter(n=>type==="sp"?/\.(png|jpe?g|webp)$/i.test(n):/\.(png|jpe?g|webp|mp4|mov|m4v)$/i.test(n));
  job.total=names.length;job.sent=0;job.failed=0;job.cleared=0;job.current="";job.groupProgress={};
  update({status:"running",message:"हर media पहले सभी selected groups में साथ भेजी जाएगी।"});
  const captionsByName=new Map();
  if(type==="sp"){
   for(let index=0;index<names.length;index++){
    if(job.stopRequested)break;
    const name=names[index],file=path.join(dir,name);if(!fs.existsSync(file))continue;
    const mime=/\.png$/i.test(name)?"image/png":/\.webp$/i.test(name)?"image/webp":"image/jpeg";
    const extracted=String(await geminiText(uid,"Extract ONLY the main shayari/poem or joke text intended as the central quote on this image, preserving original words, line breaks, punctuation and emojis. Ignore watermarks, names, social handles, logos, URLs and peripheral text. Do not rewrite or add words. If no clear central quote exists, return exactly: NO_READABLE_TEXT",fs.readFileSync(file),mime,undefined,900,0.1)).trim();
    if(!extracted||/^NO_READABLE_TEXT$/i.test(extracted))throw new Error("SP photo "+(index+1)+" में पढ़ने योग्य text नहीं मिला। Queue सुरक्षित रखी गई।");
    const format=getSharedPostFormat(),formatted=format?applySelfChatFormat(extracted,format):extracted;
    const watermark=settings.watermarkEnabled===false?"":String(settings.watermark||"").trim();
    captionsByName.set(name,formatted+(watermark?"\n\n"+watermark:""));
   }
  }
  const completedByFile=job.completedGroups||new Map();job.completedGroups=completedByFile;
  const videoThumbnailCache=new Map();
  for(let index=0;index<names.length;index++){
   if(job.stopRequested)break;
   const name=names[index],file=path.join(dir,name);if(!fs.existsSync(file))continue;
   let buffer=fs.readFileSync(file);const video=/\.(mp4|mov|m4v)$/i.test(name);
   // SP images use the exact same normalization pipeline as Live Posting before Baileys sends them.
   const mimetype=video?(/\.mov$/i.test(name)?"video/quicktime":/\.m4v$/i.test(name)?"video/x-m4v":"video/mp4"):"image/jpeg";
   if(!video)buffer=await normalizeWhatsAppImage(buffer);
   let jpegThumbnail=null;
   if(video){
    if(!videoThumbnailCache.has(name))videoThumbnailCache.set(name,Promise.resolve().then(()=>makeVideoJpegThumbnail(buffer)));
    jpegThumbnail=await videoThumbnailCache.get(name);
    if(!jpegThumbnail)throw new Error("Video thumbnail नहीं बन पाया: "+name+". Termux में 'pkg install ffmpeg -y' चलाकर फिर Start करें।");
   }
   const caption=type==="vc"?(settings.vcWatermarkEnabled===false?"":String(settings.vcWatermark||"").trim().slice(0,500)):(captionsByName.get(name)||"");
   update({current:name,message:"Media "+(index+1)+"/"+names.length+" · सभी "+groups.length+" groups में साथ भेजी जा रही है।"});
   const completed=completedByFile.get(name)||new Set();
   while(completed.size<groups.length&&!job.stopRequested){
    const pending=groups.filter(id=>!completed.has(id));
    const results=await Promise.allSettled(pending.map(async groupId=>{
     let attempt=0,lastError=null;
     while(!job.stopRequested){
      attempt++;
      try{
       const liveSock=sockets.get(uid);if(!liveSock?.user)throw new Error("WhatsApp disconnected.");
       const payload=video?{video:buffer,mimetype,caption,...(jpegThumbnail?{jpegThumbnail}:{})}:{image:buffer,mimetype,caption};
       const sent=await liveSock.sendMessage(groupId,payload);
       if(!sent?.key?.id)throw new Error("WhatsApp returned no message ID.");
       completed.add(groupId);completedByFile.set(name,completed);job.sent++;
       job.groupProgress[groupId]="accepted";
       update({message:"Media "+(index+1)+"/"+names.length+" · "+completed.size+"/"+groups.length+" groups accepted"});
       return groupId;
      }catch(e){
       lastError=e;job.groupProgress[groupId]="retry "+attempt;
       update({message:"Media "+(index+1)+"/"+names.length+" · "+completed.size+"/"+groups.length+" accepted · remaining group retrying"});
       if(job.stopRequested)break;
       await new Promise(resolve=>setTimeout(resolve,Math.min(30000,1000*Math.pow(2,Math.min(attempt-1,5)))));
      }
     }
     throw lastError||new Error("Stopped before group accepted.");
    }));
    if(job.stopRequested)break;
    if(results.some(r=>r.status==="rejected"))continue;
   }
   if(job.stopRequested)break;
   if(completed.size===groups.length&&fs.existsSync(file)){
    fs.unlinkSync(file);completedByFile.delete(name);job.cleared++;buffer.fill(0);
    update({message:"✓ "+name+" सभी "+groups.length+" selected groups में स्वीकार हुई और Queue से हटाई गई।"});
   }
   if(index<names.length-1&&!job.stopRequested){
    const until=Date.now()+1000;
    while(Date.now()<until&&!job.stopRequested)await new Promise(resolve=>setTimeout(resolve,Math.min(100,until-Date.now())));
   }
  }
  if(job.stopRequested)update({status:"stopped",message:"STOP किया गया। बाकी files Queue में सुरक्षित हैं।",current:""});
  else update({status:"completed",message:"सभी selected groups की queue posting पूरी हुई।",current:""});
 }catch(e){update({status:"error",message:String(e.message||e).slice(0,250),current:""});}
}
app.get("/api/media-queues/:type",(req,res)=>{
 const type=String(req.params.type||"").toLowerCase();if(!["sp","vc"].includes(type))return res.status(400).json({ok:false,error:"Queue must be SP or VC."});
 const dir=mediaQueueDir(req.controlUserId,type);fs.mkdirSync(dir,{recursive:true});
 const files=fs.readdirSync(dir).filter(n=>/\.(png|jpe?g|webp|mp4|mov|m4v)$/i.test(n)).map(name=>({name,type:/\.(mp4|mov|m4v)$/i.test(name)?"video":"image",size:fs.statSync(path.join(dir,name)).size}));
 res.json({ok:true,files});
});
app.post("/api/media-queues/batch",express.json({limit:"150mb"}),async(req,res)=>{
 const type=String(req.body?.type||"").toLowerCase(),items=req.body?.items,uid=req.controlUserId;
 if(!["sp","vc"].includes(type)||!Array.isArray(items)||!items.length||items.length>20)return res.status(400).json({ok:false,error:"Choose SP or VC and upload 1–20 files."});
 const dir=mediaQueueDir(uid,type);fs.mkdirSync(dir,{recursive:true});let added=0,rejected=0;
 for(const item of items){
  try{
   const mime=String(item?.mime||""),data=String(item?.data||""),video=mime.startsWith("video/");
   const allowed=type==="sp"?["image/jpeg","image/png","image/webp"]:["image/jpeg","image/png","image/webp","video/mp4","video/quicktime","video/x-m4v"];
   if(!allowed.includes(mime)||!data.startsWith("data:"+mime+";base64,")){rejected++;continue;}
   const raw=Buffer.from(data.slice(data.indexOf(",")+1),"base64"),limit=video?64*1024*1024:16*1024*1024;
   if(!raw.length||raw.length>limit){rejected++;continue;}
   const ext=({"image/jpeg":"jpg","image/png":"png","image/webp":"webp","video/mp4":"mp4","video/quicktime":"mov","video/x-m4v":"m4v"})[mime];
   const name=crypto.randomUUID()+"."+ext;fs.writeFileSync(path.join(dir,name),raw,{flag:"wx"});added++;
  }catch{rejected++;}
 }
 res.status(200).json({ok:true,added,rejected});
});
app.get("/api/media-queues/:type/status",(req,res)=>{
 const type=String(req.params.type||"").toLowerCase();if(!["sp","vc"].includes(type))return res.status(400).json({ok:false,error:"Queue must be SP or VC."});
 const job=dashboardMediaJobs.get(dashboardMediaJobKey(req.controlUserId,type));
 res.json({ok:true,status:job?{status:job.status,total:job.total,sent:job.sent,failed:job.failed,cleared:job.cleared,current:job.current,message:job.message,groupProgress:job.groupProgress||{}}: {status:"idle",total:0,sent:0,failed:0,cleared:0,current:"",message:"Ready",groupProgress:{}}});
});
app.post("/api/media-queues/:type/start",(req,res)=>{
 const type=String(req.params.type||"").toLowerCase(),uid=req.controlUserId;
 if(!["sp","vc"].includes(type))return res.status(400).json({ok:false,error:"Queue must be SP or VC."});
 const key=dashboardMediaJobKey(uid,type),existing=dashboardMediaJobs.get(key);
 if(existing?.status==="running"||existing?.status==="starting")return res.status(409).json({ok:false,error:"यह Queue पहले से चल रही है।"});
 if((type==="sp"&&selfChatSpBatches.has(uid))||(type==="vc"&&selfChatVcBatches.has(uid)))return res.status(409).json({ok:false,error:"इस Queue का Self Chat batch active है। पहले उसे पूरा या cancel करें।"});
 const dir=mediaQueueDir(uid,type);fs.mkdirSync(dir,{recursive:true});
 const files=fs.readdirSync(dir).filter(n=>type==="sp"?/\.(png|jpe?g|webp)$/i.test(n):/\.(png|jpe?g|webp|mp4|mov|m4v)$/i.test(n));
 if(!files.length)return res.status(400).json({ok:false,error:"Queue खाली है। पहले files add करें।"});
 const job={status:"starting",total:files.length,sent:0,failed:0,cleared:0,current:"",message:"Starting…",stopRequested:false,completedGroups:existing?.completedGroups||new Map(),updatedAt:Date.now()};
 dashboardMediaJobs.set(key,job);void runDashboardMediaQueue(uid,type,job);
 res.json({ok:true,message:type.toUpperCase()+" posting started."});
});
app.post("/api/media-queues/:type/stop",(req,res)=>{
 const type=String(req.params.type||"").toLowerCase();if(!["sp","vc"].includes(type))return res.status(400).json({ok:false,error:"Queue must be SP or VC."});
 const job=dashboardMediaJobs.get(dashboardMediaJobKey(req.controlUserId,type));
 if(!job||job.status!=="running"&&job.status!=="starting")return res.json({ok:true,message:"Queue अभी नहीं चल रही।"});
 job.stopRequested=true;job.message="STOP request भेज दी गई है। मौजूदा send पूरा होने के बाद रुकेगा।";res.json({ok:true,message:job.message});
});
app.delete("/api/media-queues/:type",(req,res)=>{
 const type=String(req.params.type||"").toLowerCase();if(!["sp","vc"].includes(type))return res.status(400).json({ok:false,error:"Queue must be SP or VC."});
 const active=dashboardMediaJobs.get(dashboardMediaJobKey(req.controlUserId,type));if(active&&(active.status==="running"||active.status==="starting"))return res.status(409).json({ok:false,error:"पहले Queue STOP करें।"});
 try{const dir=mediaQueueDir(req.controlUserId,type);fs.mkdirSync(dir,{recursive:true});const files=fs.readdirSync(dir);for(const name of files){const file=path.join(dir,name);if(fs.statSync(file).isFile())fs.unlinkSync(file);}res.json({ok:true,deleted:files.length});}
 catch(e){res.status(500).json({ok:false,error:"Could not clear queue: "+e.message});}
});
app.get("/api/gallery",(req,res)=>{
 const dir=galleryDir(req.controlUserId),files=fs.readdirSync(dir).filter(n=>/\.(png|jpe?g|webp)$/i.test(n)),data=readData(req.controlUserId),credits=data.settings?.freePhotoCredits||{},categories=data.settings?.photoCategories||{};
 res.json({ok:true,files:files.map(name=>({name,url:"/api/gallery/file/"+encodeURIComponent(name),category:categories[name]||"other",credit:credits[name]||null}))});
});
app.get("/api/gallery/file/:name",(req,res)=>{
 const name=path.basename(req.params.name),file=path.join(galleryDir(req.controlUserId),name);if(!fs.existsSync(file))return res.sendStatus(404);res.type(path.extname(name));res.sendFile(file);
});

app.post("/api/gallery/selfchat/arm",async(req,res)=>{
 const sock=requireWA(req,res);if(!sock)return;
 await armSelfChatPhotoImport(req.controlUserId);
 res.json({ok:true,message:"Self Chat photo import is armed. Send photos to your own WhatsApp chat, then send DONE."});
});
const galleryImportQueues=new Map();
async function withGalleryImportLock(uid,task){
 const previous=galleryImportQueues.get(uid)||Promise.resolve();
 let release;
 const current=new Promise(resolve=>{release=resolve;});
 galleryImportQueues.set(uid,current);
 await previous;
 try{return await task();}
 finally{release();if(galleryImportQueues.get(uid)===current)galleryImportQueues.delete(uid);}
}
app.post("/api/gallery/batch",express.json({limit:"80mb"}),async(req,res)=>{
 const items=req.body?.photos;
 if(!Array.isArray(items)||!items.length||items.length>32)
  return res.status(400).json({ok:false,error:"Send between 1 and 32 photos per batch."});
 const allowed={"image/jpeg":"jpg","image/png":"png","image/webp":"webp"};
 const uid=req.controlUserId;
 return withGalleryImportLock(uid,async()=>{
  const dir=galleryDir(uid),knownHashes=new Set();
  for(const name of fs.readdirSync(dir)){
   if(!/\.(png|jpe?g|webp)$/i.test(name))continue;
   try{knownHashes.add(crypto.createHash("sha256").update(fs.readFileSync(path.join(dir,name))).digest("hex"));}catch{}
  }
  const data=readData(uid);
  data.settings=data.settings||{};
  data.settings.photoCategories=data.settings.photoCategories||{};
  const results=[];
  let added=0,duplicates=0,changed=false;
  for(const item of items){
   try{
    const mime=String(item?.mime||""),prefix="data:"+mime+";base64,";
    if(!allowed[mime]||typeof item?.data!=="string"||!item.data.startsWith(prefix)){
     results.push({ok:false,error:"Unsupported image format."});continue;
    }
    const raw=Buffer.from(item.data.slice(prefix.length),"base64");
    if(!raw.length||raw.length>8*1024*1024){
     results.push({ok:false,error:"Photo must be under 8 MB."});continue;
    }
    const digest=crypto.createHash("sha256").update(raw).digest("hex");
    if(knownHashes.has(digest)){duplicates++;results.push({ok:true,duplicate:true});continue;}
    const name=crypto.randomUUID()+"."+allowed[mime];
    fs.writeFileSync(path.join(dir,name),raw,{flag:"wx"});
    knownHashes.add(digest);
    data.settings.photoCategories[name]="other";
    results.push({ok:true,name,category:"other"});
    added++;changed=true;
   }catch(e){
    termLog("ERROR","Gallery save failed · "+uid+" · "+(e?.stack||e?.message||String(e)));
    results.push({ok:false,error:String(e?.message||"Could not save photo.").slice(0,160)});
   }
  }
  if(changed)writeData(uid,data);
  res.status(200).json({ok:true,results,added,duplicates});
 });
});
app.post("/api/gallery",async(req,res)=>{
 const mime=String(req.body?.mime||""),dataUrl=String(req.body?.data||""),allowed={"image/jpeg":"jpg","image/png":"png","image/webp":"webp"};
 if(!allowed[mime]||!dataUrl.startsWith("data:"+mime+";base64,"))return res.status(400).json({ok:false,error:"Only JPG, PNG and WEBP are supported."});
 let buf=Buffer.from(dataUrl.split(",")[1]||"","base64");if(!buf.length||buf.length>8*1024*1024)return res.status(413).json({ok:false,error:"Each photo must be under 8 MB."});try{buf=await normalizeWhatsAppImage(buf);}catch(e){return res.status(400).json({ok:false,error:"This photo format could not be prepared for WhatsApp. Please choose another photo."});}
 const digest=crypto.createHash("sha256").update(buf).digest("hex"),dir=galleryDir(req.controlUserId);
 for(const name of fs.readdirSync(dir)){try{if(crypto.createHash("sha256").update(fs.readFileSync(path.join(dir,name))).digest("hex")===digest)return res.json({ok:true,duplicate:true,name});}catch{}}
 const name=crypto.randomUUID()+".jpg";fs.writeFileSync(path.join(dir,name),buf,{flag:"wx"});const data=readData(req.controlUserId);data.settings=data.settings||{};data.settings.photoCategories=data.settings.photoCategories||{};data.settings.photoCategories[name]="other";writeData(req.controlUserId,data);res.status(201).json({ok:true,name,category:"other"});
});
app.delete("/api/gallery",(req,res)=>{try{const uid=req.controlUserId,dir=galleryDir(uid);const files=fs.readdirSync(dir).filter(n=>/\.(png|jpe?g|webp)$/i.test(n));for(const name of files)fs.unlinkSync(path.join(dir,name));const d=readData(uid);if(d.settings){d.settings.freePhotoCredits={};d.settings.photoCategories={};if(d.settings.autoPosting)d.settings.autoPosting.autoQueueProcessedPhotos=[];writeData(uid,d);}res.json({ok:true,deleted:files.length});}catch(e){res.status(500).json({ok:false,error:"Could not clear all photos: "+e.message});}});
app.post("/api/post/send",async(req,res)=>{
 const sock=requireWA(req,res);if(!sock)return;const groupId=String(req.body?.groupId||""),text=String(req.body?.text||""),imageName=req.body?.image?path.basename(String(req.body.image)):"";
 if(!groupId.endsWith("@g.us"))return res.status(400).json({ok:false,error:"Select a valid group."});
 if(!text.trim()&&!imageName)return res.status(400).json({ok:false,error:"Add text or choose a photo."});
 try{const groups=await getParticipatingGroups(req.controlUserId,sock);if(!groups[groupId])return res.status(403).json({ok:false,error:"Not a member of this group."});
 const d=readData(req.controlUserId),postFormat=getSharedPostFormat(),formattedText=postFormat?applySelfChatFormat(text,postFormat):text,wm=d.settings?.watermarkEnabled===false?"":String(d.settings?.watermark||"");const caption=[formattedText,wm].filter(Boolean).join("\n\n");
 let deleted=false,deletedContent=false;
 const matched=[...(d.shayari||[]),...(d.jokes||[])].find(x=>(typeof x==="string"?x:x?.text)===text);
 if(imageName){const file=path.join(galleryDir(req.controlUserId),imageName);if(!fs.existsSync(file))return res.status(404).json({ok:false,error:"Photo not found."});await sock.sendMessage(groupId,{image:await normalizeWhatsAppImage(fs.readFileSync(file)),caption});deleted=removePostedPhoto(req.controlUserId,imageName);}
 else await sock.sendMessage(groupId,{text:caption});
 if(matched){if(typeof matched==="object"&&matched.id)deletedContent=removePostedLibraryItem(req.controlUserId,matched.id);else{const latest=readData(req.controlUserId);for(const type of ["shayari","jokes"]){const list=latest[type]||[];const idx=list.findIndex(x=>(typeof x==="string"?x:x?.text)===text);if(idx>=0){list.splice(idx,1);deletedContent=true;break;}}if(deletedContent)writeData(req.controlUserId,latest);}}
 res.json({ok:true,message:"Message sent.",deleted,deletedContent});}catch(e){res.status(502).json({ok:false,error:e.message});}
});
app.get("/api/settings",(req,res)=>res.json(readData(req.controlUserId).settings||{}));
function migrateLegacyCommentLists(cfg){
 cfg.commentLists=Array.isArray(cfg.commentLists)?cfg.commentLists:[];
 const legacy=Array.isArray(cfg.comments)?cfg.comments.map(x=>String(x).trim()).filter(x=>x&&x.length<=4000):[];
 // A previous empty migration marker must not block legacy comments added later.
 if(cfg.commentListsMigratedLegacy&&(cfg.commentLists.length||!legacy.length))return cfg.commentLists;
 const seen=new Set(cfg.commentLists.flatMap(list=>Array.isArray(list.comments)?list.comments:[]).map(x=>String(x).normalize("NFKC").toLocaleLowerCase("hi-IN")));
 const missing=legacy.filter(x=>{const k=x.normalize("NFKC").toLocaleLowerCase("hi-IN");if(seen.has(k))return false;seen.add(k);return true;});
 for(let i=0;i<missing.length;i+=20)cfg.commentLists.push({id:crypto.randomUUID(),name:"Comment List "+String(cfg.commentLists.length+1).padStart(2,"0"),active:true,comments:missing.slice(i,i+20),createdAt:Date.now()});
 cfg.commentListsMigratedLegacy=true;
 return cfg.commentLists;
}
function appendCommentLibraryLists(cfg,entries,active=false){
 const lists=migrateLegacyCommentLists(cfg),seen=new Set(lists.flatMap(list=>Array.isArray(list.comments)?list.comments:[]).map(x=>String(x).normalize("NFKC").toLocaleLowerCase("hi-IN")));
 const fresh=[];
 for(const raw of entries||[]){const item=String(raw||"").trim();if(!item||item.length>4000)continue;const key=item.normalize("NFKC").toLocaleLowerCase("hi-IN");if(seen.has(key))continue;seen.add(key);fresh.push(item);}
 for(let i=0;i<fresh.length&&lists.length<500;i+=20)lists.push({id:crypto.randomUUID(),name:"Comment List "+String(lists.length+1).padStart(2,"0"),active:!!active,comments:fresh.slice(i,i+20),createdAt:Date.now()});
 cfg.commentLists=lists;return fresh.length;
}
app.get("/api/auto-reply/comment-lists",(req,res)=>{
 const d=readData(req.controlUserId);d.settings=d.settings||{};d.settings.autoReply=d.settings.autoReply||{};
 const lists=migrateLegacyCommentLists(d.settings.autoReply);writeData(req.controlUserId,d);res.json({ok:true,lists});
});
app.post("/api/auto-reply/comment-lists",(req,res)=>{
 const d=readData(req.controlUserId);d.settings=d.settings||{};d.settings.autoReply=d.settings.autoReply||{};
 const cfg=d.settings.autoReply,lists=migrateLegacyCommentLists(cfg),action=String(req.body?.action||"");
 if(action==="add"){
  const incoming=Array.isArray(req.body?.comments)?req.body.comments:[];
  const seen=new Set(lists.flatMap(x=>Array.isArray(x.comments)?x.comments:[]).map(x=>String(x).normalize("NFKC").toLocaleLowerCase("hi-IN")));
  const fresh=incoming.map(x=>String(x).trim()).filter(x=>x&&x.length<=4000).filter(x=>{const k=x.normalize("NFKC").toLocaleLowerCase("hi-IN");if(seen.has(k))return false;seen.add(k);return true;});
  if(!fresh.length)return res.status(400).json({ok:false,error:"Add at least one new valid comment."});
  for(let i=0;i<fresh.length&&lists.length<500;i+=20)lists.push({id:crypto.randomUUID(),name:"Comment List "+String(lists.length+1).padStart(2,"0"),active:false,comments:fresh.slice(i,i+20),createdAt:Date.now()});
  cfg.commentLists=lists;writeData(req.controlUserId,d);return res.json({ok:true,lists,added:fresh.length,duplicates:incoming.length-fresh.length});
 }
 const index=lists.findIndex(x=>x.id===String(req.body?.id||""));
 if(index<0)return res.status(404).json({ok:false,error:"Comment list not found."});
 if(action==="toggle")lists[index].active=!!req.body?.active;
 else if(action==="remove"){lists.splice(index,1);if(!lists.length){cfg.comments=[];cfg.commentListsMigratedLegacy=true;}}
 else return res.status(400).json({ok:false,error:"Unsupported comment-list action."});
 cfg.commentLists=lists;writeData(req.controlUserId,d);res.json({ok:true,lists});
});
app.put("/api/settings",(req,res)=>{
 const d=readData(req.controlUserId),incoming=req.body||{};
 const previousPosting=d.settings?.autoPosting||{};
 const previousManual=!!previousPosting.manualEnabled,previousAI=!!previousPosting.aiEnabled;
 if(incoming.autoPosting&&typeof incoming.autoPosting==="object")termLog("INFO","Posting settings request · user "+req.controlUserId+" · manual="+!!incoming.autoPosting.manualEnabled+" · ai="+!!incoming.autoPosting.aiEnabled+" · groups="+(Array.isArray(incoming.autoPosting.groupIds)?incoming.autoPosting.groupIds.length:0));
 if(incoming.watermark!==undefined)d.settings.watermark=String(incoming.watermark).slice(0,500);
 if(typeof incoming.watermarkEnabled==="boolean")d.settings.watermarkEnabled=incoming.watermarkEnabled;
 if(incoming.vcWatermark!==undefined)d.settings.vcWatermark=String(incoming.vcWatermark).slice(0,500);
 if(typeof incoming.vcWatermarkEnabled==="boolean")d.settings.vcWatermarkEnabled=incoming.vcWatermarkEnabled;
 if(incoming.autoPosting&&typeof incoming.autoPosting==="object"){
  const a=incoming.autoPosting;const rawSeconds=Number(a.intervalSeconds);const manualEnabled=typeof a.manualEnabled==="boolean"?a.manualEnabled:!!d.settings.autoPosting?.manualEnabled;const aiEnabled=typeof a.aiEnabled==="boolean"?a.aiEnabled:!!d.settings.autoPosting?.aiEnabled;d.settings.autoPosting={...d.settings.autoPosting,enabled:manualEnabled||aiEnabled,manualEnabled,aiEnabled,intervalSeconds:Number.isFinite(rawSeconds)?Math.max(0,Math.min(20,rawSeconds)):0,groupIds:Array.isArray(a.groupIds)?a.groupIds.filter(x=>typeof x==="string"&&x.endsWith("@g.us")):(Array.isArray(d.settings.autoPosting?.groupIds)?d.settings.autoPosting.groupIds:[])};if(a.manualEnabled===true){delete d.settings.autoPosting.manualStopReason;delete d.settings.autoPosting.manualStoppedAt;}if(a.aiEnabled===true){delete d.settings.autoPosting.aiStopReason;delete d.settings.autoPosting.aiStoppedAt;}delete d.settings.autoPosting.intervalMinutes;
 }
 if(incoming.autoReply&&typeof incoming.autoReply==="object"){
  const a=incoming.autoReply;d.settings.autoReply={...d.settings.autoReply,enabled:!!a.enabled,commentMode:a.commentMode==="ai"?"ai":"normal",replyRatioTotal:Number.isFinite(Number(a.replyRatioTotal))?Math.max(1,Math.min(1000,Math.floor(Number(a.replyRatioTotal)))):(Number(d.settings.autoReply?.replyRatioTotal)||15),replyRatioReplies:Number.isFinite(Number(a.replyRatioReplies))?Math.max(0,Math.min(Math.max(1,Math.min(1000,Math.floor(Number(a.replyRatioTotal)||15))),Math.floor(Number(a.replyRatioReplies)))):(d.settings.autoReply?.replyRatioReplies!==undefined?Number(d.settings.autoReply.replyRatioReplies):3),groupIds:Array.isArray(a.groupIds)?a.groupIds.filter(x=>typeof x==="string"&&x.endsWith("@g.us")):[],comments:Array.isArray(a.comments)?(()=>{const seen=new Set();return a.comments.map(x=>String(x).trim()).filter(x=>{if(!x||x.length>4000)return false;const k=x.normalize("NFKC").toLocaleLowerCase("hi-IN");if(seen.has(k))return false;seen.add(k);return true;}).slice(0,500);})():(d.settings.autoReply?.comments||[])};
 }

 writeData(req.controlUserId,d);
 const currentPosting=d.settings.autoPosting||{};
 const newlyEnabled=(!previousManual&&!!currentPosting.manualEnabled)||(!previousAI&&!!currentPosting.aiEnabled);
 resetScheduler(req.controlUserId,newlyEnabled);
 if(previousManual!==!!currentPosting.manualEnabled)sendSelfChatNotice(req.controlUserId,!!currentPosting.manualEnabled?"▶️ *MANUAL PHOTO POSTING STARTED*\nManual mode चालू हो गया है।":"⏹️ *MANUAL PHOTO POSTING STOPPED*\nManual mode बंद हो गया है।").catch(e=>termLog("WARN","Manual status notice failed · "+e.message));
 if(previousAI!==!!currentPosting.aiEnabled)sendSelfChatNotice(req.controlUserId,!!currentPosting.aiEnabled?"🤖 *AI PHOTO POSTING STARTED*\nAI mode चालू हो गया है।":"⏹️ *AI PHOTO POSTING STOPPED*\nAI mode बंद हो गया है।").catch(e=>termLog("WARN","AI status notice failed · "+e.message));
 res.json({ok:true,settings:d.settings,geminiConfigured:!!getGeminiKey(req.controlUserId)});
});

app.post("/api/ai/photo-content",(req,res)=>{
 const d=readData(req.controlUserId);d.settings=d.settings||{};d.settings.autoPosting=d.settings.autoPosting||{};
 const cfg=d.settings.autoPosting,action=String(req.body?.action||"");
 if(action!=="mode")return res.status(400).json({ok:false,error:"Only content mode selection is supported."});
 const mode=String(req.body?.mode||"");
 if(!["shayari","jokes","mix"].includes(mode))return res.status(400).json({ok:false,error:"Invalid content mode."});
 cfg.aiContentMode=mode;
 if(mode==="mix")cfg.aiCaptionTurn="shayari";
 // Remove all legacy reference data permanently when saving the simplified mode.
 for(const key of ["aiReferenceFormat","aiReferenceTextFormat","aiReferenceImageFormat","aiReferenceTextTemplate","aiReferenceImageTemplate","aiReferenceTextSample"])delete cfg[key];
 writeData(req.controlUserId,d);
 return res.json({ok:true,mode,message:"Content mode saved; old reference settings removed."});
});
app.post("/api/ai/mood",(req,res)=>{
 const d=readData(req.controlUserId);d.settings=d.settings||{};d.settings.autoPosting=d.settings.autoPosting||{};
 const action=String(req.body?.action||"set");
 if(action==="clear"){delete d.settings.autoPosting.aiMoodTag;writeData(req.controlUserId,d);return res.json({ok:true,mood:"",message:"AI post mood cleared. Normal AI posting will continue."});}
 const mood=String(req.body?.mood||"").replace(/[<>\u0000-\u001f]/g," ").replace(/\s+/g," ").trim().slice(0,180);
 if(!mood)return res.status(400).json({ok:false,error:"Enter a mood or theme first."});
 d.settings.autoPosting.aiMoodTag=mood;writeData(req.controlUserId,d);
 return res.json({ok:true,mood,message:"AI post mood saved. Future AI posts will follow this mood until cleared."});
});
app.post("/api/ai/analyze",(req,res)=>{res.status(400).json({ok:false,error:"Use /api/ai/shayari with a selected gallery photo."});});
app.post("/api/ai/shayari",async(req,res)=>{
 const name=path.basename(String(req.body?.image||"")),file=path.join(galleryDir(req.controlUserId),name);if(!name||!fs.existsSync(file))return res.status(404).json({ok:false,error:"Select a photo from your gallery."});
 try{const text=await geminiText(req.controlUserId,"You are a distinctive Hindi poet, not a quote generator. Study the photo closely and write ONE original, memorable Hindi shayari in Devanagari, usually 2–4 lines. Find a fresh emotional angle specific to this image. Build a coherent thought with natural spoken Hindi, precise words, varied cadence, and a strong final line that lingers. Do not force rhyme or use decorative filler. Avoid recycled AI clichés and default words such as दिल, चाँद, मोहब्बत, तन्हाई unless genuinely earned by the image. Do not merely describe the picture. Silently discard the first predictable draft and write a more surprising, emotionally truthful version. Return only the shayari.",fs.readFileSync(file),mimeFrom(name));if(!text)throw new Error("Gemini returned an empty response.");res.json({ok:true,text});}
 catch(e){res.status(503).json({ok:false,error:e.message});}
});
app.post("/api/post/preview",(req,res)=>{
 const d=readData(req.controlUserId),cfg=d.settings?.autoPosting||{};
 const photos=fs.readdirSync(galleryDir(req.controlUserId)).filter(n=>/\.(png|jpe?g|webp)$/i.test(n));
 const items=[...(d.shayari||[])];
 if(!photos.length)return res.status(400).json({ok:false,error:"Photo Studio में कोई फोटो नहीं है।"});
 if(!items.length)return res.status(400).json({ok:false,error:"Manual Posting के लिए कोई Shayari/Joke सेव नहीं है।"});
 const photo=choose(photos),item=choose(items),postFormat=getSharedPostFormat(),formattedText=postFormat?applySelfChatFormat(String(item.text||""),postFormat):String(item.text||""),wm=d.settings?.watermarkEnabled===false?"":String(d.settings?.watermark||"");
 res.json({ok:true,photo,caption:[formattedText,wm].filter(Boolean).join("\n\n"),postFormat:postFormat||"PLAIN"});
});
app.post("/api/watermark/selfchat",(req,res)=>res.status(410).json({ok:false,error:"Use WhatsApp self-chat commands: wm: Your Text, wm on, wm off, comment add: text."}));

app.get("*",(_req,res)=>res.sendFile(path.join(ROOT,"public","index.html")));
async function restoreSavedSessions(skipUid=""){
 const store=readStore();
 for(const u of store.users){
  ensureUserFiles(u.id);
  if(u.enabled&&u.id!==skipUid&&fs.existsSync(path.join(userDir(u.id),"session","creds.json"))){
   waReconnectSuppressed.delete(u.id);
   startWhatsApp(u.id).then(()=>{termLog("OK","Saved session resumed · "+u.displayName);resetScheduler(u.id);})
    .catch(e=>{termLog("WARN","Session resume failed · "+u.login+" · "+e.message);scheduleWhatsAppReconnect(u.id,7000);});
  }
 }
}


// TELEGRAM INLINE DASHBOARD · Admin-only control
const telegramOffset = { value: 0 };
const telegramImportModes = new Map();
const telegramPendingGeminiKeys = new Map();
const telegramPhotoAlbums = new Map();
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


async function telegramVerifyGeminiKeys(uid) {
 const initial=readData(uid);
 const snapshot=Array.isArray(initial.settings?.geminiApiKeys)
  ?initial.settings.geminiApiKeys.map(x=>({...x})):[];

 if(!snapshot.length && initial.settings?.geminiApiKey) {
  snapshot.push({id:"legacy",label:"Existing saved key",key:initial.settings.geminiApiKey,status:"unknown"});
 }
 if(!snapshot.length) return {verified:0,total:0,results:[],message:"पहले Gemini API Key जोड़ें।"};

 const model=process.env.GEMINI_MODEL||"gemini-3.5-flash-lite";
 const results=[];

 for(const candidate of snapshot) {
  try {
   await waitForGeminiSlot(uid);
   const response=await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/"+encodeURIComponent(model)+":generateContent",
    {
     method:"POST",
     headers:{"Content-Type":"application/json","x-goog-api-key":candidate.key},
     body:JSON.stringify({
      contents:[{parts:[{text:"Reply with exactly: GEMINI_OK"}]}],
      generationConfig:{maxOutputTokens:8}
     }),
     signal:AbortSignal.timeout(45000)
    }
   );

   let body={};
   try { body=await response.json(); } catch {}

   let status="active",error="";
   if(!response.ok) {
    const message=body.error?.message||"HTTP "+response.status;
    const apiStatus=String(body.error?.status||"");
    const quota=response.status===429||apiStatus==="RESOURCE_EXHAUSTED"||
     /quota|rate.?limit|resource exhausted/i.test(message);
    const invalid=response.status===401||response.status===403||
     /api key not valid|invalid api key|permission denied/i.test(message);
    status=quota?"quota":"error";
    error=(quota?"QUOTA / LIMIT · ":invalid?"INVALID KEY / PERMISSION · ":"API / MODEL ERROR · ")+
     "HTTP "+response.status+" · "+message;
   }

   const fresh=readData(uid);
   fresh.settings=fresh.settings||{};
   const current=Array.isArray(fresh.settings.geminiApiKeys)?fresh.settings.geminiApiKeys:[];
   const ix=current.findIndex(x=>x.id===candidate.id);

   if(ix>=0) {
    current[ix].status=status;
    current[ix].lastError=error;
    current[ix].quotaUntil=status==="quota"
     ?new Date(Date.now()+geminiRetryDelay(error,429)).toISOString():null;
    fresh.settings.geminiApiKeys=current;
    writeData(uid,fresh);
   }
   results.push({status,error});
  } catch(e) {
   const fresh=readData(uid);
   fresh.settings=fresh.settings||{};
   const current=Array.isArray(fresh.settings.geminiApiKeys)?fresh.settings.geminiApiKeys:[];
   const ix=current.findIndex(x=>x.id===candidate.id);
   const error="NETWORK / SERVER ERROR · "+String(e.message||"Verification failed");
   if(ix>=0) {
    current[ix].status="error";
    current[ix].lastError=error;
    current[ix].quotaUntil=null;
    fresh.settings.geminiApiKeys=current;
    writeData(uid,fresh);
   }
   results.push({status:"error",error});
  }
 }

 const latest=readData(uid);
 const keys=publicGeminiKeys(uid);
 const verified=keys.filter(x=>x.status==="active").length;
 return {verified,total:keys.length,results,message:verified+" / "+keys.length+" keys verified."};
}

async function telegramBuildView(uid,page="main",pageNo=0) {
 const d=readData(uid),settings=d.settings||{};
 const post=settings.autoPosting||{},reply=settings.autoReply||{};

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
   "Manual Posting: "+telegramYes(!!post.manualEnabled),
   "AI Posting: "+telegramYes(!!post.aiEnabled),
   "Auto Reply: "+telegramYes(!!reply.enabled),
   "",
   "Posting Groups: "+(post.groupIds||[]).length,
   "Reply Groups: "+(reply.groupIds||[]).length
  ].join("\n"),
  keyboard:[
   [
    {text:post.manualEnabled?"⏹ Manual OFF":"▶ Manual ON",callback_data:"toggle:manual"},
    {text:post.aiEnabled?"⏹ AI OFF":"🤖 AI ON",callback_data:"toggle:ai"}
   ],
   [{text:reply.enabled?"⏹ Auto Reply OFF":"💬 Auto Reply ON",callback_data:"toggle:reply"}],
   [
    {text:"📤 Posting Groups",callback_data:"nav:groups:auto:0"},
    {text:"💬 Reply Groups",callback_data:"nav:groups:reply:0"}
   ],
   [{text:"🎨 AI Photo Content",callback_data:"nav:ai-content"}],
   [{text:"🔑 Gemini API Keys",callback_data:"nav:gemini"}],
   [{text:"🔄 Refresh",callback_data:"nav:main"}]
  ]
 };

 
if(page==="ai-content") {
  const cfg=settings.autoPosting||{};
  const mode=["shayari","jokes","mix"].includes(cfg.aiContentMode)?cfg.aiContentMode:"mix";
  const modeName={shayari:"🌹 Only Shayari",jokes:"😂 Only Jokes",mix:"🌹😂 Mix Mode"}[mode];
  return {
   text:["🎨 AI PHOTO CONTENT SETTINGS","","Current Mode: "+modeName,"Gallery की फोटो के आधार पर नया content बनेगा।"].join("\n"),
   keyboard:[
    [{text:mode==="shayari"?"✅ Only Shayari":"🌹 Only Shayari",callback_data:"ai:mode:shayari"}],
    [{text:mode==="jokes"?"✅ Only Jokes":"😂 Only Jokes",callback_data:"ai:mode:jokes"}],
    [{text:mode==="mix"?"✅ Mix Mode":"🌹😂 Mix Mode",callback_data:"ai:mode:mix"}],
    [{text:"🔄 Refresh",callback_data:"nav:ai-content"}],
    [{text:"⬅️ Main Menu",callback_data:"nav:main"}]
   ]
  };
}
if(page==="gemini") {
  const keys=publicGeminiKeys(uid);
  const runtime=geminiStatus(uid);
  const lines=["🔑 GEMINI API KEYS","",
   "Total Keys: "+keys.length,
   "Active: "+keys.filter(x=>x.status==="active").length,
   "Pending: "+keys.filter(x=>x.status==="pending"||x.status==="unknown").length,
   "Quota: "+keys.filter(x=>x.status==="quota").length,
   "Errors: "+keys.filter(x=>x.status==="error").length
  ];
  for(let i=0;i<keys.length;i++) {
   const k=keys[i];
   lines.push("",(i+1)+". "+(k.label||"Gemini Key "+(i+1)));
   lines.push("Key: "+k.masked);
   lines.push("Status: "+String(k.status||"unknown").toUpperCase());
   if(k.quotaUntil)lines.push("Quota Until: "+k.quotaUntil);
   if(k.lastError)lines.push("Error: "+String(k.lastError).slice(0,350));
  }
  if(runtime.lastError) {
   lines.push("","Latest Runtime Error: "+String(runtime.lastError).slice(0,350));
   if(runtime.lastHttpStatus)lines.push("HTTP Status: "+runtime.lastHttpStatus);
  }
  if(!keys.length)lines.push("","अभी कोई API Key सेव नहीं है।");
  return {
   text:lines.join("\n"),
   keyboard:[
    [{text:"➕ Add API Key",callback_data:"gemini:add"}],
    [{text:"🔍 Verify All",callback_data:"gemini:verify"}],
    [{text:"🔄 Refresh",callback_data:"nav:gemini"}],
    [{text:"⬅️ Main Menu",callback_data:"nav:main"}]
   ]
  };
 }

 if(page.startsWith("groups:"))return groupsPage(page.split(":")[1]||"auto");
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


async function telegramImportPhotoBatch(uid,fileIds,chatId) {
 const dir=galleryDir(uid);
 const knownHashes=new Set();

 // Existing Gallery photos: compare both original and normalized image data.
 for(const name of fs.readdirSync(dir)) {
  if(!/\.(png|jpe?g|webp)$/i.test(name))continue;
  try {
   const raw=fs.readFileSync(path.join(dir,name));
   knownHashes.add(crypto.createHash("sha256").update(raw).digest("hex"));
   const normalized=await normalizeWhatsAppImage(raw);
   knownHashes.add(crypto.createHash("sha256").update(normalized).digest("hex"));
  } catch(e) {
   termLog("WARN","Gallery duplicate scan skipped · "+name+" · "+e.message);
  }
 }

 const d=readData(uid);
 d.settings=d.settings||{};
 d.settings.photoCategories=d.settings.photoCategories||{};

 let added=0,duplicates=0,failed=0;

 for(const fileId of fileIds) {
  try {
   const raw=await telegramDownloadFile(fileId);
   const normalized=await normalizeWhatsAppImage(raw);
   const digest=crypto.createHash("sha256").update(normalized).digest("hex");

   if(knownHashes.has(digest)) {
    duplicates++;
    continue;
   }

   const name=crypto.randomUUID()+".jpg";
   fs.writeFileSync(path.join(dir,name),normalized,{flag:"wx"});
   knownHashes.add(digest);
   d.settings.photoCategories[name]="other";
   added++;
  } catch(e) {
   failed++;
   termLog("WARN","Telegram photo import failed · "+e.message);
  }
 }

 if(added)writeData(uid,d);

 const total=fs.readdirSync(dir).filter(n=>/\.(png|jpe?g|webp)$/i.test(n)).length;

 await telegramApi("sendMessage",{
  chat_id:chatId,
  text:[
   "📸 PHOTO IMPORT REPORT",
   "",
   "📥 Received: "+fileIds.length,
   "✅ Newly Added: "+added,
   "♻️ Duplicate Skipped: "+duplicates,
   "❌ Failed: "+failed,
   "",
   "🖼️ Total Gallery Photos: "+total,
   "",
   "✅ Import complete."
  ].join("\n")
 });
}

async function telegramQueuePhotoImport(msg,uid) {
 const chatId=String(msg.chat.id);
 const photo=msg.photo[msg.photo.length-1];
 const albumId=msg.media_group_id
  ? String(msg.media_group_id)
  : "single:"+String(msg.message_id);
 const key=chatId+":"+albumId;

 let batch=telegramPhotoAlbums.get(key);
 if(!batch) {
  batch={uid,chatId,fileIds:[],timer:null};
  telegramPhotoAlbums.set(key,batch);
 }

 batch.fileIds.push(photo.file_id);
 if(batch.timer)clearTimeout(batch.timer);

 // Telegram sends album items as separate updates; wait for the batch to finish.
 batch.timer=setTimeout(async()=>{
  telegramPhotoAlbums.delete(key);
  try {
   await telegramImportPhotoBatch(batch.uid,batch.fileIds,batch.chatId);
  } catch(e) {
   termLog("ERROR","Telegram photo album report failed · "+e.message);
   try {
    await telegramApi("sendMessage",{
     chat_id:batch.chatId,
     text:"❌ Photo import failed. कृपया दोबारा कोशिश करें।"
    });
   } catch {}
  }
 },1800);

 return true;
}

async function telegramProcessImportMessage(msg,uid) {
 const chatId=msg.chat.id;
 const mode=telegramImportModes.get(String(chatId));
 if(!mode)return false;

 try {
  if(mode==="photo") {
   if(!Array.isArray(msg.photo)||!msg.photo.length) {
    await telegramApi("sendMessage",{chat_id:chatId,text:"🖼️ Gallery से फोटो या कई फोटो का Album भेजें।"});
    return true;
   }
   await telegramQueuePhotoImport(msg,uid);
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
  
if(action.startsWith("ai:mode:")) {
  const selected=action.slice("ai:mode:".length);
  if(!["shayari","jokes","mix"].includes(selected))throw new Error("Invalid AI content mode.");
  const d=readData(uid);d.settings=d.settings||{};
  const cfg=d.settings.autoPosting=d.settings.autoPosting||{};
  cfg.aiContentMode=selected;
  if(selected==="mix")cfg.aiCaptionTurn="shayari";
  for(const key of ["aiReferenceFormat","aiReferenceTextFormat","aiReferenceImageFormat","aiReferenceTextTemplate","aiReferenceImageTemplate","aiReferenceTextSample"])delete cfg[key];
  writeData(uid,d);
  page="ai-content";
 }
if(action==="gemini:add") {
   if(chat.type!=="private")throw new Error("Private admin chat only.");
   telegramPendingGeminiKeys.set(String(chat.id),Date.now());
   await telegramApi("sendMessage",{
    chat_id:chat.id,
    text:"🔐 अपनी Gemini API Key इस निजी चैट में भेजें। Key सेव करने के बाद संदेश हटाने की कोशिश की जाएगी। इसे किसी समूह में न भेजें।",
    reply_markup:{force_reply:true,selective:true}
   });
   page="gemini";
  } else if(action==="gemini:verify") {
   const result=await telegramVerifyGeminiKeys(uid);
   page="gemini";
   await telegramApi("sendMessage",{
    chat_id:chat.id,
    text:"🔍 Gemini verification complete\n"+result.message
   });
  } else if(action.startsWith("import:")) {
   const mode=action.slice(7);
   if(!["shayari","jokes","photo","file"].includes(mode))throw new Error("Invalid import mode.");
   telegramImportModes.set(String(chat.id),mode);
   const prompts={
    shayari:"🌹 Shayari Import Mode चालू है। अब अपनी Shayari भेजें। कई Shayari भी भेज सकते हैं।",
    jokes:"😂 Jokes Import Mode चालू है। अब अपने Jokes भेजें।",
    photo:"🖼️ Photo Import Mode चालू है। अब Gallery से एक साथ कई फोटो चुनकर Album में भेजें। सभी फोटो Gallery में सेव होंगी।",
    file:"📄 File Import Mode चालू है। अब TXT या CSV फाइल भेजें।"
   };
   await telegramApi("sendMessage",{chat_id:chat.id,text:prompts[mode]});
   await telegramShowDashboard(chat.id,uid,q.message?.message_id||null,"main");
   return;
  }

  if(action==="toggle:manual"||action==="toggle:ai") {
   const d=readData(uid);d.settings=d.settings||{};
   const cfg=d.settings.autoPosting=d.settings.autoPosting||{};
   const field=action==="toggle:manual"?"manualEnabled":"aiEnabled";
   cfg[field]=!cfg[field];cfg.enabled=!!cfg.manualEnabled||!!cfg.aiEnabled;
   if(cfg[field]) {
    delete cfg[field==="manualEnabled"?"manualStopReason":"aiStopReason"];
    delete cfg[field==="manualEnabled"?"manualStoppedAt":"aiStoppedAt"];
   }
   writeData(uid,d);resetScheduler(uid,!!cfg[field]);page="main";
  } else if(action==="toggle:reply") {
   const d=readData(uid);d.settings=d.settings||{};
   d.settings.autoReply=d.settings.autoReply||{};
   d.settings.autoReply.enabled=!d.settings.autoReply.enabled;
   writeData(uid,d);page="main";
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
 const owner=telegramOwner();
 const pendingAt=telegramPendingGeminiKeys.get(String(msg.chat.id));
 if(pendingAt) {
  telegramPendingGeminiKeys.delete(String(msg.chat.id));
  const raw=String(msg.text||"").trim();

  // Best-effort deletion; never echo or log the secret.
  try { await telegramApi("deleteMessage",{chat_id:msg.chat.id,message_id:msg.message_id}); } catch {}

  let resultText="";  try {
   if(Date.now()-pendingAt>10*60*1000)throw new Error("Key entry expired. Please tap Add API Key again.");
   if(!raw||/[\r\n,;]/.test(raw)||raw.length<20)throw new Error("API Key format सही नहीं लग रहा है।");
   const d=readData(owner.id);
   d.settings=d.settings||{};
   const list=Array.isArray(d.settings.geminiApiKeys)?d.settings.geminiApiKeys:[];
   if(d.settings.geminiApiKey&&!list.some(x=>x.id==="legacy")) {
    list.unshift({id:"legacy",label:"Existing saved key",key:d.settings.geminiApiKey,status:"unknown",quotaUntil:null,lastError:""});
   }
   if(list.some(x=>x.key===raw))throw new Error("यह API Key पहले से जोड़ी गई है।");
   if(list.length>=10)throw new Error("अधिकतम 10 API Keys जोड़ी जा सकती हैं।");
   list.push({id:crypto.randomUUID(),label:"",key:raw,status:"pending",quotaUntil:null,lastError:""});
   d.settings.geminiApiKeys=list;
   delete d.settings.geminiApiKey;
   writeData(owner.id,d);
   resultText="✅ API Key सेव हो गई। अब Verify All दबाएँ।";
  } catch(e) {
   resultText="⚠️ "+String(e.message||"Key save नहीं हो पाई।");
  }
  await telegramApi("sendMessage",{chat_id:msg.chat.id,text:resultText});
  await telegramShowDashboard(msg.chat.id,owner.id,null,"gemini");
  return;
 }
 
if(owner && await telegramProcessImportMessage(msg,owner.id))return;
 const command=String(msg.text||"").trim().split(/\\s+/)[0].toLowerCase();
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


app.listen(PORT,HOST,()=>{
 termBanner();termLog("OK","Dashboard running at http://"+HOST+":"+PORT);
 // Restore saved WhatsApp sessions in the background; dashboard and pairing UI remain available independently.
 restoreSavedSessions().catch(e=>termLog("ERROR","Saved session restore failed · "+e.message));
  startTelegramDashboard().catch(e=>termLog("ERROR","Telegram dashboard stopped · "+e.message));
});