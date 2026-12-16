const path = require('path');
const express = require('express');
const cors = require('cors');
const Database = require('better-sqlite3');
const { TelegramClient } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { NewMessage } = require('telegram/events');
const { mnemonicToPrivateKey } = require('@ton/crypto');
const { TonClient, WalletContractV4, internal, toNano } = require('@ton/ton');

const app = express();
app.use(cors());
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));
app.use(express.static(__dirname));

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '9040909241:AAGXv1UQfqmedHzdFu0C9tRv0NIeQptZiuc';
const BOT_USERNAME = 'NftUzb_bot';
const ADMIN_CHAT_ID = process.env.ADMIN_CHAT_ID || '9227590774';
const CARD_NUMBER = process.env.CARD_NUMBER || '5614 6820 0349 5852';
const CARD_HOLDER = process.env.CARD_HOLDER || 'SINDAROV TÖLQIN';
const MARKETAPP_TOKEN = process.env.MARKETAPP_TOKEN || '519901-77de575a8b975de22bcc351d9352f884-1797432613';
const TON_WALLET_MNEMONIC = (process.env.TON_WALLET_MNEMONIC || '').trim();
const WALLET_ADDRESS = process.env.TON_WALLET_ADDRESS || 'UQDV...4yNZ';
const API_ID = 35608676;
const API_HASH = 'dbc37349395fe063fd911e7cf4eea727';
const SERVICE_FEE_UZS = 2000;
const TON_TO_UZS_RATE = Number(process.env.TON_TO_UZS_RATE || 46000);

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

const db = new Database('nftuzb_v8.db');
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE IF NOT EXISTS users (
    telegram_id TEXT PRIMARY KEY,
    username TEXT,
    first_name TEXT,
    balance_uzs INTEGER DEFAULT 0,
    total_spent_uzs INTEGER DEFAULT 0,
    rental_count INTEGER DEFAULT 0,
    created_at INTEGER DEFAULT (strftime('%s','now') * 1000)
  );
  CREATE TABLE IF NOT EXISTS pending_deposits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    telegram_id TEXT NOT NULL,
    network TEXT NOT NULL,
    base_amount INTEGER NOT NULL,
    exact_amount INTEGER NOT NULL,
    status TEXT DEFAULT 'PENDING',
    expires_at INTEGER NOT NULL,
    created_at INTEGER DEFAULT (strftime('%s','now') * 1000)
  );
  CREATE TABLE IF NOT EXISTS rentals (
    id TEXT PRIMARY KEY,
    telegram_id TEXT NOT NULL,
    nft_id TEXT NOT NULL,
    nft_name TEXT NOT NULL,
    nft_img TEXT DEFAULT '',
    days INTEGER NOT NULL,
    total_paid_uzs INTEGER NOT NULL,
    ton_connect_url TEXT DEFAULT '',
    is_connected INTEGER DEFAULT 0,
    expires_at INTEGER NOT NULL,
    status TEXT DEFAULT 'ACTIVE',
    created_at INTEGER DEFAULT (strftime('%s','now') * 1000)
  );
  CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    telegram_id TEXT NOT NULL,
    title TEXT NOT NULL,
    subtitle TEXT,
    amount INTEGER NOT NULL,
    type TEXT NOT NULL,
    created_at INTEGER DEFAULT (strftime('%s','now') * 1000)
  );
