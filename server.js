const express = require('express');
const fs = require('fs');
const path = require('path');
const app = express();
app.use(express.json());
app.use(express.static(__dirname));
const PORT = process.env.PORT || 3000;
const BOT_TOKEN = (process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '').trim();
const APP_URL = (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || '').trim();
const ADMIN_CHAT_ID = (process.env.ADMIN_CHAT_ID || '').trim();
const DB_FILE = path.join(__dirname, 'db.json');
let db = { users: {}, orders: [], rateUzs: 46000 };
try { if (fs.existsSync(DB_FILE)) db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) }; } catch (e) {}
function saveDb() { try { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); } catch (e) {} }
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
app.post('/bot/webhook', async (req, res) => {
  try {
    const msg = req.body && (req.body.message || req.body.edited_message);
    if (msg && msg.text && msg.text.startsWith('/start')) {
      await sendTg(msg.chat.id, "👋 <b>FRENT Market</b> aktif! To'lovlar qaytarilmaydi (No refund).");
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ ok: false }); }
});
app.get('/api/user/:id', (req, res) => {
  const id = String(req.params.id);
  if (!db.users[id]) { db.users[id] = { id, balance: 0, totalSpent: 0 }; saveDb(); }
  res.json({ ok: true, user: db.users[id] });
});
app.post('/api/order/create', async (req, res) => {
  try {
    const { userId, priceUzs, months } = req.body || {};
    const u = db.users[String(userId)] || { id: String(userId), balance: 0, totalSpent: 0 };
    const cost = Number(priceUzs || 0);
    if (u.balance < cost) return res.status(400).json({ ok: false, error: 'Balans yetarli emas' });
    u.balance -= cost;
    u.totalSpent += cost;
    db.users[u.id] = u;
    saveDb();
    if (ADMIN_CHAT_ID) await sendTg(ADMIN_CHAT_ID, '🛒 Buyurtma: ' + months + ' oy / ' + cost + " so'm");
    res.json({ ok: true, user: u });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.listen(PORT, async () => {
  console.log('Running on', PORT);
  if (BOT_TOKEN && APP_URL) {
    try {
      await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/setWebhook?url=' + encodeURIComponent(APP_URL.replace(/\/+$/, '') + '/bot/webhook'));
    } catch (e) {}
  }
});