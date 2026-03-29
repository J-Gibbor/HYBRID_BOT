// ================================================
// GIBBORLEE WHATSAPP BOT - FULL DEPLOYMENT READY (ES Modules)
// ================================================

import { default as makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, makeCacheableSignalKeyStore, Browsers, downloadMediaMessage } from '@whiskeysockets/baileys';
import express from 'express';
import session from 'express-session';
import fs from 'fs-extra';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import sharp from 'sharp';
import moment from 'moment';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SESSION_FOLDER = './auth_info';
const WARNINGS_FILE = './warnings.json';
const MEDIA_FOLDER = './saved_media';
const VIEWONCE_FOLDER = './saved_media/viewonce';
const STICKERS_FOLDER = './stickers';
const CONFIG_FILE = './config.json';

fs.ensureDirSync(SESSION_FOLDER);
fs.ensureDirSync(MEDIA_FOLDER);
fs.ensureDirSync(VIEWONCE_FOLDER);
fs.ensureDirSync(STICKERS_FOLDER);

const OWNERS = ['2347044625110@s.whatsapp.net', '2349021540840@s.whatsapp.net'];

const USERS = {
  'john': { password: 'RoseBella', role: 'owner' },
  'admin': { password: 'Admin123', role: 'admin' }
};

let warnings = fs.existsSync(WARNINGS_FILE) ? JSON.parse(fs.readFileSync(WARNINGS_FILE, 'utf-8')) : {};
let commandCount = 0;
const startTime = Date.now();

let config = fs.existsSync(CONFIG_FILE) ? JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8')) : {
  botMode: true,
  antiLink: true,
  antiSpam: true,
  welcome: true,
  goodbye: true,
  globalAdmins: [],
  antiSpamSettings: {
    maxMessagesPerWindow: 8,
    windowSeconds: 10,
    maxRepeatedMessages: 3,
    spamScoreThreshold: 5,
    spamKeywords: ["free money", "click here", "earn now", "viagra", "lottery"]
  }
};

let messageLog = new Map();
let spamScores = new Map();
let sock = null;
let recentLogs = [];

// Capture logs
const originalLog = console.log;
console.log = (...args) => {
  const msg = `[${new Date().toISOString()}] ${args.join(' ')}`;
  recentLogs.push(msg);
  if (recentLogs.length > 100) recentLogs.shift();
  originalLog(...args);
};

function saveConfig() {
  try { fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2)); } catch (e) { console.error(e); }
}
function saveWarnings() {
  try { fs.writeFileSync(WARNINGS_FILE, JSON.stringify(warnings, null, 2)); } catch (e) {}
}

async function createSticker(buffer) {
  return sharp(buffer)
    .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .webp({ quality: 80 })
    .toBuffer();
}

async function saveViewOnce(msg, from, auto = false) {
  try {
    const viewContent = msg.message?.viewOnceMessageV2?.message || msg.message?.viewOnceMessage?.message;
    if (!viewContent) return false;

    const buffer = await downloadMediaMessage(
      { ...msg, message: viewContent },
      'buffer',
      {},
      { logger: pino({ level: 'silent' }) }
    );

    const ext = Object.keys(viewContent)[0].includes('image') ? 'jpg' : 'mp4';
    const fileName = `vo_${auto ? 'auto' : 'manual'}_${Date.now()}_${from.split('@')[0]}.${ext}`;
    fs.writeFileSync(`${VIEWONCE_FOLDER}/${fileName}`, buffer);

    if (!auto) {
      await sock.sendMessage(from, { text: `💎 View Once saved in HD!\nFile: ${fileName}` });
    }
    return true;
  } catch (e) {
    console.error('View Once save failed:', e);
    return false;
  }
}

// ====================== WEB DASHBOARD ======================
const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(session({
  secret: 'gibborlee-bot-secret-2026',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 60 * 60 * 1000 }
}));

app.get('/login', (req, res) => {
  if (req.session.loggedIn) return res.redirect('/');
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.post('/login', (req, res) => {
  const { username, password } = req.body;
  const user = USERS[username];
  if (user && user.password === password) {
    req.session.loggedIn = true;
    req.session.username = username;
    req.session.role = user.role;
    res.redirect('/');
  } else {
    res.send('<h2 style="color:red;text-align:center">❌ Invalid credentials</h2><br><a href="/login">Try Again</a>');
  }
});

app.get('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

function isAuthenticated(req, res, next) {
  if (req.session.loggedIn) return next();
  res.redirect('/login');
}

function hasPermission(role) {
  return (req, res, next) => {
    if (req.session.role !== role) return res.status(403).json({ error: 'Insufficient permissions' });
    next();
  };
}

app.get('/', isAuthenticated, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'dashboard.html'));
});

// Real-time SSE
app.get('/api/events', isAuthenticated, (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const sendUpdate = () => {
    res.write(`data: ${JSON.stringify({
      connected: !!sock && !!sock.user,
      uptime: moment.duration(Date.now() - startTime).humanize(),
      commandsUsed: commandCount,
      viewOnceSaved: fs.readdirSync(VIEWONCE_FOLDER).length,
      config,
      username: req.session.username,
      role: req.session.role,
      timestamp: new Date().toISOString()
    })}\n\n`);
  };

  sendUpdate();
  const interval = setInterval(sendUpdate, 3000);
  req.on('close', () => clearInterval(interval));
});

