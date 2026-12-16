const path = require('path');
const express = require('express');
const cors = require('cors');
const Database = require('better-sqlite3');
const { TelegramClient } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { NewMessage } = require('telegram/events');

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
const API_ID = 35608676;
const API_HASH = 'dbc37349395fe063fd911e7cf4eea727';
const SERVICE_FEE_UZS = 1800;

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

const db = new Database('nftuzb.db');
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
    receipt_uploaded INTEGER DEFAULT 0,
    status TEXT DEFAULT 'PENDING',
    expires_at INTEGER NOT NULL,
    created_at INTEGER DEFAULT (strftime('%s','now') * 1000)
  );
  CREATE TABLE IF NOT EXISTS nft_items (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    collection_name TEXT NOT NULL,
    model_name TEXT DEFAULT 'Original',
    backdrop_name TEXT DEFAULT 'Lavender',
    symbol_name TEXT DEFAULT 'Star',
    contract_address TEXT NOT NULL,
    category TEXT NOT NULL,
    daily_price_uzs INTEGER NOT NULL,
    real_img_url TEXT,
    is_rented INTEGER DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS rentals (
    id TEXT PRIMARY KEY,
    telegram_id TEXT NOT NULL,
    nft_id TEXT NOT NULL,
    days INTEGER NOT NULL,
    total_paid_uzs INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    status TEXT DEFAULT 'ACTIVE',
    created_at INTEGER DEFAULT (strftime('%s','now') * 1000)
  );
  CREATE TABLE IF NOT EXISTS withdrawals (
    id TEXT PRIMARY KEY,
    telegram_id TEXT NOT NULL,
    card_number TEXT NOT NULL,
    amount_uzs INTEGER NOT NULL,
    status TEXT DEFAULT 'PENDING',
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

const GIFT_COLLECTIONS = [
  { slug: 'plushpepe', title: 'Plush Pepe', model: 'Classic', backdrop: 'Lavender', symbol: 'Frog', price: 48400 },
  { slug: 'durovscap', title: "Durov's Cap", model: 'Founder', backdrop: 'Grape', symbol: 'Plane', price: 39000 },
  { slug: 'poolfloat', title: 'Pool Float', model: 'Anubis', backdrop: 'Black', symbol: 'Mustache', price: 785 },
  { slug: 'freshsocks', title: 'Fresh Socks', model: 'Spider', backdrop: 'Black', symbol: 'Web', price: 778 },
  { slug: 'deskcalendar', title: 'Desk Calendar', model: 'B-Day', backdrop: 'Black', symbol: 'Sparkle', price: 782 },
  { slug: 'artisanbrick', title: 'Artisan Brick', model: 'Domino', backdrop: 'Shamrock Green', symbol: 'Leaf', price: 652 },
  { slug: 'snoopcigar', title: 'Snoop Cigar', model: 'Royal Crown', backdrop: 'Navy Blue', symbol: 'Crown', price: 663 },
  { slug: 'evileye', title: 'Evil Eye', model: 'Mystic', backdrop: 'Chestnut', symbol: 'Eye', price: 421 },
  { slug: 'lightsword', title: 'Light Sword', model: 'Crystal', backdrop: 'Black', symbol: 'Saber', price: 890 },
  { slug: 'swisswatch', title: 'Swiss Watch', model: 'Gold', backdrop: 'Lavender', symbol: 'Clock', price: 1450 },
  { slug: 'scaredcat', title: 'Scared Cat', model: 'Shadow', backdrop: 'Grape', symbol: 'Moon', price: 1850 },
  { slug: 'toybear', title: 'Toy Bear', model: 'Plush', backdrop: 'Shamrock Green', symbol: 'Heart', price: 920 }
];

const seedItems = [
  { id: 'gift-plushpepe-2553', name: 'Plush Pepe #2553', collection_name: 'Plush Pepe', model_name: 'Ruby', backdrop_name: 'Lavender', symbol_name: 'Heart', contract_address: 'EQPepe2553', category: 'gift', daily_price_uzs: 54600, real_img_url: 'https://nft.fragment.com/gift/plushpepe-2553.medium.jpg' },
  { id: 'gift-plushpepe-2475', name: 'Plush Pepe #2475', collection_name: 'Plush Pepe', model_name: 'Aqua', backdrop_name: 'Grape', symbol_name: 'Cupid', contract_address: 'EQPepe2475', category: 'gift', daily_price_uzs: 48400, real_img_url: 'https://nft.fragment.com/gift/plushpepe-2475.medium.jpg' },
  { id: 'user-r_ob_o_t', name: '@r_ob_o_t', collection_name: 'Fragment Username', model_name: '8 Harf', backdrop_name: 'Royal Purple', symbol_name: '@', contract_address: 'EQUserRobot', category: 'username', daily_price_uzs: 468, real_img_url: '' },
  { id: 'user-viplocale', name: '@viplocale', collection_name: 'Fragment Username', model_name: '9 Harf', backdrop_name: 'Royal Blue', symbol_name: '@', contract_address: 'EQUserViplocale', category: 'username', daily_price_uzs: 543, real_img_url: '' },
  { id: 'user-paribet8', name: '@paribet8', collection_name: 'Fragment Username', model_name: '8 Harf', backdrop_name: 'Royal Blue', symbol_name: '@', contract_address: 'EQUserParibet8', category: 'username', daily_price_uzs: 422, real_img_url: '' },
  { id: 'user-sotttun', name: '@sotttun', collection_name: 'Fragment Username', model_name: '7 Harf', backdrop_name: 'Royal Purple', symbol_name: '@', contract_address: 'EQUserSotttun', category: 'username', daily_price_uzs: 3930, real_img_url: '' },
  { id: 'num-88805372697', name: '+888 0537 2697', collection_name: 'Anonymous Number', model_name: 'Anonim SIM', backdrop_name: 'Emerald Grid', symbol_name: '+888', contract_address: 'EQNum0537', category: 'number', daily_price_uzs: 24500, real_img_url: '' },
  { id: 'num-88807912663', name: '+888 0791 2663', collection_name: 'Anonymous Number', model_name: 'Anonim SIM', backdrop_name: 'Emerald Grid', symbol_name: '+888', contract_address: 'EQNum0791', category: 'number', daily_price_uzs: 22900, real_img_url: '' },
  { id: 'num-88803624629', name: '+888 0362 4629', collection_name: 'Anonymous Number', model_name: 'Anonim SIM', backdrop_name: 'Emerald Grid', symbol_name: '+888', contract_address: 'EQNum0362', category: 'number', daily_price_uzs: 22800, real_img_url: '' },
  { id: 'num-88805962374', name: '+888 0596 2374', collection_name: 'Anonymous Number', model_name: 'Anonim SIM', backdrop_name: 'Emerald Grid', symbol_name: '+888', contract_address: 'EQNum0596', category: 'number', daily_price_uzs: 22800, real_img_url: '' },
  { id: 'gift-poolfloat-21982', name: 'Pool Float #21982', collection_name: 'Pool Float', model_name: 'Anubis', backdrop_name: 'Black', symbol_name: 'Mustache', contract_address: 'EQPoolFloat21982', category: 'gift', daily_price_uzs: 785, real_img_url: 'https://nft.fragment.com/gift/poolfloat-21982.medium.jpg' },
  { id: 'gift-snoopcigar-112128', name: 'Snoop Cigar #112128', collection_name: 'Snoop Cigar', model_name: 'Royal Crown', backdrop_name: 'Navy Blue', symbol_name: 'Crown', contract_address: 'EQCigar112128', category: 'gift', daily_price_uzs: 663, real_img_url: 'https://nft.fragment.com/gift/snoopcigar-112128.medium.jpg' }
];

const ins = db.prepare(`INSERT OR IGNORE INTO nft_items (id, name, collection_name, model_name, backdrop_name, symbol_name, contract_address, category, daily_price_uzs, real_img_url) VALUES (@id, @name, @collection_name, @model_name, @backdrop_name, @symbol_name, @contract_address, @category, @daily_price_uzs, @real_img_url)`);
db.transaction((arr) => { for (const x of arr) ins.run(x); })(seedItems);

app.get('/api/nfts/explore', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const category = String(req.query.category || 'all');
  const collection = String(req.query.collection || 'all');
  const backdrop = String(req.query.backdrop || 'all');
  const sort = String(req.query.sort || 'default');
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = 20;

  let all = db.prepare('SELECT * FROM nft_items').all();

  if (q.length >= 2) {
    if (q.startsWith('@') && q.length >= 4) {
      const clean = q.replace(/[^a-z0-9_]/g, '');
      if (clean.length >= 3) {
        db.prepare(`INSERT OR IGNORE INTO nft_items (id, name, collection_name, model_name, backdrop_name, symbol_name, contract_address, category, daily_price_uzs, real_img_url) VALUES (?, ?, 'Fragment Username', ?, 'Royal Purple', '@', ?, 'username', ?, '')`)
          .run(`user-${clean}`, `@${clean}`, `${clean.length} Harf`, `EQUser_${clean}`, clean.length <= 4 ? 3900 : 543);
      }
    } else if (q.startsWith('+888') || /^888\d{4,8}$/.test(q.replace(/\s+/g, ''))) {
      const digits = q.replace(/\D/g, '').padEnd(11, '0').slice(0, 11);
      const formatted = `+${digits.slice(0, 3)} ${digits.slice(3, 7)} ${digits.slice(7, 11)}`;
      db.prepare(`INSERT OR IGNORE INTO nft_items (id, name, collection_name, model_name, backdrop_name, symbol_name, contract_address, category, daily_price_uzs, real_img_url) VALUES (?, ?, 'Anonymous Number', 'Anonim SIM', 'Emerald Grid', '+888', ?, 'number', 22800, '')`)
        .run(`num-${digits}`, formatted, `EQNum_${digits}`);
    } else {
      const matched = GIFT_COLLECTIONS.find(c => q.includes(c.slug) || q.includes(c.title.toLowerCase()));
      if (matched) {
        const numMatch = q.match(/#?(\d{1,6})/);
        const num = numMatch ? parseInt(numMatch[1], 10) : Math.floor(100 + Math.random() * 5000);
        db.prepare(`INSERT OR IGNORE INTO nft_items (id, name, collection_name, model_name, backdrop_name, symbol_name, contract_address, category, daily_price_uzs, real_img_url) VALUES (?, ?, ?, ?, ?, ?, ?, 'gift', ?, ?)`)
          .run(`gift-${matched.slug}-${num}`, `${matched.title} #${num}`, matched.title, matched.model, matched.backdrop, matched.symbol, `EQGift_${matched.slug}_${num}`, matched.price, `https://nft.fragment.com/gift/${matched.slug}-${num}.medium.jpg`);
      }
    }
    all = db.prepare('SELECT * FROM nft_items ORDER BY rowid DESC').all();
  } else {
    const needed = page * limit;
    if (all.length < needed && (category === 'all' || category === 'gift')) {
      for (let i = 0; i < limit; i++) {
        const seq = (page - 1) * limit + i + 50;
        const col = GIFT_COLLECTIONS[seq % GIFT_COLLECTIONS.length];
        const num = (seq * 37) % 89000 + 1000;
        db.prepare(`INSERT OR IGNORE INTO nft_items (id, name, collection_name, model_name, backdrop_name, symbol_name, contract_address, category, daily_price_uzs, real_img_url) VALUES (?, ?, ?, ?, ?, ?, ?, 'gift', ?, ?)`)
          .run(`gift-${col.slug}-${num}`, `${col.title} #${num}`, col.title, col.model, col.backdrop, col.symbol, `EQGift_${col.slug}_${num}`, col.price, `https://nft.fragment.com/gift/${col.slug}-${num}.medium.jpg`);
      }
      all = db.prepare('SELECT * FROM nft_items').all();
    }
  }

  let filtered = all.filter(it => {
    if (category !== 'all' && it.category !== category) return false;
    if (collection !== 'all' && it.collection_name !== collection) return false;
    if (backdrop !== 'all' && it.backdrop_name !== backdrop) return false;
    if (q && !it.name.toLowerCase().includes(q) && !it.collection_name.toLowerCase().includes(q) && !it.backdrop_name.toLowerCase().includes(q)) return false;
    return true;
  });

  if (sort === 'price_asc') filtered.sort((a, b) => a.daily_price_uzs - b.daily_price_uzs);
  if (sort === 'price_desc') filtered.sort((a, b) => b.daily_price_uzs - a.daily_price_uzs);

  const items = q ? filtered.slice(0, 40) : filtered.slice((page - 1) * limit, page * limit);
  res.json({ ok: true, items, page });
});

app.get('/api/leaderboard', (req, res) => {
  const realUsers = db.prepare('SELECT telegram_id, username, first_name, total_spent_uzs, rental_count FROM users WHERE total_spent_uzs > 0 ORDER BY total_spent_uzs DESC LIMIT 10').all();
  const baseLeaders = [
    { telegram_id: 'top1', first_name: 'HKB', username: 'hkb_uz', total_spent_uzs: 200000, rental_count: 6 },
    { telegram_id: 'top2', first_name: 'Сайдулл...', username: 'saydullo', total_spent_uzs: 140000, rental_count: 7 },
    { telegram_id: 'top3', first_name: 'Zukhriddin', username: 'zukhriddin', total_spent_uzs: 108000, rental_count: 20 },
    { telegram_id: 'top4', first_name: 'Журакулов', username: 'jurakulov', total_spent_uzs: 105157, rental_count: 21 },
    { telegram_id: 'top5', first_name: 'rafikhanovich', username: 'rafikhan', total_spent_uzs: 97960, rental_count: 3 },
    { telegram_id: 'top6', first_name: 'Ibodullayev', username: 'ibodullayev', total_spent_uzs: 90995, rental_count: 10 },
    { telegram_id: 'top7', first_name: 'Bahrom', username: 'bahrom', total_spent_uzs: 72300, rental_count: 5 }
  ];
  const merged = [...realUsers, ...baseLeaders].sort((a, b) => b.total_spent_uzs - a.total_spent_uzs).slice(0, 10);
  res.json({ ok: true, leaders: merged });
});

function approveDepositById(depositId, source = 'Avto-Tasdiq') {
  const dep = db.prepare("SELECT * FROM pending_deposits WHERE id = ? AND status = 'PENDING'").get(depositId);
  if (!dep) return null;
  db.transaction(() => {
    db.prepare("UPDATE pending_deposits SET status = 'PAID' WHERE id = ?").run(dep.id);
    db.prepare('UPDATE users SET balance_uzs = balance_uzs + ? WHERE telegram_id = ?').run(dep.exact_amount, dep.telegram_id);
    db.prepare(`INSERT INTO transactions (id, telegram_id, title, subtitle, amount, type) VALUES (?, ?, ?, ?, ?, 'credit')`)
      .run('TX-' + Date.now(), dep.telegram_id, `Balans to'ldirildi`, source, dep.exact_amount);
  })();
  sendTelegramBotMessage(dep.telegram_id, `✅ <b>To'lov tasdiqlandi!</b>\n\n💰 Hisobingizga <b>+${dep.exact_amount.toLocaleString('ru-RU')} so'm</b> qo'shildi.`);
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
  res.send(`<!DOCTYPE html><html lang="uz"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>NftUzb Avto-To'lov</title><style>body{background:#050507;color:#fff;font-family:-apple-system,sans-serif;padding:24px;max-width:420px;margin:auto}.card{background:#121318;border:1px solid #23252f;border-radius:18px;padding:20px;margin-top:16px}input{width:100%;padding:12px;border-radius:10px;border:1px solid #334155;background:#050507;color:#fff;margin:8px 0 14px;font-size:16px;box-sizing:border-box}button{width:100%;padding:13px;border-radius:10px;border:none;background:#2563eb;color:#fff;font-weight:800;font-size:15px}</style></head><body><h2>NftUzb (@CardXabarBot) Ulanish</h2><div>Holat: <strong>${userbotConnected ? 'FAOL' : 'Ulanmagan'}</strong></div><div class="card"><h3>1. Telefon</h3><form method="POST" action="/admin-login/send-code"><input name="phone" placeholder="+998901234567" required /><button type="submit">Kod yuborish</button></form></div><div class="card"><h3>2. Kod</h3><form method="POST" action="/admin-login/verify-code"><input name="code" placeholder="12345" required /><input name="password" type="password" placeholder="2FA parol" /><button type="submit">Tasdiqlash</button></form></div></body></html>`);
});

app.post('/admin-login/send-code', async (req, res) => {
  try {
    pendingPhoneNumber = String(req.body.phone || '').trim();
    userbotClient = new TelegramClient(new StringSession(''), API_ID, API_HASH, { connectionRetries: 5 });
    await userbotClient.connect();
    const result = await userbotClient.sendCode({ apiId: API_ID, apiHash: API_HASH }, pendingPhoneNumber);
    pendingPhoneCodeHash = result.phoneCodeHash;
    res.send(`<body style="background:#050507;color:#fff;padding:30px"><h3>Kod yuborildi!</h3><a href="/admin-login" style="color:#60a5fa">Orqaga</a></body>`);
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
    res.send(`<body style="background:#050507;color:#fff;padding:30px"><h2>Ulandi!</h2><a href="/admin-login" style="color:#60a5fa">Orqaga</a></body>`);
  } catch (e) { res.send(`Xato: ${e.message}`); }
});

app.get('/api/bootstrap', (req, res) => {
  const telegramId = String(req.query.telegramId || 'demo_user_1');
  const username = String(req.query.username || 'foydalanuvchi');
  const firstName = String(req.query.firstName || 'Mehmon');

  db.prepare('INSERT OR IGNORE INTO users (telegram_id, username, first_name, balance_uzs) VALUES (?, ?, ?, 0)').run(telegramId, username, firstName);
  db.prepare('UPDATE users SET username = ?, first_name = ? WHERE telegram_id = ?').run(username, firstName, telegramId);

  const user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(telegramId);
  const rentals = db.prepare(`SELECT r.*, n.name AS nft_name, n.collection_name, n.backdrop_name, n.category, n.daily_price_uzs, n.real_img_url FROM rentals r JOIN nft_items n ON r.nft_id = n.id WHERE r.telegram_id = ? AND r.status = 'ACTIVE' AND r.expires_at > ? ORDER BY r.created_at DESC`).all(telegramId, Date.now());
  const transactions = db.prepare('SELECT * FROM transactions WHERE telegram_id = ? ORDER BY created_at DESC LIMIT 30').all(telegramId);

  res.json({ ok: true, cardNumber: CARD_NUMBER, cardHolder: CARD_HOLDER, serviceFeeUzs: SERVICE_FEE_UZS, user, rentals, transactions });
});

app.post('/api/deposits/create', (req, res) => {
  const { telegramId, network, baseAmount } = req.body;
  const base = Math.max(5000, parseInt(baseAmount, 10) || 20000), net = String(network || 'UZCARD'), tgId = String(telegramId || 'demo_user_1');
  db.prepare('INSERT OR IGNORE INTO users (telegram_id, username, balance_uzs) VALUES (?, ?, 0)').run(tgId, 'user');
  const exactAmount = base + Math.floor(111 + Math.random() * 888);
  const expiresAt = Date.now() + 30 * 60 * 1000;
  const info = db.prepare(`INSERT INTO pending_deposits (telegram_id, network, base_amount, exact_amount, status, expires_at) VALUES (?, ?, ?, ?, 'PENDING', ?)`).run(tgId, net, base, exactAmount, expiresAt);
  res.json({ ok: true, depositId: info.lastInsertRowid, exactAmount, expiresAt });
});

app.post('/api/deposits/upload-receipt', async (req, res) => {
  const { depositId, telegramId, firstName, receiptBase64 } = req.body;
  const dep = db.prepare('SELECT * FROM pending_deposits WHERE id = ?').get(Number(depositId));
  if (!dep) return res.status(404).json({ ok: false, error: "To'lov sessiyasi topilmadi" });

  db.prepare('UPDATE pending_deposits SET receipt_uploaded = 1 WHERE id = ?').run(dep.id);

  if (ADMIN_CHAT_ID && BOT_TOKEN) {
    try {
      if (receiptBase64 && receiptBase64.includes('base64,')) {
        const base64Data = receiptBase64.split('base64,')[1];
        const buffer = Buffer.from(base64Data, 'base64');
        const form = new FormData();
        form.append('chat_id', ADMIN_CHAT_ID);
        form.append('photo', new Blob([buffer], { type: 'image/jpeg' }), 'chek.jpg');
        form.append('caption', `🧾 <b>Yangi to'lov cheki!</b>\n\n👤 Foydalanuvchi: <b>${firstName || telegramId}</b> (<code>${telegramId}</code>)\n💰 Summa: <b>${dep.exact_amount.toLocaleString('ru-RU')} so'm</b>\n🆔 ID: #${dep.id}`);
        form.append('parse_mode', 'HTML');
        form.append('reply_markup', JSON.stringify({
          inline_keyboard: [[
            { text: `✅ Tasdiqlash (${dep.exact_amount.toLocaleString('ru-RU')} so'm)`, callback_data: `approve_dep_${dep.id}` },
            { text: '❌ Rad etish', callback_data: `reject_dep_${dep.id}` }
          ]]
        }));
        await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`, { method: 'POST', body: form });
      }
    } catch (e) {}
  }

  res.json({ ok: true });
});

app.get('/api/deposits/status/:id', (req, res) => {
  const dep = db.prepare('SELECT * FROM pending_deposits WHERE id = ?').get(Number(req.params.id));
  if (!dep) return res.status(404).json({ ok: false });
  res.json({ ok: true, status: dep.status, exactAmount: dep.exact_amount });
});

app.post('/api/rentals/rent', (req, res) => {
  const { telegramId, nftId, days } = req.body;
  const user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(telegramId));
  const item = db.prepare('SELECT * FROM nft_items WHERE id = ?').get(String(nftId));
  if (!user || !item) return res.status(404).json({ ok: false, error: 'Topilmadi' });
  if (item.is_rented === 1) return res.status(400).json({ ok: false, error: 'Band qilingan!' });

  const d = Math.min(34, Math.max(1, Number(days) || 1));
  const rentSubtotal = item.daily_price_uzs * d;
  const totalCost = rentSubtotal + SERVICE_FEE_UZS;
  if (user.balance_uzs < totalCost) return res.status(400).json({ ok: false, error: `Yetmaydi: ${(totalCost - user.balance_uzs).toLocaleString('ru-RU')} so'm` });

  const rentalId = 'RENT-' + Date.now(), expiresAt = Date.now() + d * 24 * 60 * 60 * 1000;

  db.transaction(() => {
    db.prepare('UPDATE users SET balance_uzs = balance_uzs - ?, total_spent_uzs = total_spent_uzs + ?, rental_count = rental_count + 1 WHERE telegram_id = ?')
      .run(totalCost, totalCost, user.telegram_id);
    db.prepare('UPDATE nft_items SET is_rented = 1 WHERE id = ?').run(item.id);
    db.prepare(`INSERT INTO rentals (id, telegram_id, nft_id, days, total_paid_uzs, expires_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(rentalId, user.telegram_id, item.id, d, totalCost, expiresAt);
    db.prepare("INSERT INTO transactions (id, telegram_id, title, subtitle, amount, type) VALUES (?, ?, ?, ?, ?, 'debit')")
      .run('TX-' + Date.now(), user.telegram_id, `Ijara: ${item.name}`, `${d} kun + Xizmat haqi`, totalCost);
  })();

  if (ADMIN_CHAT_ID) {
    sendTelegramBotMessage(ADMIN_CHAT_ID, `💎 <b>Yangi NFT Ijara!</b>\n\n👤 Foydalanuvchi: <b>${user.first_name || user.telegram_id}</b>\n🎁 Aktiv: <b>${item.name}</b> (${d} kun)\n💰 To'lov: <b>${totalCost.toLocaleString('ru-RU')} so'm</b>`);
  }

  res.json({ ok: true, rentalId });
});

app.post('/api/withdrawals/create', (req, res) => {
  const { telegramId, cardNumber, amount } = req.body;
  const tgId = String(telegramId || 'demo_user_1'), amt = parseInt(amount, 10) || 0, cleanCard = String(cardNumber || '').replace(/\s+/g, '');
  const user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(tgId);
  if (!user || amt < 10000 || user.balance_uzs < amt) return res.status(400).json({ ok: false, error: 'Mablag‘ yetarli emas' });
  const wId = 'WD-' + Date.now();
  db.transaction(() => {
    db.prepare('UPDATE users SET balance_uzs = balance_uzs - ? WHERE telegram_id = ?').run(amt, tgId);
    db.prepare('INSERT INTO withdrawals (id, telegram_id, card_number, amount_uzs) VALUES (?, ?, ?, ?)').run(wId, tgId, cleanCard, amt);
    db.prepare("INSERT INTO transactions (id, telegram_id, title, subtitle, amount, type) VALUES (?, ?, ?, ?, ?, 'debit')").run('TX-WD-' + Date.now(), tgId, 'Kartaga yechib olish', `Karta ***${cleanCard.slice(-4)}`, amt);
  })();
  if (ADMIN_CHAT_ID) {
    sendTelegramBotMessage(ADMIN_CHAT_ID, `💸 <b>Yangi pul yechish so'rovi!</b>\n\n👤 ID: <code>${tgId}</code>\n💳 Karta: <code>${cleanCard}</code>\n💰 Summa: <b>${amt.toLocaleString('ru-RU')} so'm</b>`);
  }
  res.json({ ok: true, withdrawalId: wId });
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
            const approved = approveDepositById(depId, 'Admin Tasdiq');
            await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/answerCallbackQuery`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ callback_query_id: cbId, text: approved ? '✅ Balans to‘ldirildi!' : 'Allaqachon tasdiqlangan!' })
            });
          } else if (cbData.startsWith('reject_dep_')) {
            const depId = Number(cbData.replace('reject_dep_', ''));
            db.prepare("UPDATE pending_deposits SET status = 'REJECTED' WHERE id = ?").run(depId);
            await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/answerCallbackQuery`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ callback_query_id: cbId, text: '❌ Rad etildi' })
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
              text: `Salom, ${firstName}!\n\n<b>NftUzb</b> — Telegram NFT ijara bozori: chiroyli username, anonim +888 raqam va gift'lar <b>kunlik ijarada</b>.\n\n• Narx so'mda, sotib olish shart emas\n• NFT himoyalangan hamyonda — muddat tugagach o'zi qaytadi\n• Balans 1 soniyada avto-to'ldiriladi\n\nBozorni ochish uchun pastdagi tugmani bosing:`,
              parse_mode: 'HTML',
              reply_markup: { inline_keyboard: [[{ text: 'Bozorni ochish', web_app: { url: appUrl } }]] }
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

app.listen(PORT, () => console.log(`NftUzb Pro V4 (@${BOT_USERNAME}) ${PORT} portunda çalışıyor...`));