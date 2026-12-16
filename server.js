const express = require('express');
const fs = require('fs');
const path = require('path');
const fetch = require('node-fetch');

const app = express();
app.use(express.json());
app.use(express.static(__dirname));

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const BOT_USERNAME = process.env.BOT_USERNAME || 'NftUzb_bot';
const ADMIN_CHAT_ID = process.env.ADMIN_CHAT_ID || '6813493541';
const CARD_NUMBER = process.env.CARD_NUMBER || '5614 6820 0349 5852';
const CARD_HOLDER = process.env.CARD_HOLDER || 'FRENT MARKET UZ';
const MARKETAPP_TOKEN = process.env.MARKETAPP_TOKEN || '';
const REF_CASHBACK_PERCENT = 5;
const DB_FILE = path.join(__dirname, 'db.json');

let db = { users: {}, topups: [], rentals: [], rateUzs: 46000, serviceFeeUzs: 2000 };
async function sendTg(chatId, text, replyMarkup = null) {
  if (!BOT_TOKEN || !chatId) return;
  try {
    const body = { chat_id: chatId, text, parse_mode: 'HTML' };
    if (replyMarkup) body.reply_markup = replyMarkup;
    await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  } catch (e) {}
}

const APP_URL = process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || '';

app.post('/bot/webhook', async (req, res) => {
  res.sendStatus(200);
  try {
    const msg = req.body && (req.body.message || req.body.edited_message);
    if (!msg || !msg.chat || !msg.text) return;
    const chatId = msg.chat.id;
    const text = msg.text.trim();
    if (text.startsWith('/start')) {
      const refPart = text.split(' ')[1] || '';
      const webUrl = APP_URL ? (APP_URL + (refPart ? ('?ref=' + encodeURIComponent(refPart)) : '')) : '';
      const markup = webUrl ? {
        inline_keyboard: [[{ text: '🚀 FRENT Marketni Ochish', web_app: { url: webUrl } }]]
      } : undefined;
      await sendTg(
        chatId,
        '👋 <b>Xush kelibsiz, FRENT Market!</b>\n\n💎 Telegram Gift, @username va +888 raqamlarni 1–30 kunga ijaraga oling.\n🎁 Do‘stlarni taklif qiling va <b>5% Cashback</b> oling!',
        markup
      );
    }
  } catch (e) {}
});

async function setupBotWebhook() {
  if (!BOT_TOKEN || !APP_URL) return;
  try {
    await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/setWebhook?url=' + encodeURIComponent(APP_URL + '/bot/webhook'));
  } catch (e) {}
}

function normalizeMarketappItem(raw, category, idx) {
  const nft = raw.nft || raw.item || raw.asset || raw;
  const meta = nft.metadata || raw.metadata || {};

  const addr =
    nft.address ||
    raw.nft_address ||
    raw.address ||
    raw.item_address ||
    (typeof nft.id === 'string' && nft.id.length > 20 ? nft.id : '') ||
    '';

  let rawPrice = raw.price_per_day ?? raw.daily_price ?? raw.min_price ?? raw.price ?? raw.rent_price ?? 0;
  let tonPerDay = Number(rawPrice);
  if (tonPerDay > 10000) tonPerDay = tonPerDay / 1e9;
  if (!tonPerDay || isNaN(tonPerDay) || tonPerDay <= 0) tonPerDay = 0.15;

  let rawMin = Number(raw.min_duration || raw.min_days || 86400);
  let rawMax = Number(raw.max_duration || raw.max_days || 2592000);
  let minDays = rawMin > 365 ? Math.max(1, Math.round(rawMin / 86400)) : Math.max(1, rawMin);
  let maxDays = rawMax > 365 ? Math.min(30, Math.round(rawMax / 86400)) : Math.min(30, rawMax);
  if (maxDays < minDays) maxDays = 30;

  let title = nft.name || meta.name || raw.name || raw.title || '';
  let collection = nft.collection_name || (nft.collection && nft.collection.name) || raw.collection_name || '';
  let num = nft.number || nft.index || raw.number || '';

  if (!title && collection && num) title = collection + ' #' + num;
  if (!title && raw.username) title = raw.username.startsWith('@') ? raw.username : '@' + raw.username;
  if (!title && raw.phone) title = raw.phone;
  if (!title) title = category === 'username' ? '@telegram_nft' : category === 'number' ? '+888 0000' : 'Gift #' + (idx + 1);

  let img =
    nft.preview_url ||
    nft.image_url ||
    nft.image ||
    meta.image ||
    meta.preview ||
    raw.preview_url ||
    raw.image_url ||
    raw.image ||
    '';
  if (img && img.startsWith('ipfs://')) img = img.replace('ipfs://', 'https://ipfs.io/ipfs/');

  // Gift ismi "Plush Pepe #123" seklindeyse Fragment CDN gorselini yedek olarak olustur
  if (!img && category === 'gift' && title.includes('#')) {
    const parts = title.split('#');
    const gName = parts[0].trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    const gNum = parts[1].trim().replace(/[^0-9]/g, '');
    if (gName && gNum) {
      img = 'https://nft.fragment.com/gift/' + gName + '-' + gNum + '.medium.jpg';
    }
  }

  return {
    id: String(raw.id || addr || ('mapp_' + category + '_' + idx)),
    address: addr,
    category,
    name: title.replace(/^Telegram Gift\s*[·-]\s*/i, ''),
    collection: collection || (category === 'gift' ? 'Telegram Gift' : category === 'username' ? 'Fragment Username' : 'Anonymous +888'),
    tonPerDay: Number(tonPerDay.toFixed(4)),
    minDays,
    maxDays,
    img
  };
}