// API Routes
app.get('/api/owners', isAuthenticated, (req, res) => {
  res.json({ owners: OWNERS.map(jid => ({ jid, phone: jid.split('@')[0] })) });
});

app.get('/api/global-admins', isAuthenticated, hasPermission('owner'), (req, res) => {
  res.json({ globalAdmins: config.globalAdmins || [] });
});

app.post('/api/global-admins', isAuthenticated, hasPermission('owner'), (req, res) => {
  const { jid, action } = req.body;
  if (action === 'add' && !config.globalAdmins.includes(jid)) config.globalAdmins.push(jid);
  if (action === 'remove') config.globalAdmins = config.globalAdmins.filter(id => id !== jid);
  saveConfig();
  res.json({ success: true, globalAdmins: config.globalAdmins });
});

app.post('/api/toggle', isAuthenticated, (req, res) => {
  const { key, value } = req.body;
  if (key === 'botMode' && req.session.role !== 'owner') return res.status(403).json({ error: 'Owner only' });
  if (['botMode', 'antiLink', 'antiSpam', 'welcome', 'goodbye'].includes(key)) {
    config[key] = !!value;
    saveConfig();
    res.json({ success: true });
  } else res.status(400).json({ error: 'Invalid key' });
});

app.post('/api/system', isAuthenticated, hasPermission('owner'), (req, res) => {
  const { command } = req.body;
  switch (command) {
    case 'restart':
      res.json({ success: true, message: 'Restarting bot...' });
      setTimeout(() => process.exit(0), 1000);
      break;
    case 'shutdown':
      res.json({ success: true, message: 'Shutting down...' });
      setTimeout(() => process.exit(1), 1000);
      break;
    case 'clear_auth':
      fs.removeSync(SESSION_FOLDER);
      res.json({ success: true, message: 'Auth session cleared.' });
      break;
    case 'clear_media':
      fs.removeSync(MEDIA_FOLDER);
      fs.ensureDirSync(MEDIA_FOLDER);
      fs.ensureDirSync(VIEWONCE_FOLDER);
      fs.ensureDirSync(STICKERS_FOLDER);
      res.json({ success: true, message: 'All media cleared.' });
      break;
    case 'reload_config':
      if (fs.existsSync(CONFIG_FILE)) config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
      res.json({ success: true, message: 'Config reloaded.' });
      break;
    case 'ping':
      res.json({ success: true, connected: !!sock && !!sock.user });
      break;
    case 'view_logs':
      res.json({ success: true, logs: recentLogs.slice(-30) });
      break;
    default:
      res.status(400).json({ error: 'Unknown command' });
  }
});

app.listen(3000, () => console.log('🌐 Dashboard: http://localhost:3000'));

