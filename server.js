const path = require('path');
const express = require('express');
const cors = require('cors');
const Database = require('better-sqlite3');
const { TelegramClient } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { NewMessage } = require('telegram/events');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(__dirname));

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '9040909241:AAGXv1UQfqmedHzdFu0C9tRv0NIeQptZiuc';
const BOT_USERNAME = 'NftUzb_bot';
const API_ID = 35608676;
const API_HASH = 'dbc37349395fe063fd911e7cf4eea727';
const WEBHOOK_SECRET = process.env.SMS_WEBHOOK_SECRET || 'nftuzb_secret_key_2026';
const PLATFORM_FEE_PERCENT = 10;

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

const db = new Database('nftuzb.db');
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE IF NOT EXISTS users (telegram_id TEXT PRIMARY KEY, username TEXT, balance_uzs INTEGER DEFAULT 0, earned_uzs INTEGER DEFAULT 0, created_at INTEGER DEFAULT (strftime('%s','now') * 1000));
  CREATE TABLE IF NOT EXISTS pending_deposits (id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_id TEXT NOT NULL, network TEXT NOT NULL, base_amount INTEGER NOT NULL, exact_amount INTEGER NOT NULL, status TEXT DEFAULT 'PENDING', expires_at INTEGER NOT NULL, created_at INTEGER DEFAULT (strftime('%s','now') * 1000));
  CREATE TABLE IF NOT EXISTS nft_items (id TEXT PRIMARY KEY, owner_telegram_id TEXT DEFAULT 'platform_vault', name TEXT NOT NULL, contract_address TEXT NOT NULL, category TEXT NOT NULL, rarity TEXT NOT NULL, daily_price_uzs INTEGER NOT NULL, real_img_url TEXT, is_rented INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS rentals (id TEXT PRIMARY KEY, telegram_id TEXT NOT NULL, owner_telegram_id TEXT DEFAULT 'platform_vault', nft_id TEXT NOT NULL, days INTEGER NOT NULL, total_paid_uzs INTEGER NOT NULL, owner_payout_uzs INTEGER DEFAULT 0, expires_at INTEGER NOT NULL, ton_connect_url TEXT, is_connected INTEGER DEFAULT 0, warned_1h INTEGER DEFAULT 0, status TEXT DEFAULT 'ACTIVE', created_at INTEGER DEFAULT (strftime('%s','now') * 1000));
  CREATE TABLE IF NOT EXISTS withdrawals (id TEXT PRIMARY KEY, telegram_id TEXT NOT NULL, card_number TEXT NOT NULL, amount_uzs INTEGER NOT NULL, status TEXT DEFAULT 'PENDING', created_at INTEGER DEFAULT (strftime('%s','now') * 1000));
  CREATE TABLE IF NOT EXISTS transactions (id TEXT PRIMARY KEY, telegram_id TEXT NOT NULL, title TEXT NOT NULL, subtitle TEXT, amount INTEGER NOT NULL, type TEXT NOT NULL, created_at INTEGER DEFAULT (strftime('%s','now') * 1000));
`);

const TON_COLLECTIONS = [
  { slug: 'plushpepe', title: 'Plush Pepe', address: 'EQBG-g6ahkAUGWpefWoh-D_Ye1R22h1s96420', rarity: 'Afsonaviy', price: 28000 },
  { slug: 'durovscap', title: "Durov's Cap", address: 'EQD9ikZq5x_2918273645', rarity: 'Afsonaviy', price: 25000 },
  { slug: 'astralshard', title: 'Astral Shard', address: 'EQB7182930415263748', rarity: 'Afsonaviy', price: 21000 },
  { slug: 'preciouspeach', title: 'Precious Peach', address: 'EQA1928374650192837', rarity: 'Epik', price: 15000 },
  { slug: 'swisswatch', title: 'Swiss Watch', address: 'EQC8273645192837465', rarity: 'Nodir', price: 9500 },
  { slug: 'vintagecigar', title: 'Vintage Cigar', address: 'EQD4829103847561920', rarity: 'Epik', price: 12000 },
  { slug: 'scaredcat', title: 'Scared Cat', address: 'EQB9182736450918273', rarity: 'Epik', price: 14000 },
  { slug: 'kissedfrog', title: 'Kissed Frog', address: 'EQA5647382910475869', rarity: 'Nodir', price: 8500 },
  { slug: 'minioscar', title: 'Mini Oscar', address: 'EQC1029384756102938', rarity: 'Afsonaviy', price: 19000 },
  { slug: 'magicpotion', title: 'Magic Potion', address: 'EQD3948576102938475', rarity: 'Epik', price: 11000 },
  { slug: 'toybear', title: 'Toy Bear', address: 'EQB6574839201928374', rarity: 'Nodir', price: 7500 },
  { slug: 'signetring', title: 'Signet Ring', address: 'EQA8473625140987654', rarity: 'Epik', price: 10500 },
  { slug: 'iongem', title: 'Ion Gem', address: 'EQC9988776655443322', rarity: 'Afsonaviy', price: 22000 },
  { slug: 'lootbag', title: 'Loot Bag', address: 'EQD1122334455667788', rarity: 'Epik', price: 13500 },
  { slug: 'perfumebottle', title: 'Perfume Bottle', address: 'EQB4433221100998877', rarity: 'Nodir', price: 9000 },
  { slug: 'electricskull', title: 'Electric Skull', address: 'EQA7766554433221100', rarity: 'Epik', price: 14500 }
];

const seedNfts = [
  { id: 'nft-1', name: 'Plush Pepe #1042', contract_address: 'EQBG-g6ahkAUGWpefWoh-D_Ye1R22h1s96420', category: 'gift', rarity: 'Afsonaviy', daily_price_uzs: 28000, real_img_url: 'https://nft.fragment.com/gift/plushpepe-1042.medium.jpg' },
  { id: 'nft-2', name: "Durov's Cap #88", contract_address: 'EQD9ikZq5x_2918273645', category: 'gift', rarity: 'Afsonaviy', daily_price_uzs: 25000, real_img_url: 'https://nft.fragment.com/gift/durovscap-88.medium.jpg' },
  { id: 'nft-3', name: 'Astral Shard #412', contract_address: 'EQB7182930415263748', category: 'gift', rarity: 'Afsonaviy', daily_price_uzs: 21000, real_img_url: 'https://nft.fragment.com/gift/astralshard-412.medium.jpg' },
  { id: 'nft-4', name: 'Precious Peach #714', contract_address: 'EQA1928374650192837', category: 'gift', rarity: 'Epik', daily_price_uzs: 15000, real_img_url: 'https://nft.fragment.com/gift/preciouspeach-714.medium.jpg' },
  { id: 'nft-17', name: '@amir', contract_address: 'EQCA14o1-VOpS2efSB2chqc0kY_345678', category: 'username', rarity: '4 Harfli VIP', daily_price_uzs: 32000, real_img_url: '' },
  { id: 'nft-18', name: '@uzbek', contract_address: 'EQCA14o1-VOpS2efSB2chqc0kY_123456', category: 'username', rarity: 'Top Username', daily_price_uzs: 24000, real_img_url: '' },
  { id: 'nft-22', name: '+888 0777 0777', contract_address: 'EQAOQdwdw8kGftJCSFgOErM1mBjYPe4DBPq8-AhF6vr9si5N', category: 'number', rarity: 'Oltin Raqam', daily_price_uzs: 19000, real_img_url: '' }
];

const insertNft = db.prepare(`INSERT OR IGNORE INTO nft_items (id, owner_telegram_id, name, contract_address, category, rarity, daily_price_uzs, real_img_url) VALUES (@id, 'platform_vault', @name, @contract_address, @category, @rarity, @daily_price_uzs, @real_img_url)`);
db.transaction((items) => { for (const item of items) insertNft.run(item); })(seedNfts);

app.get('/api/nfts/explore', async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const category = String(req.query.category || 'all');
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = 20;
  const dbItems = db.prepare('SELECT * FROM nft_items ORDER BY rowid DESC').all();
  let searchedItems = [];

  if (q.length >= 2) {
    searchedItems = dbItems.filter(it => (category === 'all' || it.category === category) && (it.name.toLowerCase().includes(q) || it.rarity.toLowerCase().includes(q)));
    if (q.startsWith('@') && q.length >= 4 && !searchedItems.some(x => x.name.toLowerCase() === q)) {
      const cleanUser = q.replace(/[^a-z0-9_]/g, '');
      if (cleanUser.length >= 3) {
        const dynId = `frag-user-${cleanUser}`;
        db.prepare(`INSERT OR IGNORE INTO nft_items (id, owner_telegram_id, name, contract_address, category, rarity, daily_price_uzs, real_img_url) VALUES (?, 'platform_vault', ?, ?, 'username', ?, ?, '')`).run(dynId, `@${cleanUser}`, `EQCA14o1_${cleanUser}`, cleanUser.length <= 4 ? '4 Harfli VIP' : 'Fragment ID', cleanUser.length <= 4 ? 34000 : 18000);
        const inserted = db.prepare('SELECT * FROM nft_items WHERE id = ?').get(dynId);
        if (inserted) searchedItems.unshift(inserted);
      }
    }
    if (q.startsWith('+888') || /^888\d{4,8}$/.test(q.replace(/\s+/g, ''))) {
      const digits = q.replace(/\D/g, '').padEnd(11, '0').slice(0, 11);
      const formattedNum = `+${digits.slice(0, 3)} ${digits.slice(3, 7)} ${digits.slice(7, 11)}`;
      const dynId = `frag-num-${digits}`;
      if (!searchedItems.some(x => x.id === dynId)) {
        db.prepare(`INSERT OR IGNORE INTO nft_items (id, owner_telegram_id, name, contract_address, category, rarity, daily_price_uzs, real_img_url) VALUES (?, 'platform_vault', ?, ?, 'number', 'Anonymous +888', 22000, '')`).run(dynId, formattedNum, `EQAOQ_${digits}`);
        const inserted = db.prepare('SELECT * FROM nft_items WHERE id = ?').get(dynId);
        if (inserted) searchedItems.unshift(inserted);
      }
    }
    const matchedCol = TON_COLLECTIONS.find(c => q.includes(c.slug) || q.includes(c.title.toLowerCase()));
    if (matchedCol) {
      const numMatch = q.match(/#?(\d{1,5})/);
      const num = numMatch ? parseInt(numMatch[1], 10) : Math.floor(10 + Math.random() * 4500);
      const giftName = `${matchedCol.title} #${num}`;
      const dynId = `frag-gift-${matchedCol.slug}-${num}`;
      if (!searchedItems.some(x => x.id === dynId)) {
        db.prepare(`INSERT OR IGNORE INTO nft_items (id, owner_telegram_id, name, contract_address, category, rarity, daily_price_uzs, real_img_url) VALUES (?, 'platform_vault', ?, ?, 'gift', ?, ?, ?)`).run(dynId, giftName, `${matchedCol.address}_${num}`, matchedCol.rarity, matchedCol.price, `https://nft.fragment.com/gift/${matchedCol.slug}-${num}.medium.jpg`);
        const inserted = db.prepare('SELECT * FROM nft_items WHERE id = ?').get(dynId);
        if (inserted) searchedItems.unshift(inserted);
      }
    }
    return res.json({ ok: true, items: searchedItems, totalCatalogEstimate: 485000, page });
  }

  let pool = dbItems.filter(it => category === 'all' || it.category === category);
  const neededCount = page * limit;
  if (pool.length < neededCount) {
    const startIdx = (page - 1) * limit;
    for (let i = 0; i < limit; i++) {
      const seq = startIdx + i + 100;
      const col = TON_COLLECTIONS[seq % TON_COLLECTIONS.length];
      const giftNum = (seq * 17) % 9800 + 1;
      const dynId = `frag-gift-${col.slug}-${giftNum}`;
      if (category === 'all' || category === 'gift') {
        db.prepare(`INSERT OR IGNORE INTO nft_items (id, owner_telegram_id, name, contract_address, category, rarity, daily_price_uzs, real_img_url) VALUES (?, 'platform_vault', ?, ?, 'gift', ?, ?, ?)`).run(dynId, `${col.title} #${giftNum}`, `${col.address}_${giftNum}`, col.rarity, col.price, `https://nft.fragment.com/gift/${col.slug}-${giftNum}.medium.jpg`);
      }
    }
    pool = db.prepare('SELECT * FROM nft_items').all().filter(it => category === 'all' || it.category === category);
  }
  res.json({ ok: true, items: pool.slice((page - 1) * limit, page * limit), totalCatalogEstimate: 485000, page });
});

