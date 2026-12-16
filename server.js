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
const REDIS_URL = (process.env.UPSTASH_REDIS_REST_URL || '').trim();
const REDIS_TOKEN = (process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
const ADMIN_CHAT_ID = (process.env.ADMIN_CHAT_ID || '').trim();
const DB_FILE = path.join(__dirname, 'db.json');
let db = { users: {}, topups: [], rentals: [], orders: [], rateUzs: 46000, serviceFeeUzs: 2000 };
function saveDb() { try { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); } catch (_) {} }
app.get('/api/health', (req, res) => res.json({ ok: true }));
app.listen(PORT, () => console.log('FRENT Market v12 on', PORT));