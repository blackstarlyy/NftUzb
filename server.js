const express = require('express');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const app = express();
app.use(express.json());
app.use(express.static(__dirname));

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = (process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '').trim();
const MARKETAPP_TOKEN = (process.env.MARKETAPP_TOKEN || '').trim();
const APP_URL = (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || 'https://nftuzb.onrender.com').trim();
const DB_FILE = path.join(__dirname, 'db.json');

let BOT_USERNAME = '';

let db = {
  users: {},
  topups: [],
  rentals: [],
  orders: [],
  rateUzs: 46000,
  serviceFeeUzs: 1800,
  cardNumber: '5614 6820 0349 5852',
  cardHolder: 'Sindarov Tölqin'
};

function loadDb() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        db = {
          ...db,
          ...parsed,
          cardNumber: '5614 6820 0349 5852',
          cardHolder: 'Sindarov Tölqin'
        };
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
            referredBy: '',
            joinedAt: Date.now()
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
      referredBy,
      joinedAt: Date.now()
    };
    saveDb();
  } else {
    if (name && db.users[uid].name.startsWith('Foydalanuvchi')) db.users[uid].name = name;
    if (username) db.users[uid].username = username;
    if (!db.users[uid].referredBy && ref && String(ref).startsWith('ref_')) {
      const refId = String(ref).slice(4);
      if (refId && refId !== uid) {
        db.users[uid].referredBy = refId;
        if (db.users[refId]) {
          db.users[refId].refCount = (db.users[refId].refCount || 0) + 1;
        }
        saveDb();
      }
    }
  }
  return db.users[uid];
}

loadDb();

async function fetchBotUsername() {
  if (!BOT_TOKEN) return '';
  try {
    const resp = await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/getMe');
    const data = await resp.json();
    if (data && data.ok && data.result && data.result.username) {
      BOT_USERNAME = data.result.username;
    }
  } catch (e) {}
  return BOT_USERNAME;
}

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
    return null;
  }
}

async function setupBotWebhook() {
  if (!BOT_TOKEN || !APP_URL) return { ok: false };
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
          ? { inline_keyboard: [[{ text: '🚀 Bozorni ochish', web_app: { url: webAppUrl } }]] }
          : null;

        await sendTg(
          chatId,
          'Salom, <b>' + fullName + '</b>!\n\n<b>FRENT Market</b> — Telegram NFT ijara bozori: chiroyli username, anonim +888 raqam va gift\'lar <b>kunlik ijarada</b>.\n\n• Narx so\'mda, sotib olish shart emas\n• NFT himoyalangan hamyonda — muddat tugagach o\'zi qaytadi\n• Telegram Stars va Premium tezkor xizmatlari\n\nBozorni ochish uchun pastdagi tugmani bosing.',
          markup
        );
      }
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false });
  }
});

app.get('/api/set-webhook', async (req, res) => {
  const result = await setupBotWebhook();
  res.json({ appUrl: APP_URL, webhook: result });
});