// ====================== WHATSAPP BOT ======================
async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState(SESSION_FOLDER);
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version,
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })) },
    printQRInTerminal: true,
    browser: Browsers.ubuntu('Gibborlee Bot'),
    logger: pino({ level: 'silent' }),
    markOnlineOnConnect: true,
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) qrcode.generate(qr, { small: true });
    if (connection === 'open') console.log('✅ Bot Connected Successfully');
    if (connection === 'close') {
      const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
      if (shouldReconnect) setTimeout(startBot, 5000);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages }) => {
    const msg = messages[0];
    if (!msg.message || msg.key.fromMe || !config.botMode) return;

    const from = msg.key.remoteJid;
    const isGroup = from.endsWith('@g.us');
    const sender = isGroup ? msg.key.participant : from;

    let body = msg.message.conversation || 
               msg.message.extendedTextMessage?.text || 
               msg.message.imageMessage?.caption || 
               msg.message.videoMessage?.caption || '';

    const isCmd = body.startsWith('!');
    const command = isCmd ? body.slice(1).trim().split(' ')[0].toLowerCase() : '';

    if (isCmd) commandCount++;

    const isOwner = OWNERS.includes(sender);
    const isGlobalAdmin = config.globalAdmins.includes(sender);
    const isAdmin = isOwner || isGlobalAdmin;

    let groupMetadata = null;
    let botIsGroupAdmin = false;

    if (isGroup) {
      try {
        groupMetadata = await sock.groupMetadata(from);
        botIsGroupAdmin = groupMetadata.participants.some(p => p.admin && p.id.includes(sock.user.id.split(':')[0]));
      } catch (e) {}
    }

    // View Once Saver
    const isViewOnce = msg.message.viewOnceMessageV2 || msg.message.viewOnceMessage;
    if (isViewOnce) {
      const isLocked = groupMetadata?.announce === true;
      if (isLocked) await saveViewOnce(msg, from, true);
      else if (isGroup) await sock.sendMessage(from, { text: '🔒 View Once detected. Reply with !savevo to save in HD.' });
    }

    if (!isCmd) return;

    // Commands
    if (command === 'menu') {
      await sock.sendMessage(from, { text: `🌟 *GIBBORLEE BOT MENU*\n\n!s / !sticker\n!savevo\n!tagall\n!hightags\n!status\n!dashboard\n\nWeb Dashboard: http://localhost:3000` });
    }

    if (command === 'status' || command === 'dashboard') {
      const txt = `Uptime: ${moment.duration(Date.now() - startTime).humanize()}\nCommands Used: ${commandCount}\nView Once Saved: ${fs.readdirSync(VIEWONCE_FOLDER).length}\n\nDashboard → http://localhost:3000`;
      await sock.sendMessage(from, { text: txt });
    }

    if (command === 's' || command === 'sticker') {
      let target = msg;
      if (msg.message.extendedTextMessage?.contextInfo?.quotedMessage) {
        target = { message: msg.message.extendedTextMessage.contextInfo.quotedMessage };
      }
      try {
        const buffer = await downloadMediaMessage(target, 'buffer', {}, { logger: pino({ level: 'silent' }) });
        const sticker = await createSticker(buffer);
        await sock.sendMessage(from, { sticker });
      } catch (e) {
        await sock.sendMessage(from, { text: '❌ Failed to create sticker.' });
      }
    }

    if (command === 'savevo') {
      let target = msg;
      if (msg.message.extendedTextMessage?.contextInfo?.quotedMessage) {
        target = { message: msg.message.extendedTextMessage.contextInfo.quotedMessage };
      }
      await saveViewOnce(target, from, false);
    }

    if ((command === 'tagall' || command === 'hightags') && isGroup && botIsGroupAdmin) {
      const participants = groupMetadata.participants.map(p => p.id);
      const text = command === 'tagall' ? `📢 Tag All (${participants.length} members)` : `🔥 HIGH TAGS 🔥`;
      await sock.sendMessage(from, { text, mentions: participants });
    }
  });

  // Welcome & Goodbye
  sock.ev.on('group-participants.update', async (update) => {
    if (!config.welcome && !config.goodbye) return;
    const { id, action, participants } = update;
    const meta = await sock.groupMetadata(id).catch(() => null);
    if (!meta) return;

    for (const user of participants) {
      if (action === 'add' && config.welcome) {
        await sock.sendMessage(id, { text: `🌟 Welcome @${user.split('@')[0]} to *${meta.subject}*!\nType !menu`, mentions: [user] });
      }
      if (action === 'remove' && config.goodbye) {
        await sock.sendMessage(id, { text: `👋 Goodbye @${user.split('@')[0]}!`, mentions: [user] });
      }
    }
  });
}

startBot().catch(err => console.error('Bot failed to start:', err));

// Create public files if missing
const publicDir = 'public';
if (!fs.existsSync(publicDir)) fs.mkdirSync(publicDir);

fs.writeFileSync(path.join(publicDir, 'login.html'), 
`<!DOCTYPE html>
<html><head><title>Login</title>
<style>body{background:#0f0f0f;color:#0f0;display:flex;justify-content:center;align-items:center;height:100vh;font-family:Arial;}
.box{background:#1a1a1a;padding:40px;border-radius:10px;text-align:center;}</style>
</head><body><div class="box"><h1>Gibborlee Bot</h1>
<form method="POST" action="/login">
<input type="text" name="username" placeholder="Username" required><br>
<input type="password" name="password" placeholder="Password" required><br>
<button type="submit">Login</button>
</form></div></body></html>`);

fs.writeFileSync(path.join(publicDir, 'dashboard.html'), 
`<!DOCTYPE html>
<html><head><title>Dashboard</title>
<style>body{font-family:Arial;background:#0f0f0f;color:#0f0;padding:20px;}
button{margin:5px;padding:10px 15px;background:#0f0;color:#000;border:none;border-radius:5px;cursor:pointer;}
.card{background:#1a1a1a;padding:20px;margin:15px 0;border-radius:10px;}</style>
</head><body>
<h1>🌟 Gibborlee Bot Dashboard</h1>
<div id="status">Connecting to real-time updates...</div>
<div class="card"><h2>Quick Toggles</h2>
<button onclick="toggle('botMode')">Bot Mode</button>
<button onclick="toggle('antiLink')">Anti-Link</button>
<button onclick="toggle('antiSpam')">Anti-Spam</button>
<button onclick="toggle('welcome')">Welcome</button>
<button onclick="toggle('goodbye')">Goodbye</button>
</div>
<script>
let es = new EventSource('/api/events');
es.onmessage = e => {
  document.getElementById('status').innerHTML = '<pre>' + JSON.stringify(JSON.parse(e.data), null, 2) + '</pre>';
};
function toggle(k) {
  if (confirm('Toggle ' + k + '?')) {
    fetch('/api/toggle', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({key: k, value: true})
    });
  }
}
</script>
</body></html>`);

console.log('🚀 Gibborlee WhatsApp Bot (ES Modules) - Ready for Deployment');
console.log('🌐 Dashboard: http://localhost:3000');
console.log('Owner Login → Gibborlee / RoseBella');
console.log('Admin Login → Admin / Limited access');