`);

let liveCache = { items: [], fetchedAt: 0 };

async function fetchAllPagesFromEndpoint(baseUrl, cat, defCol, headers) {
  let allForCat = [];
  let offset = 0;
  const pageSize = 30;
  while (true) {
    const sep = baseUrl.includes('?') ? '&' : '?';
    const r = await fetch(`${baseUrl}${sep}limit=${pageSize}&offset=${offset}`, { headers });
    if (!r.ok) break;
    const data = await r.json();
    const rawList = Array.isArray(data) ? data : (data.items || data.results || data.nfts || []);
    if (!rawList.length) break;

    const mapped = rawList.map((it, idx) => {
      const nftObj = it.nft || it.item || it.gift || it;
      const attrName = Array.isArray(nftObj.attributes) ? (nftObj.attributes.find(a => a.trait_type === 'Model')?.value || '') : '';
      const rawTitle = nftObj.name || nftObj.title || nftObj.username || nftObj.phone || nftObj.metadata?.name || it.title || it.username || it.phone || '';
      const colName = nftObj.collection?.name || nftObj.collection_name || it.collection_name || (rawTitle.includes('#') ? rawTitle.split('#')[0].trim() : defCol);
      const name = rawTitle || (attrName ? `${colName} · ${attrName}` : `${colName} #${offset + idx + 1}`);
      let rawPrice = parseFloat(it.price_per_day || it.rent_price || it.daily_price || it.price || 0.15) || 0.15;
      const tonPerDay = rawPrice > 10000 ? Number((rawPrice / 1e9).toFixed(4)) : rawPrice;
      const uzsPerDay = Math.max(500, Math.round(tonPerDay * TON_TO_UZS_RATE));
      let imgUrl = nftObj.image || nftObj.preview || nftObj.preview_url || nftObj.image_url || nftObj.metadata?.image || it.image || it.preview || '';
      if (!imgUrl && cat === 'gift' && name.includes('#')) {
        const parts = name.split('#');
        const slug = parts[0].toLowerCase().replace(/[^a-z0-9]/g, '');
        const num = parts[1].replace(/[^0-9]/g, '');
        if (slug && num) imgUrl = `https://nft.fragment.com/gift/${slug}-${num}.medium.jpg`;
      }
      const rarity = tonPerDay >= 1.5 ? 'covert' : tonPerDay >= 0.5 ? 'classified' : tonPerDay >= 0.2 ? 'restricted' : 'milspec';
      return {
        id: String(nftObj.address || it.nft_address || it.address || it.id || `mapp-${cat}-${offset + idx}`),
        name,
        collection_name: colName,
        category: cat,
        rarity,
        ton_per_day: tonPerDay,
        daily_price_uzs: uzsPerDay,
        min_days: it.min_days || 1,
        max_days: it.max_days || 30,
        real_img_url: imgUrl
      };
    });

    allForCat = allForCat.concat(mapped);
    if (rawList.length < pageSize) break;
    offset += pageSize;
    if (offset >= 3000) break;
  }
  return allForCat;
}

async function fetchLiveMarketappRentals() {
  if (Date.now() - liveCache.fetchedAt < 90000 && liveCache.items.length > 0) {
    return liveCache.items;
  }
  const endpoints = [
    { url: 'https://api.marketapp.org/v1/rent/gifts/', cat: 'gift', defCol: 'Telegram Gift' },
    { url: 'https://api.marketapp.org/v1/rent/usernames/', cat: 'username', defCol: 'Fragment Username' },
    { url: 'https://api.marketapp.org/v1/rent/numbers/', cat: 'number', defCol: 'Anonymous Number' }
  ];
  const headers = { 'Accept': 'application/json', 'User-Agent': 'NftUzb-NextGen/8.0' };
  if (MARKETAPP_TOKEN) headers['Authorization'] = MARKETAPP_TOKEN;

  let combined = [];
  for (const ep of endpoints) {
    try {
      const part = await fetchAllPagesFromEndpoint(ep.url, ep.cat, ep.defCol, headers);
      combined = combined.concat(part);
    } catch (e) {}
  }

  if (combined.length > 0) {
    const seen = new Set();
    const unique = combined.filter(x => { if (seen.has(x.id)) return false; seen.add(x.id); return true; });
    liveCache = { items: unique, fetchedAt: Date.now() };
    return unique;
  }

  return [
    { id: 'mapp-snoop-231127', name: 'Snoop Dogg #231127', collection_name: 'Snoop Dogg', category: 'gift', rarity: 'classified', ton_per_day: 0.25, daily_price_uzs: Math.round(0.25 * TON_TO_UZS_RATE), min_days: 1, max_days: 30, real_img_url: 'https://nft.fragment.com/gift/snoopdogg-231127.medium.jpg' },
    { id: 'mapp-snoop-84702', name: 'Snoop Dogg #84702', collection_name: 'Snoop Dogg', category: 'gift', rarity: 'milspec', ton_per_day: 0.15, daily_price_uzs: Math.round(0.15 * TON_TO_UZS_RATE), min_days: 1, max_days: 30, real_img_url: 'https://nft.fragment.com/gift/snoopdogg-84702.medium.jpg' },
    { id: 'mapp-pepe-2553', name: 'Plush Pepe #2553', collection_name: 'Plush Pepe', category: 'gift', rarity: 'covert', ton_per_day: 1.8, daily_price_uzs: Math.round(1.8 * TON_TO_UZS_RATE), min_days: 1, max_days: 30, real_img_url: 'https://nft.fragment.com/gift/plushpepe-2553.medium.jpg' }
  ];
}