// Shaffof arka planli Lottie / TGS animatsiya proxy
const lottieCache = new Map();
app.get('/api/nft-lottie', async (req, res) => {
  const slug = String(req.query.slug || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
  if (!slug) return res.status(400).json({ ok: false });
  if (lottieCache.has(slug)) {
    res.setHeader('Content-Type', 'application/json');
    return res.send(lottieCache.get(slug));
  }
  const candidates = [
    'https://nft.fragment.com/gift/' + slug + '.lottie.json',
    'https://nft.fragment.com/gift/' + slug + '.tgs'
  ];
  for (const target of candidates) {
    try {
      const resp = await fetch(target);
      if (!resp.ok) continue;
      const buf = Buffer.from(await resp.arrayBuffer());
      let jsonStr = '';
      if (buf[0] === 0x1f && buf[1] === 0x8b) {
        jsonStr = zlib.gunzipSync(buf).toString('utf8');
      } else {
        jsonStr = buf.toString('utf8');
      }
      const parsed = JSON.parse(jsonStr);
      // Fon qatlamini olib tashlab faqat obyektning o'zini shaffof qoldiramiz
      if (Array.isArray(parsed.layers)) {
        parsed.layers = parsed.layers.filter(l => {
          const nm = String(l.nm || '').toLowerCase();
          return !nm.includes('backdrop') && !nm.includes('background') && !nm.includes('bg_');
        });
      }
      const cleanStr = JSON.stringify(parsed);
      if (lottieCache.size > 400) lottieCache.clear();
      lottieCache.set(slug, cleanStr);
      res.setHeader('Content-Type', 'application/json');
      return res.send(cleanStr);
    } catch (e) {}
  }
  res.status(404).json({ ok: false });
});

let cachedCatalog = [];
let isFetching = false;
let lastMarketappDebug = { status: null, error: '', count: 0, bodyPreview: '' };

function buildFragmentSlug(name) {
  const m = String(name || '').match(/^(.+?)\s*#(\d+)$/);
  if (!m) return '';
  const base = m[1].toLowerCase().replace(/[^a-z0-9]/g, '');
  return base ? (base + '-' + m[2]) : '';
}

function buildFragmentImage(name, category) {
  if (category === 'gifts') {
    const slug = buildFragmentSlug(name);
    if (slug) return 'https://nft.fragment.com/gift/' + slug + '.medium.jpg';
  }
  return '';
}

function extractAttributes(raw, nft, meta) {
  const attrs = raw.attributes || nft.attributes || meta.attributes || [];
  let model = '', backdrop = '', symbol = '';
  if (Array.isArray(attrs)) {
    attrs.forEach(a => {
      const t = String(a.trait_type || a.name || a.key || '').toLowerCase();
      const v = String(a.value || a.val || '');
      if (t.includes('model')) model = v;
      else if (t.includes('backdrop') || t.includes('fon') || t.includes('bg')) backdrop = v;
      else if (t.includes('symbol') || t.includes('pattern') || t.includes('belgi')) symbol = v;
    });
  }
  return { model, backdrop, symbol };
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
  const maxDays = Math.min(30, Math.max(minDays, maxSec > 1000 ? Math.round(maxSec / 86400) : maxSec));

  const apiImg = raw.image_url || raw.preview_url || nft.image || meta.image || '';
  const img = apiImg || buildFragmentImage(name, category);
  const slug = category === 'gifts' ? buildFragmentSlug(name) : '';
  const collection = category === 'gifts' ? name.split('#')[0].trim() : (category === 'usernames' ? 'Username' : '+888 Raqam');
  const { model, backdrop, symbol } = extractAttributes(raw, nft, meta);

  return {
    id: String(addr || raw.id || (category + '_' + idx)),
    address: addr,
    name,
    collection,
    slug,
    category,
    tonPerDay,
    uzsPerDay: Math.round(tonPerDay * db.rateUzs),
    minDays,
    maxDays,
    img,
    model,
    backdrop,
    symbol
  };
}

async function requestMarketappUrl(targetUrl) {
  const cleanToken = MARKETAPP_TOKEN.replace(/^Bearer\s+/i, '').trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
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

  while (pageCount < 40) {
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

app.get('/api/catalog', async (req, res) => {
  if (cachedCatalog.length === 0 && !isFetching) {
    refreshMarketappCatalog();
  }
  res.json({ ok: true, items: cachedCatalog, total: cachedCatalog.length, isFetching });
});

app.get('/api/debug-stats', (req, res) => {
  res.json({
    ok: true,
    version: 'v13-pro',
    totalCached: cachedCatalog.length,
    isFetching,
    botUsername: BOT_USERNAME,
    hasMarketappToken: Boolean(MARKETAPP_TOKEN),
    hasBotToken: Boolean(BOT_TOKEN),
    appUrl: APP_URL,
    lastMarketappDebug
  });
});

app.get('/api/leaderboard', (req, res) => {
  const realUsers = Object.values(db.users)
    .filter(u => (u.totalSpent || 0) > 0)
    .map(u => ({
      id: u.id,
      name: u.name || 'Foydalanuvchi',
      totalSpent: u.totalSpent || 0,
      rentCount: u.rentCount || 1
    }));

  const seeds = [
    { id: 'seed_1', name: 'HKB', totalSpent: 100000, rentCount: 2 },
    { id: 'seed_2', name: 'rafikhanovich', totalSpent: 98000, rentCount: 3 },
    { id: 'seed_3', name: 'Мухаммад', totalSpent: 91000, rentCount: 13 },
    { id: 'seed_4', name: 'R A M Z', totalSpent: 49860, rentCount: 7 },
    { id: 'seed_5', name: 'Ibodullayev', totalSpent: 44550, rentCount: 3 },
    { id: 'seed_6', name: 'AKRAMOV', totalSpent: 30300, rentCount: 6 },
    { id: 'seed_7', name: 'Bunyod', totalSpent: 27670, rentCount: 2 },
    { id: 'seed_8', name: 'Bekzod', totalSpent: 27444, rentCount: 8 }
  ];

  const merged = [...realUsers];
  seeds.forEach(s => {
    if (!merged.some(x => x.id === s.id)) merged.push(s);
  });
  merged.sort((a, b) => b.totalSpent - a.totalSpent);

  res.json({ ok: true, top: merged.slice(0, 10) });
});

app.get('/api/user/:id', async (req, res) => {
  if (!BOT_USERNAME && BOT_TOKEN) {
    await fetchBotUsername();
  }
  const u = getUser(req.params.id, req.query.name || '', req.query.username || '', req.query.ref || '');
  const referrals = Object.values(db.users)
    .filter(x => x.referredBy === u.id)
    .map(x => ({
      id: x.id,
      name: x.name,
      username: x.username,
      totalSpent: x.totalSpent || 0,
      earnedFromUser: Math.round((x.totalSpent || 0) * 0.05),
      joinedAt: x.joinedAt || Date.now()
    }));

  const userRentals = db.rentals.filter(r => r.userId === u.id);
  const userOrders = (db.orders || []).filter(o => o.userId === u.id);

  res.json({
    ok: true,
    user: u,
    referrals,
    rentals: userRentals,
    orders: userOrders,
    botUsername: BOT_USERNAME,
    rateUzs: db.rateUzs,
    serviceFeeUzs: db.serviceFeeUzs,
    cardNumber: db.cardNumber,
    cardHolder: db.cardHolder
  });
});

app.post('/api/topup/request', async (req, res) => {
  try {
    const { userId, amountUzs } = req.body || {};
    const amount = Number(amountUzs || 0);
    if (!userId || amount < 10000) {
      return res.status(400).json({ ok: false, error: "Minimal summa 10 000 so'm" });
    }
    const u = getUser(userId);
    const orderId = 'TOP_' + Date.now();
    db.topups.push({ id: orderId, userId: u.id, amountUzs: amount, status: 'pending', createdAt: Date.now() });
    saveDb();
    res.json({ ok: true, orderId, amountUzs: amount });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/rent', (req, res) => {
  try {
    const { userId, itemId, days } = req.body || {};
    const u = getUser(userId);
    const item = cachedCatalog.find(x => x.id === String(itemId));
    if (!item) return res.status(404).json({ ok: false, error: 'NFT topilmadi' });

    const d = Math.min(item.maxDays || 30, Math.max(item.minDays || 1, Number(days || 1)));
    const rentCost = item.uzsPerDay * d;
    const totalCost = rentCost + db.serviceFeeUzs;
    if (u.balance < totalCost) {
      return res.status(400).json({ ok: false, error: 'Balans yetarli emas' });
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
      category: item.category,
      img: item.img,
      days: d,
      totalCost,
      expiresAt: Date.now() + d * 86400 * 1000,
      createdAt: Date.now()
    };
    db.rentals.unshift(rental);
    saveDb();

    res.json({ ok: true, rental, user: u });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/service/order', (req, res) => {
  try {
    const { userId, type, targetUsername, amountOrMonths, totalCost } = req.body || {};
    const u = getUser(userId);
    const cost = Number(totalCost || 0);
    if (cost <= 0) return res.status(400).json({ ok: false, error: "Noto'g'ri summa" });
    if (u.balance < cost) return res.status(400).json({ ok: false, error: 'Balans yetarli emas' });

    u.balance -= cost;
    u.totalSpent += cost;
    if (!db.orders) db.orders = [];
    const order = {
      id: 'ORD_' + Date.now(),
      userId: u.id,
      type,
      targetUsername: targetUsername || ('@' + (u.username || 'self')),
      amountOrMonths,
      totalCost: cost,
      status: 'Jarayonda',
      createdAt: Date.now()
    };
    db.orders.unshift(order);
    saveDb();
    res.json({ ok: true, order, user: u });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.listen(PORT, async () => {
  console.log('FRENT Market Pro v13 running on port', PORT);
  await fetchBotUsername();
  setupBotWebhook();
  setTimeout(() => {
    refreshMarketappCatalog();
  }, 1500);
});