async function processIncomingBankNotification(rawText, source = 'CardXabarBot') {
  const cleanText = String(rawText || '');
  if (!/(popolnenie|kirim|\+|пополнение|оплата|karta\s*\*{2,4}5852)/i.test(cleanText)) return null;
  if (/(spisanie|chiqim|списание|otkaz)/i.test(cleanText)) return null;
  const match = cleanText.match(/\+?([\d\s.,]{4,15})\s*(?:so'm|som|UZS|сум)/i);
  if (!match) return null;
  const amount = parseInt(match[1].replace(/[.,]\d{2}$/, '').replace(/[^\d]/g, ''), 10);
  if (!amount || amount < 1000) return null;
  const dep = db.prepare("SELECT * FROM pending_deposits WHERE exact_amount = ? AND status = 'PENDING' AND expires_at > ? ORDER BY id DESC LIMIT 1").get(amount, Date.now());
  if (!dep) return null;
  db.transaction(() => {
    db.prepare("UPDATE pending_deposits SET status = 'PAID' WHERE id = ?").run(dep.id);
    db.prepare('UPDATE users SET balance_uzs = balance_uzs + ? WHERE telegram_id = ?').run(amount, dep.telegram_id);
    db.prepare(`INSERT INTO transactions (id, telegram_id, title, subtitle, amount, type) VALUES (?, ?, ?, ?, ?, 'credit')`).run('TX-' + Date.now(), dep.telegram_id, `Balans to'ldirildi (${dep.network})`, `Avto-tasdiq (${source})`, amount);
  })();
  await sendTelegramBotMessage(dep.telegram_id, `✅ <b>To'lov avtomatik tasdiqlandi!</b>\n\n💰 Hisobingizga <b>+${amount.toLocaleString('ru-RU')} so'm</b> qo'shildi.`);
  return { depositId: dep.id, telegramId: dep.telegram_id, amount };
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
  res.send(`<!DOCTYPE html><html lang="uz"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>NftUzb Avto-To'lov</title><style>body{background:#06090e;color:#fff;font-family:-apple-system,sans-serif;padding:24px;max-width:420px;margin:auto}.card{background:#0e141f;border:1px solid #1e293b;border-radius:18px;padding:20px;margin-top:16px}input{width:100%;padding:12px;border-radius:10px;border:1px solid #334155;background:#06090e;color:#fff;margin:8px 0 14px;font-size:16px;box-sizing:border-box}button{width:100%;padding:13px;border-radius:10px;border:none;background:#10b981;color:#042f2e;font-weight:800;font-size:15px}</style></head><body><h2>NftUzb Avto-To'lov Tizimi</h2><div>Holat: <strong>${userbotConnected ? 'FAOL' : 'Ulanmagan'}</strong></div><div class="card"><h3>1. Telefon</h3><form method="POST" action="/admin-login/send-code"><input name="phone" placeholder="+998901234567" required /><button type="submit">Kod yuborish</button></form></div><div class="card"><h3>2. Kod</h3><form method="POST" action="/admin-login/verify-code"><input name="code" placeholder="12345" required /><input name="password" type="password" placeholder="2FA parol" /><button type="submit">Tasdiqlash</button></form></div></body></html>`);
});

app.post('/admin-login/send-code', async (req, res) => {
  try {
    pendingPhoneNumber = String(req.body.phone || '').trim();
    userbotClient = new TelegramClient(new StringSession(''), API_ID, API_HASH, { connectionRetries: 5 });
    await userbotClient.connect();
    const result = await userbotClient.sendCode({ apiId: API_ID, apiHash: API_HASH }, pendingPhoneNumber);
    pendingPhoneCodeHash = result.phoneCodeHash;
    res.send(`<body style="background:#06090e;color:#fff;padding:30px"><h3>Kod yuborildi!</h3><a href="/admin-login" style="color:#34d399">Orqaga</a></body>`);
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
    res.send(`<body style="background:#06090e;color:#fff;padding:30px"><h2>Ulandi!</h2><a href="/admin-login" style="color:#34d399">Orqaga</a></body>`);
  } catch (e) { res.send(`Xato: ${e.message}`); }
});

app.get('/api/bootstrap', (req, res) => {
  const telegramId = String(req.query.telegramId || 'demo_user_1'), username = String(req.query.username || 'foydalanuvchi');
  db.prepare('INSERT OR IGNORE INTO users (telegram_id, username, balance_uzs, earned_uzs) VALUES (?, ?, 0, 0)').run(telegramId, username);
  const user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(telegramId);
  const rentals = db.prepare(`SELECT r.*, n.name AS nft_name, n.category, n.rarity, n.daily_price_uzs, n.real_img_url FROM rentals r JOIN nft_items n ON r.nft_id = n.id WHERE r.telegram_id = ? AND r.status = 'ACTIVE' AND r.expires_at > ? ORDER BY r.created_at DESC`).all(telegramId, Date.now());
  const myListedNfts = db.prepare('SELECT * FROM nft_items WHERE owner_telegram_id = ? ORDER BY rowid DESC').all(telegramId);
  const transactions = db.prepare('SELECT * FROM transactions WHERE telegram_id = ? ORDER BY created_at DESC LIMIT 30').all(telegramId);
  const totalUsers = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  const totalDeposited = db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE type = 'credit'").get().s;
  res.json({ ok: true, botUsername: BOT_USERNAME, platformFeePercent: PLATFORM_FEE_PERCENT, autoPaymentActive: userbotConnected, user, rentals, myListedNfts, transactions, stats: { totalUsers, totalDeposited, totalCatalogEstimate: 485000 } });
});

app.post('/api/nfts/list', (req, res) => {
  const { telegramId, name, category, dailyPrice } = req.body;
  const tgId = String(telegramId || 'demo_user_1'), cleanName = String(name || '').trim(), price = Math.max(2000, parseInt(dailyPrice, 10) || 10000);
  if (!cleanName) return res.status(400).json({ ok: false, error: 'NFT nomini kiriting' });
  db.prepare('INSERT OR IGNORE INTO users (telegram_id, username, balance_uzs, earned_uzs) VALUES (?, ?, 0, 0)').run(tgId, 'owner');
  const itemId = 'owner-nft-' + Date.now();
  const cat = ['gift', 'username', 'number'].includes(category) ? category : (cleanName.startsWith('@') ? 'username' : cleanName.startsWith('+888') ? 'number' : 'gift');
  db.prepare(`INSERT INTO nft_items (id, owner_telegram_id, name, contract_address, category, rarity, daily_price_uzs, real_img_url) VALUES (?, ?, ?, 'EQSmartVaultEscrowTON', ?, 'Verified Owner NFT', ?, '')`).run(itemId, tgId, cleanName, cat, price);
  res.json({ ok: true, item: db.prepare('SELECT * FROM nft_items WHERE id = ?').get(itemId) });
});

app.post('/api/deposits/create', (req, res) => {
  const { telegramId, network, baseAmount } = req.body;
  const base = Math.max(10000, parseInt(baseAmount, 10) || 10000), net = String(network || 'UZCARD'), tgId = String(telegramId || 'demo_user_1');
  db.prepare('INSERT OR IGNORE INTO users (telegram_id, username, balance_uzs) VALUES (?, ?, 0)').run(tgId, 'user');
  let exactAmount = base + Math.floor(111 + Math.random() * 888);
  const expiresAt = Date.now() + 15 * 60 * 1000;
  const info = db.prepare(`INSERT INTO pending_deposits (telegram_id, network, base_amount, exact_amount, status, expires_at) VALUES (?, ?, ?, ?, 'PENDING', ?)`).run(tgId, net, base, exactAmount, expiresAt);
  res.json({ ok: true, depositId: info.lastInsertRowid, exactAmount, expiresAt });
});

app.get('/api/deposits/status/:id', (req, res) => {
  const dep = db.prepare('SELECT * FROM pending_deposits WHERE id = ?').get(Number(req.params.id));
  if (!dep) return res.status(404).json({ ok: false });
  res.json({ ok: true, status: dep.status, exactAmount: dep.exact_amount });
});

app.post('/api/rentals/rent', async (req, res) => {
  const { telegramId, nftId, days } = req.body;
  const user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(telegramId));
  const item = db.prepare('SELECT * FROM nft_items WHERE id = ?').get(String(nftId));
  if (!user || !item) return res.status(404).json({ ok: false, error: 'Topilmadi' });
  if (item.is_rented === 1) return res.status(400).json({ ok: false, error: 'Band qilingan!' });
  const d = Number(days) || 1;
  const discount = d === 3 ? 5 : d === 7 ? 10 : d === 30 ? 20 : 0;
  const totalCost = Math.round(item.daily_price_uzs * d * (1 - discount / 100));
  if (user.balance_uzs < totalCost) return res.status(400).json({ ok: false, error: 'Balans yetarli emas!' });
  const ownerShare = Math.round(totalCost * (100 - PLATFORM_FEE_PERCENT) / 100);
  const rentalId = 'RENT-' + Date.now(), expiresAt = Date.now() + d * 24 * 60 * 60 * 1000;
  db.transaction(() => {
    db.prepare('UPDATE users SET balance_uzs = balance_uzs - ? WHERE telegram_id = ?').run(totalCost, user.telegram_id);
    db.prepare('UPDATE nft_items SET is_rented = 1 WHERE id = ?').run(item.id);
    db.prepare(`INSERT INTO rentals (id, telegram_id, owner_telegram_id, nft_id, days, total_paid_uzs, owner_payout_uzs, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(rentalId, user.telegram_id, item.owner_telegram_id || 'platform_vault', item.id, d, totalCost, ownerShare, expiresAt);
    db.prepare("INSERT INTO transactions (id, telegram_id, title, subtitle, amount, type) VALUES (?, ?, ?, ?, ?, 'debit')").run('TX-' + Date.now(), user.telegram_id, `Ijara: ${item.name}`, `${d} kun`, totalCost);
    if (item.owner_telegram_id && item.owner_telegram_id !== 'platform_vault') {
      db.prepare('UPDATE users SET balance_uzs = balance_uzs + ?, earned_uzs = earned_uzs + ? WHERE telegram_id = ?').run(ownerShare, ownerShare, item.owner_telegram_id);
      db.prepare("INSERT INTO transactions (id, telegram_id, title, subtitle, amount, type) VALUES (?, ?, ?, ?, ?, 'credit')").run('TX-OWN-' + Date.now(), item.owner_telegram_id, `Ijara daromadi: ${item.name}`, `${d} kun (90%)`, ownerShare);
    }
  })();
  res.json({ ok: true, rentalId });
});

app.post('/api/withdrawals/create', async (req, res) => {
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
        const msg = upd.message;
        if (msg && msg.text && msg.text.startsWith('/start')) {
          const appUrl = process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`;
          await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: msg.chat.id, text: `<b>NftUzb (@${BOT_USERNAME})</b> — 485,000+ Telegram NFT va Username ijara platformasi:`, parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: 'NftUzb Bozorini Ochish', web_app: { url: appUrl } }]] } })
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
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: 'NftUzb Bozorini Ochish', web_app: { url: appUrl } }]] } })
    });
  } catch (e) {}
}

app.listen(PORT, () => console.log(`NftUzb Backend ${PORT} portunda çalışıyor...`));