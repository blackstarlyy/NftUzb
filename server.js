require('dotenv').config();

const express = require('express');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const {
  TonClient,
  WalletContractV4,
  WalletContractV5R1,
  SendMode,
  internal,
  toNano,
  fromNano,
  Address,
  Cell
} = require('@ton/ton');
const { mnemonicToPrivateKey, keyPairFromSeed } = require('@ton/crypto');
const bip39 = require('bip39');
const { derivePath } = require('ed25519-hd-key');
const { startCardXabarListener } = require('./cardxabar_listener');
const { requestMarketappUrl: retryMarketappRequest, sleep } = require('./marketapp_retry');

const pkg = require('./package.json');
const APP_VERSION = pkg.version || '2.9.2';

const app = express();
app.use(express.json({ limit: '1mb' }));

// Malformed JSON error handler
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ ok: false, error: 'Invalid JSON payload' });
  }
  return next(err);
});

const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = (process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '').trim();
const MARKETAPP_TOKEN = (process.env.MARKETAPP_TOKEN || '').trim();
const TON_WALLET_MNEMONIC = (process.env.TON_WALLET_MNEMONIC || '').trim();
const TONCENTER_API_KEY = (process.env.TONCENTER_API_KEY || '').trim();
const APP_URL = (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || 'https://nftuzb.onrender.com').trim();
const ADMIN_CHAT_ID = (process.env.ADMIN_CHAT_ID || '').trim();
const ADMIN_IDS = ADMIN_CHAT_ID.split(',').map((s) => s.trim()).filter(Boolean);
const ADMIN_API_KEY = (process.env.ADMIN_API_KEY || '').trim();
const TELEGRAM_WEBHOOK_SECRET = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
const WELCOME_GIF_URL = (process.env.WELCOME_GIF_URL || '').trim();
const UPSTASH_URL = (process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
const UPSTASH_TOKEN = (process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
const ALLOW_INSECURE_DEV_AUTH = String(process.env.ALLOW_INSECURE_DEV_AUTH || '').toLowerCase() === 'true';
const INIT_DATA_MAX_AGE_SEC = Math.max(300, Number(process.env.INIT_DATA_MAX_AGE_SEC || 7 * 24 * 60 * 60));

const MIN_TOPUP_UZS = Math.max(1000, Number(process.env.MIN_TOPUP_UZS || 5000));
const MAX_TOPUP_UZS = Math.max(MIN_TOPUP_UZS, Number(process.env.MAX_TOPUP_UZS || 5000000));
const TOPUP_EXPIRE_MS = 2 * 60 * 60 * 1000;
const MARKETAPP_GAS_BUFFER_TON = Math.max(0.05, Number(process.env.MARKETAPP_GAS_BUFFER_TON || 0.1));
const MARKETAPP_GAS_BUFFER_NANO = toNano(MARKETAPP_GAS_BUFFER_TON.toFixed(9));

const DEFAULT_CARD_NUMBER = (process.env.CARD_NUMBER || '5614 6820 0349 5852').trim();
const DEFAULT_CARD_HOLDER = (process.env.CARD_HOLDER || 'Tölqin Sindarov').trim();
const ENV_CARD_LAST4 = (process.env.CARD_LAST4 || '').replace(/\D+/g, '').slice(-4);
const DEFAULT_RATE_UZS = Math.max(1000, Number(process.env.TON_RATE_UZS || 55000));
const DEFAULT_SERVICE_FEE_UZS = Math.max(0, Number(process.env.SERVICE_FEE_UZS || 2200));

const DB_FILE = path.join(__dirname, 'db.json');
const REDIS_DB_KEY = 'frent_market_db_v1';
const MARKETAPP_RENTED_URL = 'https://marketapp.org/rent/?tab=rented&subtab=gifts&view=list';
const PUBLIC_DIR = path.join(__dirname, 'public');

// Security: Never expose project root via express.static(__dirname).
// Only serve explicit public assets (index.html, guide banner, optional /public dir).
if (fs.existsSync(PUBLIC_DIR)) {
  app.use('/public', express.static(PUBLIC_DIR));
}

app.get('/', (req, res) => {
  const indexPath = path.join(__dirname, 'index.html');
  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath);
  }
  return res.status(404).send('index.html topilmadi');
});

function sendGuideBanner(req, res) {
  const candidates = ['guide-banner.jpg', 'guide-banner.jpeg', 'guide-banner.JPEG', 'guide-banner.JPG'];
  for (const name of candidates) {
    const p = path.join(__dirname, name);
    if (fs.existsSync(p)) {
      return res.sendFile(p);
    }
  }
  return res.status(404).end();
}
app.get('/guide-banner.jpg', sendGuideBanner);
app.get('/guide-banner.jpeg', sendGuideBanner);
app.get('/guide-banner.JPEG', sendGuideBanner);

function escapeHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function hasValidAdminKey(req) {
  if (!ADMIN_API_KEY) return false;
  const provided = String(req.headers['x-admin-key'] || req.query.key || '').trim();
  return safeEqual(provided, ADMIN_API_KEY);
}

function requireAdminKey(req, res, next) {
  if (!ADMIN_API_KEY) {
    return res.status(503).json({ ok: false, error: 'ADMIN_API_KEY is not configured on the server' });
  }
  if (!hasValidAdminKey(req)) {
    return res.status(403).json({ ok: false, error: 'Forbidden' });
  }
  return next();
}

function isAdminUser(id) {
  if (id === undefined || id === null || ADMIN_IDS.length === 0) return false;
  return ADMIN_IDS.includes(String(id).trim());
}

