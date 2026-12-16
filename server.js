const express = require('express');
const fs = require('fs');
const path = require('path');
const app = express();
app.use(express.json());
app.use(express.static(__dirname));
const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const MARKETAPP_TOKEN = process.env.MARKETAPP_TOKEN || '';
const APP_URL = (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || 'https://nftuzb.onrender.com').trim();
const DB_FILE = path.join(__dirname, 'db.json');
let db = { users: {}, topups: [], rentals: [], rateUzs: 46000, serviceFeeUzs: 2000 };
try { if (fs.existsSync(DB_FILE)) db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) }; } catch (e) {}
function saveDb() { try { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); } catch (e) {} }
function getUser(id, name = '', username = '', ref = '') {
  const uid = String(id || 'guest_user');
  if (!db.users[uid]) {
    let referredBy = '';
    if (ref && String(ref).startsWith('ref_')) {
      const refId = String(ref).slice(4);
      if (refId && refId !== uid) {
        referredBy = refId;
        if (!db.users[refId]) db.users[refId] = { id: refId, name: 'Foydalanuvchi ' + refId, username: '', balance: 0, totalSpent: 0, rentCount: 0, refCount: 0, refEarned: 0, referredBy: '' };
        db.users[refId].refCount = (db.users[refId].refCount || 0) + 1;
      }
    }
    db.users[uid] = { id: uid, name: name || 'Foydalanuvchi', username: username || '', balance: 0, totalSpent: 0, rentCount: 0, refCount: 0, refEarned: 0, referredBy };
    saveDb();
  } else if (username) db.users[uid].username = username;
  return db.users[uid];
}
async function sendTg(chatId, text, replyMarkup) {
  if (!BOT_TOKEN || !chatId) return null;
  const body = { chat_id: chatId, text, parse_mode: 'HTML' };
  if (replyMarkup) body.reply_markup = replyMarkup;
  const r = await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/sendMessage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
}
async function setupBotWebhook() {
  if (!BOT_TOKEN || !APP_URL) return { ok: false };
  const url = APP_URL.replace(/\/+$/, '') + '/bot/webhook';
  const r = await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/setWebhook?url=' + encodeURIComponent(url));
  return r.json();
}
app.post('/bot/webhook', async (req, res) => {
  try {
    const msg = req.body && (req.body.message || req.body.edited_message);
    if (msg && msg.text && msg.chat && msg.text.trim().startsWith('/start')) {
      const startParam = msg.text.trim().split(' ')[1] || '';
      const from = msg.from || {};
      getUser(from.id || msg.chat.id, [from.first_name, from.last_name].filter(Boolean).join(' ') || 'Foydalanuvchi', from.username || '', startParam);
      const webAppUrl = APP_URL ? APP_URL.replace(/\/+$/, '') + (startParam ? ('?startapp=' + encodeURIComponent(startParam)) : '') : '';
      const markup = webAppUrl ? { inline_keyboard: [[{ text: '🚀 FRENT Marketni Ochish', web_app: { url: webAppUrl } }]] } : null;
      await sendTg(msg.chat.id, '👋 <b>Xush kelibsiz, FRENT Market!</b>\n\nNFT Gift, @username va +888 raqamlarni 1–30 kunga qulay ijaraga oling.', markup);
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ ok: false }); }
});
app.get('/api/set-webhook', async (req, res) => res.json({ appUrl: APP_URL, webhook: await setupBotWebhook() }));
let cachedCatalog = [];
let isFetching = false;
let lastMarketappDebug = { status: null, error: '', count: 0, bodyPreview: '', triedUrl: '' };
function normalizeMarketappItem(raw, category, idx) {
  const nft = raw.nft || raw.item || raw.asset || raw;
  const meta = nft.metadata || raw.metadata || {};
  const addr = nft.address || raw.nft_address || raw.address || raw.item_address || '';
  const name = nft.name || raw.name || meta.name || ('Gift #' + (raw.id || idx + 1));
  const rawPrice = raw.price_per_day ?? raw.daily_price ?? raw.min_price ?? raw.price ?? raw.rent_price ?? 0;
  let tonPerDay = Number(rawPrice) || 0;
  if (tonPerDay > 10000) tonPerDay = tonPerDay / 1e9;
  if (tonPerDay <= 0) tonPerDay = 0.005;
  const minSec = Number(raw.min_duration || raw.min_days || 86400);
  const maxSec = Number(raw.max_duration || raw.max_days || 2592000);
  const minDays = Math.max(1, minSec > 1000 ? Math.round(minSec / 86400) : minSec);
  const maxDays = Math.max(minDays, maxSec > 1000 ? Math.round(maxSec / 86400) : maxSec);
  const img = raw.image_url || raw.preview_url || nft.image || meta.image || '';
  return { id: String(raw.id || addr || (category + '_' + idx)), address: addr, name, category, tonPerDay, uzsPerDay: Math.round(tonPerDay * db.rateUzs), minDays, maxDays, img };
}
async function fetchAllPagesForCategory(endpoint, category) {
  const results = [];
  const seen = new Set();
  let page = 1, offset = 0;
  while (page <= 60) {
    try {
      const url = new URL('https://api.marketapp.org' + endpoint);
      url.searchParams.set('limit', '30');
      url.searchParams.set('page', String(page));
      url.searchParams.set('offset', String(offset));
      const cleanToken = MARKETAPP_TOKEN.replace(/^Bearer\s+/i, '').trim();
      url.searchParams.set('api_key', cleanToken);
      url.searchParams.set('token', cleanToken);
      const resp = await fetch(url.toString(), { headers: { Authorization: 'Bearer ' + cleanToken, 'X-API-Key': cleanToken, 'api-key': cleanToken, 'x-api-key': cleanToken, Accept: 'application/json' } });
      if (page === 1) { lastMarketappDebug.status = resp.status; lastMarketappDebug.triedUrl = url.toString().replace(cleanToken, '***'); }
      if (!resp.ok) { const errTxt = await resp.text().catch(() => ''); if (page === 1) { lastMarketappDebug.error = 'HTTP ' + resp.status; lastMarketappDebug.bodyPreview = errTxt.slice(0, 200); } break; }
      const data = await resp.json();
      const list = Array.isArray(data) ? data : (data.items || data.results || data.data || data.nfts || []);
      if (!Array.isArray(list) || list.length === 0) break;
      let added = 0;
      list.forEach((raw, idx) => { const item = normalizeMarketappItem(raw, category, results.length + idx); if (!seen.has(item.id)) { seen.add(item.id); results.push(item); added++; } });
      if (added === 0) break;
      offset += list.length;
      if (list.length < 15) break;
      page++;
    } catch (e) { if (page === 1) lastMarketappDebug.error = e.message; break; }
  }
  return results;
}
async function refreshMarketappCatalog() {
  if (isFetching || !MARKETAPP_TOKEN) return;
  isFetching = true;
  try {
    const [g, u, n] = await Promise.all([fetchAllPagesForCategory('/v1/rent/gifts/', 'gifts'), fetchAllPagesForCategory('/v1/rent/usernames/', 'usernames'), fetchAllPagesForCategory('/v1/rent/numbers/', 'numbers')]);
    const merged = [...g, ...u, ...n];
    if (merged.length > 0) { cachedCatalog = merged; lastMarketappDebug.count = merged.length; lastMarketappDebug.error = ''; }
  } finally { isFetching = false; }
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
app.get('/api/debug-stats', (req, res) => res.json({ ok: true, version: 'v11-zip', totalCached: cachedCatalog.length, isFetching, hasMarketappToken: Boolean(MARKETAPP_TOKEN), hasBotToken: Boolean(BOT_TOKEN), appUrl: APP_URL, lastMarketappDebug }));
app.get('/api/user/:id', (req, res) => res.json({ ok: true, user: getUser(req.params.id, req.query.name || '', req.query.username || '', req.query.ref || ''), rateUzs: db.rateUzs, serviceFeeUzs: db.serviceFeeUzs }));
app.post('/api/topup/request', (req, res) => {
  const amount = Number((req.body && req.body.amountUzs) || 0);
  if (!req.body || !req.body.userId || amount < 1000) return res.status(400).json({ ok: false, error: "Minimal summa 1 000 so'm" });
  const u = getUser(req.body.userId);
  const orderId = 'TOP_' + Date.now();
  db.topups.push({ id: orderId, userId: u.id, amountUzs: amount, status: 'pending', createdAt: Date.now() });
  saveDb();
  res.json({ ok: true, orderId, amountUzs: amount });
});
app.post('/api/rent', (req, res) => {
  const { userId, itemId, days } = req.body || {};
  const u = getUser(userId);
  const d = Math.max(1, Number(days || 1));
  const item = cachedCatalog.find(x => x.id === String(itemId));
  if (!item) return res.status(404).json({ ok: false, error: 'NFT topilmadi' });
  const totalCost = item.uzsPerDay * d + db.serviceFeeUzs;
  if (u.balance < totalCost) return res.status(400).json({ ok: false, error: 'Balans yetarli emas' });
  u.balance -= totalCost; u.totalSpent += totalCost; u.rentCount += 1;
  if (u.referredBy && db.users[u.referredBy]) { const cb = Math.round(totalCost * 0.05); db.users[u.referredBy].balance += cb; db.users[u.referredBy].refEarned += cb; }
  db.rentals.unshift({ id: 'RNT_' + Date.now(), userId: u.id, itemId: item.id, name: item.name, days: d, totalCost, createdAt: Date.now() });
  saveDb();
  res.json({ ok: true, user: u });
});
app.listen(PORT, () => { console.log('FRENT Market v11 running on', PORT); setupBotWebhook(); setTimeout(refreshMarketappCatalog, 2000); });