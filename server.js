const express = require('express');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { TonClient, WalletContractV4, WalletContractV5R1, internal, toNano, fromNano, Address } = require('@ton/ton');
const { mnemonicToPrivateKey, keyPairFromSeed } = require('@ton/crypto');
const bip39 = require('bip39');
const { derivePath } = require('ed25519-hd-key');
const { startCardXabarListener } = require('./cardxabar_listener');

const app = express();
app.use(express.json());
app.use(express.static(__dirname));

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = (process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '').trim();
const MARKETAPP_TOKEN = (process.env.MARKETAPP_TOKEN || '').trim();
const TON_WALLET_MNEMONIC = (process.env.TON_WALLET_MNEMONIC || '').trim();
const TONCENTER_API_KEY = (process.env.TONCENTER_API_KEY || '').trim();
const APP_URL = (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || 'https://nftuzb.onrender.com').trim();
const ADMIN_CHAT_ID = (process.env.ADMIN_CHAT_ID || '').trim();
const ADMIN_API_KEY = (process.env.ADMIN_API_KEY || '').trim();
const WELCOME_GIF_URL = (process.env.WELCOME_GIF_URL || 'https://media.giphy.com/media/v1.Y2lkPTc5MGI3NjExaG5wYnB6b2l4a3B6d3F2b2R2eGZ6Y3F4Y3F4Y3F4Y3F4Y3F4/3o7TKSjRrfIPjeiVyM/giphy.gif').trim();
const UPSTASH_URL = (process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
const UPSTASH_TOKEN = (process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
const DB_FILE = path.join(__dirname, 'db.json');
const REDIS_DB_KEY = 'frent_market_db_v1';

// Explicit root route: serve index.html or fallback to index_7.html
app.get('/', (req, res) => {
  const indexPath = path.join(__dirname, 'index.html');
  const index7Path = path.join(__dirname, 'index_7.html');
  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath);
  }
  if (fs.existsSync(index7Path)) {
    return res.sendFile(index7Path);
  }
  return res.status(404).send('index.html topilmadi');
});

// Optional admin endpoint guard (enforced if ADMIN_API_KEY is set in env)
function requireAdminKey(req, res, next) {
  if (!ADMIN_API_KEY) return next();
  const provided = String(req.headers['x-admin-key'] || req.query.key || '').trim();
  if (provided !== ADMIN_API_KEY) {
    return res.status(403).json({ ok: false, error: 'Forbidden' });
  }
  return next();
}

// Telegram WebApp initData HMAC verification helper
function verifyTelegramInitData(initDataStr) {
  if (!initDataStr || !BOT_TOKEN) return null;
  try {
    const params = new URLSearchParams(initDataStr);
    const hash = params.get('hash');
    if (!hash) return null;
    params.delete('hash');
    const dataCheckString = Array.from(params.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');
    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
    const computedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
    if (computedHash !== hash) return null;
    const userRaw = params.get('user');
    return userRaw ? JSON.parse(userRaw) : null;
  } catch (e) {
    return null;
  }
}

function getAuthenticatedUserId(req, fallbackId) {
  const initData = req.headers['x-telegram-init-data'] || '';
  if (initData && BOT_TOKEN) {
    const verifiedUser = verifyTelegramInitData(String(initData));
    if (verifiedUser && verifiedUser.id) {
      return String(verifiedUser.id);
    }
  }
  return String(fallbackId || 'guest_user');
}

const SERVICE_PRICES = {
  stars: {
    '50 Stars': 12500,
    '100 Stars': 25000,
    '500 Stars': 125000,
    '1000 Stars': 250000,
    '2500 Stars': 625000,
    '5000 Stars': 1250000
  },
  premium: {
    '1 oy': 49000,
    '3 oy': 165000,
    '6 oy': 219000,
    '12 oy': 389000
  }
};

let isDbReady = false;
let saveQueue = Promise.resolve();

let db = {
  users: {},
  topups: [],
  rentals: [],
  orders: [],
  rateUzs: 55000,
  serviceFeeUzs: 2200,
  cardNumber: '5614 6820 0349 5852',
  cardHolder: 'Sindarov Tölqin'
};

function cleanupOldRecords() {
  const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  if (Array.isArray(db.topups)) {
    db.topups = db.topups.filter(t => (t.createdAt || 0) >= sevenDaysAgo || t.status === 'pending');
  }
  if (Array.isArray(db.orders) && db.orders.length > 1000) {
    db.orders = db.orders.slice(0, 1000);
  }
  if (Array.isArray(db.rentals) && db.rentals.length > 1000) {
    db.rentals = db.rentals.slice(0, 1000);
  }
}

// --- TON WALLET AUTOMATION ENGINE (BIP-39 + TON STANDARD, V5R1 + V4R2) ---
const tonClient = new TonClient({
  endpoint: 'https://toncenter.com/api/v2/jsonRPC',
  apiKey: TONCENTER_API_KEY || undefined
});

let treasuryWallet = null;
let treasuryKeyPair = null;
let treasuryAddressStr = '';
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

    // 1. Gram Wallet / BIP-39 (m/44'/607'/0')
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

    // 2. Standard TON mnemonic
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

    let best = candidates[0];
    let bestBal = -1n;

    for (const c of candidates) {
      const addrStr = c.wallet.address.toString({ bounceable: false });
      let bal = 0n;
      try {
        bal = await tonClient.getBalance(c.wallet.address);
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
    console.log('Kasa TON hamyoni ulandi:', treasuryAddressStr, '| Version:', treasuryWalletVersion);
  } catch (err) {
    console.error('TON hamyon init xatosi:', err.message);
  }
}

async function getTreasuryBalanceTon() {
  if (!treasuryWallet) return 0;
  try {
    const bal = await tonClient.getBalance(treasuryWallet.address);
    return Number(fromNano(bal));
  } catch (err) {
    console.error('TON bakiye okuma hatasi:', err.message);
    return 0;
  }
}

async function sendTonTransfer(toAddress, amountTon, comment = '') {
  if (!treasuryWallet || !treasuryKeyPair) {
    throw new Error('Kasa TON hamyoni sozlanmagan');
  }
  const dest = Address.parse(toAddress);
  const contract = tonClient.open(treasuryWallet);
  const seqno = await contract.getSeqno();
  await contract.sendTransfer({
    seqno,
    secretKey: treasuryKeyPair.secretKey,
    messages: [
      internal({
        to: dest,
        value: toNano(String(amountTon)),
        bounce: false,
        body: comment || undefined
      })
    ]
  });
  return { ok: true, seqno };
}

function loadDbFromDisk() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        db = { ...db, ...parsed };
      }
    }
  } catch (err) {
    console.error('DB yuklash xatosi:', err.message);
  }
}

