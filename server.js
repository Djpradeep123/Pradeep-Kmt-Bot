require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const path = require("path");
const fs = require("fs");
// Baileys v7 is ESM; load it dynamically from this CommonJS server.

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const SESSION_DIR = path.join(__dirname, "sessions", "owner-v7-fresh");
fs.mkdirSync(SESSION_DIR, { recursive: true });

let socket = null;
let pairingInProgress = false;
let whatsappStatus = { connected: false, connecting: false, phone: null, name: null, lastError: null };

app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "2mb" }));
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
});
