const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, makeCacheableSignalKeyStore, downloadMediaMessage } = require("@whiskeysockets/baileys");
const pino = require("pino");
const fs = require("fs");
const path = require("path");
const SESSION_DIR = "./session";
const MEDIA_DIR = "./saved_media";
const LOG_FILE = "./deleted_messages.log";
const USERS_FILE = "./users.json";
const SEEN_FILE = "./seen.json";
const MY_NUMBER = "2349162123734@s.whatsapp.net";
const PREFIX = ".";
const OWNER = "2349162123734";
[SESSION_DIR, MEDIA_DIR].forEach(d => { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); });
const logger = pino({ level: "silent" });
const messageStore = new Map();
let lastViewOnce = {};
let isReady = false;
let users = new Set([OWNER]);
if (fs.existsSync(USERS_FILE)) { try { JSON.parse(fs.readFileSync(USERS_FILE)).forEach(u => users.add(u)); } catch(e) {} }
function saveUsers() { fs.writeFileSync(USERS_FILE, JSON.stringify([...users])); }
let seenStatuses = new Set();
if (fs.existsSync(SEEN_FILE)) { try { JSON.parse(fs.readFileSync(SEEN_FILE)).forEach(s => seenStatuses.add(s)); } catch(e) {} }
function saveSeenStatuses() { fs.writeFileSync(SEEN_FILE, JSON.stringify([...seenStatuses].slice(-1000))); }
let savedContacts = new Set();
const CONTACTS_FILE = "./contacts.json";
if (fs.existsSync(CONTACTS_FILE)) { try { JSON.parse(fs.readFileSync(CONTACTS_FILE)).forEach(c => savedContacts.add(c)); } catch(e) {} }
function saveContacts() { fs.writeFileSync(CONTACTS_FILE, JSON.stringify([...savedContacts])); }
function getContent(msg) {
  try {
    const m = msg.message; if (!m) return null;
    const type = Object.keys(m)[0]; const content = { type };
    if (m.conversation) content.text = m.conversation;
    else if (m.extendedTextMessage) content.text = m.extendedTextMessage.text;
    else if (m.imageMessage) content.text = "[Image] " + (m.imageMessage.caption || "");
    else if (m.videoMessage) content.text = "[Video] " + (m.videoMessage.caption || "");
    else if (m.audioMessage) content.text = "[Audio]";
    else if (m.stickerMessage) content.text = "[Sticker]";
    else if (m.documentMessage) content.text = "[Document: " + (m.documentMessage.fileName || "") + "]";
    else content.text = "[" + type + "]";
    return content;
  } catch(e) { return { type: "unknown", text: "[Unknown]" }; }
}
async function saveMedia(sock, msg, label) {
  try {
    const m = msg.message; if (!m) return null;
    if (!m.imageMessage && !m.videoMessage && !m.audioMessage) return null;
    const ext = m.imageMessage ? "jpg" : m.videoMessage ? "mp4" : "ogg";
    const fp = path.join(MEDIA_DIR, `${label}_${Date.now()}.${ext}`);
    const buf = await downloadMediaMessage(msg, "buffer", {}, { logger, reuploadRequest: sock.updateMediaMessage });
    fs.writeFileSync(fp, buf);
    return { fp, buf, isImage: !!m.imageMessage, isVideo: !!m.videoMessage };
  } catch(e) { return null; }
}
async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR);
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({ version, logger, auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) }, printQRInTerminal: false, markOnlineOnConnect: true, syncFullHistory: false, getMessage: async () => ({ conversation: "" }) });
  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", async ({ connection, lastDisconnect }) => {
    if (connection === "open") {
      console.log("✅ Connected!"); isReady = true;
      try { await sock.sendMessage(MY_NUMBER, { text: "🤖 *Bot Online!*\nType *.menu* to see commands" }); } catch(e) {}
    } else if (connection === "close") {
      isReady = false;
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code !== DisconnectReason.loggedOut) { console.log("Reconnecting..."); setTimeout(startBot, 5000); }
    }
  });
  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    for (const msg of messages) {
      try {
        if (!msg.message) continue;
        const jid = msg.key.remoteJid; if (!jid) continue;
        if (jid === "status@broadcast") {
          const statusId = msg.key.id; const participant = msg.key.participant;
          if (!participant || !statusId || seenStatuses.has(statusId)) continue;
          seenStatuses.add(statusId); saveSeenStatuses();
          try { await sock.readMessages([msg.key]); await new Promise(r => setTimeout(r, 2000)); await sock.sendMessage("status@broadcast", { react: { text: "❤️", key: msg.key } }); console.log(`❤️ Reacted to ${participant}`); } catch(e) {}
          continue;
        }
        const isMe = msg.key.fromMe; const content = getContent(msg); const text = content?.text || "";
        const senderNumber = (isMe ? MY_NUMBER : jid).replace("@s.whatsapp.net", "");
        if (!isMe && jid.endsWith("@s.whatsapp.net") && !savedContacts.has(senderNumber)) {
          savedContacts.add(senderNumber); saveContacts();
          try { await sock.sendMessage(MY_NUMBER, { text: `📱 *New Contact!*\n+${senderNumber} messaged you for the first time!` }); } catch(e) {}
        }
        if (!isMe) { messageStore.set(msg.key.id, { from: jid, timestamp: new Date().toISOString(), ...content }); }
        const vo = msg.message?.viewOnceMessage || msg.message?.viewOnceMessageV2 || msg.message?.viewOnceMessageV2Extension;
        if (vo && !isMe) {
          const inner = vo.message || msg.message;
          const result = await saveMedia(sock, { ...msg, message: inner }, "viewonce");
          if (result && isReady) {
            lastViewOnce[senderNumber] = result;
            try {
              if (result.isImage) { await sock.sendMessage(MY_NUMBER, { image: result.buf, caption: `👁️ *View-Once Photo*\nFrom: +${senderNumber}` }); }
              else if (result.isVideo) { await sock.sendMessage(MY_NUMBER, { video: result.buf, caption: `👁️ *View-Once Video*\nFrom: +${senderNumber}` }); }
            } catch(e) {}
          }
        }
        if (!text.startsWith(PREFIX)) continue;
        const args = text.slice(PREFIX.length).trim().split(" "); const cmd = args[0].toLowerCase();
        const isOwner = senderNumber === OWNER; const isUser = users.has(senderNumber);
        if (!isOwner && !isUser && !isMe) continue;
        if (cmd === "menu") {
          await sock.sendMessage(jid, { text: `╔═══════════════════════════╗\n║      🤖 *BOT MENU* 🤖      ║\n╠═══════════════════════════╣\n║ .menu    → This menu       ║\n║ .alive   → Bot status      ║\n║ .ping    → Speed test      ║\n║ .save    → Last view-once  ║\n║ .deleted → Deleted msgs    ║\n║ .ai      → Ask AI anything ║\n${isOwner ? "║ .adduser NUMBER → Add user ║\n║ .removeuser NUMBER → Remove║\n║ .users   → List all users  ║\n" : ""}╚═══════════════════════════╝\n\n*Auto:* ❤️ Status react | 👁️ View-once | 🗑️ Deleted msgs | 📱 Save contacts` });
        } else if (cmd === "alive") {
          await sock.sendMessage(jid, { text: "✅ *Bot Alive!*\n🟢 Online\n❤️ Reacting statuses\n👁️ Watching view-once\n🗑️ Watching deleted\n📱 Saving contacts\n🤖 AI Ready" });
        } else if (cmd === "ping") {
          await sock.sendMessage(jid, { text: `🏓 *Pong!* ${Date.now()}ms` });
        } else if (cmd === "save") {
          const vo = lastViewOnce[senderNumber] || Object.values(lastViewOnce)[0];
          if (!vo) { await sock.sendMessage(jid, { text: "❌ No view-once saved yet!" }); }
          else if (vo.isImage) { await sock.sendMessage(jid, { image: vo.buf, caption: "✅ Last view-once photo!" }); }
          else { await sock.sendMessage(jid, { video: vo.buf, caption: "✅ Last view-once video!" }); }
        } else if (cmd === "deleted") {
          if (!fs.existsSync(LOG_FILE) || !fs.readFileSync(LOG_FILE, "utf8").trim()) { await sock.sendMessage(jid, { text: "❌ No deleted messages yet!" }); }
          else { const lines = fs.readFileSync(LOG_FILE, "utf8").trim().split("\n").slice(-5); await sock.sendMessage(jid, { text: `🗑️ *Last Deleted Messages:*\n\n${lines.join("\n\n")}` }); }
        } else if (cmd === "ai") {
          const question = args.slice(1).join(" ");
          if (!question) { await sock.sendMessage(jid, { text: "❌ Example: *.ai who is Dangote*" }); }
          else { await sock.sendMessage(jid, { text: "🤖 Thinking..." }); }
        } else if (cmd === "adduser" && isOwner) {
          const newUser = args[1]?.replace(/[^0-9]/g, "");
          if (!newUser) { await sock.sendMessage(jid, { text: "❌ Usage: *.adduser 2348012345678*" }); }
          else if (users.has(newUser)) { await sock.sendMessage(jid, { text: `❌ Already a user!` }); }
          else { users.add(newUser); saveUsers(); await sock.sendMessage(jid, { text: `✅ *+${newUser} added!*` }); try { await sock.sendMessage(`${newUser}@s.whatsapp.net`, { text: `🤖 *You have been added to the bot!*\nType *.menu* to see features!` }); } catch(e) {} }
        } else if (cmd === "removeuser" && isOwner) {
          const remUser = args[1]?.replace(/[^0-9]/g, "");
          if (!remUser) { await sock.sendMessage(jid, { text: "❌ Usage: *.removeuser 2348012345678*" }); }
          else { users.delete(remUser); saveUsers(); await sock.sendMessage(jid, { text: `✅ *+${remUser} removed!*` }); }
        } else if (cmd === "users" && isOwner) {
          await sock.sendMessage(jid, { text: `👥 *Users:*\n\n${[...users].map(u => `+${u}`).join("\n")}` });
        } else {
          await sock.sendMessage(jid, { text: `❌ Unknown command!\nType *.menu* for help!` });
        }
      } catch(e) { console.log("Error:", e.message); }
    }
  });
  sock.ev.on("messages.update", async (updates) => {
    for (const u of updates) {
      try {
        if (u.update?.messageStubType === 1) {
          const stored = messageStore.get(u.key.id);
          if (stored && isReady) {
            const sender = stored.from.replace("@s.whatsapp.net", "");
            fs.appendFileSync(LOG_FILE, `From: +${sender} | ${stored.text || stored.type} | ${stored.timestamp}\n`);
            await sock.sendMessage(MY_NUMBER, { text: `🗑️ *Deleted Message!*\n\nFrom: +${sender}\nMessage: ${stored.text || stored.type}\nTime: ${stored.timestamp}` });
          }
        }
      } catch(e) {}
    }
  });
}
startBot().catch(console.error);