function verifyTelegramInitData(initDataStr) {
  if (!initDataStr || !BOT_TOKEN) return null;
  try {
    const params = new URLSearchParams(initDataStr);
    const hash = params.get('hash');
    if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return null;

    const authDateSec = Number(params.get('auth_date') || 0);
    if (authDateSec > 0 && INIT_DATA_MAX_AGE_SEC > 0) {
      const nowSec = Math.floor(Date.now() / 1000);
      if (nowSec - authDateSec > INIT_DATA_MAX_AGE_SEC || authDateSec - nowSec > 300) {
        return null;
      }
    }

    params.delete('hash');
    const dataCheckString = Array.from(params.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');
    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
    const computedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

    if (!safeEqual(computedHash.toLowerCase(), hash.toLowerCase())) return null;

    const userRaw = params.get('user');
    if (!userRaw) return null;
    const parsedUser = JSON.parse(userRaw);
    if (!parsedUser || !parsedUser.id) return null;
    return parsedUser;
  } catch (e) {
    return null;
  }
}

function resolveAuthenticatedUser(req, res, fallbackId = '') {
  const initData = String(req.headers['x-telegram-init-data'] || '').trim();
  if (initData && BOT_TOKEN) {
    const verifiedUser = verifyTelegramInitData(initData);
    if (verifiedUser && verifiedUser.id) {
      const fullName = [verifiedUser.first_name, verifiedUser.last_name].filter(Boolean).join(' ');
      return {
        id: String(verifiedUser.id),
        name: fullName,
        username: verifiedUser.username || '',
        verified: true
      };
    }
    res.status(401).json({ ok: false, error: 'Telegram autentifikatsiyasi yaroqsiz. Ilovani Telegram orqali qayta oching.' });
    return null;
  }

  // Strict auth in production when BOT_TOKEN is configured
  if (BOT_TOKEN && !ALLOW_INSECURE_DEV_AUTH) {
    res.status(401).json({ ok: false, error: 'Ilovani Telegram bot orqali oching (initData topilmadi).' });
    return null;
  }

  const cleanFallback = String(fallbackId || 'guest_user').trim();
  if (!cleanFallback) {
    res.status(400).json({ ok: false, error: 'userId topilmadi' });
    return null;
  }
  return { id: cleanFallback, name: '', username: '', verified: false };
}

function parseTonAddressSafe(rawAddr) {
  const clean = String(rawAddr || '').trim();
  if (!clean) return null;
  try {
    return Address.parse(clean);
  } catch (e) {
    return null;
  }
}

function normalizeTonAddress(rawAddr) {
  const parsed = parseTonAddressSafe(rawAddr);
  return parsed ? parsed.toString({ bounceable: false }) : '';
}

const STAR_UNIT_COST_UZS = Number(process.env.STAR_UNIT_COST_UZS || 240);
const PREMIUM_SUPPLIER_COST_UZS = {
  '1 oy': Number(process.env.PREM_1M_COST_UZS || 36000),
  '3 oy': Number(process.env.PREM_3M_COST_UZS || 138000),
  '6 oy': Number(process.env.PREM_6M_COST_UZS || 185000),
  '12 oy': Number(process.env.PREM_12M_COST_UZS || 329000)
};

const GIFT_CATALOG = [
  { name: 'Heart', price: Number(process.env.GIFT_HEART_UZS || 6000), supplierCost: 4200, stars: 15, art: '💝' },
  { name: 'Bear', price: Number(process.env.GIFT_BEAR_UZS || 6000), supplierCost: 4200, stars: 15, art: '🧸' },
  { name: 'Gift Box', price: Number(process.env.GIFT_BOX_UZS || 10000), supplierCost: 7000, stars: 25, art: '🎁' },
  { name: 'Rose', price: Number(process.env.GIFT_ROSE_UZS || 10000), supplierCost: 7000, stars: 25, art: '🌹' },
  { name: 'Rocket', price: Number(process.env.GIFT_ROCKET_UZS || 20000), supplierCost: 14000, stars: 50, art: '🚀' },
  { name: 'Champagne', price: Number(process.env.GIFT_CHAMPAGNE_UZS || 20000), supplierCost: 14000, stars: 50, art: '🍾' },
  { name: 'Trophy', price: Number(process.env.GIFT_TROPHY_UZS || 40000), supplierCost: 28000, stars: 100, art: '🏆' },
  { name: 'Ring', price: Number(process.env.GIFT_RING_UZS || 40000), supplierCost: 28000, stars: 100, art: '💍' },
  { name: 'Diamond', price: Number(process.env.GIFT_DIAMOND_UZS || 40000), supplierCost: 28000, stars: 100, art: '💎' }
];

const GIFT_PRICES_UZS = Object.fromEntries(GIFT_CATALOG.map((g) => [g.name, g.price]));
const GIFT_SUPPLIER_COST_UZS = Object.fromEntries(GIFT_CATALOG.map((g) => [g.name, g.supplierCost]));

const PRO_PLANS = [
  { key: 'pro_30', label: '30 kun', days: 30, price: Number(process.env.PRO_30_UZS || 29000) },
  { key: 'pro_90', label: '90 kun', days: 90, price: Number(process.env.PRO_90_UZS || 69000) }
];

const VPN_PLANS = [
  { key: 'vpn_30', label: '30 kun', days: 30, traffic: 'Cheksiz trafik', price: Number(process.env.VPN_30_UZS || 14850), proPrice: Number(process.env.VPN_30_PRO_UZS || 10300), supplierCost: 6000 },
  { key: 'vpn_60', label: '60 kun', days: 60, traffic: 'Cheksiz trafik', price: Number(process.env.VPN_60_UZS || 24900), proPrice: Number(process.env.VPN_60_PRO_UZS || 17400), supplierCost: 11000 },
  { key: 'vpn_90', label: '90 kun', days: 90, traffic: 'Cheksiz trafik', price: Number(process.env.VPN_90_UZS || 33750), proPrice: Number(process.env.VPN_90_PRO_UZS || 23600), supplierCost: 15000 }
];

const DONAT_GAMES = [
  {
    id: 'pubg',
    name: 'PUBG Mobile',
    unit: 'UC',
    idPlaceholder: 'Player ID (masalan: 5123456789)',
    idHint: "Faqat o'yindagi Player ID kerak, parol so'ralmaydi.",
    needsServer: false,
    accent: 'amber',
    packages: [
      { id: 'pubg_60', label: '60 UC', price: 10800, proPrice: 9500, supplierCost: 8200 },
      { id: 'pubg_325', label: '325 UC', price: 54000, proPrice: 51000, supplierCost: 44000 },
      { id: 'pubg_660', label: '660 UC', price: 108000, proPrice: 105000, supplierCost: 90000 },
      { id: 'pubg_1800', label: '1800 UC', price: 279000, proPrice: 272000, supplierCost: 235000 },
      { id: 'pubg_3850', label: '3850 UC', price: 555000, proPrice: 542000, supplierCost: 470000 },
      { id: 'pubg_8100', label: '8100 UC', price: 1099000, proPrice: 1075000, supplierCost: 940000 }
    ]
  },
  {
    id: 'freefire',
    name: 'Free Fire',
    unit: 'Olmos',
    idPlaceholder: 'Player UID (masalan: 1928374650)',
    idHint: "Faqat Free Fire UID kiriting, parol so'ralmaydi.",
    needsServer: false,
    accent: 'sky',
    packages: [
      { id: 'ff_100', label: '100 Olmos', price: 12600, proPrice: 11200, supplierCost: 9800 },
      { id: 'ff_310', label: '310 Olmos', price: 36900, proPrice: 34500, supplierCost: 30000 },
      { id: 'ff_520', label: '520 Olmos', price: 61500, proPrice: 58500, supplierCost: 50000 },
      { id: 'ff_1060', label: '1060 Olmos', price: 122000, proPrice: 118000, supplierCost: 102000 },
      { id: 'ff_2180', label: '2180 Olmos', price: 245000, proPrice: 238000, supplierCost: 205000 },
      { id: 'ff_5600', label: '5600 Olmos', price: 619000, proPrice: 604000, supplierCost: 525000 }
    ]
  },
  {
    id: 'mlbb',
    name: 'Mobile Legends',
    unit: 'Diamonds',
    idPlaceholder: 'User ID (masalan: 123456789)',
    idHint: 'User ID va Server (Zone) ID kiriting.',
    needsServer: true,
    accent: 'indigo',
    packages: [
      { id: 'ml_86', label: '86 Diamonds', price: 15700, proPrice: 14200, supplierCost: 12000 },
      { id: 'ml_172', label: '172 Diamonds', price: 30900, proPrice: 28900, supplierCost: 24500 },
      { id: 'ml_257', label: '257 Diamonds', price: 46500, proPrice: 43900, supplierCost: 37500 },
      { id: 'ml_706', label: '706 Diamonds', price: 124000, proPrice: 119000, supplierCost: 103000 },
      { id: 'ml_2195', label: '2195 Diamonds', price: 369000, proPrice: 358000, supplierCost: 315000 },
      { id: 'ml_wp', label: 'Weekly Pass', price: 24900, proPrice: 22900, supplierCost: 19500 }
    ]
  },
  {
    id: 'standoff2',
    name: 'Standoff 2',
    unit: 'Gold',
    idPlaceholder: 'O\'yinchi ID (masalan: 45678912)',
    idHint: 'Standoff 2 profilingizdagi ID raqamini kiriting.',
    needsServer: false,
    accent: 'rose',
    packages: [
      { id: 'so_100', label: '100 Gold', price: 21600, proPrice: 19500, supplierCost: 16500 },
      { id: 'so_500', label: '500 Gold', price: 89000, proPrice: 84000, supplierCost: 72000 },
      { id: 'so_1000', label: '1000 Gold', price: 169000, proPrice: 161000, supplierCost: 140000 },
      { id: 'so_3000', label: '3000 Gold', price: 489000, proPrice: 472000, supplierCost: 410000 }
    ]
  },
  {
    id: 'codm',
    name: 'Call of Duty Mobile',
    unit: 'CP',
    idPlaceholder: 'UID (masalan: 6742891032)',
    idHint: 'Faqat Call of Duty Mobile UID kerak.',
    needsServer: false,
    accent: 'red',
    packages: [
      { id: 'cod_80', label: '80 CP', price: 12600, proPrice: 11200, supplierCost: 9800 },
      { id: 'cod_420', label: '420 CP', price: 59000, proPrice: 55500, supplierCost: 47000 },
      { id: 'cod_880', label: '880 CP', price: 118000, proPrice: 112000, supplierCost: 95000 },
      { id: 'cod_2400', label: '2400 CP', price: 295000, proPrice: 285000, supplierCost: 245000 }
    ]
  },
  {
    id: 'genshin',
    name: 'Genshin Impact',
    unit: 'Genesis',
    idPlaceholder: 'UID (masalan: 712345678)',
    idHint: 'UID va Server regionini kiriting (Europe / Asia / America).',
    needsServer: true,
    accent: 'gold',
    packages: [
      { id: 'gi_60', label: '60 Genesis', price: 12600, proPrice: 11200, supplierCost: 9600 },
      { id: 'gi_300', label: '300+30 Genesis', price: 59000, proPrice: 55500, supplierCost: 47500 },
      { id: 'gi_980', label: '980+110 Genesis', price: 179000, proPrice: 171000, supplierCost: 148000 },
      { id: 'gi_welkin', label: 'Welkin Moon', price: 59000, proPrice: 55000, supplierCost: 47000 }
    ]
  }
];

const VIRTUAL_NUM_APPS = [
  { id: 'telegram', name: 'Telegram', baseMin: 3900, proMin: 3000, multiplier: 1.0, iconBg: '#0ea5e9' },
  { id: 'instagram', name: 'Instagram', baseMin: 600, proMin: 450, multiplier: 0.25, iconBg: '#e1306c' },
  { id: 'whatsapp', name: 'WhatsApp', baseMin: 4100, proMin: 3100, multiplier: 1.05, iconBg: '#22c55e' },
  { id: 'google', name: 'Google', baseMin: 600, proMin: 450, multiplier: 0.25, iconBg: '#3b82f6' },
  { id: 'tiktok', name: 'TikTok', baseMin: 1200, proMin: 900, multiplier: 0.4, iconBg: '#1e293b' },
  { id: 'facebook', name: 'Facebook', baseMin: 1500, proMin: 1100, multiplier: 0.45, iconBg: '#2563eb' },
  { id: 'openai', name: 'ChatGPT / OpenAI', baseMin: 4500, proMin: 3400, multiplier: 1.15, iconBg: '#10b981' },
  { id: 'discord', name: 'Discord', baseMin: 1800, proMin: 1350, multiplier: 0.55, iconBg: '#6366f1' }
];

const VIRTUAL_NUM_COUNTRIES = [
  { id: 'id', name: 'Indoneziya', nameRu: 'Индонезия', flag: '🇮🇩', tgPrice: 3900, tgProPrice: 3000, stock: 100194, popular: true, cheapest: true },
  { id: 'ca', name: 'Kanada (virtual)', nameRu: 'Канада (вирт.)', flag: '🇨🇦', tgPrice: 4100, tgProPrice: 3100, stock: 48220, popular: true, cheapest: true },
  { id: 'uz', name: "O'zbekiston", nameRu: 'Узбекистан', flag: '🇺🇿', tgPrice: 27700, tgProPrice: 21200, stock: 1240, popular: true, cheapest: false },
  { id: 'tr', name: 'Turkiya', nameRu: 'Турция', flag: '🇹🇷', tgPrice: 11500, tgProPrice: 8900, stock: 8420, popular: true, cheapest: false },
  { id: 'kz', name: "Qozog'iston", nameRu: 'Казахстан', flag: '🇰🇿', tgPrice: 14900, tgProPrice: 11500, stock: 5130, popular: true, cheapest: false },
  { id: 'ru', name: 'Rossiya', nameRu: 'Россия', flag: '🇷🇺', tgPrice: 16200, tgProPrice: 12600, stock: 18400, popular: true, cheapest: false },
  { id: 'us', name: 'AQSH (USA)', nameRu: 'США (USA)', flag: '🇺🇸', tgPrice: 8900, tgProPrice: 6900, stock: 31200, popular: true, cheapest: true },
  { id: 'gb', name: 'Buyuk Britaniya', nameRu: 'Великобритания', flag: '🇬🇧', tgPrice: 12800, tgProPrice: 9900, stock: 14650, popular: false, cheapest: false },
  { id: 'de', name: 'Germaniya', nameRu: 'Германия', flag: '🇩🇪', tgPrice: 18500, tgProPrice: 14300, stock: 6320, popular: false, cheapest: false },
  { id: 'in', name: 'Hindiston', nameRu: 'Индия', flag: '🇮🇳', tgPrice: 5400, tgProPrice: 4200, stock: 62100, popular: false, cheapest: true },
  { id: 'ph', name: 'Filippin', nameRu: 'Филиппины', flag: '🇵🇭', tgPrice: 4900, tgProPrice: 3800, stock: 41800, popular: false, cheapest: true },
  { id: 'my', name: 'Malayziya', nameRu: 'Малайзия', flag: '🇲🇾', tgPrice: 6800, tgProPrice: 5300, stock: 19300, popular: false, cheapest: true }
];

const REKLAMA_PLANS = [
  { key: 'ad_post', label: 'Post (24 soat)', desc: 'Kanalda 1 ta reklama posti, 24 soat saqlanadi', price: Number(process.env.AD_POST_UZS || 35000), supplierCost: 5000 },
  { key: 'ad_bot', label: 'Bot xabarnoma', desc: 'Bot foydalanuvchilariga umumiy xabar yuborish', price: Number(process.env.AD_BOT_UZS || 75000), supplierCost: 10000 },
  { key: 'ad_pin', label: 'Pin + 48 soat', desc: 'Kanalda 48 soat qadalgan (pin) reklama posti', price: Number(process.env.AD_PIN_UZS || 120000), supplierCost: 15000 },
  { key: 'ad_banner', label: 'Haftalik banner', desc: 'Mini App bosh sahifasida 7 kun banner', price: Number(process.env.AD_BANNER_UZS || 250000), supplierCost: 25000 }
];

const TON_SELL_MARKUP_PCT = Math.max(0, Number(process.env.TON_SELL_MARKUP_PCT || 5));
const TON_MIN_AMOUNT = Math.max(0.1, Number(process.env.TON_MIN_AMOUNT || 0.5));
const TON_MAX_AMOUNT = Math.max(TON_MIN_AMOUNT, Number(process.env.TON_MAX_AMOUNT || 100));

function isUserPro(u) {
  return Boolean(u && Number(u.proUntil || 0) > Date.now());
}

function getVirtualNumPrice(appObj, countryObj, usePro = false) {
  const base = usePro ? countryObj.tgProPrice : countryObj.tgPrice;
  if (appObj.id === 'telegram') return base;
  const raw = Math.round((base * appObj.multiplier) / 100) * 100;
  return Math.max(usePro ? appObj.proMin : appObj.baseMin, raw);
}

const SERVICE_PRICES = {
  stars: {
    '15 Stars': Number(process.env.STARS_15_UZS || 15000),
    '50 Stars': Number(process.env.STARS_50_UZS || 45000),
    '100 Stars': Number(process.env.STARS_100_UZS || 85000),
    '500 Stars': Number(process.env.STARS_500_UZS || 390000),
    '1000 Stars': Number(process.env.STARS_1000_UZS || 750000),
    '2500 Stars': Number(process.env.STARS_2500_UZS || 1800000),
    '5000 Stars': Number(process.env.STARS_5000_UZS || 3500000)
  },
  premium: {
    '1 oy': Number(process.env.PREM_1M_UZS || 55000),
    '3 oy': Number(process.env.PREM_3M_UZS || 175000),
    '6 oy': Number(process.env.PREM_6M_UZS || 239000),
    '12 oy': Number(process.env.PREM_12M_UZS || 419000)
  },
  gifts: GIFT_PRICES_UZS
};

function computeOrderEconomics(cleanType, cleanLabel, sellCost, overrideSupplierCost = null) {
  let supplierCost = overrideSupplierCost !== null ? Number(overrideSupplierCost) : 0;
  let deliveryMode = 'manual_admin';
  let initialStatus = 'Jarayonda';

  if (cleanType === 'Telegram Stars') {
    const starsCount = parseInt(String(cleanLabel).replace(/\D+/g, ''), 10) || 0;
    supplierCost = starsCount * STAR_UNIT_COST_UZS;
    deliveryMode = 'manual_stars';
    initialStatus = 'Jarayonda';
  } else if (cleanType === 'Telegram Premium') {
    supplierCost = PREMIUM_SUPPLIER_COST_UZS[cleanLabel] || Math.round(sellCost * 0.8);
    if (String(cleanLabel).startsWith('1 oy')) {
      deliveryMode = 'profile_login';
      initialStatus = 'Profilga kirish kutilmoqda';
    } else {
      deliveryMode = 'manual_premium_gift';
      initialStatus = 'Jarayonda';
    }
  } else if (cleanType === 'Telegram Gift') {
    const cleanGiftName = String(cleanLabel).replace(/\s*\(\d+\s*Stars\)\s*$/i, '').trim();
    supplierCost = GIFT_SUPPLIER_COST_UZS[cleanGiftName] || Math.round(sellCost * 0.7);
    deliveryMode = 'manual_gift';
    initialStatus = 'Jarayonda';
  } else if (cleanType === 'VPN') {
    if (overrideSupplierCost === null) supplierCost = Math.round(sellCost * 0.55);
    deliveryMode = 'manual_vpn';
    initialStatus = 'Jarayonda';
  } else if (cleanType === 'Game Donat') {
    if (overrideSupplierCost === null) supplierCost = Math.round(sellCost * 0.82);
    deliveryMode = 'manual_donat';
    initialStatus = 'Jarayonda';
  } else if (cleanType === 'Virtual Number') {
    if (overrideSupplierCost === null) supplierCost = Math.round(sellCost * 0.65);
    deliveryMode = 'manual_sms';
    initialStatus = 'Raqam tayyorlanmoqda';
  } else if (cleanType === 'TON') {
    if (overrideSupplierCost === null) supplierCost = Math.round(sellCost / (1 + TON_SELL_MARKUP_PCT / 100));
    deliveryMode = 'manual_ton';
    initialStatus = 'Jarayonda';
  } else if (cleanType === 'Reklama') {
    if (overrideSupplierCost === null) supplierCost = Math.round(sellCost * 0.15);
    deliveryMode = 'manual_ad';
    initialStatus = 'Ko\'rib chiqilmoqda';
  } else if (cleanType === 'FRENT Pro') {
    supplierCost = 0;
    deliveryMode = 'auto_pro';
    initialStatus = 'Ulandi';
  }

  const profitUzs = sellCost - supplierCost;
  return { supplierCost, profitUzs, deliveryMode, initialStatus };
}

let isDbReady = false;
let redisLoadedSuccessfully = false;
let saveQueue = Promise.resolve();
let cardXabarClient = null;
let catalogRefreshInterval = null;
let isAutoRentActive = false;

const userLocks = new Map();
function runWithUserLock(userId, fn) {
  const key = String(userId || 'anon');
  const prev = userLocks.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  const cleanup = next.finally(() => {
    if (userLocks.get(key) === cleanup) userLocks.delete(key);
  });
  userLocks.set(key, cleanup);
  return next;
}

let db = {
  users: {},
  topups: [],
  rentals: [],
  orders: [],
  processedCardMsgIds: [],
  rateUzs: DEFAULT_RATE_UZS,
  serviceFeeUzs: DEFAULT_SERVICE_FEE_UZS,
  cardNumber: DEFAULT_CARD_NUMBER,
  cardHolder: DEFAULT_CARD_HOLDER
};

function getCardLast4() {
  const fromCard = String(db.cardNumber || '').replace(/\D+/g, '').slice(-4);
  return fromCard || ENV_CARD_LAST4 || '';
}

function expireStaleTopups() {
  if (!Array.isArray(db.topups)) return false;
  const cutoff = Date.now() - TOPUP_EXPIRE_MS;
  let changed = false;
  for (const t of db.topups) {
    if (t && t.status === 'pending' && (t.createdAt || 0) < cutoff) {
      t.status = 'expired';
      t.expiredAt = Date.now();
      changed = true;
    }
  }
  return changed;
}

function cleanupOldRecords() {
  expireStaleTopups();
  const now = Date.now();
  const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;
  if (Array.isArray(db.topups)) {
    db.topups = db.topups.filter((t) => (t.createdAt || 0) >= sevenDaysAgo || t.status === 'pending');
    if (db.topups.length > 2000) {
      db.topups = db.topups.slice(0, 2000);
    }
  }
  if (Array.isArray(db.orders) && db.orders.length > 2000) {
    const active = db.orders.filter((o) => o.status !== 'Ulandi' && o.status !== 'Bajarildi');
    const done = db.orders.filter((o) => o.status === 'Ulandi' || o.status === 'Bajarildi').slice(0, 1500);
    db.orders = [...active, ...done].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }
  if (Array.isArray(db.rentals) && db.rentals.length > 2000) {
    const active = db.rentals.filter((r) => (r.expiresAt || 0) > now || r.deliveryStatus !== 'connected');
    const ended = db.rentals.filter((r) => (r.expiresAt || 0) <= now && r.deliveryStatus === 'connected').slice(0, 1500);
    db.rentals = [...active, ...ended].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }
}

function getUniqueExactTopupAmount(baseAmount) {
  expireStaleTopups();
  const cutoff = Date.now() - TOPUP_EXPIRE_MS;
  const taken = new Set(
    (db.topups || [])
      .filter((t) => t && t.status === 'pending' && (t.createdAt || 0) >= cutoff)
      .map((t) => Number(t.exactAmountUzs || t.amountUzs || 0))
  );

  for (let offset = 0; offset < 1000; offset++) {
    const candidate = baseAmount + offset;
    if (!taken.has(candidate)) {
      return { exactAmountUzs: candidate, offsetUzs: offset };
    }
  }
  const fallbackOffset = Math.floor(Math.random() * 900) + 100;
  return { exactAmountUzs: baseAmount + fallbackOffset, offsetUzs: fallbackOffset };
}

const tonClient = new TonClient({
  endpoint: 'https://toncenter.com/api/v2/jsonRPC',
  apiKey: TONCENTER_API_KEY || undefined
});

let tonRpcQueue = Promise.resolve();
function enqueueTonRpc(fn) {
  const task = tonRpcQueue.then(async () => {
    try {
      return await fn();
    } finally {
      await sleep(350);
    }
  });
  tonRpcQueue = task.catch(() => {});
  return task;
}

async function callTonRpcWithRetry(fn, retries = 3, initialBackoff = 1500) {
  return enqueueTonRpc(async () => {
    let backoff = initialBackoff;
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        return await fn();
      } catch (err) {
        const msg = String(err && err.message ? err.message : err);
        const is429 = msg.includes('429') || (err && err.response && err.response.status === 429);
        if (!is429 || attempt === retries) {
          throw err;
        }
        console.warn(`[Toncenter 429] Deneme ${attempt}/${retries}, ${backoff}ms bekleniyor...`);
        await sleep(backoff);
        backoff *= 2;
      }
    }
  });
}

let treasuryWallet = null;
let treasuryKeyPair = null;
let treasuryAddressStr = '';
let treasuryAddressRaw = '';
let treasuryWalletVersion = '';

async function initTreasuryWallet() {
  if (!TON_WALLET_MNEMONIC) {
    console.warn('TON_WALLET_MNEMONIC topilmadi — avtomatik TON tolov ochiq emas.');
    return;
  }
  try {
    const words = TON_WALLET_MNEMONIC.split(/\s+/).filter(Boolean);
    if (words.length !== 24 && words.length !== 12) {
      console.error('TON_WALLET_MNEMONIC xato uzunlikda:', words.length);
      return;
    }

    const candidates = [];
    try {
      const mnemonicStr = words.join(' ');
      if (bip39.validateMnemonic(mnemonicStr)) {
        const seed = await bip39.mnemonicToSeed(mnemonicStr);
        const derived = derivePath("m/44'/607'/0'", seed.toString('hex'));
        const bipKeyPair = keyPairFromSeed(derived.key);
        candidates.push({
          label: 'BIP39-V5R1 (W5)',
          keyPair: bipKeyPair,
          wallet: WalletContractV5R1.create({ workchain: 0, publicKey: bipKeyPair.publicKey })
        });
        candidates.push({
          label: 'BIP39-V4R2',
          keyPair: bipKeyPair,
          wallet: WalletContractV4.create({ workchain: 0, publicKey: bipKeyPair.publicKey })
        });
      }
    } catch (e) {
      console.error('BIP-39 derive hatasi:', e.message);
    }

    try {
      const stdKeyPair = await mnemonicToPrivateKey(words);
      candidates.push({
        label: 'TON-V5R1 (W5)',
        keyPair: stdKeyPair,
        wallet: WalletContractV5R1.create({ workchain: 0, publicKey: stdKeyPair.publicKey })
      });
      candidates.push({
        label: 'TON-V4R2',
        keyPair: stdKeyPair,
        wallet: WalletContractV4.create({ workchain: 0, publicKey: stdKeyPair.publicKey })
      });
    } catch (e) {
      console.error('Standard TON derive hatasi:', e.message);
    }

    if (candidates.length === 0) {
      console.error('TON hamyon: hech qanday kalit yaratib bo\'lmadi.');
      return;
    }

    let best = candidates[0];
    let bestBal = -1n;

    for (const c of candidates) {
      const addrStr = c.wallet.address.toString({ bounceable: false });
      let bal = 0n;
      try {
        bal = await callTonRpcWithRetry(() => tonClient.getBalance(c.wallet.address), 3, 1500);
        await sleep(300);
      } catch (e) {
        console.error(`[${c.label}] bakiye kontrol hatasi:`, e.message);
      }
      console.log(`Aday cuzdan [${c.label}]: ${addrStr} | Bakiye: ${fromNano(bal)} TON`);
      if (bal > bestBal) {
        bestBal = bal;
        best = c;
      }
    }

    treasuryWallet = best.wallet;
    treasuryKeyPair = best.keyPair;
    treasuryWalletVersion = best.label;
    treasuryAddressStr = treasuryWallet.address.toString({ bounceable: false });
    treasuryAddressRaw = treasuryWallet.address.toRawString();
    console.log('Kasa TON hamyoni ulandi:', treasuryAddressStr, '| Version:', treasuryWalletVersion);
  } catch (err) {
    console.error('TON hamyon init xatosi:', err.message);
  }
}

