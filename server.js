const express = require('express');
const fs = require('fs');
const path = require('path');
const fetch = require('node-fetch');

const app = express();
app.use(express.json());
app.use(express.static(__dirname));

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN || '8761529246:AAH-cP8d0hU_zT8h_d6xX43K1m9c8J2v5L0';
const ADMIN_CHAT_ID = process.env.ADMIN_CHAT_ID || '6813493541';
const CARD_NUMBER = process.env.CARD_NUMBER || '5614 6820 0349 5852';
const CARD_HOLDER = process.env.CARD_HOLDER || 'FRENT MARKET UZ';
const MARKETAPP_TOKEN = process.env.MARKETAPP_TOKEN || '519901-77de575a8b975de22bcc351d9352f884-1797432613';
const DB_FILE = path.join(__dirname, 'db.json');

let db = { users: {}, topups: [], rentals: [], rateUzs: 46000, serviceFeeUzs: 2000 };
if (fs.existsSync(DB_FILE)) {
  try { db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) }; } catch (e) {}
}
function saveDb() {
  try { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); } catch (e) {}
}

function getUser(id, name = 'Foydalanuvchi', username = '') {
  const uid = String(id || 'guest');
  if (!db.users[uid]) {
    db.users[uid] = { id: uid, name, username, balance: 0, totalSpent: 0, rentCount: 0 };
    saveDb();
  } else if (name && name !== 'Foydalanuvchi' && name !== 'Mehmon') {
    db.users[uid].name = name;
    if (username) db.users[uid].username = username;
  }
  return db.users[uid];
}

async function sendTg(chatId, text) {
  if (!BOT_TOKEN || !chatId) return;
  try {
    await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' })
    });
  } catch (e) {}
}

function normalizeMarketappItem(raw, category, idx) {
  const nft = raw.nft || raw.item || raw.asset || raw;
  const meta = nft.metadata || raw.metadata || {};

  let rawPrice = raw.price_per_day ?? raw.daily_price ?? raw.min_price ?? raw.price ?? raw.rent_price ?? 0;
  let tonPerDay = Number(rawPrice);
  if (tonPerDay > 10000) tonPerDay = tonPerDay / 1e9;
  if (!tonPerDay || isNaN(tonPerDay) || tonPerDay <= 0) tonPerDay = 0.15;

  let title = nft.name || meta.name || raw.name || raw.title || '';
  let collection = nft.collection_name || (nft.collection && nft.collection.name) || raw.collection_name || '';
  let num = nft.number || nft.index || raw.number || '';

  if (!title && collection && num) title = collection + ' #' + num;
  if (!title && raw.username) title = raw.username.startsWith('@') ? raw.username : '@' + raw.username;
  if (!title && raw.phone) title = raw.phone;
  if (!title) title = category === 'username' ? '@telegram_nft' : category === 'number' ? '+888 0000' : 'Telegram Gift #' + (idx + 1);

  let img = nft.preview_url || nft.image_url || nft.image || meta.image || meta.preview || raw.preview_url || raw.image_url || raw.image || '';
  if (img && img.startsWith('ipfs://')) {
    img = img.replace('ipfs://', 'https://ipfs.io/ipfs/');
  }

  if (!img && category === 'gift') {
    const cleanSource = (nft.slug || title || '').replace('Telegram Gift · ', '').replace('Telegram Gift - ', '');
    const m = cleanSource.match(/^([a-zA-Z\s'-]+?)\s*#?(\d+)$/);
    if (m) {
      const slug = m[1].toLowerCase().replace(/[^a-z0-9]/g, '');
      img = 'https://nft.fragment.com/gift/' + slug + '-' + m[2] + '.medium.jpg';
    } else if (cleanSource) {
      const slug = cleanSource.toLowerCase().replace(/[^a-z0-9]/g, '');
      img = 'https://nft.fragment.com/gift/' + slug + '-1.medium.jpg';
    }
  }

  return {
    id: String(raw.id || nft.address || raw.nft_address || ('mapp_' + category + '_' + idx)),
    address: nft.address || raw.nft_address || '',
    category,
    name: title.replace(/^Telegram Gift\s*[·-]\s*/i, ''),
    collection: collection || (category === 'gift' ? 'Telegram Gift' : category === 'username' ? 'Fragment Username' : 'Anonymous +888'),
    tonPerDay: Number(tonPerDay.toFixed(4)),
    minDays: Number(raw.min_days || raw.min_duration || 1),
    maxDays: Number(raw.max_days || raw.max_duration || 30),
    img
  };
}

let cachedCatalog = [];
let isFetching = false;

async function fetchAllPagesForCategory(endpoint, category) {
  const results = [];
  const seen = new Set();
  let page = 1;
  let cursor = '';

  while (page <= 40) {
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
      if (list.length < 25 && !cursor) break;
      page++;
    } catch (e) {
      break;
    }
  }
  return results;
}

async function refreshMarketappCatalog() {
  if (isFetching) return;
  isFetching = true;
  try {
    const [gifts, usernames, numbers] = await Promise.all([
      fetchAllPagesForCategory('/v1/rent/gifts/', 'gift'),
      fetchAllPagesForCategory('/v1/rent/usernames/', 'username'),
      fetchAllPagesForCategory('/v1/rent/numbers/', 'number')
    ]);
    const combined = [...gifts, ...usernames, ...numbers];
    if (combined.length > 0) cachedCatalog = combined;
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

app.get('/api/user/:id', (req, res) => {
  const u = getUser(req.params.id, req.query.name, req.query.username);
  const myRentals = db.rentals.filter(r => r.userId === u.id);
  const leaders = Object.values(db.users)
    .sort((a, b) => (b.totalSpent || 0) - (a.totalSpent || 0))
    .slice(0, 15)
    .map(x => ({ name: x.name, spent: x.totalSpent || 0, count: x.rentCount || 0 }));
  res.json({ ok: true, user: u, rentals: myRentals, leaders, card: { number: CARD_NUMBER, holder: CARD_HOLDER } });
});

app.post('/api/topup/create', (req, res) => {
  const { userId, userName, amount } = req.body;
  const base = Number(amount);
  if (!base || base < 5000) return res.status(400).json({ ok: false, error: "Minimal 5 000 so'm" });
  const u = getUser(userId, userName);
  const exactAmount = base + Math.floor(101 + Math.random() * 890);
  const order = { id: 'TOP_' + Date.now(), userId: u.id, userName: u.name, baseAmount: base, exactAmount, status: 'pending', createdAt: Date.now() };
  db.topups.unshift(order);
  saveDb();
  res.json({ ok: true, order, card: { number: CARD_NUMBER, holder: CARD_HOLDER } });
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

app.listen(PORT, () => console.log('FRENT Market Server running on ' + PORT));