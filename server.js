const path = require('path');
const express = require('express');
const cors = require('cors');
const Database = require('better-sqlite3');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '9040909241:AAGXv1UQfqmedHzdFu0C9tRv0NIeQptZiuc';
const BOT_USERNAME = 'NftUzb_bot';
const WEBHOOK_SECRET = process.env.SMS_WEBHOOK_SECRET || 'nftuzb_secret_key_2026';

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

const db = new Database('nftuzb.db');
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    telegram_id TEXT PRIMARY KEY,
    username TEXT,
    balance_uzs INTEGER DEFAULT 0,
    created_at INTEGER DEFAULT (strftime('%s','now') * 1000)
  );
  CREATE TABLE IF NOT EXISTS pending_deposits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    telegram_id TEXT NOT NULL,
    network TEXT NOT NULL,
    base_amount INTEGER NOT NULL,
    exact_amount INTEGER NOT NULL UNIQUE,
    status TEXT DEFAULT 'PENDING',
    expires_at INTEGER NOT NULL,
    created_at INTEGER DEFAULT (strftime('%s','now') * 1000)
  );
  CREATE TABLE IF NOT EXISTS nft_items (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    contract_address TEXT NOT NULL,
    category TEXT NOT NULL,
    rarity TEXT NOT NULL,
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
    ton_connect_url TEXT,
    is_connected INTEGER DEFAULT 0,
    warned_1h INTEGER DEFAULT 0,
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

const itemCount = db.prepare('SELECT COUNT(*) AS c FROM nft_items').get().c;
if (itemCount === 0) {
  const insertNft = db.prepare(`
    INSERT INTO nft_items (id, name, contract_address, category, rarity, daily_price_uzs, real_img_url)
    VALUES (@id, @name, @contract_address, @category, @rarity, @daily_price_uzs, @real_img_url)
  `);
  const seedNfts = [
    { id: 'nft-1', name: 'Plush Pepe #1042', contract_address: 'EQBG-g6ahkAUGWpefWoh-D_Ye1R22h1s96420', category: 'gift', rarity: 'Afsonaviy', daily_price_uzs: 28000, real_img_url: 'https://nft.fragment.com/gift/plushpepe-1042.medium.jpg' },
    { id: 'nft-2', name: "Durov's Cap #88", contract_address: 'EQD9ikZq5x_2918273645', category: 'gift', rarity: 'Afsonaviy', daily_price_uzs: 24000, real_img_url: 'https://nft.fragment.com/gift/durovscap-88.medium.jpg' },
    { id: 'nft-3', name: 'Swiss Watch #3319', contract_address: 'EQC8273645192837465', category: 'gift', rarity: 'Nodir', daily_price_uzs: 8000, real_img_url: 'https://nft.fragment.com/gift/swisswatch-3319.medium.jpg' },
    { id: 'nft-4', name: 'Precious Peach #714', contract_address: 'EQA1928374650192837', category: 'gift', rarity: 'Epik', daily_price_uzs: 6500, real_img_url: 'https://nft.fragment.com/gift/preciouspeach-714.medium.jpg' },
    { id: 'nft-15', name: '@uzbek', contract_address: 'EQCA14o1-VOpS2efSB2chqc0kY_123456', category: 'username', rarity: 'Qisqa Username', daily_price_uzs: 19000, real_img_url: '' },
    { id: 'nft-17', name: '@amir', contract_address: 'EQCA14o1-VOpS2efSB2chqc0kY_345678', category: 'username', rarity: '4 Harfli VIP', daily_price_uzs: 32000, real_img_url: '' },
    { id: 'nft-19', name: '+888 0777 0777', contract_address: 'EQAOQdwdw8kGftJCSFgOErM1mBjYPe4DBPq8-AhF6vr9si5N', category: 'number', rarity: 'Oltin Raqam', daily_price_uzs: 16000, real_img_url: '' }
  ];
  const insertMany = db.transaction((items) => { for (const item of items) insertNft.run(item); });
  insertMany(seedNfts);
}

app.get('/api/bootstrap', (req, res) => {
  const telegramId = String(req.query.telegramId || 'demo_user_1');
  const username = String(req.query.username || 'foydalanuvchi');
  db.prepare('INSERT OR IGNORE INTO users (telegram_id, username, balance_uzs) VALUES (?, ?, 0)').run(telegramId, username);
  const user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(telegramId);
  const items = db.prepare('SELECT * FROM nft_items').all();
  const rentals = db.prepare(`
    SELECT r.*, n.name AS nft_name, n.category, n.rarity, n.daily_price_uzs, n.real_img_url
    FROM rentals r JOIN nft_items n ON r.nft_id = n.id
    WHERE r.telegram_id = ? AND r.status = 'ACTIVE' AND r.expires_at > ?
    ORDER BY r.created_at DESC
  `).all(telegramId, Date.now());
  const transactions = db.prepare('SELECT * FROM transactions WHERE telegram_id = ? ORDER BY created_at DESC LIMIT 30').all(telegramId);
  const totalUsers = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  const totalDeposited = db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE type = 'credit'").get().s;
  res.json({ ok: true, botUsername: BOT_USERNAME, user, items, rentals, transactions, stats: { totalUsers, totalDeposited } });
});

app.post('/api/rentals/rent', (req, res) => {
  const { telegramId, nftId, days } = req.body;
  const user = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(telegramId));
  const item = db.prepare('SELECT * FROM nft_items WHERE id = ?').get(String(nftId));
  if (!user || !item) return res.status(404).json({ ok: false, error: 'Foydalanuvchi yoki NFT topilmadi' });
  if (item.is_rented === 1) return res.status(400).json({ ok: false, error: 'Bu NFT allaqachon band qilingan!' });
  const d = Number(days) || 1;
  const discount = d === 3 ? 5 : d === 7 ? 10 : d === 30 ? 20 : 0;
  const totalCost = Math.round(item.daily_price_uzs * d * (1 - discount / 100));
  if (user.balance_uzs < totalCost) return res.status(400).json({ ok: false, error: 'Balansingizda mablag‘ yetarli emas!' });
  const rentalId = 'RENT-' + Date.now();
  const expiresAt = Date.now() + d * 24 * 60 * 60 * 1000;
  db.transaction(() => {
    db.prepare('UPDATE users SET balance_uzs = balance_uzs - ? WHERE telegram_id = ?').run(totalCost, user.telegram_id);
    db.prepare('UPDATE nft_items SET is_rented = 1 WHERE id = ?').run(item.id);
    db.prepare('INSERT INTO rentals (id, telegram_id, nft_id, days, total_paid_uzs, expires_at) VALUES (?, ?, ?, ?, ?, ?)').run(rentalId, user.telegram_id, item.id, d, totalCost, expiresAt);
    db.prepare("INSERT INTO transactions (id, telegram_id, title, subtitle, amount, type) VALUES (?, ?, ?, ?, ?, 'debit')").run('TX-' + Date.now(), user.telegram_id, `Ijara: ${item.name}`, `${d} kun • @${BOT_USERNAME}`, totalCost);
  })();
  res.json({ ok: true, rentalId });
});