async function getTreasuryBalanceTon() {
  if (!treasuryWallet) return 0;
  try {
    const bal = await callTonRpcWithRetry(() => tonClient.getBalance(treasuryWallet.address), 3, 1500);
    return Number(fromNano(bal));
  } catch (err) {
    console.error('TON bakiye okuma hatasi:', err.message);
    return 0;
  }
}

async function sendMarketappTransaction(messages) {
  if (!treasuryWallet || !treasuryKeyPair) {
    throw new Error('Kasa TON hamyoni sozlanmagan');
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new Error('Yuboriladigan TON xabarlari bo\'sh');
  }
  const contract = tonClient.open(treasuryWallet);
  const seqno = await callTonRpcWithRetry(() => contract.getSeqno(), 3, 1500);

  let totalBufferedNano = 0n;
  const tonMessages = messages.map((m) => {
    let bodyCell = undefined;
    if (m.payload) {
      try {
        bodyCell = Cell.fromBase64(m.payload);
      } catch (e) {
        bodyCell = undefined;
      }
    }
    let initObj = undefined;
    if (m.stateInit) {
      try {
        const initCell = Cell.fromBase64(m.stateInit);
        const slice = initCell.beginParse();
        const code = slice.loadMaybeRef() || undefined;
        const data = slice.loadMaybeRef() || undefined;
        if (code || data) initObj = { code, data };
      } catch (e) {
        initObj = undefined;
      }
    }
    const originalAmount = BigInt(String(m.amount || '0'));
    if (originalAmount <= 0n) {
      throw new Error('Noto\'g\'ri transaction summasi');
    }
    // Marketapp kontratining 1003 (yetersiz gas/miktar) hatasi vermemesi icin gas tamponu.
    // Artan miktar islem sonunda otomatik olarak cuzdana iade edilir.
    const bufferedAmount = originalAmount + MARKETAPP_GAS_BUFFER_NANO;
    totalBufferedNano += bufferedAmount;

    return internal({
      to: Address.parse(m.address),
      value: bufferedAmount,
      bounce: typeof m.bounce === 'boolean' ? m.bounce : true,
      init: initObj,
      body: bodyCell
    });
  });

  await callTonRpcWithRetry(() => contract.sendTransfer({
    seqno,
    secretKey: treasuryKeyPair.secretKey,
    sendMode: SendMode.PAY_GAS_SEPARATELY | SendMode.IGNORE_ERRORS,
    messages: tonMessages
  }), 3, 1500);

  return { ok: true, seqno, totalBufferedTon: fromNano(totalBufferedNano) };
}

async function verifyTxOnChain(contractAddrStr, maxChecks = 8, txSentAtSec = Math.floor(Date.now() / 1000) - 5) {
  const target = String(contractAddrStr || '').trim();
  const baseUrl = 'https://toncenter.com/api/v2/getTransactions';
  const headers = TONCENTER_API_KEY ? { 'X-API-Key': TONCENTER_API_KEY } : {};

  for (let i = 0; i < maxChecks; i++) {
    await sleep(i === 0 ? 5000 : 3000);
    try {
      const url = `${baseUrl}?address=${encodeURIComponent(target)}&limit=10`;
      const resp = await fetch(url, { headers });
      if (resp.status === 429) {
        console.warn(`[verifyTxOnChain 429] Deneme ${i + 1}/${maxChecks}, 4000ms bekleniyor...`);
        await sleep(4000);
        continue;
      }
      if (!resp.ok) continue;
      const data = await resp.json();
      const txs = (data && Array.isArray(data.result)) ? data.result : [];
      const recent = txs.find((tx) => {
        if ((tx.utime || 0) < txSentAtSec) return false;
        const src = tx.in_msg && tx.in_msg.source;
        if (src && treasuryAddressRaw) {
          const srcParsed = parseTonAddressSafe(src);
          if (srcParsed && srcParsed.toRawString() !== treasuryAddressRaw) {
            return false;
          }
        }
        return true;
      });
      if (!recent) continue;

      const desc = recent.description || {};
      const compute = desc.compute_ph || {};
      const exitCode = compute.exit_code;
      const success = compute.success;
      const aborted = desc.aborted === true;

      if (success === false || (typeof exitCode === 'number' && exitCode !== 0) || aborted) {
        return { verified: true, bounced: true, exitCode: exitCode ?? 'aborted' };
      }
      if (success === true && exitCode === 0) {
        return { verified: true, bounced: false, exitCode: 0 };
      }
    } catch (e) {
      console.warn('[verifyTxOnChain] RPC hatasi:', e.message);
    }
  }
  return { verified: false, bounced: false, exitCode: null };
}

function loadDbFromDisk() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        db = {
          ...db,
          ...parsed,
          users: parsed.users && typeof parsed.users === 'object' ? parsed.users : db.users,
          topups: Array.isArray(parsed.topups) ? parsed.topups : db.topups,
          rentals: Array.isArray(parsed.rentals) ? parsed.rentals : db.rentals,
          orders: Array.isArray(parsed.orders) ? parsed.orders : db.orders,
          processedCardMsgIds: Array.isArray(parsed.processedCardMsgIds) ? parsed.processedCardMsgIds : db.processedCardMsgIds
        };
      }
    }
  } catch (err) {
    console.error('DB yuklash xatosi:', err.message);
  }
}

function saveDbToDisk() {
  try {
    cleanupOldRecords();
    const tmpFile = DB_FILE + '.tmp';
    fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf8');
    fs.renameSync(tmpFile, DB_FILE);
  } catch (err) {
    console.error('DB saqlash xatosi:', err.message);
  }
}

function parseRedisValue(raw) {
  let curr = raw;
  for (let i = 0; i < 3; i++) {
    if (typeof curr === 'string') {
      try {
        curr = JSON.parse(curr);
      } catch (e) {
        break;
      }
    }
  }
  return curr;
}

function reconcileApprovedTopupsAndBalances() {
  if (!db.users || typeof db.users !== 'object') db.users = {};
  if (!Array.isArray(db.topups)) db.topups = [];
  if (!Array.isArray(db.orders)) db.orders = [];
  if (!Array.isArray(db.rentals)) db.rentals = [];

  for (const t of db.topups) {
    if (t && t.status === 'approved' && t.userId) {
      const uid = String(t.userId);
      if (!db.users[uid]) {
        db.users[uid] = createEmptyUser(uid, 'Foydalanuvchi');
      }
      if (!t.creditedToBalance) {
        const amt = Number(t.exactAmountUzs || t.amountUzs || 0);
        if (amt > 0) {
          db.users[uid].balance = Number(db.users[uid].balance || 0) + amt;
          t.creditedToBalance = true;
        }
      }
    }
  }
}

async function loadDbFromRedis() {
  if (!UPSTASH_URL || !UPSTASH_TOKEN) {
    console.warn('DIQQAT: Upstash Redis sozlanmagan! Malumotlar faqat lokal db.json faylida saqlanadi.');
    isDbReady = true;
    return false;
  }

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const resp = await fetch(UPSTASH_URL + '/get/' + encodeURIComponent(REDIS_DB_KEY), {
        headers: { Authorization: 'Bearer ' + UPSTASH_TOKEN }
      });
      if (!resp.ok) continue;
      const data = await resp.json();
      if (data && data.result !== undefined && data.result !== null && String(data.result).trim() !== '') {
        const parsed = parseRedisValue(data.result);
        if (parsed && typeof parsed === 'object') {
          // Redis is the authoritative source of truth when loaded cleanly.
          // Only preserve local disk users that do not exist in Redis at all.
          const mergedUsers = { ...(parsed.users && typeof parsed.users === 'object' ? parsed.users : {}) };
          if (db.users && typeof db.users === 'object') {
            for (const [uid, lu] of Object.entries(db.users)) {
              if (!mergedUsers[uid]) {
                mergedUsers[uid] = lu;
              }
            }
          }
          db = {
            ...db,
            ...parsed,
            users: mergedUsers,
            topups: Array.isArray(parsed.topups) ? parsed.topups : (db.topups || []),
            orders: Array.isArray(parsed.orders) ? parsed.orders : (db.orders || []),
            rentals: Array.isArray(parsed.rentals) ? parsed.rentals : (db.rentals || []),
            processedCardMsgIds: Array.isArray(parsed.processedCardMsgIds) ? parsed.processedCardMsgIds : (db.processedCardMsgIds || [])
          };
          reconcileApprovedTopupsAndBalances();
          saveDbToDisk();
        }
      }
      isDbReady = true;
      redisLoadedSuccessfully = true;
      return true;
    } catch (err) {
      await sleep(600);
    }
  }

  console.error('DIQQAT: Redis yuklanmadi! Lokal disk bilan davom etilmoqda (Redis yozish to\'xtatilgan).');
  isDbReady = true;
  return false;
}

function saveDbToRedis() {
  if (!UPSTASH_URL || !UPSTASH_TOKEN || !isDbReady || !redisLoadedSuccessfully) return Promise.resolve();
  saveQueue = saveQueue.then(async () => {
    const payload = JSON.stringify(db);
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const resp = await fetch(UPSTASH_URL + '/set/' + encodeURIComponent(REDIS_DB_KEY), {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + UPSTASH_TOKEN,
            'Content-Type': 'application/json'
          },
          body: payload
        });
        if (resp.ok) {
          await fetch(UPSTASH_URL + '/set/' + encodeURIComponent(REDIS_DB_KEY + '_bak'), {
            method: 'POST',
            headers: {
              Authorization: 'Bearer ' + UPSTASH_TOKEN,
              'Content-Type': 'application/json'
            },
            body: payload
          }).catch(() => {});
          break;
        }
      } catch (err) {
        if (attempt === 2) console.error('Redis yozish xatosi:', err.message);
      }
    }
  });
  return saveQueue;
}

function saveDb() {
  saveDbToDisk();
  return saveDbToRedis();
}

function createEmptyUser(uid, name = 'Foydalanuvchi', username = '') {
  return {
    id: String(uid),
    name: name || 'Foydalanuvchi',
    username: username || '',
    balance: 0,
    totalSpent: 0,
    rentCount: 0,
    refCount: 0,
    refEarned: 0,
    referredBy: '',
    tonAddress: '',
    joinedAt: Date.now()
  };
}

function applyReferralIfEligible(userObj, ref) {
  if (!userObj || userObj.referredBy) return false;
  if (!ref || !String(ref).startsWith('ref_')) return false;
  const refId = String(ref).slice(4).trim();
  if (!refId || !/^\d+$/.test(refId) || refId === userObj.id) return false;

  userObj.referredBy = refId;
  if (!db.users[refId]) {
    db.users[refId] = createEmptyUser(refId, 'Foydalanuvchi ' + refId);
  }
  db.users[refId].refCount = (db.users[refId].refCount || 0) + 1;
  return true;
}

function getUser(id, name = '', username = '', ref = '') {
  const uid = String(id || 'guest_user');
  let changed = false;

  if (!db.users[uid]) {
    db.users[uid] = createEmptyUser(uid, name, username);
    applyReferralIfEligible(db.users[uid], ref);
    changed = true;
  } else {
    if (name && (db.users[uid].name === 'Foydalanuvchi' || db.users[uid].name.startsWith('Foydalanuvchi '))) {
      db.users[uid].name = name;
      changed = true;
    }
    if (username && db.users[uid].username !== username) {
      db.users[uid].username = username;
      changed = true;
    }
    if (!db.users[uid].referredBy && (db.users[uid].totalSpent || 0) === 0 && ref) {
      if (applyReferralIfEligible(db.users[uid], ref)) {
        changed = true;
      }
    }
  }

  if (changed) saveDb();
  return db.users[uid];
}

let BOT_USERNAME = '';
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

async function tgApi(method, payload) {
  if (!BOT_TOKEN) return null;
  try {
    const resp = await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/' + method, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return await resp.json();
  } catch (err) {
    return null;
  }
}

async function sendTg(chatId, text, replyMarkup = null) {
  if (!BOT_TOKEN || !chatId) return null;
  const payload = {
    chat_id: chatId,
    text,
    parse_mode: 'HTML'
  };
  if (replyMarkup) payload.reply_markup = replyMarkup;
  return tgApi('sendMessage', payload);
}

async function sendTgPhoto(chatId, photoUrl, caption, replyMarkup = null) {
  if (!BOT_TOKEN || !chatId || !photoUrl) return null;
  const payload = {
    chat_id: chatId,
    photo: photoUrl,
    caption,
    parse_mode: 'HTML'
  };
  if (replyMarkup) payload.reply_markup = replyMarkup;
  return tgApi('sendPhoto', payload);
}

async function sendTgAnimation(chatId, animationUrl, caption, replyMarkup = null) {
  if (!BOT_TOKEN || !chatId || !animationUrl) return null;
  const payload = {
    chat_id: chatId,
    animation: animationUrl,
    caption,
    parse_mode: 'HTML'
  };
  if (replyMarkup) payload.reply_markup = replyMarkup;
  return tgApi('sendAnimation', payload);
}

async function answerCallback(callbackQueryId, text, showAlert = false) {
  if (!callbackQueryId) return null;
  return tgApi('answerCallbackQuery', {
    callback_query_id: callbackQueryId,
    text,
    show_alert: showAlert
  });
}

async function notifyAdmin(htmlText, replyMarkup = null) {
  const targets = [...ADMIN_IDS, '@frentmarket'].filter(Boolean);
  for (const target of targets) {
    const res = await sendTg(target, htmlText, replyMarkup);
    if (res && res.ok) break;
  }
}

