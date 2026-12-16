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
const REDIS_URL = (process.env.UPSTASH_REDIS_REST_URL || '').trim();
const REDIS_TOKEN = (process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
const ADMIN_CHAT_ID = (process.env.ADMIN_CHAT_ID || '').trim();
const DB_FILE = path.join(__dirname, 'db.json');

let db = {
  users: {},
  topups: [],
  rentals: [],
  orders: [],
  rateUzs: 46000,
  serviceFeeUzs: 2000
};

function loadDbFromDisk() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        db = { ...db, ...parsed };
      }
    }
  } catch (err) {
    console.error('DB yuklash xatosi:', err.message);
  }
}

function saveDbToDisk() {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
  } catch (err) {
    console.error('DB saqlash xatosi:', err.message);
  }
}

async function loadDbFromRedis() {
  if (!REDIS_URL || !REDIS_TOKEN) return;
  try {
    const resp = await fetch(REDIS_URL.replace(/\/+$/, '') + '/get/frent_market_db', {
      headers: { Authorization: 'Bearer ' + REDIS_TOKEN }
    });
    if (!resp.ok) return;
    const data = await resp.json();
    if (!data || data.result === null || data.result === undefined) return;
    let parsed = typeof data.result === 'string' ? JSON.parse(data.result) : data.result;
    if (typeof parsed === 'string') parsed = JSON.parse(parsed);
    if (parsed && typeof parsed === 'object') {
      db = { ...db, ...parsed };
      saveDbToDisk();
    }
  } catch (err) {
    console.error('Redis oqish xatosi:', err.message);
  }
}

async function saveDbToRedis() {
  if (!REDIS_URL || !REDIS_TOKEN) return;
  try {
    await fetch(REDIS_URL.replace(/\/+$/, '') + '/set/frent_market_db', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + REDIS_TOKEN,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(JSON.stringify(db))
    });
  } catch (err) {
    console.error('Redis yozish xatosi:', err.message);
  }
}

function saveDb() {
  saveDbToDisk();
  saveDbToRedis();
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
            id: refId,
            name: 'Foydalanuvchi ' + refId,
            username: '',
            balance: 0,
            totalSpent: 0,
            rentCount: 0,
            refCount: 0,
            refEarned: 0,
            referredBy: ''
          };
        }
        db.users[refId].refCount = (db.users[refId].refCount || 0) + 1;
      }
    }
    db.users[uid] = {
      id: uid,
      name: name || 'Foydalanuvchi',
      username: username || '',
      balance: 0,
      totalSpent: 0,
      rentCount: 0,
      refCount: 0,
      refEarned: 0,
      referredBy
    };
    changed = true;
  } else {
    if (name && db.users[uid].name === 'Foydalanuvchi') {
      db.users[uid].name = name;
      changed = true;
    }
    if (username && db.users[uid].username !== username) {
      db.users[uid].username = username;
      changed = true;
    }
    if (!db.users[uid].referredBy && ref && String(ref).startsWith('ref_')) {
      const refId = String(ref).slice(4);
      if (refId && refId !== uid) {
        db.users[uid].referredBy = refId;
        if (!db.users[refId]) {
          db.users[refId] = {
            id: refId,
            name: 'Foydalanuvchi ' + refId,
            username: '',
            balance: 0,
            totalSpent: 0,
            rentCount: 0,
            refCount: 0,
            refEarned: 0,
            referredBy: ''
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

loadDbFromDisk();

async function sendTg(chatId, text, replyMarkup = null) {
  if (!BOT_TOKEN || !chatId) return null;
  try {
    const payload = { chat_id: chatId, text, parse_mode: 'HTML' };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    const resp = await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return await resp.json();
  } catch (err) {
    console.error('Telegram yuborish xatosi:', err.message);
    return null;
  }
}

async function notifyAdmin(text) {
  const targets = [];
  if (ADMIN_CHAT_ID) targets.push(ADMIN_CHAT_ID);
  if (!targets.includes('@frentmarket')) targets.push('@frentmarket');
  for (const t of targets) {
    await sendTg(t, text);
  }
}

async function setupBotMenuAndWebhook() {
  if (!BOT_TOKEN) return;
  try {
    if (APP_URL) {
      const cleanUrl = APP_URL.replace(/\/+$/, '') + '/bot/webhook';
      await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/setWebhook?url=' + encodeURIComponent(cleanUrl));
      await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/setChatMenuButton', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          menu_button: {
            type: 'web_app',
            text: 'Bozor',
            web_app: { url: APP_URL.replace(/\/+$/, '') }
          }
        })
      });
    }
  } catch (err) {
    console.error('Webhook/Menu xatosi:', err.message);
  }
}

