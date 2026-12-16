const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(express.json());
app.use(express.static(__dirname));

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = (process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '').trim();
const MARKETAPP_TOKEN = (process.env.MARKETAPP_TOKEN || '').trim();
const APP_URL = (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || 'https://nftuzb.onrender.com').trim();
const ADMIN_CHAT_ID = (process.env.ADMIN_CHAT_ID || '').trim();
const UPSTASH_URL = (process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
const UPSTASH_TOKEN = (process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
const DB_FILE = path.join(__dirname, 'db.json');
const REDIS_KEY = 'frent_market_db_v1';

let db = {
  users: {},
  topups: [],
  rentals: [],
  orders: [],
  rateUzs: 55000,
  serviceFeeUzs: 2200
};

function loadDisk() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') db = { ...db, ...parsed };
    }
  } catch (e) {}
}

function saveDisk() {
  try { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); } catch (e) {}
}

async function loadRedis() {
  if (!UPSTASH_URL || !UPSTASH_TOKEN) return;
  try {
    const resp = await fetch(UPSTASH_URL + '/get/' + encodeURIComponent(REDIS_KEY), {
      headers: { Authorization: 'Bearer ' + UPSTASH_TOKEN }
    });
    if (!resp.ok) return;
    const data = await resp.json();
    if (data && data.result) {
      let parsed = typeof data.result === 'string' ? JSON.parse(data.result) : data.result;
      if (typeof parsed === 'string') parsed = JSON.parse(parsed);
      if (parsed && typeof parsed === 'object') {
        db = { ...db, ...parsed };
        saveDisk();
      }
    }
  } catch (e) {}
}

async function saveRedis() {
  if (!UPSTASH_URL || !UPSTASH_TOKEN) return;
  try {
    await fetch(UPSTASH_URL + '/set/' + encodeURIComponent(REDIS_KEY), {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + UPSTASH_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify(JSON.stringify(db))
    });
  } catch (e) {}
}

function saveDb() {
  saveDisk();
  saveRedis();
}

function getUser(id, name = '', username = '', ref = '') {
  const uid = String(id || 'guest_user');
  let changed = false;
  if (!db.users[uid]) {
    let referredBy = '';
    if (ref && String(ref).startsWith('ref_')) {
      const refId = String(ref).slice(4);
      if (refId && refId !== uid) {
        referredBy = refId;
        if (!db.users[refId]) {
          db.users[refId] = {
            id: refId, name: 'Foydalanuvchi ' + refId, username: '',
            balance: 0, totalSpent: 0, rentCount: 0, refCount: 0, refEarned: 0, referredBy: ''
          };
        }
        db.users[refId].refCount = (db.users[refId].refCount || 0) + 1;
      }
    }
    db.users[uid] = {
      id: uid, name: name || 'Foydalanuvchi', username: username || '',
      balance: 0, totalSpent: 0, rentCount: 0, refCount: 0, refEarned: 0, referredBy
    };
    changed = true;
  } else {
    if (name && db.users[uid].name === 'Foydalanuvchi') { db.users[uid].name = name; changed = true; }
    if (username && db.users[uid].username !== username) { db.users[uid].username = username; changed = true; }
    if (!db.users[uid].referredBy && ref && String(ref).startsWith('ref_')) {
      const refId = String(ref).slice(4);
      if (refId && refId !== uid) {
        db.users[uid].referredBy = refId;
        if (!db.users[refId]) {
          db.users[refId] = {
            id: refId, name: 'Foydalanuvchi ' + refId, username: '',
            balance: 0, totalSpent: 0, rentCount: 0, refCount: 0, refEarned: 0, referredBy: ''
          };
        }
        db.users[refId].refCount = (db.users[refId].refCount || 0) + 1;
        changed = true;
      }
    }
  }
  if (changed) saveDb();
  return db.users[uid];
}

loadDisk();

let BOT_USERNAME = '';
async function fetchBotUsername() {
  if (!BOT_TOKEN) return '';
  try {
    const resp = await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/getMe');
    const data = await resp.json();
    if (data && data.ok && data.result && data.result.username) BOT_USERNAME = data.result.username;
  } catch (e) {}
  return BOT_USERNAME;
}

async function sendTg(chatId, text, replyMarkup = null) {
  if (!BOT_TOKEN || !chatId) return null;
  try {
    const payload = { chat_id: chatId, text, parse_mode: 'HTML' };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    const resp = await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/sendMessage', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    });
    return await resp.json();
  } catch (e) { return null; }
}

async function notifyAdmin(html) {
  const targets = [ADMIN_CHAT_ID, '@frentmarket'].filter(Boolean);
  for (const t of targets) {
    const r = await sendTg(t, html);
    if (r && r.ok) break;
  }
}

async function setupWebhook() {
  if (!BOT_TOKEN || !APP_URL) return;
  try {
    const base = APP_URL.replace(/\/+$/, '');
    await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/setWebhook?url=' + encodeURIComponent(base + '/bot/webhook'));
    await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/setChatMenuButton', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ menu_button: { type: 'web_app', text: 'Bozor', web_app: { url: base } } })
    }).catch(() => {});
  } catch (e) {}
}

