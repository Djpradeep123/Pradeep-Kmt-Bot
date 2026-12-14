require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const path = require("path");

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    app: process.env.APP_NAME || "Pradeep Kmt",
    status: "dashboard-server-running",
    whatsapp: "not-connected",
    note: "WhatsApp pairing and automation are not enabled in this starter build."
  });
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, process.env.HOST || "0.0.0.0", () => {
  console.log(`Pradeep Kmt dashboard server listening on port ${PORT}`);
});