app.post('/bot/webhook', async (req, res) => {
  try {
    const update = req.body || {};
    const msg = update.message || update.edited_message;
    if (msg && msg.text && msg.chat) {
      const chatId = msg.chat.id;
      const text = msg.text.trim();
      if (text.startsWith('/start')) {
        const parts = text.split(' ');
        const startParam = parts[1] || '';
        const from = msg.from || {};
        const fullName = [from.first_name, from.last_name].filter(Boolean).join(' ') || 'Foydalanuvchi';
        getUser(from.id || chatId, fullName, from.username || '', startParam);

        const baseUrl = APP_URL ? APP_URL.replace(/\/+$/, '') : '';
        const webAppUrl = baseUrl ? (baseUrl + (startParam ? ('?startapp=' + encodeURIComponent(startParam)) : '')) : '';
        const markup = webAppUrl
          ? {
              inline_keyboard: [
                [{ text: '💎 FRENT Marketni Ochish', web_app: { url: webAppUrl } }],
                [
                  { text: '⭐ Stars & Premium', web_app: { url: baseUrl + '?tab=stars' } },
                  { text: "👥 Do'stlar (10%)", web_app: { url: baseUrl + '?tab=friends' } }
                ]
              ]
            }
          : null;

        await sendTg(
          chatId,
          "👋 <b>Salom! FRENT Market</b>\n\nNFT Gift, @username va +888 raqamlarni 1–30 kunga qulay ijaraga oling.\n⚠️ <i>To'lovlar qaytarilmaydi (No refund).</i>",
          markup
        );
      }
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('Webhook xatosi:', err.message);
    res.status(500).json({ ok: false });
  }
});

let cachedCatalog = [];
let isFetching = false;

function normalizeMarketappItem(raw, category, idx) {
  const nft = raw.nft || raw.item || raw.asset || raw;
  const meta = nft.metadata || raw.metadata || {};
  const addr = nft.nft_address || nft.address || raw.nft_address || raw.address || raw.item_address || '';
  const name = raw.nft_name || nft.name || raw.name || meta.name || ('Gift #' + (raw.id || idx + 1));
  const rawPrice = raw.price_per_day ?? raw.daily_price ?? raw.min_price ?? raw.price ?? raw.rent_price ?? 0;
  let tonPerDay = Number(rawPrice) || 0;
  if (tonPerDay > 10000) tonPerDay = tonPerDay / 1e9;
  if (tonPerDay <= 0) tonPerDay = 0.005;
  const minSec = Number(raw.min_duration || raw.min_days || 86400);
  const maxSec = Number(raw.max_duration || raw.max_days || 2592000);
  const minDays = Math.max(1, minSec > 1000 ? Math.round(minSec / 86400) : minSec);
  const maxDays = Math.max(minDays, maxSec > 1000 ? Math.round(maxSec / 86400) : maxSec);
  const img = raw.image_url || raw.preview_url || nft.image || meta.image || '';
  return {
    id: String(addr || raw.id || (category + '_' + idx)),
    address: addr,
    name,
    category,
    tonPerDay,
    uzsPerDay: Math.round(tonPerDay * db.rateUzs),
    minDays,
    maxDays,
    img
  };
}

async function fetchAllPagesForCategory(endpoint, category) {
  const results = [];
  const seen = new Set();
  let cursor = '';
  let pageCount = 0;
  while (pageCount < 40) {
    try {
      const url = new URL('https://api.marketapp.org' + endpoint);
      url.searchParams.set('limit', '100');
      if (cursor) url.searchParams.set('cursor', cursor);
      const cleanToken = MARKETAPP_TOKEN.replace(/^Bearer\s+/i, '').trim();
      const resp = await fetch(url.toString(), {
        headers: { Authorization: cleanToken, Accept: 'application/json' }
      });
      if (!resp.ok) break;
      const data = await resp.json();
      const list = Array.isArray(data) ? data : (data.items || data.results || data.data || data.nfts || []);
      if (!Array.isArray(list) || list.length === 0) break;
      let added = 0;
      list.forEach((raw, idx) => {
        const item = normalizeMarketappItem(raw, category, results.length + idx);
        if (!seen.has(item.id)) {
          seen.add(item.id);
          results.push(item);
          added++;
        }
      });
      const nextCursor = (!Array.isArray(data) && data && typeof data.cursor === 'string') ? data.cursor : '';
      if (added === 0 || !nextCursor || nextCursor === 'string' || nextCursor === cursor) break;
      cursor = nextCursor;
      pageCount++;
    } catch (err) {
      break;
    }
  }
  return results;
}

async function refreshMarketappCatalog() {
  if (isFetching || !MARKETAPP_TOKEN) return;
  isFetching = true;
  try {
    const [gifts, usernames, numbers] = await Promise.all([
      fetchAllPagesForCategory('/v1/rent/gifts/', 'gifts'),
      fetchAllPagesForCategory('/v1/rent/usernames/', 'usernames'),
      fetchAllPagesForCategory('/v1/rent/numbers/', 'numbers')
    ]);
    const merged = [...gifts, ...usernames, ...numbers];
    if (merged.length > 0) cachedCatalog = merged;
  } finally {
    isFetching = false;
  }
}

app.get('/api/catalog', async (req, res) => {
  if (cachedCatalog.length === 0 && !isFetching) await refreshMarketappCatalog();
  const cat = (req.query.category || 'all').toLowerCase();
  const q = (req.query.q || '').trim().toLowerCase();
  let list = cachedCatalog.slice();
  if (cat !== 'all') list = list.filter(x => x.category === cat);
  if (q) list = list.filter(x => x.name.toLowerCase().includes(q));
  res.json({ ok: true, items: list, total: list.length });
});

app.get('/api/user/:id', (req, res) => {
  const u = getUser(req.params.id, req.query.name || '', req.query.username || '', req.query.ref || '');
  res.json({ ok: true, user: u, rateUzs: db.rateUzs, serviceFeeUzs: db.serviceFeeUzs });
});

app.post('/api/topup/request', async (req, res) => {
  try {
    const { userId, amountUzs } = req.body || {};
    const amount = Number(amountUzs || 0);
    if (!userId || amount < 1000) return res.status(400).json({ ok: false, error: "Minimal summa 1 000 so'm" });
    const u = getUser(userId);
    const orderId = 'TOP_' + Date.now();
    db.topups.push({ id: orderId, userId: u.id, amountUzs: amount, status: 'pending', createdAt: Date.now() });
    saveDb();
    await notifyAdmin(`💳 <b>Yangi balans to'ldirish so'rovi</b>\n🆔 Buyurtma: <code>${orderId}</code>\n👤 User: ${u.name} (${u.username ? '@' + u.username : u.id})\n💰 Summa: <b>${amount.toLocaleString('uz-UZ')} so'm</b>`);
    res.json({ ok: true, orderId, amountUzs: amount });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/order/create', async (req, res) => {
  try {
    const { userId, type, target, months, stars, priceUzs } = req.body || {};
    const u = getUser(userId);
    const cost = Number(priceUzs || 0);
    if (!cost || cost <= 0) return res.status(400).json({ ok: false, error: "Noto'g'ri summa" });
    if (u.balance < cost) {
      return res.status(400).json({ ok: false, error: `Balans yetarli emas: yana ${(cost - u.balance).toLocaleString('uz-UZ')} so'm kerak` });
    }
    u.balance -= cost;
    u.totalSpent += cost;
    if (u.referredBy && db.users[u.referredBy]) {
      const cashback = Math.round(cost * 0.10);
      db.users[u.referredBy].balance += cashback;
      db.users[u.referredBy].refEarned += cashback;
    }
    const order = { id: 'ORD_' + Date.now(), userId: u.id, type: type || 'premium', target: target || '', months: months || null, stars: stars || null, priceUzs: cost, createdAt: Date.now() };
    db.orders.unshift(order);
    saveDb();
    if (String(type) === 'premium' && Number(months) === 1) {
      await notifyAdmin(`💎 <b>1 oylik Telegram Premium buyurtmasi!</b>\n👤 User: ${u.name} (${u.username ? '@' + u.username : u.id})\n🎯 Qabul qiluvchi: <code>${target || 'ko\'rsatilmagan'}</code>\n💰 Summa: <b>${cost.toLocaleString('uz-UZ')} so'm</b>\nℹ️ <i>Profilga kirish orqali ulanadi (hadya emas).</i>`);
    } else {
      await notifyAdmin(`🛒 <b>Yangi buyurtma (${type || 'service'})</b>\n👤 User: ${u.name} (${u.username ? '@' + u.username : u.id})\n🎯 Manzil: <code>${target || '-'}</code>\n💰 Summa: <b>${cost.toLocaleString('uz-UZ')} so'm</b>`);
    }
    res.json({ ok: true, order, user: u });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/rent', (req, res) => {
  try {
    const { userId, itemId, days } = req.body || {};
    const u = getUser(userId);
    const d = Math.max(1, Number(days || 1));
    const item = cachedCatalog.find(x => x.id === String(itemId));
    if (!item) return res.status(404).json({ ok: false, error: 'NFT topilmadi' });
    const totalCost = item.uzsPerDay * d + db.serviceFeeUzs;
    if (u.balance < totalCost) return res.status(400).json({ ok: false, error: 'Balans yetarli emas' });
    u.balance -= totalCost;
    u.totalSpent += totalCost;
    u.rentCount += 1;
    if (u.referredBy && db.users[u.referredBy]) {
      const cashback = Math.round(totalCost * 0.10);
      db.users[u.referredBy].balance += cashback;
      db.users[u.referredBy].refEarned += cashback;
    }
    const rental = { id: 'RNT_' + Date.now(), userId: u.id, itemId: item.id, name: item.name, days: d, totalCost, createdAt: Date.now() };
    db.rentals.unshift(rental);
    saveDb();
    res.json({ ok: true, rental, user: u });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.listen(PORT, async () => {
  console.log('FRENT Market v12 running on port', PORT);
  await loadDbFromRedis();
  await setupBotMenuAndWebhook();
  setTimeout(() => { refreshMarketappCatalog(); }, 1500);
});