app.post('/bot/webhook', async (req, res) => {
  try {
    const msg = req.body && (req.body.message || req.body.edited_message);
    if (msg && msg.text && msg.chat) {
      const chatId = msg.chat.id;
      const text = msg.text.trim();
      if (text.startsWith('/start')) {
        const startParam = text.split(' ')[1] || '';
        const from = msg.from || {};
        const fullName = [from.first_name, from.last_name].filter(Boolean).join(' ') || 'Foydalanuvchi';
        getUser(from.id || chatId, fullName, from.username || '', startParam);
        const baseApp = APP_URL ? APP_URL.replace(/\/+$/, '') : '';
        const webAppUrl = baseApp ? (baseApp + (startParam ? ('?startapp=' + encodeURIComponent(startParam)) : '')) : '';
        const markup = webAppUrl ? {
          inline_keyboard: [[{ text: '💎 FRENT Marketni Ochish', web_app: { url: webAppUrl } }]]
        } : null;
        await sendTg(chatId, '👋 <b>Salom, ' + fullName + '!</b>\n\n💎 <b>FRENT Market</b> — NFT Gift, @username va +888 ijara bozori.', markup);
      }
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ ok: false }); }
});

let cachedCatalog = [];
let isFetching = false;

function normalizeItem(raw, category, idx) {
  const nft = raw.nft || raw.item || raw.asset || raw;
  const meta = nft.metadata || raw.metadata || {};
  const addr = nft.nft_address || nft.address || raw.nft_address || raw.address || '';
  const name = raw.nft_name || nft.name || raw.name || meta.name || ('Gift #' + (raw.id || idx + 1));
  const rawPrice = raw.price_per_day ?? raw.daily_price ?? raw.min_price ?? raw.price ?? 0;
  let tonPerDay = Number(rawPrice) || 0;
  if (tonPerDay > 10000) tonPerDay = tonPerDay / 1e9;
  if (tonPerDay <= 0) tonPerDay = 0.005;
  const img = raw.image_url || raw.preview_url || nft.image || meta.image || '';
  return {
    id: String(addr || raw.id || (category + '_' + idx)),
    name, category, tonPerDay,
    uzsPerDay: Math.round(tonPerDay * db.rateUzs),
    img
  };
}

async function refreshCatalog() {
  if (isFetching || !MARKETAPP_TOKEN) return;
  isFetching = true;
  try {
    const cleanToken = MARKETAPP_TOKEN.replace(/^Bearer\s+/i, '').trim();
    const endpoints = [
      ['/v1/rent/gifts/', 'gifts'],
      ['/v1/rent/usernames/', 'usernames'],
      ['/v1/rent/numbers/', 'numbers']
    ];
    const all = [];
    for (const [ep, cat] of endpoints) {
      try {
        const resp = await fetch('https://api.marketapp.org' + ep + '?limit=100', {
          headers: { Authorization: cleanToken, Accept: 'application/json' }
        });
        if (!resp.ok) continue;
        const data = await resp.json();
        const list = Array.isArray(data) ? data : (data.items || data.results || data.data || []);
        list.forEach((raw, i) => all.push(normalizeItem(raw, cat, all.length + i)));
      } catch (e) {}
    }
    if (all.length > 0) cachedCatalog = all;
  } finally { isFetching = false; }
}

app.get('/api/catalog', async (req, res) => {
  if (cachedCatalog.length === 0 && !isFetching) refreshCatalog();
  res.json({ ok: true, items: cachedCatalog, total: cachedCatalog.length });
});

app.get('/api/user/:id', async (req, res) => {
  if (!BOT_USERNAME && BOT_TOKEN) await fetchBotUsername();
  const u = getUser(req.params.id, req.query.name || '', req.query.username || '', req.query.ref || '');
  const rentals = db.rentals.filter(r => r.userId === u.id);
  res.json({ ok: true, user: u, rentals, botUsername: BOT_USERNAME });
});

app.post('/api/topup/request', async (req, res) => {
  const { userId, amountUzs } = req.body || {};
  const amount = Number(amountUzs || 0);
  if (!userId || amount < 10000) return res.status(400).json({ ok: false, error: "Minimal summa 10 000 so'm" });
  const u = getUser(userId);
  const orderId = 'TOP_' + Date.now();
  db.topups.unshift({ id: orderId, userId: u.id, amountUzs: amount, status: 'pending', createdAt: Date.now() });
  saveDb();
  await notifyAdmin('💳 <b>Balans so\'rovi</b>\nID: <code>' + orderId + '</code>\nUser: <b>' + u.name + '</b>\nSumma: <b>' + amount.toLocaleString('uz-UZ') + " so'm</b>");
  res.json({ ok: true, orderId });
});

app.post('/api/rent', async (req, res) => {
  const { userId, itemId, days } = req.body || {};
  const u = getUser(userId);
  const d = Math.min(30, Math.max(1, Number(days || 1)));
  const item = cachedCatalog.find(x => x.id === String(itemId));
  if (!item) return res.status(404).json({ ok: false, error: 'NFT topilmadi' });
  const totalCost = item.uzsPerDay * d + db.serviceFeeUzs;
  if (u.balance < totalCost) return res.status(400).json({ ok: false, error: 'Balans yetarli emas' });
  u.balance -= totalCost;
  u.totalSpent += totalCost;
  u.rentCount += 1;
  if (u.referredBy && db.users[u.referredBy]) {
    const cb = Math.round(totalCost * 0.10);
    db.users[u.referredBy].balance += cb;
    db.users[u.referredBy].refEarned += cb;
  }
  const rental = { id: 'RNT_' + Date.now(), userId: u.id, itemId: item.id, name: item.name, days: d, totalCost };
  db.rentals.unshift(rental);
  saveDb();
  res.json({ ok: true, rental, user: u });
});

app.listen(PORT, async () => {
  console.log('FRENT Market running on port', PORT);
  await loadRedis();
  fetchBotUsername();
  setupWebhook();
  setTimeout(refreshCatalog, 1000);
});