function saveDbToDisk() {
  try {
    cleanupOldRecords();
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
  } catch (err) {
    console.error('DB saqlash xatosi:', err.message);
  }
}

async function loadDbFromRedis() {
  if (!UPSTASH_URL || !UPSTASH_TOKEN) {
    console.warn('DIQQAT: Upstash Redis sozlanmagan! Render qayta ishga tushganda malumotlar ochishi mumkin.');
    isDbReady = true;
    return false;
  }
  try {
    const resp = await fetch(UPSTASH_URL + '/get/' + encodeURIComponent(REDIS_DB_KEY), {
      headers: { Authorization: 'Bearer ' + UPSTASH_TOKEN }
    });
    if (!resp.ok) return false;
    const data = await resp.json();
    if (data && data.result) {
      const parsed = typeof data.result === 'string' ? JSON.parse(data.result) : data.result;
      if (parsed && typeof parsed === 'object') {
        db = {
          ...db,
          ...parsed,
          users: { ...(db.users || {}), ...(parsed.users || {}) }
        };
        saveDbToDisk();
      }
    }
    isDbReady = true;
    return true;
  } catch (err) {
    console.error('Redis oqish xatosi:', err.message);
    return false;
  }
}

function saveDbToRedis() {
  if (!UPSTASH_URL || !UPSTASH_TOKEN || !isDbReady) return Promise.resolve();
  saveQueue = saveQueue.then(async () => {
    const payload = JSON.stringify(JSON.stringify(db));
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
        if (resp.ok) break;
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

function applyReferralIfEligible(userObj, ref) {
  if (!userObj || userObj.referredBy) return false;
  if (!ref || !String(ref).startsWith('ref_')) return false;
  const refId = String(ref).slice(4).trim();
  if (!refId || !/^\d+$/.test(refId) || refId === userObj.id) return false;

  userObj.referredBy = refId;
  if (!db.users[refId]) {
    db.users[refId] = {
      id: refId,
      name: 'Foydalanuvchi ' + refId,
      username: '',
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
  db.users[refId].refCount = (db.users[refId].refCount || 0) + 1;
  return true;
}

function getUser(id, name = '', username = '', ref = '') {
  const uid = String(id || 'guest_user');
  let changed = false;

  if (!db.users[uid]) {
    db.users[uid] = {
      id: uid,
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

async function sendTg(chatId, text, replyMarkup = null) {
  if (!BOT_TOKEN || !chatId) return null;
  try {
    const payload = {
      chat_id: chatId,
      text,
      parse_mode: 'HTML'
    };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    const resp = await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return await resp.json();
  } catch (err) {
    return null;
  }
}

async function notifyAdmin(htmlText, replyMarkup = null) {
  const targets = [ADMIN_CHAT_ID, '@frentmarket'].filter(Boolean);
  for (const target of targets) {
    try {
      const res = await sendTg(target, htmlText, replyMarkup);
      if (res && res.ok) break;
    } catch (e) {}
  }
}

async function sendTgAnimation(chatId, animationUrl, caption, replyMarkup = null) {
  if (!BOT_TOKEN || !chatId || !animationUrl) return null;
  try {
    const payload = {
      chat_id: chatId,
      animation: animationUrl,
      caption,
      parse_mode: 'HTML'
    };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    const resp = await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/sendAnimation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return await resp.json();
  } catch (err) {
    return null;
  }
}

async function setupBotWebhook() {
  if (!BOT_TOKEN || !APP_URL) return { ok: false };
  try {
    const base = APP_URL.replace(/\/+$/, '');
    const cleanUrl = base + '/bot/webhook';
    const resp = await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/setWebhook?url=' + encodeURIComponent(cleanUrl));
    await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/setChatMenuButton', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        menu_button: {
          type: 'web_app',
          text: 'Bozor',
          web_app: { url: base }
        }
      })
    }).catch(() => {});
    await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/setMyCommands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        commands: [
          { command: 'start', description: '💎 FRENT Marketni ochish' }
        ]
      })
    }).catch(() => {});
    return await resp.json();
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

app.post('/bot/webhook', async (req, res) => {
  try {
    const update = req.body || {};

    if (update.callback_query) {
      const cq = update.callback_query;
      const dataStr = String(cq.data || '');
      if (dataStr.startsWith('topup_ok_')) {
        const topId = dataStr.replace('topup_ok_', '');
        const top = db.topups.find(t => t.id === topId);
        if (top && top.status === 'pending') {
          top.status = 'approved';
          top.approvedAt = Date.now();
          top.approvedBy = 'admin_manual';
          const u = getUser(top.userId);
          const creditAmount = Number(top.exactAmountUzs || top.amountUzs);
          u.balance += creditAmount;
          await saveDb();
          await sendTg(u.id, '✅ <b>Balansingiz to\'ldirildi!</b>\nSumma: <b>+' + creditAmount.toLocaleString('uz-UZ') + " so'm</b>\nYangi balans: <b>" + u.balance.toLocaleString('uz-UZ') + " so'm</b>");
        }
        await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/answerCallbackQuery', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ callback_query_id: cq.id, text: '✅ Balans tasdiqlandi!' })
        }).catch(() => {});
        return res.json({ ok: true });
      }
      if (dataStr.startsWith('rnt_done_')) {
        const rntId = dataStr.replace('rnt_done_', '');
        const rnt = db.rentals.find(r => r.id === rntId);
        if (rnt) {
          rnt.deliveryStatus = 'connected';
          await saveDb();
          await sendTg(rnt.userId, '✅ <b>' + rnt.name + '</b> muvaffaqiyatli profilingizga ulandi! ("Ijaralarim" bo\'limini tekshiring)');
        }
        await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/answerCallbackQuery', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ callback_query_id: cq.id, text: '✅ Ulandi deb belgilandi!' })
        }).catch(() => {});
      }
      return res.json({ ok: true });
    }

    const msg = update.message || update.edited_message;
    if (msg && msg.text && msg.chat) {
      const chatId = msg.chat.id;
      const text = msg.text.trim();
      if (text.startsWith('/start')) {
        const parts = text.split(' ');
        const startParam = parts[1] || '';
        const from = msg.from || {};
        const fullName = [from.first_name, from.last_name].filter(Boolean).join(' ') || 'Foydalanuvchi';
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
          '👋 <b>Salom, ' + fullName + '!</b>\n\n' +
          '💎 <b>FRENT Market</b> — O\'zbekistondagi #1 Telegram NFT ijara bozori!\n\n' +
          '🎁 <b>Gift Arenda</b> (1–30 kunlik ijara)\n' +
          '🔹 <b>@Username va +888 raqamlar</b> bir bosishda\n' +
          '⭐ <b>Telegram Stars & Premium</b> arzon narxlarda\n' +
          '💳 <b>To\'lov:</b> Uzcard / Humo orqali so\'mda (to\'lovlar qaytarilmaydi)\n' +
          '🤝 <b>Referal:</b> Har bir do\'stingizdan <b>10% keshbek</b>\n\n' +
          '👇 <i>Bozorni ochish uchun pastdagi tugmani bosing:</i>';

        const animRes = await sendTgAnimation(chatId, WELCOME_GIF_URL, welcomeText, markup);
        if (!animRes || !animRes.ok) {
          await sendTg(chatId, welcomeText, markup);
        }
      }
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false });
  }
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
    persistentStorage: Boolean(UPSTASH_URL && UPSTASH_TOKEN),
    isDbReady,
    totalUsers: Object.keys(db.users).length,
    totalOrders: db.orders.length,
    totalRentals: db.rentals.length,
    totalTopups: db.topups.length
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
      const resp = await fetch(u);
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
let lastMarketappDebug = { status: null, error: '', count: 0 };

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
  let model = '', backdrop = '', symbol = '';
  attrs.forEach(a => {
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
    orderId: raw.order_id || raw.id || '',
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

async function requestMarketappUrl(targetUrl, options = {}) {
  const cleanToken = MARKETAPP_TOKEN.replace(/^Bearer\s+/i, '').trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    return await fetch(targetUrl, {
      method: options.method || 'GET',
      signal: controller.signal,
      headers: {
        Authorization: cleanToken,
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {})
      },
      body: options.body ? JSON.stringify(options.body) : undefined
    });
  } finally {
    clearTimeout(timer);
  }
}