async function executeAutoTonRentOnChain(nftAddress, tonAmount, days, tonConnectUrl) {
  if (!TON_WALLET_MNEMONIC) return { ok: false, reason: 'NO_MNEMONIC' };
  try {
    const words = TON_WALLET_MNEMONIC.split(/\s+/).filter(Boolean);
    const keyPair = await mnemonicToPrivateKey(words);
    const client = new TonClient({ endpoint: 'https://toncenter.com/api/v2/jsonRPC' });
    const wallet = WalletContractV4.create({ workchain: 0, publicKey: keyPair.publicKey });
    const contract = client.open(wallet);
    const seqno = await contract.getSeqno();

    const prepRes = await fetch('https://api.marketapp.org/v1/rent/tx/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': MARKETAPP_TOKEN },
      body: JSON.stringify({ nft_address: nftAddress, days, ton_connect_url: tonConnectUrl, buyer_address: wallet.address.toString() })
    }).catch(() => null);

    if (prepRes && prepRes.ok) {
      const txData = await prepRes.json();
      const dest = txData.to || txData.address || nftAddress;
      const val = txData.amount ? BigInt(txData.amount) : toNano(String(tonAmount));
      await contract.sendTransfer({
        seqno,
        secretKey: keyPair.secretKey,
        messages: [internal({ to: dest, value: val, bounce: true })]
      });
      return { ok: true };
    }
    return { ok: false, reason: 'API_PREP_FAILED' };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

app.get('/api/nfts/explore', async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const category = String(req.query.category || 'all');
  const sort = String(req.query.sort || 'default');
  const all = await fetchLiveMarketappRentals();

  let filtered = all.filter(it => {
    if (category !== 'all' && it.category !== category) return false;
    if (q && !it.name.toLowerCase().includes(q) && !it.collection_name.toLowerCase().includes(q)) return false;
    return true;
  });

  if (sort === 'price_asc') filtered.sort((a, b) => a.daily_price_uzs - b.daily_price_uzs);
  if (sort === 'price_desc') filtered.sort((a, b) => b.daily_price_uzs - a.daily_price_uzs);

  res.json({ ok: true, items: filtered, total: filtered.length, source: liveCache.items.length ? 'marketapp_live' : 'catalog' });
});

app.get('/api/stats', (req, res) => {
  const totalUsers = db.prepare('SELECT COUNT(*) as c FROM users').get()?.c || 0;
  const totalVolume = db.prepare('SELECT COALESCE(SUM(total_spent_uzs), 0) as s FROM users').get()?.s || 0;
  const recentRentals = db.prepare('SELECT r.nft_name, r.days, r.total_paid_uzs, u.first_name FROM rentals r LEFT JOIN users u ON r.telegram_id = u.telegram_id ORDER BY r.created_at DESC LIMIT 8').all();
  const leaders = db.prepare('SELECT telegram_id, username, first_name, total_spent_uzs, rental_count FROM users WHERE total_spent_uzs > 0 ORDER BY total_spent_uzs DESC LIMIT 15').all();
  res.json({ ok: true, totalUsers, totalVolume, recentRentals, leaders });
});

