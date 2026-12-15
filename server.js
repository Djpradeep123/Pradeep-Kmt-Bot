require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
// Baileys v7 is ESM; load it dynamically from this CommonJS server.

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const SESSION_DIR = path.join(__dirname, "sessions", "owner-v7-fresh");
const DATA_DIR = path.join(__dirname, "data");
const GALLERY_DIR = path.join(__dirname, "uploads");
const CONTENT_FILE = path.join(DATA_DIR, "content.json");
fs.mkdirSync(SESSION_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(GALLERY_DIR, { recursive: true });
if (!fs.existsSync(CONTENT_FILE)) fs.writeFileSync(CONTENT_FILE, JSON.stringify({ shayari: [], jokes: [] }, null, 2));

let socket = null;
let pairingInProgress = false;
let whatsappStatus = { connected: false, connecting: false, phone: null, name: null, lastError: null };

app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "12mb" }));
app.use("/uploads", express.static(GALLERY_DIR));
app.use(express.static(path.join(__dirname, "public")));

function publicStatus() {
  return { ...whatsappStatus, pairingInProgress };
}

async function startWhatsApp() {
  if (socket) return socket;
  const baileys = await import("@whiskeysockets/baileys");
  const makeWASocket = baileys.default;
  const { useMultiFileAuthState, Browsers, DisconnectReason } = baileys;
  const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR);
  const currentSocket = makeWASocket({
    auth: state,
    printQRInTerminal: false,
    browser: Browsers.macOS("Google Chrome"),
    markOnlineOnConnect: false,
    syncFullHistory: false
  });
  socket = currentSocket;
  let resolvePairingReady;
  let rejectPairingReady;
  let pairingReadySettled = false;
  currentSocket.pairingReady = new Promise((resolve, reject) => {
    resolvePairingReady = resolve;
    rejectPairingReady = reject;
    setTimeout(() => {
      if (!pairingReadySettled) {
        pairingReadySettled = true;
        reject(new Error("WhatsApp handshake timed out before pairing was ready. Please try again later."));
      }
    }, 25000);
  });
  currentSocket.ev.on("creds.update", saveCreds);
  currentSocket.ev.on("connection.update", (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr && !pairingReadySettled) {
      pairingReadySettled = true;
      resolvePairingReady();
    }
    if (connection === "open") {
      whatsappStatus = {
        connected: true,
        connecting: false,
        phone: currentSocket.user?.id?.split(":")[0] || null,
        name: currentSocket.user?.name || null,
        lastError: null
      };
      pairingInProgress = false;
      console.log("WhatsApp connected:", whatsappStatus.phone || "number unavailable");
    } else if (connection === "close") {
      whatsappStatus.connected = false;
      whatsappStatus.connecting = false;
      const disconnectError = lastDisconnect?.error;
      if (!pairingReadySettled) {
        pairingReadySettled = true;
        rejectPairingReady(new Error(disconnectError?.message || "WhatsApp closed before pairing became ready."));
      }
      const statusCode = disconnectError?.output?.statusCode || disconnectError?.statusCode || null;
      whatsappStatus.lastError = disconnectError?.message || "Connection closed";
      pairingInProgress = false;
      if (socket === currentSocket) socket = null;
      console.log("WhatsApp connection closed:", { statusCode, message: whatsappStatus.lastError });
      // WhatsApp deliberately asks the companion device to restart after a successful link (515).
      if (statusCode === DisconnectReason.restartRequired && currentSocket.authState.creds.registered) {
        whatsappStatus.connecting = true;
        console.log("WhatsApp pairing accepted; restarting socket to finish login...");
        setTimeout(() => {
          startWhatsApp().catch((error) => {
            whatsappStatus.connecting = false;
            whatsappStatus.lastError = error?.message || "Could not restart WhatsApp connection";
            console.error("WhatsApp restart failed:", whatsappStatus.lastError);
          });
        }, 500);
      }
    } else if (connection === "connecting") {
      whatsappStatus.connecting = true;
    }
  });
  return socket;
}