async function setupBotWebhook() {
  if (!BOT_TOKEN || !APP_URL) return { ok: false, error: 'BOT_TOKEN or APP_URL missing' };
  try {
    const base = APP_URL.replace(/\/+$/, '');
    const cleanUrl = base + '/bot/webhook';
    const webhookBody = { url: cleanUrl };
    if (TELEGRAM_WEBHOOK_SECRET) {
      webhookBody.secret_token = TELEGRAM_WEBHOOK_SECRET;
    }
    const webhookRes = await tgApi('setWebhook', webhookBody);

    await tgApi('setChatMenuButton', {
      menu_button: {
        type: 'web_app',
        text: 'Bozor',
        web_app: { url: base }
      }
    });

    await tgApi('setMyCommands', {
      commands: [
        { command: 'start', description: '💎 FRENT Marketni ochish' },
        { command: 'balance', description: '💰 Balans va ijaralarim' },
        { command: 'help', description: 'ℹ️ Yordam va qo\'llanma' }
      ]
    });

    return webhookRes || { ok: false };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function approveTopupRecord(topupId, approvedBy = 'admin') {
  const t = (db.topups || []).find((x) => x.id === String(topupId));
  if (!t) return { ok: false, error: 'Topup topilmadi', statusCode: 404 };

  return runWithUserLock(t.userId, async () => {
    if (t.status === 'approved' || t.creditedToBalance) {
      return { ok: false, alreadyProcessed: true, error: 'Bu to\'lov allaqachon tasdiqlangan', topup: t, statusCode: 409 };
    }
    if (t.status === 'rejected') {
      return { ok: false, alreadyProcessed: true, error: 'Bu to\'lov rad etilgan', topup: t, statusCode: 409 };
    }

    const amount = Number(t.exactAmountUzs || t.amountUzs || 0);
    if (!amount || amount <= 0) {
      return { ok: false, error: 'Noto\'g\'ri summa', statusCode: 400 };
    }

    t.status = 'approved';
    t.approvedAt = Date.now();
    t.approvedBy = approvedBy;
    t.creditedToBalance = true;

    const u = getUser(t.userId);
    u.balance = Number(u.balance || 0) + amount;
    await saveDb();

    await sendTg(
      u.id,
      '✅ <b>To\'lov tasdiqlandi!</b>\n' +
      'ID: <code>' + escapeHtml(t.id) + '</code>\n' +
      'Summa: <b>+' + amount.toLocaleString('uz-UZ') + " so'm</b>\n" +
      'Joriy balans: <b>' + u.balance.toLocaleString('uz-UZ') + " so'm</b>"
    );

    return { ok: true, topup: t, user: u, amount };
  });
}

async function rejectTopupRecord(topupId, rejectedBy = 'admin') {
  const t = (db.topups || []).find((x) => x.id === String(topupId));
  if (!t) return { ok: false, error: 'Topup topilmadi', statusCode: 404 };
  if (t.status === 'approved' || t.creditedToBalance) {
    return { ok: false, error: 'Tasdiqlangan to\'lovni rad etib bo\'lmaydi', statusCode: 409 };
  }
  if (t.status === 'rejected') {
    return { ok: false, error: 'Bu to\'lov allaqachon rad etilgan', statusCode: 409 };
  }

  t.status = 'rejected';
  t.rejectedAt = Date.now();
  t.rejectedBy = rejectedBy;
  await saveDb();

  await sendTg(
    t.userId,
    '❌ <b>To\'lov so\'rovi rad etildi</b>\n' +
    'ID: <code>' + escapeHtml(t.id) + '</code>\n' +
    'Summa: <b>' + Number(t.exactAmountUzs || t.amountUzs || 0).toLocaleString('uz-UZ') + " so'm</b>\n" +
    'Agar to\'lov qilgan bo\'lsangiz, @frentmarket ga chek yuboring.'
  );

  return { ok: true, topup: t };
}

function formatAdminStatsHtml() {
  const usersArr = Object.values(db.users || {});
  const totalBalance = usersArr.reduce((acc, u) => acc + Number(u.balance || 0), 0);
  const pendingTopups = (db.topups || []).filter((t) => t.status === 'pending').length;
  const pendingRentals = (db.rentals || []).filter((r) => r.deliveryStatus !== 'connected').length;
  const pendingOrders = (db.orders || []).filter((o) => o.status !== 'Ulandi' && o.status !== 'Bajarildi').length;

  return (
    '📊 <b>FRENT Market Admin Panel</b> (v' + escapeHtml(APP_VERSION) + ')\n\n' +
    '👥 Foydalanuvchilar: <b>' + usersArr.length + '</b>\n' +
    '💰 Jami foydalanuvchi balansi: <b>' + totalBalance.toLocaleString('uz-UZ') + " so'm</b>\n" +
    '🗂 Katalog: <b>' + cachedCatalog.length + ' ta NFT</b>\n' +
    '⏳ Kutilayotgan top-up: <b>' + pendingTopups + '</b>\n' +
    '⏳ Kutilayotgan ijara: <b>' + pendingRentals + '</b>\n' +
    '⏳ Kutilayotgan buyurtma: <b>' + pendingOrders + '</b>\n\n' +
    '💱 TON kursi: <b>' + Number(db.rateUzs).toLocaleString('uz-UZ') + " so'm</b>\n" +
    '🧾 Xizmat haqi: <b>' + Number(db.serviceFeeUzs).toLocaleString('uz-UZ') + " so'm</b>\n" +
    '💳 Karta: <code>' + escapeHtml(db.cardNumber) + '</code> (' + escapeHtml(db.cardHolder) + ')\n' +
    '💾 Redis: <b>' + (redisLoadedSuccessfully ? 'Ulangan' : 'Lokal JSON') + '</b>\n' +
    '👛 Kasa hamyon: <code>' + escapeHtml(treasuryAddressStr || 'Sozlanmagan') + '</code>\n\n' +
    '<b>Buyruqlar:</b>\n' +
    '<code>/pending</code> — kutilayotgan arizalar\n' +
    '<code>/setrate 55000</code> — TON kursini o\'zgartirish\n' +
    '<code>/setfee 2200</code> — xizmat haqini o\'zgartirish\n' +
    '<code>/setcard 8600... | Ism</code> — kartani yangilash\n' +
    '<code>/addbal USER_ID SUMMA</code> — balans qo\'shish/ayirish'
  );
}

app.post('/bot/webhook', async (req, res) => {
  try {
    if (TELEGRAM_WEBHOOK_SECRET) {
      const incomingSecret = String(req.headers['x-telegram-bot-api-secret-token'] || '');
      if (!safeEqual(incomingSecret, TELEGRAM_WEBHOOK_SECRET)) {
        return res.status(403).json({ ok: false, error: 'Invalid webhook secret' });
      }
    }

    const update = req.body || {};

    if (update.callback_query) {
      const cq = update.callback_query;
      const dataStr = String(cq.data || '');
      const fromId = cq.from && cq.from.id;
      const chatId = cq.message && cq.message.chat ? cq.message.chat.id : fromId;

      const isAdminAction =
        dataStr.startsWith('rnt_done_') ||
        dataStr.startsWith('rnt_retry_') ||
        dataStr.startsWith('ord_done_') ||
        dataStr.startsWith('top_ok_') ||
        dataStr.startsWith('top_rej_');

      if (isAdminAction && !isAdminUser(fromId)) {
        await answerCallback(cq.id, '⛔ Ruxsat yo\'q (faqat admin).', true);
        return res.json({ ok: true });
      }

      if (dataStr.startsWith('rnt_done_')) {
        const rntId = dataStr.slice('rnt_done_'.length);
        const rnt = db.rentals.find((r) => r.id === rntId);
        if (rnt) {
          rnt.deliveryStatus = 'connected';
          rnt.connectedAt = Date.now();
          await saveDb();
          await sendTg(rnt.userId, '✅ <b>' + escapeHtml(rnt.name) + '</b> muvaffaqiyatli profilingizga ulandi! ("Ijaralarim" bo\'limini tekshiring)');
          await answerCallback(cq.id, '✅ Ulandi deb belgilandi!');
        } else {
          await answerCallback(cq.id, 'Ijara topilmadi', true);
        }
      } else if (dataStr.startsWith('rnt_retry_')) {
        const rntId = dataStr.slice('rnt_retry_'.length);
        const rnt = db.rentals.find((r) => r.id === rntId);
        if (!rnt) {
          await answerCallback(cq.id, 'Ijara topilmadi', true);
        } else if (rnt.deliveryStatus === 'connected') {
          await answerCallback(cq.id, '⚠️ Bu ijara allaqachon ulangan!', true);
        } else {
          const item = cachedCatalog.find((x) => x.id === String(rnt.itemId)) || {
            id: rnt.itemId,
            address: rnt.itemId,
            name: rnt.name,
            tonPerDay: Math.max(0.005, (Number(rnt.totalCost || 2750) - db.serviceFeeUzs) / Math.max(1, Number(rnt.days || 1)) / db.rateUzs)
          };
          const retryRes = await executeMarketappAutoRent(item, rnt.days || 1, rnt.tonAddress || '');
          if (retryRes.automated) {
            rnt.deliveryStatus = 'connected';
            rnt.txSeqno = retryRes.txSeqno || null;
            rnt.autoRentStatus = 'verified';
            await saveDb();
            await sendTg(chatId, '⚡ <b>Avto-ijara muvaffaqiyatli bajarildi!</b>\nID: <code>' + escapeHtml(rnt.id) + '</code>\nSeqno: <code>' + escapeHtml(retryRes.txSeqno || '-') + '</code>');
          } else {
            rnt.autoRentStatus = retryRes.unverified ? 'unverified' : 'failed';
            rnt.autoRentError = String(retryRes.reason || 'unknown');
            await saveDb();
            await sendTg(chatId, '❌ <b>Avto-ijara hali ham bajarilmadi:</b>\n<code>' + escapeHtml(retryRes.reason || 'unknown') + '</code>');
          }
          await answerCallback(cq.id, 'Avto-ijara tekshirildi');
        }
      } else if (dataStr.startsWith('ord_done_')) {
        const ordId = dataStr.slice('ord_done_'.length);
        const ord = db.orders.find((o) => o.id === ordId);
        if (ord) {
          ord.status = 'Bajarildi';
          ord.completedAt = Date.now();
          await saveDb();
          await sendTg(ord.userId, '✅ <b>' + escapeHtml(ord.type) + ' (' + escapeHtml(ord.amountLabel) + ')</b> muvaffaqiyatli bajarildi!\nQabul qiluvchi: <code>' + escapeHtml(ord.target) + '</code>');
          await answerCallback(cq.id, '✅ Buyurtma bajarildi deb belgilandi!');
        } else {
          await answerCallback(cq.id, 'Buyurtma topilmadi', true);
        }
      } else if (dataStr.startsWith('top_ok_')) {
        const topId = dataStr.slice('top_ok_'.length);
        const result = await approveTopupRecord(topId, 'admin_' + fromId);
        if (result.ok) {
          await sendTg(chatId, '✅ <b>Top-up tasdiqlandi!</b>\nID: <code>' + escapeHtml(topId) + '</code>\nSumma: <b>+' + result.amount.toLocaleString('uz-UZ') + " so'm</b>\nUser: <code>" + escapeHtml(result.user.id) + '</code>');
          await answerCallback(cq.id, '✅ Tasdiqlandi!');
        } else {
          await answerCallback(cq.id, result.error || 'Xato', true);
        }
      } else if (dataStr.startsWith('top_rej_')) {
        const topId = dataStr.slice('top_rej_'.length);
        const result = await rejectTopupRecord(topId, 'admin_' + fromId);
        if (result.ok) {
          await sendTg(chatId, '❌ <b>Top-up rad etildi:</b> <code>' + escapeHtml(topId) + '</code>');
          await answerCallback(cq.id, '❌ Rad etildi');
        } else {
          await answerCallback(cq.id, result.error || 'Xato', true);
        }
      }

      return res.json({ ok: true });
    }

    const msg = update.message || update.edited_message;
    if (msg && msg.text && msg.chat) {
      const chatId = msg.chat.id;
      const from = msg.from || {};
      const rawText = msg.text.trim();
      const [rawCmd, ...args] = rawText.split(/\s+/);
      const cmd = rawCmd.split('@')[0].toLowerCase();
      const fullName = [from.first_name, from.last_name].filter(Boolean).join(' ') || 'Foydalanuvchi';

      if (cmd === '/start') {
        const startParam = args[0] || '';
        getUser(from.id || chatId, fullName, from.username || '', startParam);

        const baseApp = APP_URL ? APP_URL.replace(/\/+$/, '') : '';
        const qSuffix = startParam ? ('?startapp=' + encodeURIComponent(startParam)) : '';
        const webAppUrl = baseApp ? (baseApp + qSuffix) : '';
        const starsUrl = baseApp ? (baseApp + '?tab=services' + (startParam ? '&startapp=' + encodeURIComponent(startParam) : '')) : '';
        const refUrl = baseApp ? (baseApp + '?tab=friends' + (startParam ? '&startapp=' + encodeURIComponent(startParam) : '')) : '';

        const markup = webAppUrl
          ? {
              inline_keyboard: [
                [{ text: '💎 FRENT Marketni Ochish', web_app: { url: webAppUrl } }],
                [
                  { text: '⭐ Stars & Premium', web_app: { url: starsUrl } },
                  { text: "👥 Do'stlar (10%)", web_app: { url: refUrl } }
                ]
              ]
            }
          : null;

        const welcomeText =
          '👋 <b>Salom, ' + escapeHtml(fullName) + '!</b>\n\n' +
          '💎 <b>FRENT Market</b> — O\'zbekistondagi #1 Telegram NFT ijara bozori!\n\n' +
          '🎁 <b>Gift Arenda</b> (1–30 kunlik ijara)\n' +
          '🔹 <b>@Username va +888 raqamlar</b> bir bosishda\n' +
          '⭐ <b>Telegram Stars & Premium</b> qulay narxlarda\n' +
          '⚡ <b>Balans:</b> Tezkor avtomatik tasdiq (to\'lovlar qaytarilmaydi)\n' +
          '🤝 <b>Referal:</b> Har bir do\'stingizdan <b>10% keshbek</b>\n\n' +
          '👇 <i>Bozorni ochish uchun pastdagi tugmani bosing:</i>';

        const animRes = WELCOME_GIF_URL ? await sendTgAnimation(chatId, WELCOME_GIF_URL, welcomeText, markup) : null;
        if (!animRes || !animRes.ok) {
          await sendTg(chatId, welcomeText, markup);
        }
      } else if (cmd === '/balance') {
        const u = getUser(from.id || chatId, fullName, from.username || '');
        const activeRentals = (db.rentals || []).filter((r) => r.userId === u.id && (r.expiresAt || 0) > Date.now()).length;
        await sendTg(
          chatId,
          '💰 <b>Sizning hisobingiz</b>\n' +
          'ID: <code>' + escapeHtml(u.id) + '</code>\n' +
          'Balans: <b>' + Number(u.balance || 0).toLocaleString('uz-UZ') + " so'm</b>\n" +
          'Faol ijaralar: <b>' + activeRentals + ' ta</b>\n' +
          'Referal daromad: <b>' + Number(u.refEarned || 0).toLocaleString('uz-UZ') + " so'm</b>"
        );
      } else if (cmd === '/help') {
        await sendTg(
          chatId,
          'ℹ️ <b>FRENT Market Yordam</b>\n\n' +
          '1. Mini Appni ochib balansni UZCARD/HUMO orqali to\'ldiring.\n' +
          '2. To\'lovda ko\'rsatilgan <b>aniq summani</b> o\'tkazing.\n' +
          '3. NFT gift, @username yoki +888 raqamni tanlab ijaraga oling.\n' +
          '4. Stars, Premium yoki Gift buyurtmalari operator/avto orqali bajariladi.\n\n' +
          'Savollar uchun: @frentmarket'
        );
      } else if ((cmd === '/admin' || cmd === '/stats') && isAdminUser(from.id)) {
        await sendTg(chatId, formatAdminStatsHtml());
      } else if (cmd === '/pending' && isAdminUser(from.id)) {
        const pTopups = (db.topups || []).filter((t) => t.status === 'pending').slice(0, 5);
        const pRentals = (db.rentals || []).filter((r) => r.deliveryStatus !== 'connected').slice(0, 5);
        const pOrders = (db.orders || []).filter((o) => o.status !== 'Ulandi' && o.status !== 'Bajarildi').slice(0, 5);

        if (pTopups.length === 0 && pRentals.length === 0 && pOrders.length === 0) {
          await sendTg(chatId, '✅ Kutilayotgan ariza yo\'q!');
        } else {
          for (const t of pTopups) {
            await sendTg(
              chatId,
              '💳 <b>Pending Top-up:</b> <code>' + escapeHtml(t.id) + '</code>\nUser: <code>' + escapeHtml(t.userId) + '</code>\nSumma: <b>' + Number(t.exactAmountUzs || t.amountUzs).toLocaleString('uz-UZ') + " so'm</b>",
              { inline_keyboard: [[{ text: '✅ Tasdiqlash', callback_data: 'top_ok_' + t.id }, { text: '❌ Rad etish', callback_data: 'top_rej_' + t.id }]] }
            );
          }
          for (const r of pRentals) {
            await sendTg(
              chatId,
              '🖼 <b>Pending Ijara:</b> <code>' + escapeHtml(r.id) + '</code>\nNFT: <b>' + escapeHtml(r.name) + '</b> (' + r.days + ' kun)\nTON: <code>' + escapeHtml(r.tonAddress || '-') + '</code>',
              { inline_keyboard: [[{ text: '🔁 Qayta urinish', callback_data: 'rnt_retry_' + r.id }, { text: '✅ Ulandi', callback_data: 'rnt_done_' + r.id }]] }
            );
          }
          for (const o of pOrders) {
            await sendTg(
              chatId,
              '🛒 <b>Pending Buyurtma:</b> <code>' + escapeHtml(o.id) + '</code>\n<b>' + escapeHtml(o.type) + ' — ' + escapeHtml(o.amountLabel) + '</b>\nTarget: <code>' + escapeHtml(o.target) + '</code>',
              { inline_keyboard: [[{ text: '✅ Bajarildi', callback_data: 'ord_done_' + o.id }]] }
            );
          }
        }
      } else if (cmd === '/setrate' && isAdminUser(from.id)) {
        const newRate = Math.round(Number(args[0] || 0));
        if (!newRate || newRate < 1000) {
          await sendTg(chatId, 'Foydalanish: <code>/setrate 55000</code>');
        } else {
          db.rateUzs = newRate;
          await saveDb();
          await sendTg(chatId, '✅ TON kursi yangilandi: <b>' + newRate.toLocaleString('uz-UZ') + " so'm</b>");
        }
      } else if (cmd === '/setfee' && isAdminUser(from.id)) {
        const newFee = Math.round(Number(args[0]));
        if (Number.isNaN(newFee) || newFee < 0) {
          await sendTg(chatId, 'Foydalanish: <code>/setfee 2200</code>');
        } else {
          db.serviceFeeUzs = newFee;
          await saveDb();
          await sendTg(chatId, '✅ Xizmat haqi yangilandi: <b>' + newFee.toLocaleString('uz-UZ') + " so'm</b>");
        }
      } else if (cmd === '/setcard' && isAdminUser(from.id)) {
        const payloadText = rawText.replace(/^\/\S+\s*/, '').trim();
        const [numPart, holderPart] = payloadText.split('|').map((s) => (s || '').trim());
        const digitsOnly = (numPart || '').replace(/\D+/g, '');
        if (digitsOnly.length < 12) {
          await sendTg(chatId, 'Foydalanish: <code>/setcard 8600 1234 5678 9012 | Ism Familiya</code>');
        } else {
          db.cardNumber = numPart;
          if (holderPart) db.cardHolder = holderPart;
          await saveDb();
          await sendTg(chatId, '✅ Karta yangilandi:\n<code>' + escapeHtml(db.cardNumber) + '</code>\nEgasi: <b>' + escapeHtml(db.cardHolder) + '</b>\nCardXabar last4: <code>' + escapeHtml(getCardLast4()) + '</code>');
        }
      } else if (cmd === '/addbal' && isAdminUser(from.id)) {
        const targetId = String(args[0] || '').trim();
        const delta = Math.round(Number(args[1] || 0));
        if (!targetId || !delta) {
          await sendTg(chatId, 'Foydalanish: <code>/addbal USER_ID SUMMA</code> (manfiy ham mumkin)');
        } else {
          await runWithUserLock(targetId, async () => {
            const u = getUser(targetId);
            u.balance = Math.max(0, Number(u.balance || 0) + delta);
            await saveDb();
            await sendTg(chatId, '✅ Balans yangilandi: <code>' + escapeHtml(targetId) + '</code> -> <b>' + u.balance.toLocaleString('uz-UZ') + " so'm</b> (" + (delta > 0 ? '+' : '') + delta.toLocaleString('uz-UZ') + ')');
          });
        }
      }
    }

    res.json({ ok: true });
  } catch (err) {
    console.error('[Webhook Error]', err.message);
    res.status(500).json({ ok: false });
  }
});

// Public lightweight health endpoint for Render / uptime monitors
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    version: APP_VERSION,
    uptimeSec: Math.round(process.uptime()),
    dbReady: isDbReady
  });
});