const nftMetaCache = {};
async function enrichNftMetadata(items) {
  const targets = items.filter(x => x.address && !nftMetaCache[x.address.toLowerCase()]);
  for (let i = 0; i < targets.length; i += 100) {
    const chunk = targets.slice(i, i + 100);
    try {
      const resp = await fetch('https://tonapi.io/v2/nfts/_bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
app.listen(PORT, () => {
  console.log('FRENT Market v10 running on ' + PORT);
  setupBotWebhook();
});
      if (!resp.ok) continue;
      const data = await resp.json();
      (data.nft_items || []).forEach(info => {
        const meta = info.metadata || {};
        const previews = info.previews || [];
        const bestImg =
          (previews.find(p => p.resolution === '500x500') || previews[previews.length - 1] || {}).url ||
          info.image ||
          meta.image ||
          '';
        const keys = [info.address, info.raw_address].filter(Boolean).map(k => k.toLowerCase());
        keys.forEach(k => {
          nftMetaCache[k] = {
            name: meta.name || info.name || '',
            collection: (info.collection && info.collection.name) || '',
            img: bestImg
          };
        });
      });
    } catch (e) {}
  }

  items.forEach(item => {
    const c = nftMetaCache[(item.address || '').toLowerCase()];
    if (c) {
      if (c.name && !c.name.startsWith('Telegram Gift #')) item.name = c.name;
      if (c.collection) item.collection = c.collection;
      if (c.img) item.img = c.img;
    }
  });
}

let cachedCatalog = [];
let isFetching = false;

async function fetchAllPagesForCategory(endpoint, category) {
  const results = [];
  const seen = new Set();
  let page = 1;
  let cursor = '';

  while (page <= 150) {
    try {
      const url = new URL('https://api.marketapp.org' + endpoint);
      url.searchParams.set('limit', '30');
      url.searchParams.set('page', String(page));
      if (cursor) url.searchParams.set('cursor', cursor);

      const resp = await fetch(url.toString(), {
        headers: { 'Authorization': MARKETAPP_TOKEN, 'Accept': 'application/json' },
        timeout: 10000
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

      if (added === 0) break;
      cursor = data.next_cursor || data.cursor || '';
      if (list.length < 15 && !cursor) break;
      page++;
    } catch (e) {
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
      fetchAllPagesForCategory('/v1/rent/gifts/', 'gift'),
      fetchAllPagesForCategory('/v1/rent/usernames/', 'username'),
      fetchAllPagesForCategory('/v1/rent/numbers/', 'number')
    ]);
    const combined = [...gifts, ...usernames, ...numbers];
    if (combined.length > 0) {
      await enrichNftMetadata(combined);
      cachedCatalog = combined;
    }
  } finally {
    isFetching = false;
  }
}

refreshMarketappCatalog();
setInterval(refreshMarketappCatalog, 180000);

app.get('/api/nfts', async (req, res) => {
  if (cachedCatalog.length === 0 && !isFetching) await refreshMarketappCatalog();
  const items = cachedCatalog.map(item => ({
    ...item,
    uzsPerDay: Math.round(item.tonPerDay * db.rateUzs)
  }));
  res.json({ ok: true, total: items.length, rateUzs: db.rateUzs, serviceFeeUzs: db.serviceFeeUzs, items });
});

// Canli deploy ve katalog durumunu hizlica kontrol etmek icin test ucu
app.get('/api/debug-stats', (req, res) => {
  res.json({
    ok: true,
    version: 'v10-debug',
    totalCached: cachedCatalog.length,
    isFetching,
    hasMarketappToken: Boolean(MARKETAPP_TOKEN),
    hasBotToken: Boolean(BOT_TOKEN),
    sampleWithImg: cachedCatalog.filter(x => x.img).slice(0, 5)
  });
});

app.get('/api/user/:id', (req, res) => {
  const u = getUser(req.params.id, req.query.name, req.query.username, req.query.ref);
  const myRentals = db.rentals.filter(r => r.userId === u.id);
  res.json({
    ok: true,
    user: u,
    rentals: myRentals,
    referral: {
      link: 'https://t.me/' + BOT_USERNAME + '?start=ref_' + u.id,
      percent: REF_CASHBACK_PERCENT,
      count: u.refCount || 0,
      earned: u.refEarned || 0
    },
    card: { number: CARD_NUMBER, holder: CARD_HOLDER }
  });
});

app.post('/api/topup/create', (req, res) => {
  const { userId, userName, amount } = req.body;
  const base = Number(amount);
  if (!base || base < 10000) return res.status(400).json({ ok: false, error: "Minimal 10 000 so'm" });
  const u = getUser(userId, userName);
  const exactAmount = base + Math.floor(101 + Math.random() * 890);
  const order = { id: 'TOP_' + Date.now(), userId: u.id, userName: u.name, baseAmount: base, exactAmount, status: 'pending', createdAt: Date.now() };
  db.topups.unshift(order);
  saveDb();
  res.json({ ok: true, order, card: { number: CARD_NUMBER, holder: CARD_HOLDER } });
});

app.post('/api/admin/credit-topup', async (req, res) => {
  const { userId, amount } = req.body;
  const u = getUser(userId);
  const amt = Number(amount) || 0;
  u.balance += amt;

  if (u.referredBy && db.users[u.referredBy]) {
    const bonus = Math.round((amt * REF_CASHBACK_PERCENT) / 100);
    if (bonus > 0) {
      db.users[u.referredBy].balance += bonus;
      db.users[u.referredBy].refEarned = (db.users[u.referredBy].refEarned || 0) + bonus;
      await sendTg(u.referredBy, '🎁 <b>Referal Cashback!</b>\nDo\'stingiz hisobini to\'ldirdi va sizga <b>+' + bonus.toLocaleString() + " so'm</b> (5%) cashback berildi!");
    }
  }
  saveDb();
  res.json({ ok: true, balance: u.balance });
});

app.post('/api/rent/create', async (req, res) => {
  const { userId, userName, nftId, days } = req.body;
  const u = getUser(userId, userName);
  const nft = cachedCatalog.find(x => x.id === nftId);
  if (!nft) return res.status(404).json({ ok: false, error: 'NFT topilmadi' });

  const d = Math.max(nft.minDays, Math.min(nft.maxDays, Number(days) || 1));
  const totalUzs = (Math.round(nft.tonPerDay * db.rateUzs) * d) + db.serviceFeeUzs;
  if (u.balance < totalUzs) return res.status(400).json({ ok: false, error: 'Balans yetarli emas' });

  u.balance -= totalUzs;
  u.totalSpent = (u.totalSpent || 0) + totalUzs;
  u.rentCount = (u.rentCount || 0) + 1;

  const rental = {
    id: 'RNT_' + Date.now(),
    userId: u.id,
    userName: u.name,
    nftId: nft.id,
    nftAddress: nft.address,
    nftName: nft.name,
    nftImg: nft.img,
    days: d,
    tonTotal: Number((nft.tonPerDay * d).toFixed(4)),
    totalUzs,
    status: 'awaiting_fragment',
    createdAt: Date.now()
  };
  db.rentals.unshift(rental);
  saveDb();

  await sendTg(ADMIN_CHAT_ID, '💎 <b>Yangi Ijara!</b>\n👤 ' + u.name + '\n🎁 <b>' + nft.name + '</b> (' + d + ' kun)\n💰 ' + totalUzs.toLocaleString() + " so'm");
  res.json({ ok: true, rental, balance: u.balance });
});

app.post('/api/rent/connect-ton', async (req, res) => {
  const { rentalId, tcUrl } = req.body;
  const r = db.rentals.find(x => x.id === rentalId);
  if (!r) return res.status(404).json({ ok: false, error: 'Ijara topilmadi' });
  r.tcUrl = tcUrl;
  r.status = 'active';
  saveDb();

  try {
    await fetch('https://api.marketapp.org/v1/rent/connect/', {
      method: 'POST',
      headers: { 'Authorization': MARKETAPP_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ nft_address: r.nftAddress || r.nftId, days: r.days, tonconnect_url: tcUrl })
    });
  } catch (e) {}

  await sendTg(ADMIN_CHAT_ID, '🔗 <b>Fragment Connect TON!</b>\n🎁 ' + r.nftName + ' (' + r.days + ' kun)\n👤 ' + r.userName + '\n<code>' + tcUrl + '</code>');
  res.json({ ok: true, rental: r });
});

app.listen(PORT, () => console.log('FRENT Market v10 running on ' + PORT));