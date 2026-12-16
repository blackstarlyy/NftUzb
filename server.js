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
const CARD_NUMBER = (process.env.CARD_NUMBER || '9860 0101 2345 6789').trim();
const CARD_HOLDER = (process.env.CARD_HOLDER || 'FRENT MARKET').trim();
const DB_FILE = path.join(__dirname, 'db.json');

let db = {
  users: {},
  topups: [],
  rentals: [],
  rateUzs: 46000,
  serviceFeeUzs: 2000
};

function loadDb() {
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

function saveDb() {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
  } catch (err) {
    console.error('DB saqlash xatosi:', err.message);
  }
}

function getUser(id, name = '', username = '', ref = '') {
  const uid = String(id || 'guest_user');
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
    saveDb();
  } else {
    if (name && db.users[uid].name === 'Foydalanuvchi') db.users[uid].name = name;
    if (username) db.users[uid].username = username;
  }
  return db.users[uid];
}

loadDb();

async function sendTg(chatId, text, replyMarkup = null) {
  if (!BOT_TOKEN || !chatId) return null;
  try {
    const payload = {
      chat_id: chatId,
      text,
      parse_mode: 'HTML'
    };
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

async function setupBotWebhook() {
  if (!BOT_TOKEN || !APP_URL) {
    return { ok: false, reason: 'BOT_TOKEN yoki APP_URL topilmadi' };
  }
  try {
    const cleanUrl = APP_URL.replace(/\/+$/, '') + '/bot/webhook';
    const resp = await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/setWebhook?url=' + encodeURIComponent(cleanUrl));
    return await resp.json();
  } catch (err) {
    return { ok: false, error: err.message };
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

        const webAppUrl = APP_URL ? APP_URL.replace(/\/+$/, '') + (startParam ? ('?startapp=' + encodeURIComponent(startParam)) : '') : '';
        const markup = webAppUrl
          ? { inline_keyboard: [[{ text: '🚀 FRENT Marketni Ochish', web_app: { url: webAppUrl } }]] }
          : null;

        await sendTg(
          chatId,
          '👋 <b>Xush kelibsiz, FRENT Market!</b>\n\nNFT Gift, @username va +888 raqamlarni 1–30 kunga qulay ijaraga oling.',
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

app.get('/api/set-webhook', async (req, res) => {
  const result = await setupBotWebhook();
  res.json({ appUrl: APP_URL, webhook: result });
});

let cachedCatalog = [];
let isFetching = false;
let lastMarketappDebug = { status: null, error: '', count: 0, bodyPreview: '' };

function buildNftImageUrl(name, category) {
  const clean = String(name || '').trim();
  if (category === 'gifts' && clean.includes('#')) {
    const parts = clean.split('#');
    const slug = parts[0].toLowerCase().replace(/[^a-z0-9]/g, '');
    const num = (parts[1] || '').replace(/[^0-9]/g, '');
    if (slug && num) {
      return 'https://nft.fragment.com/gift/' + slug + '-' + num + '.medium.jpg';
    }
  }
  if (category === 'usernames') {
    const uname = clean.replace(/^@+/, '').toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (uname) {
      return 'https://nft.fragment.com/username/' + uname + '.webp';
    }
  }
  return '';
}

function buildNftAnimUrl(name, category) {
  const clean = String(name || '').trim();
  if (category === 'gifts' && clean.includes('#')) {
    const parts = clean.split('#');
    const slug = parts[0].toLowerCase().replace(/[^a-z0-9]/g, '');
    const num = (parts[1] || '').replace(/[^0-9]/g, '');
    if (slug && num) {
      return 'https://nft.fragment.com/gift/' + slug + '-' + num + '.large.jpg';
    }
  }
  return buildNftImageUrl(name, category);
}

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

  const attrs = Array.isArray(raw.attributes || nft.attributes) ? (raw.attributes || nft.attributes) : [];
  const attrMap = {};
  attrs.forEach(a => {
    if (a && a.trait_type && a.value) attrMap[String(a.trait_type)] = String(a.value);
  });

  const clean = String(name || '').trim();
  let lottieUrl = '';
  if (category === 'gifts' && clean.includes('#')) {
    const parts = clean.split('#');
    const slug = parts[0].toLowerCase().replace(/[^a-z0-9]/g, '');
    const num = (parts[1] || '').replace(/[^0-9]/g, '');
    if (slug && num) {
      lottieUrl = 'https://nft.fragment.com/gift/' + slug + '-' + num + '.lottie.json';
    }
  }

  const img = raw.image_url || raw.preview_url || nft.image || meta.image || buildNftImageUrl(name, category);
  const animImg = buildNftAnimUrl(name, category) || img;
  return {
    id: String(addr || raw.id || (category + '_' + idx)),
    address: addr,
    name,
    category,
    tonPerDay,
    uzsPerDay: Math.round(tonPerDay * db.rateUzs),
    minDays,
    maxDays,
    attrs: attrMap,
    lottieUrl,
    img,
    animImg
  };
}

async function requestMarketappUrl(targetUrl) {
  const cleanToken = MARKETAPP_TOKEN.replace(/^Bearer\s+/i, '').trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    return await fetch(targetUrl, {
      signal: controller.signal,
      headers: {
        Authorization: cleanToken,
        Accept: 'application/json'
      }
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAllPagesForCategory(endpoint, category) {
  const results = [];
  const seen = new Set();
  let cursor = '';
  let pageCount = 0;

  while (pageCount < 45) {
    try {
      const url = new URL('https://api.marketapp.org' + endpoint);
      url.searchParams.set('limit', '100');
      if (cursor) url.searchParams.set('cursor', cursor);

      const resp = await requestMarketappUrl(url.toString());
      if (pageCount === 0) lastMarketappDebug.status = resp.status;
      if (!resp.ok) {
        const txt = await resp.text().catch(() => '');
        if (pageCount === 0) {
          lastMarketappDebug.error = 'HTTP ' + resp.status;
          lastMarketappDebug.bodyPreview = txt.slice(0, 180);
        }
        break;
      }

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
      if (pageCount === 0) lastMarketappDebug.error = err.message;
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
    if (merged.length > 0) {
      cachedCatalog = merged;
      lastMarketappDebug.count = merged.length;
      lastMarketappDebug.error = '';
    }
  } catch (err) {
    lastMarketappDebug.error = err.message;
  } finally {
    isFetching = false;
  }
}

app.get('/api/catalog', (req, res) => {
  if (cachedCatalog.length === 0 && !isFetching) {
    refreshMarketappCatalog();
  }
  const cat = (req.query.category || 'all').toLowerCase();
  const q = (req.query.q || '').trim().toLowerCase();
  let list = cachedCatalog.slice();
  if (cat !== 'all') list = list.filter(x => x.category === cat);
  if (q) list = list.filter(x => x.name.toLowerCase().includes(q));
  res.json({ ok: true, isFetching, items: list, total: list.length });
});

app.get('/api/debug-stats', (req, res) => {
  res.json({
    ok: true,
    version: 'v13-full',
    totalCached: cachedCatalog.length,
    isFetching,
    hasMarketappToken: Boolean(MARKETAPP_TOKEN),
    hasBotToken: Boolean(BOT_TOKEN),
    appUrl: APP_URL,
    lastMarketappDebug
  });
});

app.get('/api/user/:id', (req, res) => {
  const u = getUser(req.params.id, req.query.name || '', req.query.username || '', req.query.ref || '');
  res.json({
    ok: true,
    user: u,
    rateUzs: db.rateUzs,
    serviceFeeUzs: db.serviceFeeUzs,
    cardNumber: CARD_NUMBER,
    cardHolder: CARD_HOLDER,
    topups: db.topups.filter(t => t.userId === u.id).slice(-10).reverse(),
    rentals: db.rentals.filter(r => r.userId === u.id).slice(0, 20)
  });
});

app.post('/api/topup/request', async (req, res) => {
  try {
    const { userId, amountUzs, method } = req.body || {};
    const amount = Number(amountUzs || 0);
    if (!userId || amount < 10000) {
      return res.status(400).json({ ok: false, error: "Minimal summa 10 000 so'm" });
    }
    const u = getUser(userId);
    const orderId = 'TOP_' + Date.now();
    const record = {
      id: orderId,
      userId: u.id,
      userName: u.name,
      amountUzs: amount,
      method: method || 'Karta (UZCARD / HUMO)',
      status: 'pending',
      createdAt: Date.now()
    };
    db.topups.push(record);
    saveDb();

    if (ADMIN_CHAT_ID) {
      await sendTg(
        ADMIN_CHAT_ID,
        '💳 <b>Yangi balans to\'ldirish so\'rovi</b>\n\n' +
        '👤 Foydalanuvchi: ' + u.name + ' (<code>' + u.id + '</code>)\n' +
        '💰 Summa: <b>' + amount.toLocaleString('uz-UZ') + ' so\'m</b>\n' +
        '🆔 Buyurtma: <code>' + orderId + '</code>'
      );
    }

    res.json({ ok: true, orderId, amountUzs: amount, cardNumber: CARD_NUMBER, cardHolder: CARD_HOLDER });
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

    const rentCost = item.uzsPerDay * d;
    const totalCost = rentCost + db.serviceFeeUzs;
    if (u.balance < totalCost) {
      return res.status(400).json({ ok: false, error: 'Balans yetarli emas (' + totalCost.toLocaleString('uz-UZ') + " so'm kerak)" });
    }

    u.balance -= totalCost;
    u.totalSpent += totalCost;
    u.rentCount += 1;

    if (u.referredBy && db.users[u.referredBy]) {
      const cashback = Math.round(totalCost * 0.05);
      db.users[u.referredBy].balance += cashback;
      db.users[u.referredBy].refEarned += cashback;
    }

    const rental = {
      id: 'RNT_' + Date.now(),
      userId: u.id,
      itemId: item.id,
      name: item.name,
      days: d,
      totalCost,
      createdAt: Date.now()
    };
    db.rentals.unshift(rental);
    saveDb();

    res.json({ ok: true, rental, user: u });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.listen(PORT, () => {
  console.log('FRENT Market v13 running on port', PORT);
  setupBotWebhook();
  setTimeout(() => {
    refreshMarketappCatalog();
  }, 1500);
});