async function executeMarketappAutoRent(item, days, recipientTonAddress) {
  if (!MARKETAPP_TOKEN || !treasuryWallet) {
    return { automated: false, reason: 'wallet_or_token_missing' };
  }
  if (!recipientTonAddress) {
    return { automated: false, reason: 'no_recipient_wallet' };
  }
  try {
    Address.parse(recipientTonAddress);
  } catch (e) {
    return { automated: false, reason: 'invalid_ton_address' };
  }

  const totalTonNeeded = Number((item.tonPerDay * days + 0.05).toFixed(4));
  const currentTon = await getTreasuryBalanceTon();
  if (currentTon < totalTonNeeded) {
    return {
      automated: false,
      insufficientTreasury: true,
      reason: `Kasa TON balans yetarli emas (${currentTon.toFixed(2)} TON < ${totalTonNeeded} TON)`
    };
  }

  try {
    const resp = await requestMarketappUrl('https://api.marketapp.org/v1/rent/order/', {
      method: 'POST',
      body: {
        nft_address: item.address || item.id,
        duration: days * 86400,
        renter_address: recipientTonAddress
      }
    });
    if (resp.ok) {
      const orderData = await resp.json();
      const payTo = orderData.address || orderData.pay_to || orderData.destination;
      const payAmount = orderData.amount_ton || (orderData.amount ? Number(orderData.amount) / 1e9 : totalTonNeeded);
      const payloadComment = orderData.comment || orderData.payload || '';
      if (payTo) {
        const tx = await sendTonTransfer(payTo, payAmount, payloadComment);
        return { automated: true, txSeqno: tx.seqno, payTo, payAmount };
      }
    }
    return { automated: false, reason: 'marketapp_api_manual_fallback' };
  } catch (err) {
    return { automated: false, reason: err.message };
  }
}