app.get('/api/config', (req, res) => {
  res.json({
    ok: true,
    gifts: GIFT_PRICES_UZS,
    giftCatalog: GIFT_CATALOG.map(({ name, price, stars, art }) => ({ name, price, stars, art })),
    services: SERVICE_PRICES,
    proPlans: PRO_PLANS,
    vpnPlans: VPN_PLANS.map(({ key, label, days, traffic, price, proPrice }) => ({ key, label, days, traffic, price, proPrice })),
    donatGames: DONAT_GAMES.map((g) => ({
      id: g.id,
      name: g.name,
      unit: g.unit,
      idPlaceholder: g.idPlaceholder,
      idHint: g.idHint,
      needsServer: g.needsServer,
      accent: g.accent,
      packages: g.packages.map(({ id, label, price, proPrice }) => ({ id, label, price, proPrice }))
    })),
    virtualNumApps: VIRTUAL_NUM_APPS,
    virtualNumCountries: VIRTUAL_NUM_COUNTRIES,
    reklamaPlans: REKLAMA_PLANS.map(({ key, label, desc, price }) => ({ key, label, desc, price })),
    tonService: {
      min: TON_MIN_AMOUNT,
      max: TON_MAX_AMOUNT,
      markupPct: TON_SELL_MARKUP_PCT,
      unitRateUzs: Math.round(db.rateUzs * (1 + TON_SELL_MARKUP_PCT / 100))
    },
    minTopupUzs: MIN_TOPUP_UZS,
    maxTopupUzs: MAX_TOPUP_UZS,
    serviceFeeUzs: db.serviceFeeUzs,
    rateUzs: db.rateUzs,
    cardNumber: db.cardNumber,
    cardHolder: db.cardHolder,
    catalogReady: cachedCatalog.length > 0
  });
});

app.get('/api/set-webhook', requireAdminKey, async (req, res) => {
  const result = await setupBotWebhook();
  res.json({ appUrl: APP_URL, webhook: result });
});

app.get('/api/wallet-status', requireAdminKey, async (req, res) => {
  const tonBal = await getTreasuryBalanceTon();
  res.json({
    ok: true,
    configured: Boolean(treasuryWallet),
    version: treasuryWalletVersion,
    address: treasuryAddressStr,
    balanceTon: tonBal,
    balanceUzsApprox: Math.round(tonBal * db.rateUzs)
  });
});

app.get('/api/db-status', requireAdminKey, (req, res) => {
  res.json({
    ok: true,
    version: APP_VERSION,
    persistentStorage: Boolean(UPSTASH_URL && UPSTASH_TOKEN),
    redisLoaded: redisLoadedSuccessfully,
    isDbReady,
    totalUsers: Object.keys(db.users).length,
    totalOrders: db.orders.length,
    totalRentals: db.rentals.length,
    totalTopups: db.topups.length,
    pendingTopups: db.topups.filter((t) => t.status === 'pending').length,
    catalogCount: cachedCatalog.length,
    lastMarketappDebug,
    cardXabarActive: Boolean(cardXabarClient)
  });
});

app.get('/api/admin/pending', requireAdminKey, (req, res) => {
  expireStaleTopups();
  res.json({
    ok: true,
    topups: db.topups.filter((t) => t.status === 'pending'),
    rentals: db.rentals.filter((r) => r.deliveryStatus !== 'connected'),
    orders: db.orders.filter((o) => o.status !== 'Ulandi' && o.status !== 'Bajarildi')
  });
});

app.post('/api/admin/topup/approve', requireAdminKey, async (req, res) => {
  const { orderId, action = 'approve' } = req.body || {};
  if (!orderId) return res.status(400).json({ ok: false, error: 'orderId gerekli' });
  const result = action === 'reject'
    ? await rejectTopupRecord(orderId, 'admin_api')
    : await approveTopupRecord(orderId, 'admin_api');
  return res.status(result.statusCode || (result.ok ? 200 : 400)).json(result);
});

app.post('/api/admin/settings', requireAdminKey, async (req, res) => {
  const { rateUzs, serviceFeeUzs, cardNumber, cardHolder } = req.body || {};
  if (rateUzs !== undefined) {
    const r = Math.round(Number(rateUzs));
    if (r >= 1000) db.rateUzs = r;
  }
  if (serviceFeeUzs !== undefined) {
    const f = Math.round(Number(serviceFeeUzs));
    if (!Number.isNaN(f) && f >= 0) db.serviceFeeUzs = f;
  }
  if (typeof cardNumber === 'string' && cardNumber.replace(/\D+/g, '').length >= 12) {
    db.cardNumber = cardNumber.trim();
  }
  if (typeof cardHolder === 'string' && cardHolder.trim()) {
    db.cardHolder = cardHolder.trim();
  }
  await saveDb();
  res.json({
    ok: true,
    rateUzs: db.rateUzs,
    serviceFeeUzs: db.serviceFeeUzs,
    cardNumber: db.cardNumber,
    cardHolder: db.cardHolder,
    cardLast4: getCardLast4()
  });
});