app.post('/api/webhook/bank-sms', (req, res) => {
  if (req.headers['x-webhook-secret'] !== WEBHOOK_SECRET) return res.status(403).json({ ok: false, error: 'Noto‘g‘ri kalit' });
  const smsText = String(req.body.text || '');
  const match = smsText.match(/\+?([\d\s]{4,12})\s*(?:so'm|som|UZS)/i);
  if (!match) return res.json({ ok: false, ignored: true });
  const amount = parseInt(match[1].replace(/\s+/g, ''), 10);
  const dep = db.prepare("SELECT * FROM pending_deposits WHERE exact_amount = ? AND status = 'PENDING' AND expires_at > ?").get(amount, Date.now());
  if (!dep) return res.json({ ok: false, reason: 'Mos to‘lov topilmadi' });
  db.transaction(() => {
    db.prepare("UPDATE pending_deposits SET status = 'PAID' WHERE id = ?").run(dep.id);
    db.prepare('UPDATE users SET balance_uzs = balance_uzs + ? WHERE telegram_id = ?').run(amount, dep.telegram_id);
    db.prepare("INSERT INTO transactions (id, telegram_id, title, subtitle, amount, type) VALUES (?, ?, ?, ?, ?, 'credit')").run('TX-' + Date.now(), dep.telegram_id, `Balans to'ldirildi (${dep.network})`, 'Avto-tasdiq SMS', amount);
  })();
  res.json({ ok: true, credited: amount });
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
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: msg.chat.id,
              text: `💎 <b>NftUzb (@${BOT_USERNAME})</b> rasmiy NFT va Username ijara platformasiga xush kelibsiz!\n\n✨ Telegram sovg‘alari, qisqa @username va +888 raqamlarni bir zumda ijaraga oling.\n\nPastdagi tugma orqali bozorni oching:`,
              parse_mode: 'HTML',
              reply_markup: { inline_keyboard: [[{ text: '💎 NftUzb Bozorini Ochish', web_app: { url: appUrl } }]] }
            })
          });
        }
      }
    }
  } catch (e) {}
  setTimeout(pollTelegramUpdates, 2000);
}
pollTelegramUpdates();

app.listen(PORT, () => console.log(`NftUzb (@${BOT_USERNAME}) Backend ${PORT} portunda çalışıyor...`));