async function fetchAllPagesForCategory(endpoint, category) {
  const results = [];
  const seen = new Set();
  let cursor = '';
  let pageCount = 0;

  while (pageCount < 45) {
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
      fetchAllPagesForCategory('/v1/rent/gifts/', 'gifts'),
      fetchAllPagesForCategory('/v1/rent/usernames/', 'usernames'),
      fetchAllPagesForCategory('/v1/rent/numbers/', 'numbers')
    ]);
    const merged = [...gifts, ...usernames, ...numbers];
    if (merged.length > 0) {
      cachedCatalog = merged;
      lastMarketappDebug.count = merged.length;
      lastMarketappDebug.error = '';
    }
  } catch (err) {
    lastMarketappDebug.error = err.message;
  } finally {
    isFetching = false;
  }
}

app.get('/api/catalog', async (req, res) => {
  if (cachedCatalog.length === 0 && !isFetching) {
    refreshMarketappCatalog();
  }
  const dynamicItems = cachedCatalog.map(item => ({
    ...item,
    uzsPerDay: Math.round(item.tonPerDay * db.rateUzs)
  }));
  res.json({
    ok: true,
    items: dynamicItems,
    total: dynamicItems.length,
    isFetching,
    rateUzs: db.rateUzs,
    serviceFeeUzs: db.serviceFeeUzs
  });
});

app.get('/api/leaderboard', (req, res) => {
  const realUsers = Object.values(db.users)
    .filter(u => (u.totalSpent || 0) > 0)
    .map(u => ({
      id: u.id,
      name: u.name || 'Foydalanuvchi',
      totalSpent: u.totalSpent || 0,
      rentCount: u.rentCount || 1
    }));

  realUsers.sort((a, b) => b.totalSpent - a.totalSpent);
  res.json({ ok: true, top: realUsers.slice(0, 10) });
});