const lottieCache = new Map();
app.get('/api/nft-lottie', async (req, res) => {
  const slug = String(req.query.slug || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
  if (!slug) return res.status(400).json({ ok: false });
  if (lottieCache.has(slug)) {
    res.setHeader('Content-Type', 'application/json');
    return res.send(lottieCache.get(slug));
  }
  const urls = [
    'https://nft.fragment.com/gift/' + slug + '.lottie.json',
    'https://nft.fragment.com/gift/' + slug + '.tgs'
  ];
  for (const u of urls) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      let resp;
      try {
        resp = await fetch(u, { signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
      if (!resp.ok) continue;
      const buf = Buffer.from(await resp.arrayBuffer());
      let jsonStr = '';
      if (buf[0] === 0x1f && buf[1] === 0x8b) {
        jsonStr = zlib.gunzipSync(buf).toString('utf8');
      } else {
        jsonStr = buf.toString('utf8');
      }
      const parsed = JSON.parse(jsonStr);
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
let lastMarketappDebug = { status: null, error: '', count: 0, updatedAt: null };

function buildMediaInfo(raw, category, name) {
  const nft = raw.nft || raw.item || raw.asset || raw;
  const meta = nft.metadata || raw.metadata || {};
  const direct = raw.image_url || raw.preview_url || nft.image || meta.image || '';

  if (category === 'gifts') {
    const cleanName = String(name || '');
    const m = cleanName.match(/^(.+?)\s*#(\d+)$/);
    if (m) {
      const slug = m[1].toLowerCase().replace(/[^a-z0-9]/g, '') + '-' + m[2];
      return {
        img: direct || ('https://nft.fragment.com/gift/' + slug + '.medium.jpg'),
        largeImg: 'https://nft.fragment.com/gift/' + slug + '.large.jpg',
        lottieSlug: slug,
        fallbackImg: 'https://nft.fragment.com/gift/' + slug + '.webp'
      };
    }
  }
  if (category === 'usernames') {
    const uname = String(name || '').replace(/^@+/, '').trim().toLowerCase();
    return {
      img: direct || (uname ? ('https://nft.fragment.com/username/' + uname + '.webp') : ''),
      largeImg: '',
      lottieSlug: '',
      fallbackImg: ''
    };
  }
  return { img: direct, largeImg: '', lottieSlug: '', fallbackImg: '' };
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

  const attrs = Array.isArray(raw.attributes) ? raw.attributes : (Array.isArray(meta.attributes) ? meta.attributes : []);
  let model = '';
  let backdrop = '';
  let symbol = '';
  attrs.forEach((a) => {
    const t = String(a.trait_type || '').toLowerCase();
    if (t === 'model') model = a.value || '';
    if (t === 'backdrop') backdrop = a.value || '';
    if (t === 'symbol') symbol = a.value || '';
  });

  const collection = String(name).replace(/\s*#\d+$/, '').trim();
  const media = buildMediaInfo(raw, category, name);
  return {
    id: String(addr || raw.id || (category + '_' + idx)),
    address: addr,
    orderId: String(raw.order_id || raw.listing_id || raw.id || ''),
    name,
    collection,
    category,
    tonPerDay,
    uzsPerDay: Math.round(tonPerDay * db.rateUzs),
    minDays,
    maxDays,
    model,
    backdrop,
    symbol,
    img: media.img,
    largeImg: media.largeImg,
    lottieSlug: media.lottieSlug,
    fallbackImg: media.fallbackImg
  };
}

function requestMarketappUrl(targetUrl, options = {}, retries = 2, initialBackoff = 800) {
  return retryMarketappRequest(targetUrl, { ...options, token: MARKETAPP_TOKEN }, retries, initialBackoff);
}

async function executeMarketappAutoRent(item, days, recipientTonAddress) {
  const nftAddr = String(item.address || item.id || '').trim();
  const orderId = String(item.orderId || '').trim();

  if (!MARKETAPP_TOKEN || !treasuryWallet) {
    return {
      automated: false,
      reason: 'wallet_or_token_missing',
      hasToken: Boolean(MARKETAPP_TOKEN),
      hasWallet: Boolean(treasuryWallet),
      treasuryAddress: treasuryAddressStr || ''
    };
  }

  if (!nftAddr) {
    return { automated: false, reason: 'missing_nft_address' };
  }

  if (isAutoRentActive) {
    return { automated: false, reason: 'auto_rent_busy_try_again' };
  }

  const normalizedRecipient = recipientTonAddress ? normalizeTonAddress(recipientTonAddress) : '';
  if (recipientTonAddress && !normalizedRecipient) {
    return { automated: false, invalidAddress: true, reason: 'TON hamyon manzili noto\'g\'ri' };
  }

  isAutoRentActive = true;
  try {
    const durationSec = Number(days) * 86400;
    const pricePerDayNano = toNano(Number(item.tonPerDay).toFixed(9)).toString();
    const totalTonNeeded = Number((Number(item.tonPerDay) * Number(days) + MARKETAPP_GAS_BUFFER_TON + 0.02).toFixed(4));

    let balanceCheckedOk = false;
    let currentTon = 0;
    try {
      const bal = await callTonRpcWithRetry(() => tonClient.getBalance(treasuryWallet.address), 3, 1500);
      currentTon = Number(fromNano(bal));
      balanceCheckedOk = true;
    } catch (e) {
      console.warn('[AutoRent] Bakiye okunamadi (RPC limit), sendTransfer ile devam ediliyor:', e.message);
    }
    if (balanceCheckedOk && currentTon < totalTonNeeded) {
      return {
        automated: false,
        insufficientTreasury: true,
        reason: `Kasa TON balans yetarli emas (${currentTon.toFixed(4)} TON < ${totalTonNeeded} TON, hamyon: ${treasuryAddressStr})`
      };
    }

    const basePayBody = {
      duration: durationSec,
      price_per_day: pricePerDayNano,
      sale_during_rent: false,
      ...(normalizedRecipient ? { recipient: normalizedRecipient } : {})
    };

    const candidateEndpoints = [
      {
        url: `https://api.marketapp.org/v1/rent/${encodeURIComponent(nftAddr)}/pay/`,
        body: basePayBody
      },
      ...(orderId && orderId !== nftAddr ? [
        {
          url: `https://api.marketapp.org/v1/rent/${encodeURIComponent(orderId)}/pay/`,
          body: basePayBody
        },
        {
          url: `https://api.marketapp.org/v1/rent/orders/${encodeURIComponent(orderId)}/pay/`,
          body: basePayBody
        }
      ] : [])
    ];

    let lastErr = 'no_endpoint_matched';
    for (const ep of candidateEndpoints) {
      try {
        let resp = await requestMarketappUrl(ep.url, { method: 'POST', body: ep.body });
        if (resp.status === 429) {
          for (let payRetry = 1; payRetry <= 2; payRetry++) {
            const ra = Number(resp.headers.get('retry-after') || 0);
            const waitMs = ra > 0 ? Math.min(ra * 1000, 12000) : (4000 * payRetry);
            console.warn(`[AutoRent 429] ${ep.url} -> Ek bekleme ${payRetry}/2 (${waitMs}ms)...`);
            await sleep(waitMs);
            resp = await requestMarketappUrl(ep.url, { method: 'POST', body: ep.body });
            if (resp.status !== 429) break;
          }
        }
        const rawText = await resp.text();
        console.log('[AutoRent] Endpoint:', ep.url, 'HTTP:', resp.status, 'Resp:', rawText.slice(0, 300));

        if (!resp.ok) {
          lastErr = `${ep.url} -> Request failed with status code ${resp.status}`;
          continue;
        }

        let data = {};
        try {
          data = JSON.parse(rawText);
        } catch (e) {
          lastErr = `JSON parse xatosi (${ep.url}): ${rawText.slice(0, 120)}`;
          continue;
        }

        const txMessages =
          (data && data.transaction && Array.isArray(data.transaction.messages) && data.transaction.messages) ||
          (data && Array.isArray(data.messages) && data.messages) ||
          (data && data.tx && Array.isArray(data.tx.messages) && data.tx.messages) ||
          [];

        if (txMessages.length > 0) {
          try {
            const txSentAtSec = Math.floor(Date.now() / 1000) - 5;
            const tx = await sendMarketappTransaction(txMessages);
            console.log('[AutoRent][TX SENT] From:', treasuryAddressStr, 'To:', txMessages[0].address, 'Total (buffered):', tx.totalBufferedTon, 'TON | Seqno:', tx.seqno);

            const chainCheck = await verifyTxOnChain(txMessages[0].address, 6, txSentAtSec);
            console.log('[AutoRent][CHAIN CHECK]', chainCheck);

            if (chainCheck.bounced) {
              return {
                automated: false,
                bounced: true,
                exitCode: chainCheck.exitCode,
                reason: `Marketapp kontrati reddetti (exit code: ${chainCheck.exitCode})`,
                txSeqno: tx.seqno,
                payTo: txMessages[0].address,
                payAmount: tx.totalBufferedTon,
                treasuryAddress: treasuryAddressStr,
                endpoint: ep.url
              };
            }

            if (!chainCheck.verified) {
              return {
                automated: false,
                bounced: false,
                unverified: true,
                exitCode: 'unverified_rpc',
                reason: 'Tranzaksiya yuborildi, lekin RPC kechikishi sababli tasdiqlanmadi. Admin tekshirishi kerak.',
                txSeqno: tx.seqno,
                payTo: txMessages[0].address,
                payAmount: tx.totalBufferedTon,
                treasuryAddress: treasuryAddressStr,
                endpoint: ep.url
              };
            }

            return {
              automated: true,
              bounced: false,
              exitCode: chainCheck.exitCode,
              verified: chainCheck.verified,
              reason: '',
              txSeqno: tx.seqno,
              payTo: txMessages[0].address,
              payAmount: tx.totalBufferedTon,
              treasuryAddress: treasuryAddressStr,
              endpoint: ep.url
            };
          } catch (txErr) {
            console.error('[AutoRent][TX ERR]', txErr.message);
            lastErr = `TON transfer xatosi (${treasuryAddressStr}): ${txErr.message}`;
            continue;
          }
        }

        if (data && (data.ok === true || data.success === true || data.status === 'ok' || data.status === 'paid' || data.rent_id || data.order_id)) {
          return {
            automated: true,
            txSeqno: data.seqno || data.tx_hash || null,
            treasuryAddress: treasuryAddressStr,
            endpoint: ep.url
          };
        }

        lastErr = `Transaction/status topilmadi (${ep.url}): ${rawText.slice(0, 140)}`;
      } catch (err) {
        lastErr = `${ep.url} -> ${err.message}`;
      }
    }

    return { automated: false, reason: lastErr, treasuryAddress: treasuryAddressStr };
  } finally {
    isAutoRentActive = false;
  }
}

async function fetchAllPagesForCategory(endpoint, category) {
  const results = [];
  const seen = new Set();
  let cursor = '';
  let pageCount = 0;

  while (pageCount < 15) {
    try {
      const url = new URL('https://api.marketapp.org' + endpoint);
      url.searchParams.set('limit', '100');
      if (cursor) url.searchParams.set('cursor', cursor);

      const resp = await requestMarketappUrl(url.toString());
      if (pageCount === 0) lastMarketappDebug.status = resp.status;
      if (!resp.ok) {
        if (pageCount === 0) lastMarketappDebug.error = 'HTTP ' + resp.status;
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
      console.warn(`[Catalog][${category}] Xato:`, err.message);
      break;
    }
  }
  return results;
}

async function refreshMarketappCatalog() {
  if (isFetching || isAutoRentActive) return;
  if (!MARKETAPP_TOKEN) {
    lastMarketappDebug = { status: null, error: 'MARKETAPP_TOKEN missing', count: cachedCatalog.length, updatedAt: Date.now() };
    return;
  }
  isFetching = true;
  try {
    const prevById = new Map(cachedCatalog.map((it) => [String(it.id), it]));
    const bucketMap = { gifts: [], usernames: [], numbers: [] };
    const syncMerged = () => {
      const merged = [...bucketMap.gifts, ...bucketMap.usernames, ...bucketMap.numbers];
      if (merged.length > 0) {
        const presentIds = new Set(merged.map((it) => String(it.id)));
        const preserved = [];
        for (const [id, oldItem] of prevById.entries()) {
          if (!presentIds.has(id)) {
            preserved.push(oldItem);
          }
        }
        cachedCatalog = [...merged, ...preserved];
        lastMarketappDebug.count = cachedCatalog.length;
        lastMarketappDebug.error = '';
        lastMarketappDebug.updatedAt = Date.now();
      }
    };

    const giftsItems = await fetchAllPagesForCategory('/v1/rent/gifts/', 'gifts');
    if (giftsItems.length > 0) { bucketMap.gifts = giftsItems; syncMerged(); }
    await sleep(600);

    const usernamesItems = await fetchAllPagesForCategory('/v1/rent/usernames/', 'usernames');
    if (usernamesItems.length > 0) { bucketMap.usernames = usernamesItems; syncMerged(); }
    await sleep(600);

    const numbersItems = await fetchAllPagesForCategory('/v1/rent/numbers/', 'numbers');
    if (numbersItems.length > 0) { bucketMap.numbers = numbersItems; syncMerged(); }
  } catch (err) {
    lastMarketappDebug.error = err.message;
  } finally {
    isFetching = false;
  }
}

app.get('/api/status', (req, res) => {
  res.json({
    ok: true,
    catalogReady: cachedCatalog.length > 0,
    catalogConfigured: Boolean(MARKETAPP_TOKEN),
    isFetchingCatalog: isFetching,
    dbReady: isDbReady,
    redisLoaded: redisLoadedSuccessfully,
    estimatedWaitSeconds: 18
  });
});

function computeAttractiveScore(item) {
  let score = 0;
  const p = Number(item.uzsPerDay || 0);
  if (p >= 5000) score += 55;
  else if (p >= 1200) score += 45;
  else if (p >= 500) score += 32;
  else score += 18;
  if (item.category === 'gifts') score += 15;
  if (item.category === 'usernames') score += 12;
  if (item.category === 'numbers') score += 10;
  if (item.backdrop && item.backdrop !== 'Standart') score += 8;
  return score;
}

function sortCatalogByMode(items, sortMode = 'mixed') {
  const arr = [...items];
  if (sortMode === 'asc') return arr.sort((a, b) => a.uzsPerDay - b.uzsPerDay);
  if (sortMode === 'desc') return arr.sort((a, b) => b.uzsPerDay - a.uzsPerDay);
  if (sortMode === 'attractive') return arr.sort((a, b) => computeAttractiveScore(b) - computeAttractiveScore(a) || b.uzsPerDay - a.uzsPerDay);
  if (sortMode === 'attractive_asc') return arr.sort((a, b) => computeAttractiveScore(b) - computeAttractiveScore(a) || a.uzsPerDay - b.uzsPerDay);
  if (sortMode === 'attractive_desc') return arr.sort((a, b) => computeAttractiveScore(b) - computeAttractiveScore(a) || b.uzsPerDay - a.uzsPerDay);
  if (sortMode === 'popular') return arr.sort((a, b) => (b.uzsPerDay * (b.category === 'gifts' ? 1.2 : 1)) - (a.uzsPerDay * (a.category === 'gifts' ? 1.2 : 1)));
  if (sortMode === 'newest') return arr.reverse();
  const high = arr.filter((x) => x.uzsPerDay >= 3000);
  const mid = arr.filter((x) => x.uzsPerDay >= 700 && x.uzsPerDay < 3000);
  const low = arr.filter((x) => x.uzsPerDay < 700);
  const mixed = [];
  let i = 0;
  let j = 0;
  let k = 0;
  while (i < high.length || j < mid.length || k < low.length) {
    if (i < high.length) mixed.push(high[i++]);
    if (j < mid.length) mixed.push(mid[j++]);
    if (k < low.length) mixed.push(low[k++]);
    if (k < low.length) mixed.push(low[k++]);
  }
  return mixed;
}

app.get('/api/catalog', async (req, res) => {
  if (cachedCatalog.length === 0 && !isFetching && MARKETAPP_TOKEN) {
    refreshMarketappCatalog();
  }
  const sortMode = String(req.query.sort || 'mixed').trim();
  const dynamicItems = cachedCatalog.map((item) => ({
    ...item,
    uzsPerDay: Math.round(item.tonPerDay * db.rateUzs)
  }));
  const sortedItems = sortCatalogByMode(dynamicItems, sortMode);
  res.json({
    ok: true,
    items: sortedItems,
    total: sortedItems.length,
    sort: sortMode,
    isFetching,
    catalogConfigured: Boolean(MARKETAPP_TOKEN),
    rateUzs: db.rateUzs,
    serviceFeeUzs: db.serviceFeeUzs
  });
});

app.get('/api/leaderboard', (req, res) => {
  const period = String(req.query.period || 'all').toLowerCase();
  const now = Date.now();
  const cutoff = period === 'week'
    ? now - 7 * 24 * 60 * 60 * 1000
    : period === 'month'
      ? now - 30 * 24 * 60 * 60 * 1000
      : 0;

  let ranked = [];
  if (cutoff > 0) {
    const agg = new Map();
    for (const r of db.rentals || []) {
      if ((r.createdAt || 0) >= cutoff && r.userId) {
        const uid = String(r.userId);
        const cur = agg.get(uid) || { totalSpent: 0, rentCount: 0 };
        cur.totalSpent += Number(r.totalCost || 0);
        cur.rentCount += 1;
        agg.set(uid, cur);
      }
    }
    for (const o of db.orders || []) {
      if ((o.createdAt || 0) >= cutoff && o.userId) {
        const uid = String(o.userId);
        const cur = agg.get(uid) || { totalSpent: 0, rentCount: 0 };
        cur.totalSpent += Number(o.costUzs || 0);
        cur.rentCount += 1;
        agg.set(uid, cur);
      }
    }
    ranked = Array.from(agg.entries())
      .filter(([, v]) => v.totalSpent > 0)
      .map(([uid, v]) => ({
        id: uid,
        name: (db.users[uid] && db.users[uid].name) || 'Foydalanuvchi',
        totalSpent: v.totalSpent,
        rentCount: v.rentCount
      }));
  }

  // Fallback to lifetime totals only if period === 'all' or no timestamped activity exists yet
  if (period === 'all') {
    ranked = Object.values(db.users)
      .filter((u) => (u.totalSpent || 0) > 0)
      .map((u) => ({
        id: u.id,
        name: u.name || 'Foydalanuvchi',
        totalSpent: u.totalSpent || 0,
        rentCount: u.rentCount || 1
      }));
  }

  ranked.sort((a, b) => b.totalSpent - a.totalSpent);
  res.json({ ok: true, period, top: ranked.slice(0, 10) });
});

app.get('/api/user/:id', async (req, res) => {
  const auth = resolveAuthenticatedUser(req, res, req.params.id);
  if (!auth) return;

  if (!BOT_USERNAME && BOT_TOKEN) {
    await fetchBotUsername();
  }
  expireStaleTopups();
  const u = getUser(
    auth.id,
    auth.name || String(req.query.name || '').trim(),
    auth.username || String(req.query.username || '').trim(),
    String(req.query.ref || '').trim()
  );

  const referrals = Object.values(db.users)
    .filter((x) => x.referredBy === u.id)
    .map((x) => ({
      id: x.id,
      name: x.name,
      username: x.username,
      totalSpent: x.totalSpent || 0,
      earnedFromUser: Math.round((x.totalSpent || 0) * 0.10),
      joinedAt: x.joinedAt || Date.now()
    }));
  const myRentals = db.rentals.filter((r) => String(r.userId) === String(u.id));
  const myOrders = db.orders.filter((o) => String(o.userId) === String(u.id));
  const myPendingTopups = db.topups.filter((t) => String(t.userId) === String(u.id) && t.status === 'pending');
  const twoMinAgo = Date.now() - 2 * 60 * 1000;
  const recentApprovedTopup = db.topups.find(
    (t) => String(t.userId) === String(u.id) && t.status === 'approved' && (t.approvedAt || 0) >= twoMinAgo
  ) || null;

  res.json({
    ok: true,
    user: { ...u, isPro: isUserPro(u) },
    isPro: isUserPro(u),
    proUntil: Number(u.proUntil || 0),
    referrals,
    rentals: myRentals,
    orders: myOrders,
    pendingTopups: myPendingTopups,
    recentApprovedTopup,
    botUsername: BOT_USERNAME,
    appUrl: APP_URL,
    cardNumber: db.cardNumber,
    cardHolder: db.cardHolder,
    rateUzs: db.rateUzs,
    serviceFeeUzs: db.serviceFeeUzs,
    minTopupUzs: MIN_TOPUP_UZS,
    maxTopupUzs: MAX_TOPUP_UZS,
    persistentStorage: Boolean(UPSTASH_URL && UPSTASH_TOKEN)
  });
});

// Secured: Only admins with ADMIN_API_KEY can instantly credit balance.
app.post('/api/topup/instant', requireAdminKey, async (req, res) => {
  try {
    const { userId, amountUzs } = req.body || {};
    const uid = String(userId || '').trim();
    const amount = Math.round(Number(amountUzs || 0));
    if (!uid || amount < MIN_TOPUP_UZS || amount > MAX_TOPUP_UZS) {
      return res.status(400).json({
        ok: false,
        error: `Summa ${MIN_TOPUP_UZS.toLocaleString('uz-UZ')} so'm va ${MAX_TOPUP_UZS.toLocaleString('uz-UZ')} so'm orasida bo'lishi kerak`
      });
    }
    await runWithUserLock(uid, async () => {
      const u = getUser(uid);
      u.balance = Number(u.balance || 0) + amount;
      const txId = 'TOP_INST_' + Date.now();
      db.topups.unshift({
        id: txId,
        userId: u.id,
        amountUzs: amount,
        exactAmountUzs: amount,
        status: 'approved',
        approvedBy: 'admin_instant',
        creditedToBalance: true,
        createdAt: Date.now(),
        approvedAt: Date.now()
      });
      await saveDb();
      res.json({ ok: true, id: txId, balance: u.balance, amountUzs: amount });
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/topup/request', async (req, res) => {
  const auth = resolveAuthenticatedUser(req, res, req.body?.userId);
  if (!auth) return;

  return runWithUserLock(auth.id, async () => {
    try {
      const baseAmount = Math.round(Number(req.body?.amountUzs || 0));
      if (baseAmount < MIN_TOPUP_UZS || baseAmount > MAX_TOPUP_UZS) {
        return res.status(400).json({
          ok: false,
          error: `Summa ${MIN_TOPUP_UZS.toLocaleString('uz-UZ')} so'm va ${MAX_TOPUP_UZS.toLocaleString('uz-UZ')} so'm orasida bo'lishi kerak`
        });
      }
      const u = getUser(auth.id, auth.name, auth.username);
      const { exactAmountUzs, offsetUzs } = getUniqueExactTopupAmount(baseAmount);
      const orderId = 'TOP_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
      const expiresAt = Date.now() + TOPUP_EXPIRE_MS;

      db.topups.unshift({
        id: orderId,
        userId: u.id,
        amountUzs: baseAmount,
        exactAmountUzs,
        baseAmountUzs: baseAmount,
        offsetUzs,
        status: 'pending',
        creditedToBalance: false,
        createdAt: Date.now(),
        expiresAt
      });
      await saveDb();

      res.json({
        ok: true,
        orderId,
        amountUzs: baseAmount,
        exactAmountUzs,
        offsetUzs,
        cardNumber: db.cardNumber,
        cardHolder: db.cardHolder,
        expiresAt
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
});

app.post('/api/topup/confirm', async (req, res) => {
  const auth = resolveAuthenticatedUser(req, res, req.body?.userId);
  if (!auth) return;

  try {
    const orderId = String(req.body?.orderId || '').trim();
    const t = orderId
      ? db.topups.find((x) => x.id === orderId && String(x.userId) === String(auth.id))
      : db.topups.find((x) => String(x.userId) === String(auth.id) && x.status === 'pending');

    if (!t) {
      return res.status(404).json({ ok: false, error: 'To\'lov so\'rovi topilmadi' });
    }
    if (t.status === 'approved') {
      return res.json({ ok: true, status: 'approved', topup: t });
    }
    if (t.status !== 'pending') {
      return res.status(400).json({ ok: false, error: 'Bu to\'lov so\'rovi muddati tugagan yoki rad etilgan' });
    }

    const alreadyNotified = Boolean(t.userConfirmedAt);
    if (!alreadyNotified) {
      t.userConfirmedAt = Date.now();
      await saveDb();

      const u = getUser(auth.id);
      await notifyAdmin(
        '💳 <b>YANGI TO\'LOV TASDIQ SO\'ROVI</b>\n' +
        'ID: <code>' + escapeHtml(t.id) + '</code>\n' +
        'Foydalanuvchi: <b>' + escapeHtml(u.name) + '</b> (' + escapeHtml(u.username ? '@' + u.username : u.id) + ')\n' +
        'Aniq summa: <b>' + Number(t.exactAmountUzs || t.amountUzs).toLocaleString('uz-UZ') + " so'm</b>\n" +
        'Holat: CardXabar avto-tekshiruvi kutilyapti (kerak bo\'lsa qo\'lda tasdiqlang)',
        {
          inline_keyboard: [[
            { text: '✅ Tasdiqlash', callback_data: 'top_ok_' + t.id },
            { text: '❌ Rad etish', callback_data: 'top_rej_' + t.id }
          ]]
        }
      );
    }

    res.json({ ok: true, status: t.status, notified: !alreadyNotified, topup: t });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/topup/status/:orderId', (req, res) => {
  const auth = resolveAuthenticatedUser(req, res, req.query.userId);
  if (!auth) return;
  expireStaleTopups();
  const t = db.topups.find((x) => x.id === String(req.params.orderId) && String(x.userId) === String(auth.id));
  if (!t) return res.status(404).json({ ok: false, error: 'Topup topilmadi' });
  res.json({ ok: true, topup: t });
});

app.post('/api/service-order', async (req, res) => {
  const auth = resolveAuthenticatedUser(req, res, req.body?.userId);
  if (!auth) return;

  return runWithUserLock(auth.id, async () => {
    try {
      const { type, target, amountLabel, meta } = req.body || {};
      const u = getUser(auth.id, auth.name, auth.username);
      const proActive = isUserPro(u);

      const cleanType = String(type || '').trim();
      const cleanLabel = String(amountLabel || '').trim();
      const cleanTarget = String(target || '').trim().slice(0, 160);
      const safeMeta = meta && typeof meta === 'object' ? meta : {};
      if (!cleanTarget && cleanType !== 'FRENT Pro') {
        return res.status(400).json({ ok: false, error: 'Qabul qiluvchini kiriting' });
      }
      const effectiveTarget = cleanTarget || (u.username ? '@' + u.username : u.id);

      // Security: Never trust client-supplied costUzs. Always compute strictly on the server.
      let cost = 0;
      let overrideSupplierCost = null;
      let canonicalLabel = cleanLabel;
      let proActivationDays = 0;

      if (cleanType === 'Telegram Stars') {
        cost = SERVICE_PRICES.stars[cleanLabel] || 0;
        if (!cost) {
          const starsNum = parseInt(cleanLabel.replace(/\D+/g, ''), 10) || 0;
          if (starsNum >= 15 && starsNum <= 50000) {
            cost = Math.max(15000, Math.round(starsNum * (STAR_UNIT_COST_UZS + 260)));
          }
        }
      } else if (cleanType === 'Telegram Premium') {
        cost = SERVICE_PRICES.premium[cleanLabel] || 0;
      } else if (cleanType === 'Telegram Gift') {
        const cleanGiftName = cleanLabel.replace(/\s*\(\d+\s*Stars\)\s*$/i, '').trim();
        cost = GIFT_PRICES_UZS[cleanGiftName] || 0;
      } else if (cleanType === 'VPN') {
        const plan = VPN_PLANS.find((p) => p.key === safeMeta.planKey || p.label === cleanLabel);
        if (plan) {
          cost = proActive ? plan.proPrice : plan.price;
          overrideSupplierCost = plan.supplierCost;
          canonicalLabel = 'VPN ' + plan.label + (proActive ? ' (Pro)' : '');
        }
      } else if (cleanType === 'Game Donat') {
        const game = DONAT_GAMES.find((g) => g.id === safeMeta.gameId || g.name === safeMeta.gameName);
        const pkg = game && game.packages.find((p) => p.id === safeMeta.packageId || p.label === cleanLabel);
        if (game && pkg) {
          cost = proActive ? pkg.proPrice : pkg.price;
          overrideSupplierCost = pkg.supplierCost;
          canonicalLabel = game.name + ' — ' + pkg.label + (proActive ? ' (Pro)' : '');
        }
      } else if (cleanType === 'Virtual Number') {
        const appObj = VIRTUAL_NUM_APPS.find((a) => a.id === safeMeta.appId);
        const countryObj = VIRTUAL_NUM_COUNTRIES.find((c) => c.id === safeMeta.countryId);
        if (appObj && countryObj) {
          cost = getVirtualNumPrice(appObj, countryObj, proActive);
          overrideSupplierCost = Math.round(cost * 0.62);
          canonicalLabel = appObj.name + ' — ' + countryObj.name + (proActive ? ' (Pro)' : '');
        }
      } else if (cleanType === 'TON') {
        const tonAmt = Number(safeMeta.tonAmount || parseFloat(cleanLabel.replace(/[^\d.]/g, '')) || 0);
        if (Number.isFinite(tonAmt) && tonAmt >= TON_MIN_AMOUNT && tonAmt <= TON_MAX_AMOUNT) {
          const roundedTon = Math.round(tonAmt * 100) / 100;
          const unitRate = Math.round(db.rateUzs * (1 + TON_SELL_MARKUP_PCT / 100));
          cost = Math.round(roundedTon * unitRate);
          overrideSupplierCost = Math.round(roundedTon * db.rateUzs);
          canonicalLabel = roundedTon + ' TON';
        }
      } else if (cleanType === 'Reklama') {
        const adPlan = REKLAMA_PLANS.find((p) => p.key === safeMeta.planKey || p.label === cleanLabel);
        if (adPlan) {
          cost = adPlan.price;
          overrideSupplierCost = adPlan.supplierCost;
          canonicalLabel = adPlan.label;
        }
      } else if (cleanType === 'FRENT Pro') {
        const pPlan = PRO_PLANS.find((p) => p.key === safeMeta.planKey || p.label === cleanLabel) || PRO_PLANS[0];
        if (pPlan) {
          cost = pPlan.price;
          proActivationDays = pPlan.days;
          canonicalLabel = 'FRENT Pro — ' + pPlan.label;
        }
      }

      if (cost <= 0) {
        return res.status(400).json({ ok: false, error: 'Noto\'g\'ri paket tanlandi' });
      }
      if (u.balance < cost) {
        return res.status(400).json({ ok: false, error: 'Balans yetarli emas: yana ' + (cost - u.balance).toLocaleString('uz-UZ') + " so'm kerak" });
      }

      const econ = computeOrderEconomics(cleanType, canonicalLabel, cost, overrideSupplierCost);
      u.balance -= cost;
      u.totalSpent += cost;
      u.rentCount += 1;
      if (proActivationDays > 0) {
        const baseTs = Math.max(Date.now(), Number(u.proUntil || 0));
        u.proUntil = baseTs + proActivationDays * 24 * 60 * 60 * 1000;
      }
      if (u.referredBy && db.users[u.referredBy]) {
        const cb = Math.round(cost * 0.10);
        db.users[u.referredBy].balance += cb;
        db.users[u.referredBy].refEarned += cb;
      }

      const isOneMonthPrem = cleanType === 'Telegram Premium' && canonicalLabel.startsWith('1 oy');
      const isAutoPro = cleanType === 'FRENT Pro';

      const ord = {
        id: 'ORD_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
        userId: u.id,
        type: cleanType,
        target: effectiveTarget,
        amountLabel: canonicalLabel,
        costUzs: cost,
        proDiscountApplied: proActive && (cleanType === 'VPN' || cleanType === 'Game Donat' || cleanType === 'Virtual Number'),
        supplierCostUzs: econ.supplierCost,
        profitUzs: econ.profitUzs,
        deliveryMode: econ.deliveryMode,
        status: econ.initialStatus,
        createdAt: Date.now()
      };
      if (isAutoPro) ord.completedAt = Date.now();
      db.orders.unshift(ord);
      await saveDb();

      const orderMarkup = isAutoPro ? undefined : {
        inline_keyboard: [[
          {
            text: isOneMonthPrem ? '✅ Profilga kirib ulandi' : '✅ Bajarildi (Tasdiqlash)',
            callback_data: 'ord_done_' + ord.id
          }
        ]]
      };

      const adminHeader = isAutoPro
        ? '👑 <b>FRENT PRO OBUNA FAOLLASHTIRILDI</b>'
        : isOneMonthPrem
          ? '🚨 <b>1 OYLIK PREMIUM BUYURTMASI (Profilga kirish orqali ulanadi)</b>'
          : cleanType === 'Game Donat'
            ? '🎮 <b>Yangi O\'yin Donat / E-Pin Buyurtmasi</b>'
            : cleanType === 'Virtual Number'
              ? '📱 <b>Yangi Virtual Raqam (SMS Onay) Buyurtmasi</b>'
              : cleanType === 'VPN'
                ? '🛡 <b>Yangi VPN Buyurtmasi</b>'
                : cleanType === 'TON'
                  ? '💎 <b>Yangi TON Sotib Olish Buyurtmasi</b>'
                  : cleanType === 'Reklama'
                    ? '📢 <b>Yangi Reklama Buyurtmasi</b>'
                    : '🛒 <b>Yangi Xizmat Buyurtmasi (Operator bajaradi)</b>';

      await notifyAdmin(
        adminHeader + '\n' +
        'ID: <code>' + escapeHtml(ord.id) + '</code>\n' +
        'Xaridor: <b>' + escapeHtml(u.name) + '</b> (' + escapeHtml(u.username ? '@' + u.username : u.id) + ')' + (proActive ? ' 👑PRO' : '') + '\n' +
        'Xizmat: <b>' + escapeHtml(cleanType) + ' — ' + escapeHtml(canonicalLabel) + '</b>\n' +
        'Qabul qiluvchi / ID: <code>' + escapeHtml(ord.target) + '</code>\n' +
        (safeMeta.note ? 'Izoh: ' + escapeHtml(String(safeMeta.note).slice(0, 180)) + '\n' : '') +
        'Sotuv: <b>' + cost.toLocaleString('uz-UZ') + " so'm</b> | Xarajat: <b>" + econ.supplierCost.toLocaleString('uz-UZ') + " so'm</b> | Net Foyda: <b>+" + econ.profitUzs.toLocaleString('uz-UZ') + " so'm</b>",
        orderMarkup
      );

      await sendTg(
        u.id,
        (isAutoPro
          ? '👑 <b>' + escapeHtml(canonicalLabel) + '</b> muvaffaqiyatli faollashtirildi!\nEndi VPN, Donat va Raqamlarda chegirmali narxlar amal qiladi.'
          : '📥 <b>' + escapeHtml(cleanType) + ' (' + escapeHtml(canonicalLabel) + ')</b> buyurtmangiz qabul qilindi!\n' +
            'Qabul qiluvchi / ID: <code>' + escapeHtml(ord.target) + '</code>\n' +
            'ID: <code>' + escapeHtml(ord.id) + '</code>\n' +
            'Holat: <i>' + escapeHtml(ord.status) + '</i>')
      ).catch(() => {});

      res.json({ ok: true, order: ord, user: { ...u, isPro: isUserPro(u) } });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
});

app.post('/api/rentals/extend', async (req, res) => {
  const auth = resolveAuthenticatedUser(req, res, req.body?.userId);
  if (!auth) return;

  return runWithUserLock(auth.id, async () => {
    try {
      const { rentalId, addDays, days } = req.body || {};
      const u = getUser(auth.id, auth.name, auth.username);
      const rnt = db.rentals.find((r) => r.id === String(rentalId) && String(r.userId) === String(u.id));
      if (!rnt) return res.status(404).json({ ok: false, error: 'Ijara topilmadi' });

      // Accept both addDays and legacy frontend field name `days`
      const requestedDays = addDays ?? days ?? 1;
      const extraDays = Math.min(30, Math.max(1, Math.round(Number(requestedDays) || 1)));
      const catItem = cachedCatalog.find((x) => x.id === String(rnt.itemId));
      const dailyRate = Number(rnt.dailyRateUzs) || (
        catItem
          ? Math.round(catItem.tonPerDay * db.rateUzs)
          : Math.max(500, Math.round((Number(rnt.totalCost || 0) - db.serviceFeeUzs) / Math.max(1, Number(rnt.days || 1))))
      );

      const extendCost = dailyRate * extraDays;
      if (u.balance < extendCost) {
        return res.status(400).json({
          ok: false,
          error: 'Balans yetarli emas: yana ' + (extendCost - u.balance).toLocaleString('uz-UZ') + " so'm kerak"
        });
      }

      let extendAutoResult = { automated: false, reason: 'skipped_no_wallet_or_item' };
      if (catItem && rnt.tonAddress && MARKETAPP_TOKEN && treasuryWallet) {
        extendAutoResult = await executeMarketappAutoRent(catItem, extraDays, rnt.tonAddress);
        if (extendAutoResult.insufficientTreasury) {
          await notifyAdmin('⚠️ <b>DIQQAT: Uzaytirish uchun Kasa TON yetarli emas!</b>\n' + escapeHtml(extendAutoResult.reason));
          return res.status(503).json({ ok: false, error: "Tizim kassasida TON vaqtincha yetarli emas, birozdan so'ng urinib ko'ring." });
        }
        if (extendAutoResult.bounced) {
          await notifyAdmin(
            '❌ <b>UZAYTIRISH ZINCIRDA RAD ETILDI</b>\nNFT: <b>' + escapeHtml(rnt.name) + '</b> (+' + extraDays + ' kun)\nExit Code: <code>' + escapeHtml(extendAutoResult.exitCode) + '</code>'
          );
          return res.status(409).json({
            ok: false,
            bounced: true,
            error: 'Uzaytirish shartnoma tomonidan rad etildi. Balansingizdan pul yechilmadi.'
          });
        }
      }

      u.balance -= extendCost;
      u.totalSpent += extendCost;
      if (u.referredBy && db.users[u.referredBy]) {
        const cb = Math.round(extendCost * 0.10);
        db.users[u.referredBy].balance += cb;
        db.users[u.referredBy].refEarned += cb;
      }

      const baseExp = Math.max(Date.now(), Number(rnt.expiresAt || Date.now()));
      rnt.days = Number(rnt.days || 1) + extraDays;
      rnt.dailyRateUzs = dailyRate;
      rnt.totalCost = Number(rnt.totalCost || 0) + extendCost;
      rnt.expiresAt = baseExp + extraDays * 86400000;
      rnt.extendedAt = Date.now();
      if (!extendAutoResult.automated) {
        rnt.extendPendingAdmin = true;
      }

      await saveDb();

      await notifyAdmin(
        '⏱ <b>IJARA MUDDATI UZAYTIRILDI!</b>\n' +
        'ID: <code>' + escapeHtml(rnt.id) + '</code>\n' +
        'Foydalanuvchi: <b>' + escapeHtml(u.name) + '</b> (' + escapeHtml(u.username ? '@' + u.username : u.id) + ')\n' +
        'NFT: <b>' + escapeHtml(rnt.name) + '</b> (+' + extraDays + ' kun -> jami ' + rnt.days + ' kun)\n' +
        'Qo\'shimcha to\'lov: <b>' + extendCost.toLocaleString('uz-UZ') + " so'm</b>\n" +
        'Avto-holat: <b>' + (extendAutoResult.automated ? '✅ Bajarildi' : '⏳ Admin tekshirishi kerak (' + escapeHtml(extendAutoResult.reason || '-') + ')') + '</b>',
        extendAutoResult.automated
          ? null
          : { inline_keyboard: [[{ text: '✅ Ulandi (Tasdiqlash)', callback_data: 'rnt_done_' + rnt.id }]] }
      );

      res.json({ ok: true, rental: rnt, user: u, extendCost, automated: extendAutoResult.automated });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
});

app.post('/api/rent', async (req, res) => {
  const auth = resolveAuthenticatedUser(req, res, req.body?.userId);
  if (!auth) return;

  return runWithUserLock(auth.id, async () => {
    try {
      const { itemId, days, tonAddress } = req.body || {};
      const u = getUser(auth.id, auth.name, auth.username);
      const item = cachedCatalog.find((x) => x.id === String(itemId));
      if (!item) return res.status(404).json({ ok: false, error: 'NFT topilmadi' });
      const minD = Number(item.minDays || 1);
      const maxD = Number(item.maxDays || 30);
      const d = Math.min(maxD, Math.max(minD, Math.round(Number(days || minD))));

      const rawTonAddr = String(tonAddress || u.tonAddress || '').trim();
      let cleanTonAddr = '';
      if (rawTonAddr) {
        const normalized = normalizeTonAddress(rawTonAddr);
        if (!normalized) {
          return res.status(400).json({ ok: false, error: 'TON hamyon manzili noto\'g\'ri (UQ... yoki EQ... kiriting)' });
        }
        cleanTonAddr = normalized;
        u.tonAddress = cleanTonAddr;
      }

      const uzsPerDayNow = Math.round(item.tonPerDay * db.rateUzs);
      const rentCost = uzsPerDayNow * d;
      const totalCost = rentCost + db.serviceFeeUzs;
      if (u.balance < totalCost) {
        return res.status(400).json({ ok: false, error: 'Balans yetarli emas' });
      }

      const autoResult = await executeMarketappAutoRent(item, d, cleanTonAddr);

      if (autoResult.invalidAddress) {
        return res.status(400).json({ ok: false, error: autoResult.reason });
      }

      if (autoResult.insufficientTreasury) {
        await notifyAdmin('⚠️ <b>DIQQAT: Kasa TON hamyonda mablag\' yetarli emas!</b>\n' + escapeHtml(autoResult.reason));
        return res.status(503).json({ ok: false, error: "Tizim kassasida TON vaqtincha yetarli emas, birozdan so'ng urinib ko'ring." });
      }

      if (autoResult.bounced) {
        await notifyAdmin(
          '❌ <b>AVTO-IJARA ZINCIRDA RAD ETILDI (BOUNCE)</b>\n' +
          'NFT: <b>' + escapeHtml(item.name) + '</b> (' + d + ' kun)\n' +
          'Exit Code: <code>' + escapeHtml(autoResult.exitCode ?? 'unknown') + '</code>\n' +
          'Seqno: <code>' + escapeHtml(autoResult.txSeqno || '-') + '</code>\n' +
          'Foydalanuvchi balansidan <b>pul yechilmadi!</b>'
        );
        return res.status(409).json({
          ok: false,
          bounced: true,
          exitCode: autoResult.exitCode,
          error: 'Marketapp shartnomasi bu ijarani rad etdi (exit code: ' + (autoResult.exitCode ?? '-') + '). Balansingizdan pul yechilmadi.'
        });
      }

      u.balance -= totalCost;
      u.totalSpent += totalCost;
      u.rentCount += 1;

      if (u.referredBy && db.users[u.referredBy]) {
        const cashback = Math.round(totalCost * 0.10);
        db.users[u.referredBy].balance += cashback;
        db.users[u.referredBy].refEarned += cashback;
      }

      const rentalId = 'RNT_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
      const isVerifiedOk = Boolean(autoResult.automated);
      const isUnverifiedSent = Boolean(autoResult.unverified);
      const deliveryStatus = isVerifiedOk ? 'connected' : 'pending_link';
      const rental = {
        id: rentalId,
        userId: u.id,
        itemId: item.id,
        name: item.name,
        category: item.category,
        img: item.img,
        fallbackImg: item.fallbackImg,
        days: d,
        dailyRateUzs: uzsPerDayNow,
        totalCost,
        tonAddress: cleanTonAddr,
        deliveryStatus,
        autoRentStatus: isVerifiedOk ? 'verified' : (isUnverifiedSent ? 'unverified' : 'manual_pending'),
        autoRentError: isVerifiedOk ? '' : String(autoResult.reason || ''),
        txSeqno: autoResult.txSeqno || null,
        expiresAt: Date.now() + d * 86400000,
        createdAt: Date.now()
      };
      db.rentals.unshift(rental);
      await saveDb();

      const adminMarkup = {
        inline_keyboard: [[
          { text: '🔁 Avto-ijarani urinish', callback_data: 'rnt_retry_' + rentalId },
          { text: '✅ Ulandi (Tasdiqlash)', callback_data: 'rnt_done_' + rentalId }
        ]]
      };

      if (!isAdminUser(u.id)) {
        await notifyAdmin(
          '<blockquote>' +
          '<b>⚡ Yangi ijara:</b> ' + escapeHtml(item.name) + ' (' + d + ' kun)\n' +
          '<b>ID:</b> <code>' + escapeHtml(rentalId) + '</code>\n' +
          '<b>User:</b> ' + escapeHtml(u.name) + ' (' + escapeHtml(u.username ? '@' + u.username : u.id) + ')\n' +
          '<b>Summa:</b> ' + totalCost.toLocaleString('uz-UZ') + " so'm\n" +
          '<b>TON:</b> <code>' + escapeHtml(cleanTonAddr || '-') + '</code>\n' +
          '<b>Holat:</b> ' + (
            isVerifiedOk
              ? '✅ Avto-tasdiqlandi (Seqno: ' + escapeHtml(autoResult.txSeqno || '-') + ')'
              : (isUnverifiedSent
                  ? '⚠️ Yuborildi, RPC tasdiqlamadi (Seqno: ' + escapeHtml(autoResult.txSeqno || '-') + ')'
                  : '⏳ Ulash kutilmoqda (' + escapeHtml(autoResult.reason || '-') + ')')
          ) +
          '</blockquote>',
          isVerifiedOk ? null : adminMarkup
        );
      }

      const userRentMarkup = {
        inline_keyboard: [[{ text: '🔗 Display on Telegram (Marketapp)', url: MARKETAPP_RENTED_URL }]]
      };

      const userCaption =
        '<blockquote>' +
        (isVerifiedOk
          ? '<b>✅ ' + escapeHtml(item.name) + '</b> — <i>' + d + ' kunlik ijara faollashtirildi!</i>\n\n'
          : '<b>⏳ ' + escapeHtml(item.name) + '</b> — <i>' + d + ' kunlik ijara qabul qilindi!</i>\n\n') +
        '🆔 <b>Buyurtma:</b> <code>' + escapeHtml(rentalId) + '</code>\n' +
        '⏳ <b>Muddat:</b> ' + d + ' kun\n' +
        "💰 <b>To'lov:</b> " + totalCost.toLocaleString('uz-UZ') + " so'm\n" +
        '👛 <b>Hamyon:</b> <code>' + escapeHtml(cleanTonAddr ? cleanTonAddr.slice(0, 6) + '...' + cleanTonAddr.slice(-6) : 'Kiritilmagan') + '</code>\n\n' +
        '📲 <b>Profilga ulash (Display on Telegram):</b>\n' +
        '1. Pastdagi tugmani bosing\n' +
        '2. <b>TON Connect</b> orqali hamyoningizni ulang\n' +
        '3. Gift ostidagi <b>Display on Telegram</b> tugmasini bosing' +
        '</blockquote>';

      const photoUrl = item.largeImg || item.img || item.fallbackImg || '';
      if (photoUrl) {
        const pRes = await sendTgPhoto(u.id, photoUrl, userCaption, userRentMarkup).catch(() => null);
        if (!pRes || !pRes.ok) {
          await sendTg(u.id, userCaption, userRentMarkup).catch(() => {});
        }
      } else {
        await sendTg(u.id, userCaption, userRentMarkup).catch(() => {});
      }

      res.json({ ok: true, rental, user: u, automated: isVerifiedOk, unverified: isUnverifiedSent });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
});

app.post('/api/rentals/clear', async (req, res) => {
  const { clearAll } = req.body || {};
  if (clearAll) {
    if (!hasValidAdminKey(req)) {
      return res.status(403).json({ ok: false, error: 'Forbidden: clearAll requires ADMIN_API_KEY' });
    }
    const beforeCount = Array.isArray(db.rentals) ? db.rentals.length : 0;
    db.rentals = [];
    await saveDb();
    return res.json({ ok: true, clearedAll: true, removedCount: beforeCount, remainingCount: 0 });
  }

  const auth = resolveAuthenticatedUser(req, res, req.body?.userId);
  if (!auth) return;

  try {
    const beforeCount = Array.isArray(db.rentals) ? db.rentals.length : 0;
    db.rentals = (db.rentals || []).filter((r) => String(r.userId) !== String(auth.id));
    await saveDb();
    res.json({
      ok: true,
      clearedAll: false,
      removedCount: Math.max(0, beforeCount - db.rentals.length),
      remainingCount: db.rentals.length
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/rentals/delete', async (req, res) => {
  const auth = resolveAuthenticatedUser(req, res, req.body?.userId);
  if (!auth) return;

  try {
    const rId = String(req.body?.rentalId || '').trim();
    if (!rId) {
      return res.status(400).json({ ok: false, error: 'rentalId gerekli' });
    }

    const beforeCount = Array.isArray(db.rentals) ? db.rentals.length : 0;
    db.rentals = (db.rentals || []).filter((r) => !(String(r.id) === rId && String(r.userId) === String(auth.id)));
    const removed = beforeCount > db.rentals.length;
    if (removed) {
      await saveDb();
    }

    res.json({
      ok: true,
      removed,
      remainingCount: db.rentals.length
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/rentals/link', async (req, res) => {
  const auth = resolveAuthenticatedUser(req, res, req.body?.userId);
  if (!auth) return;

  return runWithUserLock(auth.id, async () => {
    try {
      const { rentalId, linkData } = req.body || {};
      const u = getUser(auth.id, auth.name, auth.username);
      const rnt = db.rentals.find((r) => r.id === String(rentalId) && String(r.userId) === String(u.id));
      if (!rnt) return res.status(404).json({ ok: false, error: 'Ijara topilmadi' });

      const cleanLink = String(linkData || '').trim().slice(0, 500);
      if (!cleanLink) return res.status(400).json({ ok: false, error: 'TON manzil yoki Ulash havolasini kiriting' });

      const isLink = cleanLink.startsWith('tc://') || cleanLink.startsWith('https://') || cleanLink.startsWith('http://');
      const isHandle = cleanLink.startsWith('@');
      if (!isLink && !isHandle) {
        const normalized = normalizeTonAddress(cleanLink);
        if (!normalized) {
          return res.status(400).json({ ok: false, error: 'Yaroqli TON manzil (UQ.../EQ...), @username yoki tc:// havola kiriting' });
        }
        u.tonAddress = normalized;
        rnt.tonAddress = normalized;
        rnt.linkPayload = normalized;
      } else {
        rnt.linkPayload = cleanLink;
      }

      rnt.deliveryStatus = 'linking_requested';
      await saveDb();

      const adminMarkup = {
        inline_keyboard: [[{ text: '✅ Ulandi (Tasdiqlash)', callback_data: 'rnt_done_' + rnt.id }]]
      };

      await notifyAdmin(
        '🔗 <b>YANGI "ULASH" SO\'ROVI!</b>\n' +
        'Ijara ID: <code>' + escapeHtml(rnt.id) + '</code>\n' +
        'Foydalanuvchi: <b>' + escapeHtml(u.name) + '</b> (' + escapeHtml(u.username ? '@' + u.username : u.id) + ')\n' +
        'NFT / Username: <b>' + escapeHtml(rnt.name) + '</b> (' + rnt.days + ' kun)\n' +
        'Yuborilgan manzil / Link:\n<code>' + escapeHtml(rnt.linkPayload) + '</code>',
        adminMarkup
      );

      res.json({ ok: true, rental: rnt });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
});

async function handleCardXabarAutoDeposit(amount, meta, msgId = null) {
  if (!Array.isArray(db.processedCardMsgIds)) db.processedCardMsgIds = [];
  if (msgId && db.processedCardMsgIds.includes(msgId)) {
    return;
  }

  expireStaleTopups();
  const cutoff = Date.now() - TOPUP_EXPIRE_MS;
  const candidates = db.topups
    .filter((t) => t.status === 'pending' && Number(t.exactAmountUzs || t.amountUzs) === Number(amount) && (t.createdAt || 0) >= cutoff)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  const recordMsgId = () => {
    if (!msgId) return;
    if (!db.processedCardMsgIds.includes(msgId)) {
      db.processedCardMsgIds.push(msgId);
      if (db.processedCardMsgIds.length > 500) {
        db.processedCardMsgIds = db.processedCardMsgIds.slice(-500);
      }
    }
  };

  const matched = candidates[0];
  if (!matched) {
    recordMsgId();
    await saveDb();
    await notifyAdmin(
      'ℹ️ <b>CardXabar: Mos kelmagan kirim</b>\n' +
      'Summa: <b>+' + Number(amount).toLocaleString('uz-UZ') + " so'm</b>\n" +
      'MsgID: <code>' + escapeHtml(msgId ?? '-') + '</code>\n' +
      'Kutilayotgan top-up so\'rovi topilmadi.'
    );
    return;
  }

  recordMsgId();
  const res = await approveTopupRecord(matched.id, 'cardxabar_auto');
  if (res.ok) {
    await notifyAdmin(
      '⚡ <b>CardXabar Avto-Topup Tasdiqlandi!</b>\n' +
      'ID: <code>' + escapeHtml(matched.id) + '</code>\n' +
      'User: <code>' + escapeHtml(res.user.id) + '</code>\n' +
      'Summa: <b>+' + Number(amount).toLocaleString('uz-UZ') + " so'm</b>"
    );
  }
}

let serverInstance = null;

async function startServer() {
  loadDbFromDisk();
  await loadDbFromRedis();
  await initTreasuryWallet();

  serverInstance = app.listen(PORT, () => {
    console.log(`FRENT Market Pro v${APP_VERSION} running on port ${PORT}`);
    console.log('[Config Check] BOT_TOKEN:', BOT_TOKEN ? 'SET' : 'MISSING');
    console.log('[Config Check] ADMIN_CHAT_ID:', ADMIN_IDS.length > 0 ? ADMIN_IDS.join(',') : 'MISSING');
    console.log('[Config Check] ADMIN_API_KEY:', ADMIN_API_KEY ? 'SET' : 'MISSING (admin HTTP routes locked!)');
    console.log('[Config Check] TELEGRAM_WEBHOOK_SECRET:', TELEGRAM_WEBHOOK_SECRET ? 'SET' : 'NOT SET (optional)');
    console.log('[Config Check] MARKETAPP_TOKEN:', MARKETAPP_TOKEN ? 'SET (' + MARKETAPP_TOKEN.length + ' chars)' : 'MISSING');
    console.log('[Config Check] TONCENTER_API_KEY:', TONCENTER_API_KEY ? 'SET (' + TONCENTER_API_KEY.length + ' chars)' : 'MISSING');
    console.log('[Config Check] TON_WALLET_MNEMONIC:', TON_WALLET_MNEMONIC ? 'SET (' + TON_WALLET_MNEMONIC.split(/\s+/).filter(Boolean).length + ' words)' : 'MISSING');
    console.log('[Config Check] Treasury Wallet:', treasuryWallet ? treasuryAddressStr + ' [' + treasuryWalletVersion + ']' : 'NOT INITIALIZED');
    console.log('[Config Check] CardXabar last4:', getCardLast4() || 'ANY');
    if (!BOT_TOKEN || ALLOW_INSECURE_DEV_AUTH) {
      console.warn('[Security Warning] Telegram initData auth fallback is enabled (dev mode). Do NOT use ALLOW_INSECURE_DEV_AUTH in production!');
    }

    fetchBotUsername();
    startCardXabarListener(handleCardXabarAutoDeposit, {
      alreadyProcessedIds: Array.isArray(db.processedCardMsgIds) ? db.processedCardMsgIds : [],
      getCardLast4
    })
      .then((client) => {
        cardXabarClient = client;
      })
      .catch((err) => {
        console.error('[CardXabar] Baslatma hatasi:', err.message);
      });

    refreshMarketappCatalog();
    catalogRefreshInterval = setInterval(refreshMarketappCatalog, 300000);
    if (BOT_TOKEN && APP_URL) {
      setupBotWebhook();
    }
  });
}

async function gracefulShutdown(signal) {
  console.log(`\n[${signal}] Yopilmoqda... DB saqlanmoqda...`);
  if (catalogRefreshInterval) clearInterval(catalogRefreshInterval);
  try {
    if (cardXabarClient && typeof cardXabarClient.stopCardXabar === 'function') {
      await cardXabarClient.stopCardXabar();
    }
  } catch (e) {}
  try {
    saveDbToDisk();
    await saveDbToRedis();
  } catch (e) {}
  if (serverInstance) {
    serverInstance.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000);
  } else {
    process.exit(0);
  }
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

if (require.main === module) {
  startServer();
}

module.exports = { app, startServer };