function approveDepositById(depositId, source = 'Avto-Tasdiq') {
  const dep = db.prepare("SELECT * FROM pending_deposits WHERE id = ? AND status = 'PENDING'").get(depositId);
  if (!dep) return null;
  db.transaction(() => {
    db.prepare("UPDATE pending_deposits SET status = 'PAID' WHERE id = ?").run(dep.id);
    db.prepare('UPDATE users SET balance_uzs = balance_uzs + ? WHERE telegram_id = ?').run(dep.exact_amount, dep.telegram_id);
    db.prepare(`INSERT INTO transactions (id, telegram_id, title, subtitle, amount, type) VALUES (?, ?, ?, ?, ?, 'credit')`)
      .run('TX-' + Date.now(), dep.telegram_id, "Balans to'ldirildi", source, dep.exact_amount);
  })();
  sendTelegramBotMessage(dep.telegram_id, `✅ <b>To'lov tasdiqlandi!</b>\n\n💰 Balansingizga <b>+${dep.exact_amount.toLocaleString('ru-RU')} so'm</b> qo'shildi.`);
  return dep;
}

async function processIncomingBankNotification(rawText, source = 'CardXabarBot') {
  const cleanText = String(rawText || '');
  if (!/(popolnenie|kirim|\+|пополнение|оплата|karta)/i.test(cleanText)) return null;
  if (/(spisanie|chiqim|списание|otkaz)/i.test(cleanText)) return null;
  const match = cleanText.match(/\+?([\d\s.,]{4,15})\s*(?:so'm|som|UZS|сум)/i);
  if (!match) return null;
  const amount = parseInt(match[1].replace(/[.,]\d{2}$/, '').replace(/[^\d]/g, ''), 10);
  if (!amount || amount < 1000) return null;
  const dep = db.prepare("SELECT * FROM pending_deposits WHERE exact_amount = ? AND status = 'PENDING' AND expires_at > ? ORDER BY id DESC LIMIT 1").get(amount, Date.now());
  if (!dep) return null;
  return approveDepositById(dep.id, source);
}

let userbotClient = null, userbotConnected = false, pendingPhoneCodeHash = null, pendingPhoneNumber = null;
async function startUserbotFromSavedSession() {
  const saved = process.env.TELEGRAM_SESSION || db.prepare("SELECT value FROM settings WHERE key = 'tg_session'").get()?.value;
  if (!saved) return;
  try {
    userbotClient = new TelegramClient(new StringSession(saved), API_ID, API_HASH, { connectionRetries: 5 });
    await userbotClient.connect();
    userbotConnected = true;
    userbotClient.addEventHandler(async (event) => {
      const msg = event.message;
      if (!msg || !msg.message) return;
      const sender = await msg.getSender().catch(() => null);
      const uname = (sender?.username || '').toLowerCase();
      if (uname.includes('cardxabar') || uname.includes('humocard') || uname.includes('xabar') || /\d{2,3}\s?\d{3}.*(uzs|so'm|som)/i.test(msg.message)) {
        await processIncomingBankNotification(msg.message, uname || 'TelegramBank');
      }
    }, new NewMessage({}));
  } catch (err) { userbotConnected = false; }
}
startUserbotFromSavedSession();

app.get('/admin-login', (req, res) => {
  res.send(`<!DOCTYPE html><html lang="uz"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>NftUzb Avto-To'lov</title><style>body{background:#050709;color:#fff;font-family:-apple-system,sans-serif;padding:24px;max-width:420px;margin:auto}.card{background:#0d1216;border:1px solid #1e293b;border-radius:18px;padding:20px;margin-top:16px}input{width:100%;padding:12px;border-radius:10px;border:1px solid #334155;background:#050709;color:#fff;margin:8px 0 14px;font-size:16px;box-sizing:border-box}button{width:100%;padding:13px;border-radius:10px;border:none;background:#10b981;color:#03150e;font-weight:900;font-size:15px}</style></head><body><h2>NftUzb (@CardXabarBot) Ulanish</h2><div>Holat: <strong>${userbotConnected ? 'FAOL' : 'Ulanmagan'}</strong></div><div class="card"><h3>1. Telefon</h3><form method="POST" action="/admin-login/send-code"><input name="phone" placeholder="+998901234567" required /><button type="submit">Kod yuborish</button></form></div><div class="card"><h3>2. Kod</h3><form method="POST" action="/admin-login/verify-code"><input name="code" placeholder="12345" required /><input name="password" type="password" placeholder="2FA parol" /><button type="submit">Tasdiqlash</button></form></div></body></html>`);
});

app.post('/admin-login/send-code', async (req, res) => {
  try {
    pendingPhoneNumber = String(req.body.phone || '').trim();
    userbotClient = new TelegramClient(new StringSession(''), API_ID, API_HASH, { connectionRetries: 5 });
    await userbotClient.connect();
    const result = await userbotClient.sendCode({ apiId: API_ID, apiHash: API_HASH }, pendingPhoneNumber);
    pendingPhoneCodeHash = result.phoneCodeHash;
    res.send(`<body style="background:#050709;color:#fff;padding:30px"><h3>Kod yuborildi!</h3><a href="/admin-login" style="color:#10b981">Orqaga</a></body>`);
  } catch (e) { res.send(`Xato: ${e.message}`); }
});

app.post('/admin-login/verify-code', async (req, res) => {
  try {
    const code = String(req.body.code || '').trim(), password = String(req.body.password || '').trim();
    const { Api } = require('telegram');
    try { await userbotClient.invoke(new Api.auth.SignIn({ phoneNumber: pendingPhoneNumber, phoneCodeHash: pendingPhoneCodeHash, phoneCode: code })); }
    catch (err) { if (err.errorMessage === 'SESSION_PASSWORD_NEEDED' && password) await userbotClient.signInWithPassword({ apiId: API_ID, apiHash: API_HASH }, { password: async () => password, onError: (e) => { throw e; } }); else throw err; }
    const sessionStr = userbotClient.session.save();
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('tg_session', ?)").run(sessionStr);
    await startUserbotFromSavedSession();
    res.send(`<body style="background:#050709;color:#fff;padding:30px"><h2>Ulandi!</h2><a href="/admin-login" style="color:#10b981">Orqaga</a></body>`);
  } catch (e) { res.send(`Xato: ${e.message}`); }
});

app.get('/api/bootstrap', (req, res) => {
  const telegramId = String(req.query.telegramId || 'web_guest');
  const username = String(req.query.username || '');
  const firstName = String(req.query.firstName || 'Mehmon');

  db.prepare('INSERT OR IGNORE INTO users (telegram_id, username, first_name, balance_uzs) VALUES (?, ?, ?, 0)').run(telegramId, username, firstName);
  if (firstName && firstName !== 'Mehmon') {
    db.prepare('UPDATE users SET username = ?, first_name = ? WHERE telegram_id = ?').run(username, firstName, telegramId);
  }

  const user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(telegramId);
  const rentals = db.prepare("SELECT * FROM rentals WHERE telegram_id = ? AND status = 'ACTIVE' AND expires_at > ? ORDER BY created_at DESC").all(telegramId, Date.now());
  const transactions = db.prepare('SELECT * FROM transactions WHERE telegram_id = ? ORDER BY created_at DESC LIMIT 30').all(telegramId);

  res.json({ ok: true, cardNumber: CARD_NUMBER, cardHolder: CARD_HOLDER, walletAddress: WALLET_ADDRESS, serviceFeeUzs: SERVICE_FEE_UZS, user, rentals, transactions });
});

app.post('/api/deposits/create', (req, res) => {
  const { telegramId, network, baseAmount } = req.body;
  const base = Math.max(5000, parseInt(baseAmount, 10) || 20000), net = String(network || 'UZCARD'), tgId = String(telegramId || 'web_guest');
  db.prepare('INSERT OR IGNORE INTO users (telegram_id, username, balance_uzs) VALUES (?, ?, 0)').run(tgId, '');
  const exactAmount = base + Math.floor(111 + Math.random() * 888);
  const expiresAt = Date.now() + 30 * 60 * 1000;
  const info = db.prepare(`INSERT INTO pending_deposits (telegram_id, network, base_amount, exact_amount, status, expires_at) VALUES (?, ?, ?, ?, 'PENDING', ?)`).run(tgId, net, base, exactAmount, expiresAt);
  res.json({ ok: true, depositId: info.lastInsertRowid, exactAmount, expiresAt });
});

app.post('/api/deposits/upload-receipt', async (req, res) => {
  const { depositId, telegramId, firstName, receiptBase64 } = req.body;
  const dep = db.prepare('SELECT * FROM pending_deposits WHERE id = ?').get(Number(depositId));
  if (!dep) return res.status(404).json({ ok: false, error: "To'lov sessiyasi topilmadi" });

  if (ADMIN_CHAT_ID && BOT_TOKEN && receiptBase64 && receiptBase64.includes('base64,')) {
    try {
      const base64Data = receiptBase64.split('base64,')[1];
      const buffer = Buffer.from(base64Data, 'base64');
      const form = new FormData();
      form.append('chat_id', ADMIN_CHAT_ID);
      form.append('photo', new Blob([buffer], { type: 'image/jpeg' }), 'chek.jpg');
      form.append('caption', `🧾 <b>Yangi to'lov cheki!</b>\n\n👤 Foydalanuvchi: <b>${firstName || telegramId}</b> (<code>${telegramId}</code>)\n💰 Summa: <b>${dep.exact_amount.toLocaleString('ru-RU')} so'm</b>`);
      form.append('parse_mode', 'HTML');
      form.append('reply_markup', JSON.stringify({
        inline_keyboard: [[{ text: `✅ Tasdiqlash (${dep.exact_amount.toLocaleString('ru-RU')} so'm)`, callback_data: `approve_dep_${dep.id}` }]]
      }));
      await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`, { method: 'POST', body: form });
    } catch (e) {}
  }
  res.json({ ok: true });
});

app.get('/api/deposits/status/:id', (req, res) => {
  const dep = db.prepare('SELECT * FROM pending_deposits WHERE id = ?').get(Number(req.params.id));
  if (!dep) return res.status(404).json({ ok: false });
  res.json({ ok: true, status: dep.status, exactAmount: dep.exact_amount });
});

app.post('/api/rentals/rent', async (req, res) => {
  const { telegramId, nftId, nftName, nftImg, dailyPriceUzs, days } = req.body;
  const user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(telegramId));
  if (!user) return res.status(404).json({ ok: false, error: 'Foydalanuvchi topilmadi' });

  const d = Math.min(30, Math.max(1, Number(days) || 1));
  const pricePerDay = Math.max(500, Number(dailyPriceUzs) || 2000);
  const totalCost = pricePerDay * d + SERVICE_FEE_UZS;
  if (user.balance_uzs < totalCost) return res.status(400).json({ ok: false, error: `Yetmaydi: ${(totalCost - user.balance_uzs).toLocaleString('ru-RU')} so'm` });

  const rentalId = 'RENT-' + Date.now(), expiresAt = Date.now() + d * 24 * 60 * 60 * 1000;

  db.transaction(() => {
    db.prepare('UPDATE users SET balance_uzs = balance_uzs - ?, total_spent_uzs = total_spent_uzs + ?, rental_count = rental_count + 1 WHERE telegram_id = ?')
      .run(totalCost, totalCost, user.telegram_id);
    db.prepare(`INSERT INTO rentals (id, telegram_id, nft_id, nft_name, nft_img, days, total_paid_uzs, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(rentalId, user.telegram_id, String(nftId), String(nftName || 'NFT Gift'), String(nftImg || ''), d, totalCost, expiresAt);
    db.prepare("INSERT INTO transactions (id, telegram_id, title, subtitle, amount, type) VALUES (?, ?, ?, ?, ?, 'debit')")
      .run('TX-' + Date.now(), user.telegram_id, `Ijara: ${nftName}`, `${d} kun + xizmat haqi`, totalCost);
  })();

  if (ADMIN_CHAT_ID) {
    sendTelegramBotMessage(ADMIN_CHAT_ID, `💎 <b>Yangi Marketapp Ijara!</b>\n\n👤 Mijoz: <b>${user.first_name || user.telegram_id}</b> (<code>${user.telegram_id}</code>)\n🎁 NFT: <b>${nftName}</b> (${d} kun)\n💰 To'lov: <b>${totalCost.toLocaleString('ru-RU')} so'm</b>`);
  }

  res.json({ ok: true, rentalId });
});

app.post('/api/rentals/connect-ton', async (req, res) => {
  const { rentalId, tonConnectUrl } = req.body;
  const r = db.prepare('SELECT * FROM rentals WHERE id = ?').get(String(rentalId));
  if (!r) return res.status(404).json({ ok: false, error: 'Ijara topilmadi' });

  const cleanUrl = String(tonConnectUrl || '').trim();
  db.prepare('UPDATE rentals SET ton_connect_url = ?, is_connected = 1 WHERE id = ?').run(cleanUrl, r.id);

  let chainResult = { ok: false };
  if (cleanUrl.startsWith('tc://')) {
    const estTon = Math.max(0.05, Number(((r.total_paid_uzs - SERVICE_FEE_UZS) / TON_TO_UZS_RATE).toFixed(3)));
    chainResult = await executeAutoTonRentOnChain(r.nft_id, estTon, r.days, cleanUrl);
  }

  if (ADMIN_CHAT_ID) {
    sendTelegramBotMessage(
      ADMIN_CHAT_ID,
      `🔗 <b>Fragment Connect TON Havolasi!</b>\n\n🆔 Ijara: <code>${r.id}</code>\n🎁 NFT: <b>${r.nft_name}</b> (${r.days} kun)\n⚡ Avto-TON Holati: <b>${chainResult.ok ? '✅ Blokzincirga yuborildi' : '⏳ Qo‘lda / Kutilmoqda'}</b>\n🌐 URL: <code>${cleanUrl}</code>`
    );
  }

  res.json({ ok: true, autoChain: chainResult.ok });
});

let lastUpdateId = 0;
async function pollTelegramUpdates() {
  if (!BOT_TOKEN) return;
  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getUpdates?offset=${lastUpdateId + 1}&timeout=10`);
    const data = await res.json();
    if (data.ok && Array.isArray(data.result)) {
      for (const upd of data.result) {
        lastUpdateId = upd.update_id;
        const appUrl = process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`;

        if (upd.callback_query) {
          const cbData = upd.callback_query.data || '';
          const cbId = upd.callback_query.id;
          if (cbData.startsWith('approve_dep_')) {
            const depId = Number(cbData.replace('approve_dep_', ''));
            const approved = approveDepositById(depId, 'Avto-Tasdiq');
            await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/answerCallbackQuery`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ callback_query_id: cbId, text: approved ? '✅ Balans to‘ldirildi!' : 'Allaqachon tasdiqlangan!' })
            });
          }
        }

        const msg = upd.message;
        if (msg && msg.text && msg.text.startsWith('/start')) {
          const firstName = msg.from?.first_name || 'Do‘st';
          await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: msg.chat.id,
              text: `Assalomu alaykum, <b>${firstName}</b>!\n\n<b>NftUzb Next-Gen</b> — Telegram NFT Gift, Username va +888 raqamlarni 1–30 kungacha rasmiy ijaraga olish markazi.\n\nBozorni ochish uchun tugmani bosing:`,
              parse_mode: 'HTML',
              reply_markup: { inline_keyboard: [[{ text: '✨ NftUzb Bozorini ochish', web_app: { url: appUrl } }]] }
            })
          });
        }
      }
    }
  } catch (e) {}
  setTimeout(pollTelegramUpdates, 2000);
}
pollTelegramUpdates();

async function sendTelegramBotMessage(chatId, text) {
  if (!BOT_TOKEN) return;
  try {
    const appUrl = process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`;
    await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: 'Bozorni ochish', web_app: { url: appUrl } }]] } })
    });
  } catch (e) {}
}

app.listen(PORT, () => console.log(`NftUzb v8 Next-Gen (@${BOT_USERNAME}) ${PORT} portunda çalışıyor...`));