app.get('/api/user/:id', async (req, res) => {
  if (!BOT_USERNAME && BOT_TOKEN) {
    await fetchBotUsername();
  }
  const uid = getAuthenticatedUserId(req, req.params.id);
  const u = getUser(uid, req.query.name || '', req.query.username || '', req.query.ref || '');
  const referrals = Object.values(db.users)
    .filter(x => x.referredBy === u.id)
    .map(x => ({
      id: x.id,
      name: x.name,
      username: x.username,
      totalSpent: x.totalSpent || 0,
      earnedFromUser: Math.round((x.totalSpent || 0) * 0.10),
      joinedAt: x.joinedAt || Date.now()
    }));
  const myRentals = db.rentals.filter(r => r.userId === u.id);
  const myOrders = db.orders.filter(o => o.userId === u.id);

  res.json({
    ok: true,
    user: u,
    referrals,
    rentals: myRentals,
    orders: myOrders,
    botUsername: BOT_USERNAME,
    appUrl: APP_URL,
    cardNumber: db.cardNumber,
    cardHolder: db.cardHolder,
    rateUzs: db.rateUzs,
    serviceFeeUzs: db.serviceFeeUzs,
    persistentStorage: Boolean(UPSTASH_URL && UPSTASH_TOKEN)
  });
});

function allocateUniqueTopupAmount(baseAmount) {
  return Number(baseAmount);
}