function readContent() {
  try { return JSON.parse(fs.readFileSync(CONTENT_FILE, "utf8")); }
  catch { return { shayari: [], jokes: [] }; }
}
function writeContent(data) {
  const temp = CONTENT_FILE + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(data, null, 2));
  fs.renameSync(temp, CONTENT_FILE);
}
function requireConnected(res) {
  if (!socket || !whatsappStatus.connected) {
    res.status(409).json({ ok: false, error: "WhatsApp is not connected. Connect the owner account first." });
    return false;
  }
  return true;
}
app.get("/api/content", (_req, res) => res.json(readContent()));
app.post("/api/content/:type", (req, res) => {
  const type=req.params.type;
  if (!["shayari","jokes"].includes(type)) return res.status(400).json({ok:false,error:"Unknown content type."});
  const text=String(req.body?.text||"").trim();
  if (!text) return res.status(400).json({ok:false,error:"Content cannot be empty."});
  const data=readContent(); const item={id:crypto.randomUUID(),text,createdAt:new Date().toISOString()};
  data[type].push(item); writeContent(data); res.status(201).json({ok:true,item});
});
app.delete("/api/content/:type/:id",(req,res)=>{
  const type=req.params.type;
  if (!["shayari","jokes"].includes(type)) return res.status(400).json({ok:false,error:"Unknown content type."});
  const data=readContent(), before=data[type].length;
  data[type]=data[type].filter(x=>x.id!==req.params.id);
  if(before===data[type].length) return res.status(404).json({ok:false,error:"Item not found."});
  writeContent(data); res.json({ok:true});
});
app.get("/api/groups",async(_req,res)=>{
  if(!requireConnected(res)) return;
  try { const groups=await socket.groupFetchAllParticipating();
    res.json({ok:true,groups:Object.entries(groups).map(([id,g])=>({id,name:g.subject||"WhatsApp group",participants:g.participants?.length||0})).sort((a,b)=>a.name.localeCompare(b.name))});
  } catch(error){res.status(502).json({ok:false,error:error?.message||"Could not load groups."});}
});
app.get("/api/gallery",(_req,res)=>{
  const files=fs.readdirSync(GALLERY_DIR).filter(n=>/\.(png|jpe?g|webp)$/i.test(n));
  res.json({ok:true,files:files.map(name=>({name,url:"/uploads/"+encodeURIComponent(name)}))});
});
app.post("/api/gallery",(req,res)=>{
  const mime=String(req.body?.mime||""), dataUrl=String(req.body?.data||"");
  const allowed={"image/jpeg":"jpg","image/png":"png","image/webp":"webp"};
  if(!allowed[mime]||!dataUrl.startsWith("data:"+mime+";base64,")) return res.status(400).json({ok:false,error:"Only JPG, PNG and WEBP images are supported."});
  const buffer=Buffer.from(dataUrl.split(",")[1]||"","base64");
  if(!buffer.length||buffer.length>8*1024*1024) return res.status(413).json({ok:false,error:"Each image must be under 8 MB."});
  const name=crypto.randomUUID()+"."+allowed[mime]; fs.writeFileSync(path.join(GALLERY_DIR,name),buffer,{flag:"wx"});
  res.status(201).json({ok:true,name,url:"/uploads/"+name});
});
app.delete("/api/gallery/:name",(req,res)=>{
  const name=path.basename(req.params.name), file=path.join(GALLERY_DIR,name);
  if(!fs.existsSync(file)) return res.status(404).json({ok:false,error:"Image not found."});
  fs.unlinkSync(file); res.json({ok:true});
});
app.post("/api/post/send",async(req,res)=>{
  if(!requireConnected(res)) return;
  const groupId=String(req.body?.groupId||""), text=String(req.body?.text||"");
  const imageName=req.body?.image?path.basename(String(req.body.image)):"";
  if(!groupId.endsWith("@g.us")) return res.status(400).json({ok:false,error:"Select a valid WhatsApp group."});
  if(!text.trim()&&!imageName) return res.status(400).json({ok:false,error:"Add text or choose a photo."});
  try {
    const groups=await socket.groupFetchAllParticipating();
    if(!groups[groupId]) return res.status(403).json({ok:false,error:"This bot account is not a member of the selected group."});
    let payload;
    if(imageName){const imagePath=path.join(GALLERY_DIR,imageName);if(!fs.existsSync(imagePath)) return res.status(404).json({ok:false,error:"Selected gallery photo was not found."});payload={image:fs.readFileSync(imagePath),caption:text};}
    else payload={text};
    await socket.sendMessage(groupId,payload); res.json({ok:true,message:"Message sent to the selected group."});
  } catch(error){res.status(502).json({ok:false,error:error?.message||"WhatsApp could not send the message."});}
});
app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    app: process.env.APP_NAME || "Pradeep Kmt",
    status: "dashboard-server-running",
    whatsapp: publicStatus(),
    pairingMethod: "phone-number-pairing-code",
    note: "Single-owner prototype. Keep this dashboard local; multi-user login is not implemented yet."
  });
});

app.get("/api/whatsapp/status", (_req, res) => res.json(publicStatus()));

app.post("/api/whatsapp/pair", async (req, res) => {
  const phone = String(req.body?.phone || "").replace(/\D/g, "");
  if (!/^\d{7,15}$/.test(phone)) {
    return res.status(400).json({ ok: false, error: "Enter an international WhatsApp number with country code, 7–15 digits total." });
  }
  if (whatsappStatus.connected) {
    return res.status(409).json({ ok: false, error: "A WhatsApp account is already connected. Disconnect it before pairing another number." });
  }
  if (pairingInProgress) {
    return res.status(409).json({ ok: false, error: "Pairing is already in progress. Please wait." });
  }
  pairingInProgress = true;
  whatsappStatus = { connected: false, connecting: true, phone, name: null, lastError: null };
  try {
    const sock = await startWhatsApp();
    // Wait for WhatsApp's initial QR/handshake event before requesting a phone pairing code.
    await sock.pairingReady;
    const code = await sock.requestPairingCode(phone);
    return res.json({ ok: true, code, phone, message: "On your phone open WhatsApp → Linked devices → Link a device → Link with phone number instead, then enter this code." });
  } catch (error) {
    pairingInProgress = false;
    whatsappStatus.connecting = false;
    whatsappStatus.lastError = error?.message || "Could not create pairing code";
    return res.status(500).json({ ok: false, error: whatsappStatus.lastError });
  }
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, HOST, () => {
  console.log(`Pradeep Kmt dashboard server listening on http://${HOST}:${PORT}`);
  startWhatsApp().catch(error => {
    whatsappStatus.lastError = error?.message || "Could not restore WhatsApp session";
    console.error("WhatsApp session restore failed:", whatsappStatus.lastError);
  });
});