app.post('/api/topup/request', async (req, res) => {
  try {
    const { userId, amountUzs } = req.body || {};
    const uid = getAuthenticatedUserId(req, userId);
    const baseAmount = Math.round(Number(amountUzs || 0));
    if (!uid || baseAmount < 10000) {
      return res.status(400).json({ ok: false, error: "Minimal summa 10 000 so'm" });
    }
    const u = getUser(uid);
    const exactAmount = allocateUniqueTopupAmount(baseAmount);
    const orderId = 'TOP_' + Date.now();
    db.topups.unshift({
      id: orderId,
      userId: u.id,
      amountUzs: exactAmount,
      exactAmountUzs: exactAmount,
      baseAmountUzs: baseAmount,
      status: 'pending',
      createdAt: Date.now()
    });
    await saveDb();
    // Manuel admin onay bildirimi kaldirildi — CardXabar otomatik onaylayacak
    console.log(`[TopUp] Bekleyen talep olusturuldu: ${orderId} | ${exactAmount} UZS | User: ${u.id}`);
    res.json({ ok: true, orderId, amountUzs: exactAmount, exactAmountUzs: exactAmount });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/service-order', async (req, res) => {
  try {
    const { userId, type, target, amountLabel } = req.body || {};
    const uid = getAuthenticatedUserId(req, userId);
    const u = getUser(uid);

    const cleanType = String(type || '').trim();
    const cleanLabel = String(amountLabel || '').trim();

    let cost = 0;
    if (cleanType === 'Telegram Stars') {
      cost = SERVICE_PRICES.stars[cleanLabel] || 0;
    } else if (cleanType === 'Telegram Premium') {
      cost = SERVICE_PRICES.premium[cleanLabel] || 0;
    }

    if (cost <= 0) {
      return res.status(400).json({ ok: false, error: 'Noto\'g\'ri paket tanlandi' });
    }
    if (u.balance < cost) {
      return res.status(400).json({ ok: false, error: 'Balans yetarli emas: yana ' + (cost - u.balance).toLocaleString('uz-UZ') + " so'm kerak" });
    }
    u.balance -= cost;
    u.totalSpent += cost;
    u.rentCount += 1;
    if (u.referredBy && db.users[u.referredBy]) {
      const cb = Math.round(cost * 0.10);
      db.users[u.referredBy].balance += cb;
      db.users[u.referredBy].refEarned += cb;
    }
    const ord = {
      id: 'ORD_' + Date.now(),
      userId: u.id,
      type: cleanType,
      target: target || u.name,
      amountLabel: cleanLabel,
      costUzs: cost,
      status: 'Jarayonda',
      createdAt: Date.now()
    };
    db.orders.unshift(ord);
    await saveDb();
    const isOneMonthPrem = cleanType.includes('Premium') && cleanLabel.startsWith('1 oy');
    await notifyAdmin(
      (isOneMonthPrem ? '🚨 <b>1 OYLIK PREMIUM BUYURTMASI (Profilga kirish orqali)</b>' : '🛒 <b>Yangi Xizmat Buyurtmasi</b>') + '\n' +
      'ID: <code>' + ord.id + '</code>\n' +
      'Xaridor: <b>' + u.name + '</b> (' + (u.username ? '@' + u.username : u.id) + ')\n' +
      'Xizmat: <b>' + cleanType + ' — ' + cleanLabel + '</b>\n' +
      'Qabul qiluvchi: <code>' + ord.target + '</code>\n' +
      'Summa: <b>' + cost.toLocaleString('uz-UZ') + " so'm</b>"
    );
    res.json({ ok: true, order: ord, user: u });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/rent', async (req, res) => {
  try {
    const { userId, itemId, days, tonAddress } = req.body || {};
    const uid = getAuthenticatedUserId(req, userId);
    const u = getUser(uid);
    const d = Math.min(30, Math.max(1, Number(days || 1)));
    const item = cachedCatalog.find(x => x.id === String(itemId));
    if (!item) return res.status(404).json({ ok: false, error: 'NFT topilmadi' });

    const cleanTonAddr = String(tonAddress || u.tonAddress || '').trim();
    if (cleanTonAddr) {
      u.tonAddress = cleanTonAddr;
    }

    const uzsPerDayNow = Math.round(item.tonPerDay * db.rateUzs);
    const rentCost = uzsPerDayNow * d;
    const totalCost = rentCost + db.serviceFeeUzs;
    if (u.balance < totalCost) {
      return res.status(400).json({ ok: false, error: 'Balans yetarli emas' });
    }

    const autoResult = await executeMarketappAutoRent(item, d, cleanTonAddr);

    if (autoResult.insufficientTreasury) {
      await notifyAdmin('⚠️ <b>DIQQAT: Kasa TON hamyonda mablag\' yetarli emas!</b>\n' + autoResult.reason);
      return res.status(503).json({ ok: false, error: "Tizim kassasida TON vaqtincha yetarli emas, birozdan so'ng urinib ko'ring." });
    }

    u.balance -= totalCost;
    u.totalSpent += totalCost;
    u.rentCount += 1;

    if (u.referredBy && db.users[u.referredBy]) {
      const cashback = Math.round(totalCost * 0.10);
      db.users[u.referredBy].balance += cashback;
      db.users[u.referredBy].refEarned += cashback;
    }

    const rentalId = 'RNT_' + Date.now();
    const deliveryStatus = autoResult.automated ? 'connected' : 'pending_link';
    const rental = {
      id: rentalId,
      userId: u.id,
      itemId: item.id,
      name: item.name,
      category: item.category,
      img: item.img,
      days: d,
      totalCost,
      tonAddress: cleanTonAddr,
      deliveryStatus,
      txSeqno: autoResult.txSeqno || null,
      expiresAt: Date.now() + d * 86400000,
      createdAt: Date.now()
    };
    db.rentals.unshift(rental);
    await saveDb();

    const adminMarkup = {
      inline_keyboard: [
        [{ text: '✅ Ulandi (Tasdiqlash)', callback_data: 'rnt_done_' + rentalId }]
      ]
    };

    await notifyAdmin(
      (autoResult.automated ? '⚡ <b>AVTOMATIK NFT IJARA BAJARILDI!</b>' : '🎁 <b>Yangi NFT Ijara (Ulash kutilmoqda)</b>') + '\n' +
      'ID: <code>' + rentalId + '</code>\n' +
      'Foydalanuvchi: <b>' + u.name + '</b> (' + (u.username ? '@' + u.username : u.id) + ')\n' +
      'NFT: <b>' + item.name + '</b> (' + d + ' kun)\n' +
      'TON Hamyon: <code>' + (cleanTonAddr || 'Kiritilmagan (Ulash tugmasi orqali)') + '</code>\n' +
      'Holat: <b>' + (autoResult.automated ? '✅ Avto-yuborildi' : '⏳ Ulash kutilmoqda') + '</b>\n' +
      'Jami: <b>' + totalCost.toLocaleString('uz-UZ') + " so'm</b>",
      autoResult.automated ? null : adminMarkup
    );

    res.json({ ok: true, rental, user: u, automated: autoResult.automated });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/rentals/link', async (req, res) => {
  try {
    const { userId, rentalId, linkData } = req.body || {};
    const uid = getAuthenticatedUserId(req, userId);
    const u = getUser(uid);
    const rnt = db.rentals.find(r => r.id === String(rentalId) && r.userId === u.id);
    if (!rnt) return res.status(404).json({ ok: false, error: 'Ijara topilmadi' });

    const cleanLink = String(linkData || '').trim();
    if (!cleanLink) return res.status(400).json({ ok: false, error: "TON manzil yoki Ulash havolasini kiriting" });

    rnt.linkPayload = cleanLink;
    rnt.deliveryStatus = 'linking_requested';
    if (!cleanLink.startsWith('tc://') && !cleanLink.startsWith('http')) {
      u.tonAddress = cleanLink;
      rnt.tonAddress = cleanLink;
    }
    await saveDb();

    const adminMarkup = {
      inline_keyboard: [
        [{ text: '✅ Ulandi (Tasdiqlash)', callback_data: 'rnt_done_' + rnt.id }]
      ]
    };

    await notifyAdmin(
      '🔗 <b>YANGI "ULASH" SO\'ROVI!</b>\n' +
      'Ijara ID: <code>' + rnt.id + '</code>\n' +
      'Foydalanuvchi: <b>' + u.name + '</b> (' + (u.username ? '@' + u.username : u.id) + ')\n' +
      'NFT / Username: <b>' + rnt.name + '</b> (' + rnt.days + ' kun)\n' +
      'Yuborilgan manzil / Link:\n<code>' + cleanLink + '</code>',
      adminMarkup
    );

    res.json({ ok: true, rental: rnt });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

async function handleCardXabarAutoDeposit(amount, meta) {
  const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
  const candidates = db.topups
    .filter(t => t.status === 'pending' && Number(t.exactAmountUzs || t.amountUzs) === Number(amount) && (t.createdAt || 0) >= twoHoursAgo)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  const matched = candidates[0];
  if (!matched) {
    console.log(`[CardXabar] ${amount} UZS odeme geldi ama eslesen bekleyen talep bulunamadi.`);
    await notifyAdmin(
      '⚠️ <b>CardXabar: Mos so\'rov topilmadi</b>\n' +
      'Kelgan summa: <b>+' + Number(amount).toLocaleString('uz-UZ') + " so'm</b>\n" +
      '<i>Foydalanuvchi saytda so\'rov yubormagan bo\'lishi mumkin.</i>'
    );
    return;
  }

  matched.status = 'approved';
  matched.approvedAt = Date.now();
  matched.approvedBy = 'cardxabar_auto';

  const u = getUser(matched.userId);
  u.balance += Number(amount);
  await saveDb();

  await sendTg(
    u.id,
    '✅ <b>To\'lov avtomatik tasdiqlandi!</b>\n' +
    'Summa: <b>+' + Number(amount).toLocaleString('uz-UZ') + " so'm</b>\n" +
    'Joriy balans: <b>' + u.balance.toLocaleString('uz-UZ') + " so'm</b>"
  );

  await notifyAdmin(
    '⚡ <b>CARDXABAR AVTO-TASDIQLASH BAJARILDI!</b>\n' +
    'ID: <code>' + matched.id + '</code>\n' +
    'Foydalanuvchi: <b>' + u.name + '</b> (' + (u.username ? '@' + u.username : u.id) + ')\n' +
    'Summa: <b>+' + Number(amount).toLocaleString('uz-UZ') + " so'm</b>\n" +
    'Yangi balans: <b>' + u.balance.toLocaleString('uz-UZ') + " so'm</b>"
  );
}


// --- GECICI TELEGRAM SESSION OLUSTURUCU (/session-al) ---
let tempSessionClient = null;
let tempPhone = '';
let tempPhoneCodeHash = '';

app.get('/session-al', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="tr">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>TG Session Oluştur</title>
<style>
  body { font-family: -apple-system, sans-serif; background: #0f172a; color: #f8fafc; margin: 0; padding: 20px; display: flex; justify-content: center; }
  .card { background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 20px; width: 100%; max-width: 420px; }
  h2 { margin-top: 0; font-size: 20px; }
  p { color: #94a3b8; font-size: 14px; }
  input { width: 100%; box-sizing: border-box; padding: 12px; border-radius: 10px; border: 1px solid #475569; background: #0f172a; color: #fff; font-size: 16px; margin-bottom: 12px; }
  button { width: 100%; padding: 13px; border: none; border-radius: 10px; background: #3b82f6; color: #fff; font-size: 16px; font-weight: 600; cursor: pointer; }
  button.copy { background: #10b981; margin-top: 10px; }
  .box { background: #0f172a; border: 1px solid #334155; border-radius: 10px; padding: 12px; word-break: break-all; font-family: monospace; font-size: 12px; margin-top: 12px; color: #38bdf8; }
  .err { color: #f87171; font-size: 14px; margin-top: 10px; }
  .hidden { display: none; }
</style>
</head>
<body>
<div class="card">
  <h2>🔑 TG_SESSION_STRING Al</h2>
  <div id="step1">
    <p>CardXabar bildirimlerinin geldiği telefon numarasını başında <b>+998</b> ile gir:</p>
    <input id="phone" type="tel" placeholder="+998901234567" />
    <button onclick="sendCode()">1. Kod Gönder</button>
  </div>
  <div id="step2" class="hidden">
    <p>Telegram uygulamana gelen 5 haneli kodu gir:</p>
    <input id="code" type="text" placeholder="12345" />
    <p>2FA (İki Adımlı Doğrulama) şifren varsa yaz, yoksa boş bırak:</p>
    <input id="password" type="password" placeholder="2FA şifresi (opsiyonel)" />
    <button onclick="verifyCode()">2. Giriş Yap ve Session Al</button>
  </div>
  <div id="step3" class="hidden">
    <p>✅ <b>Yeni TG_SESSION_STRING hazır!</b> Kopyalayıp Render → Environment → TG_SESSION_STRING alanına yapıştır:</p>
    <div id="sessionOut" class="box"></div>
    <button class="copy" onclick="copySession()">Kopyala</button>
  </div>
  <div id="msg" class="err"></div>
</div>
<script>
async function sendCode() {
  const phone = document.getElementById('phone').value.trim();
  const msg = document.getElementById('msg');
  msg.textContent = 'Gönderiliyor...';
  const r = await fetch('/api/session-al/send-code', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({ phone })
  });
  const d = await r.json();
  if (!d.ok) { msg.textContent = 'Hata: ' + d.error; return; }
  msg.textContent = '';
  document.getElementById('step1').classList.add('hidden');
  document.getElementById('step2').classList.remove('hidden');
}
async function verifyCode() {
  const code = document.getElementById('code').value.trim();
  const password = document.getElementById('password').value;
  const msg = document.getElementById('msg');
  msg.textContent = 'Doğrulanıyor...';
  const r = await fetch('/api/session-al/verify', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({ code, password })
  });
  const d = await r.json();
  if (!d.ok) { msg.textContent = 'Hata: ' + d.error; return; }
  msg.textContent = '';
  document.getElementById('step2').classList.add('hidden');
  document.getElementById('step3').classList.remove('hidden');
  document.getElementById('sessionOut').textContent = d.session;
}
function copySession() {
  const txt = document.getElementById('sessionOut').textContent;
  navigator.clipboard.writeText(txt).then(() => alert('Kopyalandı!'));
}
</script>
</body>
</html>`);
});

app.post('/api/session-al/send-code', async (req, res) => {
  try {
    const { TelegramClient } = require('telegram');
    const { StringSession } = require('telegram/sessions');
    const apiId = Number(process.env.TG_API_ID);
    const apiHash = (process.env.TG_API_HASH || '').trim();
    const phone = String((req.body || {}).phone || '').trim();
    if (!apiId || !apiHash) return res.json({ ok: false, error: 'TG_API_ID veya TG_API_HASH eksik' });
    if (!phone) return res.json({ ok: false, error: 'Telefon numarası boş' });

    if (tempSessionClient) {
      await tempSessionClient.disconnect().catch(() => {});
    }
    tempSessionClient = new TelegramClient(new StringSession(''), apiId, apiHash, {
      connectionRetries: 5
    });
    await tempSessionClient.connect();
    const result = await tempSessionClient.sendCode({ apiId, apiHash }, phone);
    tempPhone = phone;
    tempPhoneCodeHash = result.phoneCodeHash;
    res.json({ ok: true });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});

app.post('/api/session-al/verify', async (req, res) => {
  try {
    const { Api } = require('telegram');
    const { code, password } = req.body || {};
    if (!tempSessionClient || !tempPhone || !tempPhoneCodeHash) {
      return res.json({ ok: false, error: 'Önce kod gönder adımını yapın' });
    }
    try {
      await tempSessionClient.invoke(new Api.auth.SignIn({
        phoneNumber: tempPhone,
        phoneCodeHash: tempPhoneCodeHash,
        phoneCode: String(code || '').trim()
      }));
    } catch (err) {
      if (err.errorMessage === 'SESSION_PASSWORD_NEEDED' || String(err.message).includes('SESSION_PASSWORD_NEEDED')) {
        if (!password) return res.json({ ok: false, error: '2FA şifresi gerekli!' });
        await tempSessionClient.signInWithPassword({
          apiId: Number(process.env.TG_API_ID),
          apiHash: (process.env.TG_API_HASH || '').trim()
        }, {
          password: async () => String(password),
          onError: (e) => { throw e; }
        });
      } else {
        throw err;
      }
    }
    const sessionStr = tempSessionClient.session.save();
    await tempSessionClient.disconnect().catch(() => {});
    tempSessionClient = null;
    res.json({ ok: true, session: sessionStr });
  } catch (err) {
    res.json({ ok: false, error: err.message });
  }
});
// --- /GECICI TELEGRAM SESSION OLUSTURUCU ---

async function startServer() {
  loadDbFromDisk();
  await loadDbFromRedis();
  await initTreasuryWallet();

  app.listen(PORT, () => {
    console.log('FRENT Market Pro v2.9 (Complete) running on port', PORT);
    fetchBotUsername();
    setupBotWebhook();
    startCardXabarListener(handleCardXabarAutoDeposit).catch((err) => {
      console.error('[CardXabar] Dinleyici baslatma hatasi:', err.message);
    });
    setTimeout(() => {
      refreshMarketappCatalog();
    }, 1200);
  });
}

startServer();
