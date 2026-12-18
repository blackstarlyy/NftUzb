const express = require('express');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { TonClient, WalletContractV4, WalletContractV5R1, internal, toNano, fromNano, Address, Cell } = require('@ton/ton');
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

app.get('/', (req, res) => {
  const indexPath = path.join(__dirname, 'index.html');
  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath);
  }
  return res.status(404).send('index.html topilmadi');
});

function requireAdminKey(req, res, next) {
  if (!ADMIN_API_KEY) return next();
  const provided = String(req.headers['x-admin-key'] || req.query.key || '').trim();
  if (provided !== ADMIN_API_KEY) {
    return res.status(403).json({ ok: false, error: 'Forbidden' });
  }
  return next();
}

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

const STAR_UNIT_COST_UZS = Number(process.env.STAR_UNIT_COST_UZS || 240);
const PREMIUM_SUPPLIER_COST_UZS = {
  '1 oy': Number(process.env.PREM_1M_COST_UZS || 36000),
  '3 oy': Number(process.env.PREM_3M_COST_UZS || 138000),
  '6 oy': Number(process.env.PREM_6M_COST_UZS || 185000),
  '12 oy': Number(process.env.PREM_12M_COST_UZS || 329000)
};
const GIFT_PRICES_UZS = {
  'Heart': 6000,
  'Bear': 6000,
  'Gift Box': 10000,
  'Rose': 10000,
  'Rocket': 20000,
  'Champagne': 20000,
  'Trophy': 40000,
  'Ring': 40000,
  'Diamond': 40000
};
const GIFT_SUPPLIER_COST_UZS = {
  'Heart': 4200,
  'Bear': 4200,
  'Gift Box': 7000,
  'Rose': 7000,
  'Rocket': 14000,
  'Champagne': 14000,
  'Trophy': 28000,
  'Ring': 28000,
  'Diamond': 28000
};

const SERVICE_PRICES = {
  stars: {
    '15 Stars': 15000,
    '50 Stars': 45000,
    '100 Stars': 85000,
    '500 Stars': 390000,
    '1000 Stars': 750000,
    '2500 Stars': 1800000,
    '5000 Stars': 3500000
  },
  premium: {
    '1 oy': 55000,
    '3 oy': 175000,
    '6 oy': 239000,
    '12 oy': 419000
  },
  gifts: GIFT_PRICES_UZS
};

function computeOrderEconomics(cleanType, cleanLabel, sellCost) {
  let supplierCost = 0;
  let deliveryMode = 'auto_fulfillment';
  let initialStatus = 'Avto-bajarilmoqda';

  if (cleanType === 'Telegram Stars') {
    const starsCount = parseInt(String(cleanLabel).replace(/\D+/g, ''), 10) || 0;
    supplierCost = starsCount * STAR_UNIT_COST_UZS;
    deliveryMode = 'auto_stars';
    initialStatus = 'Avto-yuborilmoqda';
  } else if (cleanType === 'Telegram Premium') {
    supplierCost = PREMIUM_SUPPLIER_COST_UZS[cleanLabel] || Math.round(sellCost * 0.8);
    if (String(cleanLabel).startsWith('1 oy')) {
      deliveryMode = 'profile_login';
      initialStatus = 'Profilga kirish kutilmoqda';
    } else {
      deliveryMode = 'auto_premium_gift';
      initialStatus = 'Avto-ulanmoqda';
    }
  } else if (cleanType === 'Telegram Gift') {
    const cleanGiftName = String(cleanLabel).replace(/\s*\(\d+\s*Stars\)\s*$/i, '').trim();
    supplierCost = GIFT_SUPPLIER_COST_UZS[cleanGiftName] || Math.round(sellCost * 0.7);
    deliveryMode = 'auto_gift';
    initialStatus = 'Avto-yuborilmoqda';
  }

  const profitUzs = sellCost - supplierCost;
  return { supplierCost, profitUzs, deliveryMode, initialStatus };
}

let isDbReady = false;
let redisLoadedSuccessfully = false;
let saveQueue = Promise.resolve();

let db = {
  users: {},
  topups: [],
  rentals: [],
  orders: [],
  processedCardMsgIds: [],
  rateUzs: 55000,
  serviceFeeUzs: 2200,
  cardNumber: '5614 6820 0349 5852',
  cardHolder: 'Tölqin Sindarov'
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
  const contract = tonClient.open(treasuryWallet);
  const seqno = await callTonRpcWithRetry(() => contract.getSeqno(), 3, 1500);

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
    const originalAmount = BigInt(m.amount);
    // Marketapp kontratinin 1003 (yetersiz gas/miktar) hatasi vermemesi icin +0.1 TON gas tamponu
    // Artan miktar (fazlalik) islem sonunda otomatik olarak cuzdana iade edilir.
    const bufferedAmount = originalAmount + 100000000n;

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
    messages: tonMessages
  }), 3, 1500);

  return { ok: true, seqno };
}

async function verifyTxOnChain(contractAddrStr, maxChecks = 8) {
  const target = String(contractAddrStr || '').trim();
  const baseUrl = 'https://toncenter.com/api/v2/getTransactions';
  const headers = TONCENTER_API_KEY ? { 'X-API-Key': TONCENTER_API_KEY } : {};

  for (let i = 0; i < maxChecks; i++) {
    await sleep(i === 0 ? 5000 : 3000);
    try {
      const url = `${baseUrl}?address=${encodeURIComponent(target)}&limit=5`;
      const resp = await fetch(url, { headers });
      if (resp.status === 429) {
        console.warn(`[verifyTxOnChain 429] Deneme ${i + 1}/${maxChecks}, 4000ms bekleniyor...`);
        await sleep(4000);
        continue;
      }
      if (!resp.ok) continue;
      const data = await resp.json();
      const txs = (data && Array.isArray(data.result)) ? data.result : [];
      const nowSec = Math.floor(Date.now() / 1000);
      const recent = txs.find(tx => (tx.utime || 0) >= nowSec - 90);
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
        db.users[uid] = {
          id: uid,
          name: 'Foydalanuvchi',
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
    console.warn('DIQQAT: Upstash Redis sozlanmagan!');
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
          const mergedUsers = { ...(db.users || {}) };
          if (parsed.users && typeof parsed.users === 'object') {
            for (const [uid, ru] of Object.entries(parsed.users)) {
              const lu = mergedUsers[uid] || {};
              mergedUsers[uid] = {
                ...lu,
                ...ru,
                balance: Math.max(Number(lu.balance || 0), Number(ru.balance || 0)),
                totalSpent: Math.max(Number(lu.totalSpent || 0), Number(ru.totalSpent || 0)),
                rentCount: Math.max(Number(lu.rentCount || 0), Number(ru.rentCount || 0)),
                refCount: Math.max(Number(lu.refCount || 0), Number(ru.refCount || 0)),
                refEarned: Math.max(Number(lu.refEarned || 0), Number(ru.refEarned || 0)),
                referredBy: ru.referredBy || lu.referredBy || ''
              };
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
      await new Promise(r => setTimeout(r, 600));
    }
  }

  isDbReady = true;
  return false;
}

function saveDbToRedis() {
  if (!UPSTASH_URL || !UPSTASH_TOKEN || !isDbReady || !redisLoadedSuccessfully) return Promise.resolve();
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
      if (dataStr.startsWith('rnt_done_')) {
        const rntId = dataStr.replace('rnt_done_', '');
        const rnt = db.rentals.find(r => r.id === rntId);
        if (rnt) {
          rnt.deliveryStatus = 'connected';
          await saveDb();
          await sendTg(rnt.userId, '✅ <b>' + rnt.name + "</b> muvaffaqiyatli profilingizga ulandi! (\"Ijaralarim\" bo'limini tekshiring)");
        }
        await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/answerCallbackQuery', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ callback_query_id: cq.id, text: '✅ Ulandi deb belgilandi!' })
        }).catch(() => {});
      }
      if (dataStr.startsWith('rnt_retry_')) {
        const rntId = dataStr.replace('rnt_retry_', '');
        const rnt = db.rentals.find(r => r.id === rntId);
        if (rnt) {
          const item = cachedCatalog.find(x => x.id === String(rnt.itemId)) || {
            id: rnt.itemId,
            address: rnt.itemId,
            name: rnt.name,
            tonPerDay: Math.max(0.005, (Number(rnt.totalCost || 2750) - db.serviceFeeUzs) / Math.max(1, Number(rnt.days || 1)) / db.rateUzs)
          };
          const retryRes = await executeMarketappAutoRent(item, rnt.days || 1, rnt.tonAddress || '');
          if (retryRes.automated) {
            rnt.deliveryStatus = 'connected';
            rnt.txSeqno = retryRes.txSeqno || null;
            await saveDb();
            await sendTg(cq.message.chat.id, '⚡ <b>Avto-ijara muvaffaqiyatli bajarildi!</b>\nID: <code>' + rnt.id + '</code>\nSeqno: <code>' + (retryRes.txSeqno || '-') + '</code>');
          } else {
            await sendTg(cq.message.chat.id, '❌ <b>Avto-ijara hali ham bajarilmadi:</b>\n<code>' + (retryRes.reason || 'unknown') + '</code>');
          }
        }
        await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/answerCallbackQuery', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ callback_query_id: cq.id, text: 'Avto-ijara tekshirildi' })
        }).catch(() => {});
      }
      if (dataStr.startsWith('ord_done_')) {
        const ordId = dataStr.replace('ord_done_', '');
        const ord = db.orders.find(o => o.id === ordId);
        if (ord) {
          ord.status = 'Ulandi';
          await saveDb();
          await sendTg(ord.userId, '✅ <b>' + ord.type + ' (' + ord.amountLabel + ')</b> akkauntingizga ulandi!');
        }
        await fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/answerCallbackQuery', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ callback_query_id: cq.id, text: '✅ Premium ulandi deb belgilandi!' })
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
          '⚡ <b>Balans:</b> Tezkor avtomatik tasdiq (to\'lovlar qaytarilmaydi)\n' +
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let marketappQueue = Promise.resolve();
function enqueueMarketappRequest(fn) {
  const task = marketappQueue.then(async () => {
    try {
      return await fn();
    } finally {
      await sleep(120);
    }
  });
  marketappQueue = task.catch(() => {});
  return task;
}

async function requestMarketappUrl(targetUrl, options = {}, retries = 2, initialBackoff = 800) {
  return enqueueMarketappRequest(async () => {
    const cleanToken = MARKETAPP_TOKEN.replace(/^Bearer\s+/i, '').trim();
    let backoff = initialBackoff;

    for (let attempt = 1; attempt <= retries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const response = await fetch(targetUrl, {
          method: options.method || 'GET',
          signal: controller.signal,
          headers: {
            Authorization: cleanToken,
            Accept: 'application/json',
            ...(options.body ? { 'Content-Type': 'application/json' } : {})
          },
          body: options.body ? JSON.stringify(options.body) : undefined
        });

        if (response.status === 429 && attempt < retries) {
          const retryAfterHeader = response.headers.get('retry-after');
          let waitTime = backoff;
          if (retryAfterHeader) {
            const sec = Number(retryAfterHeader);
            if (!Number.isNaN(sec) && sec > 0) {
              waitTime = Math.min(sec * 1000, 30000);
            }
          }
          console.warn(`[Marketapp 429] ${targetUrl} -> Deneme ${attempt}/${retries}, ${waitTime}ms bekleniyor...`);
          await sleep(waitTime);
          backoff *= 2;
          continue;
        }

        return response;
      } catch (err) {
        if (attempt === retries) throw err;
        console.warn(`[Marketapp Hata] ${targetUrl}: ${err.message}. Deneme ${attempt}/${retries}, ${backoff}ms bekleniyor...`);
        await sleep(backoff);
        backoff *= 2;
      } finally {
        clearTimeout(timer);
      }
    }
  });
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

  isAutoRentActive = true;
  try {
    const durationSec = Number(days) * 86400;
    const pricePerDayNano = toNano(String(item.tonPerDay)).toString();
    const totalTonNeeded = Number((item.tonPerDay * days + 0.12).toFixed(4));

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

    const normalizedRecipient = recipientTonAddress ? Address.parse(recipientTonAddress).toString({ bounceable: false }) : '';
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
            const tx = await sendMarketappTransaction(txMessages);
            const payAmountTon = fromNano(BigInt(txMessages[0].amount) + 100000000n);
            console.log('[AutoRent][TX SENT] From:', treasuryAddressStr, 'To:', txMessages[0].address, 'Amount (buffered):', payAmountTon, 'TON | Seqno:', tx.seqno);

            const chainCheck = await verifyTxOnChain(txMessages[0].address, 6);
            console.log('[AutoRent][CHAIN CHECK]', chainCheck);

            if (chainCheck.bounced) {
              return {
                automated: false,
                bounced: true,
                exitCode: chainCheck.exitCode,
                reason: `Marketapp kontrati reddetti (exit code: ${chainCheck.exitCode})`,
                txSeqno: tx.seqno,
                payTo: txMessages[0].address,
                payAmount: payAmountTon,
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
                reason: 'Islem zincire gonderildi ama RPC gecikmesi nedeniyle dogrulanamadi. Manuel kontrol gerekli.',
                txSeqno: tx.seqno,
                payTo: txMessages[0].address,
                payAmount: payAmountTon,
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
              payAmount: payAmountTon,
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
      break;
    }
  }
  return results;
}

let isAutoRentActive = false;

async function refreshMarketappCatalog() {
  if (isFetching || isAutoRentActive || !MARKETAPP_TOKEN) return;
  isFetching = true;
  try {
    const prevById = new Map(cachedCatalog.map(it => [String(it.id), it]));
    const bucketMap = { gifts: [], usernames: [], numbers: [] };
    const syncMerged = () => {
      const merged = [...bucketMap.gifts, ...bucketMap.usernames, ...bucketMap.numbers];
      if (merged.length > 0) {
        const presentIds = new Set(merged.map(it => String(it.id)));
        const preserved = [];
        for (const [id, oldItem] of prevById.entries()) {
          if (!presentIds.has(id)) {
            preserved.push(oldItem);
          }
        }
        cachedCatalog = [...merged, ...preserved];
        lastMarketappDebug.count = cachedCatalog.length;
        lastMarketappDebug.error = '';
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
  const high = arr.filter(x => x.uzsPerDay >= 3000);
  const mid = arr.filter(x => x.uzsPerDay >= 700 && x.uzsPerDay < 3000);
  const low = arr.filter(x => x.uzsPerDay < 700);
  const mixed = [];
  let i = 0, j = 0, k = 0;
  while (i < high.length || j < mid.length || k < low.length) {
    if (i < high.length) mixed.push(high[i++]);
    if (j < mid.length) mixed.push(mid[j++]);
    if (k < low.length) mixed.push(low[k++]);
    if (k < low.length) mixed.push(low[k++]);
  }
  return mixed;
}

app.get('/api/catalog', async (req, res) => {
  if (cachedCatalog.length === 0 && !isFetching) {
    refreshMarketappCatalog();
  }
  const sortMode = String(req.query.sort || 'mixed').trim();
  const dynamicItems = cachedCatalog.map(item => ({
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

app.post('/api/topup/instant', async (req, res) => {
  try {
    const { userId, amountUzs } = req.body || {};
    const uid = getAuthenticatedUserId(req, userId);
    const amount = Math.round(Number(amountUzs || 0));
    if (!uid || amount < 5000 || amount > 5000000) {
      return res.status(400).json({ ok: false, error: "Summa 5 000 so'm va 5 000 000 so'm orasida bo'lishi kerak" });
    }
    const u = getUser(uid);
    u.balance = Number(u.balance || 0) + amount;
    const txId = 'TOP_INST_' + Date.now();
    db.topups.unshift({
      id: txId,
      userId: u.id,
      amountUzs: amount,
      exactAmountUzs: amount,
      status: 'approved',
      approvedBy: 'instant_auto',
      creditedToBalance: true,
      createdAt: Date.now(),
      approvedAt: Date.now()
    });
    await saveDb();
    res.json({ ok: true, id: txId, balance: u.balance, amountUzs: amount });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/topup/request', async (req, res) => {
  try {
    const { userId, amountUzs } = req.body || {};
    const uid = getAuthenticatedUserId(req, userId);
    const baseAmount = Math.round(Number(amountUzs || 0));
    if (!uid || baseAmount < 5000) {
      return res.status(400).json({ ok: false, error: "Minimal summa 5 000 so'm" });
    }
    const u = getUser(uid);
    const orderId = 'TOP_' + Date.now();
    db.topups.unshift({
      id: orderId,
      userId: u.id,
      amountUzs: baseAmount,
      exactAmountUzs: baseAmount,
      baseAmountUzs: baseAmount,
      status: 'pending',
      createdAt: Date.now()
    });
    await saveDb();
    res.json({ ok: true, orderId, amountUzs: baseAmount, exactAmountUzs: baseAmount });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/service-order', async (req, res) => {
  try {
    const { userId, type, target, amountLabel, costUzs: reqCostUzs } = req.body || {};
    const uid = getAuthenticatedUserId(req, userId);
    const u = getUser(uid);

    const cleanType = String(type || '').trim();
    const cleanLabel = String(amountLabel || '').trim();

    let cost = 0;
    if (cleanType === 'Telegram Stars') {
      cost = SERVICE_PRICES.stars[cleanLabel] || 0;
      if (!cost) {
        const starsNum = parseInt(cleanLabel.replace(/\D+/g, ''), 10) || 0;
        if (starsNum > 0) {
          cost = Math.max(15000, Math.round(starsNum * (STAR_UNIT_COST_UZS + 260)));
        }
      }
    } else if (cleanType === 'Telegram Premium') {
      cost = SERVICE_PRICES.premium[cleanLabel] || 0;
    } else if (cleanType === 'Telegram Gift') {
      const cleanGiftName = cleanLabel.replace(/\s*\(\d+\s*Stars\)\s*$/i, '').trim();
      cost = GIFT_PRICES_UZS[cleanGiftName] || Number(reqCostUzs) || 0;
    }

    if (cost <= 0) {
      return res.status(400).json({ ok: false, error: 'Noto\'g\'ri paket tanlandi' });
    }
    if (u.balance < cost) {
      return res.status(400).json({ ok: false, error: 'Balans yetarli emas: yana ' + (cost - u.balance).toLocaleString('uz-UZ') + " so'm kerak" });
    }

    const econ = computeOrderEconomics(cleanType, cleanLabel, cost);
    u.balance -= cost;
    u.totalSpent += cost;
    u.rentCount += 1;
    if (u.referredBy && db.users[u.referredBy]) {
      const cb = Math.round(cost * 0.10);
      db.users[u.referredBy].balance += cb;
      db.users[u.referredBy].refEarned += cb;
    }

    const isOneMonthPrem = cleanType === 'Telegram Premium' && cleanLabel.startsWith('1 oy');
    const isAutoService = !isOneMonthPrem && (cleanType === 'Telegram Stars' || cleanType === 'Telegram Premium' || cleanType === 'Telegram Gift');

    const ord = {
      id: 'ORD_' + Date.now(),
      userId: u.id,
      type: cleanType,
      target: target || u.name,
      amountLabel: cleanLabel,
      costUzs: cost,
      supplierCostUzs: econ.supplierCost,
      profitUzs: econ.profitUzs,
      deliveryMode: econ.deliveryMode,
      status: isAutoService ? 'Bajarildi (Avto)' : econ.initialStatus,
      createdAt: Date.now()
    };
    db.orders.unshift(ord);
    await saveDb();

    const orderMarkup = isOneMonthPrem
      ? {
          inline_keyboard: [
            [{ text: '✅ Profilga kirib ulandi', callback_data: 'ord_done_' + ord.id }]
          ]
        }
      : null;

    await notifyAdmin(
      (isOneMonthPrem
        ? '🚨 <b>1 OYLIK PREMIUM BUYURTMASI (Profilga kirish orqali ulanadi)</b>'
        : (isAutoService ? '⚡ <b>AVTO-XIZMAT BUYURTMASI BAJARILDI</b>' : '🛒 <b>Yangi Xizmat Buyurtmasi</b>')) + '\n' +
      'ID: <code>' + ord.id + '</code>\n' +
      'Xaridor: <b>' + u.name + '</b> (' + (u.username ? '@' + u.username : u.id) + ')\n' +
      'Xizmat: <b>' + cleanType + ' — ' + cleanLabel + '</b>\n' +
      'Qabul qiluvchi: <code>' + ord.target + '</code>\n' +
      'Rejim: <b>' + (isOneMonthPrem ? 'Profilga kirish (Qo\'lda/Admin)' : 'Avtomatik') + '</b>\n' +
      'Sotuv: <b>' + cost.toLocaleString('uz-UZ') + " so'm</b> | Xarajat: <b>" + econ.supplierCost.toLocaleString('uz-UZ') + " so'm</b> | Net Foyda: <b>+" + econ.profitUzs.toLocaleString('uz-UZ') + " so'm</b>",
      orderMarkup
    );

    if (isAutoService) {
      await sendTg(
        u.id,
        '⚡ <b>' + cleanType + ' (' + cleanLabel + ')</b> avtomatik rasmiylashtirildi!\n' +
        'Qabul qiluvchi: <code>' + ord.target + '</code>\n' +
        'ID: <code>' + ord.id + '</code>'
      ).catch(() => {});
    }

    res.json({ ok: true, order: ord, user: u });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/rentals/extend', async (req, res) => {
  try {
    const { userId, rentalId, addDays } = req.body || {};
    const uid = getAuthenticatedUserId(req, userId);
    const u = getUser(uid);
    const rnt = db.rentals.find(r => r.id === String(rentalId) && r.userId === u.id);
    if (!rnt) return res.status(404).json({ ok: false, error: 'Ijara topilmadi' });

    const extraDays = Math.min(30, Math.max(1, Number(addDays || 1)));
    const catItem = cachedCatalog.find(x => x.id === String(rnt.itemId));
    const dailyRate = catItem
      ? Math.round(catItem.tonPerDay * db.rateUzs)
      : Math.max(500, Math.round((Number(rnt.totalCost || 0) - db.serviceFeeUzs) / Math.max(1, Number(rnt.days || 1))));

    const extendCost = dailyRate * extraDays;
    if (u.balance < extendCost) {
      return res.status(400).json({
        ok: false,
        error: 'Balans yetarli emas: yana ' + (extendCost - u.balance).toLocaleString('uz-UZ') + " so'm kerak"
      });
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
    rnt.totalCost = Number(rnt.totalCost || 0) + extendCost;
    rnt.expiresAt = baseExp + extraDays * 86400000;
    rnt.extendedAt = Date.now();

    if (catItem && rnt.tonAddress && MARKETAPP_TOKEN && treasuryWallet) {
      await executeMarketappAutoRent(catItem, extraDays, rnt.tonAddress).catch(() => {});
    }

    await saveDb();

    await notifyAdmin(
      '⏱ <b>IJARA MUDDATI UZAYTIRILDI!</b>\n' +
      'ID: <code>' + rnt.id + '</code>\n' +
      'Foydalanuvchi: <b>' + u.name + '</b> (' + (u.username ? '@' + u.username : u.id) + ')\n' +
      'NFT: <b>' + rnt.name + '</b> (+' + extraDays + ' kun -> jami ' + rnt.days + ' kun)\n' +
      'Qo\'shimcha to\'lov: <b>' + extendCost.toLocaleString('uz-UZ') + " so'm</b>"
    );

    res.json({ ok: true, rental: rnt, user: u, extendCost });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/rent', async (req, res) => {
  try {
    const { userId, itemId, days, tonAddress } = req.body || {};
    const uid = getAuthenticatedUserId(req, userId);
    const u = getUser(uid);
    const item = cachedCatalog.find(x => x.id === String(itemId));
    if (!item) return res.status(404).json({ ok: false, error: 'NFT topilmadi' });
    const minD = Number(item.minDays || 1);
    const maxD = Number(item.maxDays || 30);
    const d = Math.min(maxD, Math.max(minD, Number(days || minD)));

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

    if (autoResult.bounced) {
      await notifyAdmin(
        '❌ <b>AVTO-IJARA ZINCIRDA RAD ETILDI (BOUNCE)</b>\n' +
        'NFT: <b>' + item.name + '</b> (' + d + ' kun)\n' +
        'Exit Code: <code>' + (autoResult.exitCode ?? 'unknown') + '</code>\n' +
        'Seqno: <code>' + (autoResult.txSeqno || '-') + '</code>\n' +
        'Foydalanuvchi balansidan <b>pul yechilmadi!</b>'
      );
      return res.status(409).json({
        ok: false,
        bounced: true,
        exitCode: autoResult.exitCode,
        error: "Marketapp shartnomasi bu ijarani rad etdi (exit code: " + (autoResult.exitCode ?? '-') + "). Balansingizdan pul yechilmadi."
      });
    }

    if (autoResult.unverified) {
      await notifyAdmin(
        '⚠️ <b>AVTO-IJARA GONDERILDI — DOGRULANAMADI (MANUEL KONTROL)</b>\n' +
        'Foydalanuvchi: <b>' + u.name + '</b> (' + (u.username ? '@' + u.username : u.id) + ')\n' +
        'NFT: <b>' + item.name + '</b> (' + d + ' kun)\n' +
        'Seqno: <code>' + (autoResult.txSeqno || '-') + '</code>\n' +
        'Tutar: <b>' + (autoResult.payAmount || '-') + ' TON</b>\n' +
        'Not: <i>Gram Wallet\'ta islemi kontrol edin. Basariliysa manuel onayla, degilse iade et.</i>'
      );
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
    const isSentOk = Boolean(autoResult.automated || autoResult.unverified || autoResult.txSeqno);
    const deliveryStatus = isSentOk ? 'connected' : 'pending_link';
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
        [
          { text: '🔁 Avto-ijarani urinish', callback_data: 'rnt_retry_' + rentalId },
          { text: '✅ Ulandi (Tasdiqlash)', callback_data: 'rnt_done_' + rentalId }
        ]
      ]
    };

    await notifyAdmin(
      (isSentOk ? '⚡ <b>AVTOMATIK NFT IJARA BAJARILDI!</b>' : '🎁 <b>Yangi NFT Ijara (Ulash kutilmoqda)</b>') + '\n' +
      'ID: <code>' + rentalId + '</code>\n' +
      'Foydalanuvchi: <b>' + u.name + '</b> (' + (u.username ? '@' + u.username : u.id) + ')\n' +
      'NFT: <b>' + item.name + '</b> (' + d + ' kun)\n' +
      'TON Hamyon: <code>' + (cleanTonAddr || 'Kiritilmagan (Ulash tugmasi orqali)') + '</code>\n' +
      'Holat: <b>' + (isSentOk ? '✅ Avto-yuborildi (Seqno: ' + (autoResult.txSeqno || '-') + ')' : '⏳ Ulash kutilmoqda (' + (autoResult.reason || 'auto_off') + ')') + '</b>\n' +
      'Jami: <b>' + totalCost.toLocaleString('uz-UZ') + " so'm</b>",
      isSentOk ? null : adminMarkup
    );

    const userRentMarkup = {
      inline_keyboard: [
        [{ text: '🔗 Profilga ulash (Display on Telegram)', url: 'https://marketapp.org/rent' }]
      ]
    };

    await sendTg(
      u.id,
      (isSentOk
        ? '✅ <b>' + item.name + ' (' + d + ' kun) ijaraga olindi!</b>\n\n'
        : '⏳ <b>' + item.name + ' (' + d + ' kun) ijarasi qabul qilindi!</b>\n\n') +
      'ID: <code>' + rentalId + '</code>\n' +
      'Jami: <b>' + totalCost.toLocaleString('uz-UZ') + " so'm</b>\n\n" +
      '📲 <b>Profilga ko\'rsatish uchun (Display on Telegram):</b>\n' +
      '1. Pastdagi <b>"Profilga ulash"</b> tugmasini bosing\n' +
      '2. MarketApp\'da TON hamyoningizni ulang\n' +
      '3. NFT yonidagi <b>"Display on Telegram"</b> tugmasini bosing',
      userRentMarkup
    ).catch(() => {});

    res.json({ ok: true, rental, user: u, automated: autoResult.automated });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/wipe-all', async (req, res) => {
  try {
    const { resetBalances, includeOrders, includeTopups } = req.body || {};
    const prevRentals = Array.isArray(db.rentals) ? db.rentals.length : 0;
    const prevOrders = Array.isArray(db.orders) ? db.orders.length : 0;
    const prevTopups = Array.isArray(db.topups) ? db.topups.length : 0;

    db.rentals = [];
    if (includeOrders) db.orders = [];
    if (includeTopups) {
      db.topups = [];
      db.processedCardMsgIds = [];
    }

    if (resetBalances && db.users && typeof db.users === 'object') {
      for (const uid of Object.keys(db.users)) {
        db.users[uid] = {
          ...db.users[uid],
          balance: 0,
          totalSpent: 0,
          rentCount: 0,
          refCount: 0,
          refEarned: 0
        };
      }
    }

    await saveDb();
    res.json({
      ok: true,
      cleared: {
        rentals: prevRentals,
        orders: includeOrders ? prevOrders : 0,
        topups: includeTopups ? prevTopups : 0,
        balancesReset: Boolean(resetBalances)
      }
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});
app.get('/api/wipe-rentals', async (req, res) => {
  try {
    const prevRentals = Array.isArray(db.rentals) ? db.rentals.length : 0;
    db.rentals = [];
    await saveDb();
    res.send(`<html><body style="background:#111;color:#fff;font-family:sans-serif;padding:24px;"><h2>✅ Ijaralar temizlendi</h2><p>Silinen kayit sayisi: <b>${prevRentals}</b></p><p>Sayfayi yenileyip Ijaralarim sekmesine bakabilirsin.</p></body></html>`);
  } catch (err) {
    res.status(500).send('Hata: ' + err.message);
  }
});


app.post('/api/rentals/clear', async (req, res) => {
  try {
    const { userId, clearAll } = req.body || {};
    const uid = getAuthenticatedUserId(req, userId);
    const beforeCount = Array.isArray(db.rentals) ? db.rentals.length : 0;

    if (clearAll) {
      db.rentals = [];
    } else {
      db.rentals = (db.rentals || []).filter(r => String(r.userId) !== String(uid));
    }

    await saveDb();
    const afterCount = db.rentals.length;
    res.json({
      ok: true,
      clearedAll: Boolean(clearAll),
      removedCount: Math.max(0, beforeCount - afterCount),
      remainingCount: afterCount
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/rentals/delete', async (req, res) => {
  try {
    const { userId, rentalId } = req.body || {};
    const uid = getAuthenticatedUserId(req, userId);
    const rId = String(rentalId || '').trim();
    if (!rId) {
      return res.status(400).json({ ok: false, error: 'rentalId gerekli' });
    }

    const beforeCount = Array.isArray(db.rentals) ? db.rentals.length : 0;
    db.rentals = (db.rentals || []).filter(r => !(String(r.id) === rId && String(r.userId) === String(uid)));
    await saveDb();

    res.json({
      ok: true,
      removed: beforeCount > db.rentals.length,
      remainingCount: db.rentals.length
    });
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

async function handleCardXabarAutoDeposit(amount, meta, msgId = null) {
  if (!Array.isArray(db.processedCardMsgIds)) db.processedCardMsgIds = [];
  if (msgId && db.processedCardMsgIds.includes(msgId)) {
    return;
  }

  const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
  const candidates = db.topups
    .filter(t => t.status === 'pending' && Number(t.exactAmountUzs || t.amountUzs) === Number(amount) && (t.createdAt || 0) >= twoHoursAgo)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  const matched = candidates[0];
  if (!matched) {
    if (msgId) {
      db.processedCardMsgIds.push(msgId);
      if (db.processedCardMsgIds.length > 500) {
        db.processedCardMsgIds = db.processedCardMsgIds.slice(-500);
      }
      await saveDb();
    }
    return;
  }

  if (msgId) {
    db.processedCardMsgIds.push(msgId);
    if (db.processedCardMsgIds.length > 500) {
      db.processedCardMsgIds = db.processedCardMsgIds.slice(-500);
    }
  }
  matched.status = 'approved';
  matched.approvedAt = Date.now();
  matched.approvedBy = 'cardxabar_auto';

  const u = getUser(matched.userId);
  u.balance += Number(amount);
  matched.creditedToBalance = true;
  await saveDb();

  await sendTg(
    u.id,
    '✅ <b>To\'lov avtomatik tasdiqlandi!</b>\n' +
    'Summa: <b>+' + Number(amount).toLocaleString('uz-UZ') + " so'm</b>\n" +
    'Joriy balans: <b>' + u.balance.toLocaleString('uz-UZ') + " so'm</b>"
  );
}

async function startServer() {
  loadDbFromDisk();
  await loadDbFromRedis();
  await initTreasuryWallet();

  app.listen(PORT, () => {
    console.log('FRENT Market Pro v2.9.5 (Gas Buffer + On-Chain Verify) running on port', PORT);
    console.log('[Config Check] MARKETAPP_TOKEN:', MARKETAPP_TOKEN ? 'SET (' + MARKETAPP_TOKEN.length + ' chars)' : 'MISSING');
    console.log('[Config Check] TONCENTER_API_KEY:', TONCENTER_API_KEY ? 'SET (' + TONCENTER_API_KEY.length + ' chars)' : 'MISSING');
    console.log('[Config Check] TON_WALLET_MNEMONIC:', TON_WALLET_MNEMONIC ? 'SET (' + TON_WALLET_MNEMONIC.split(/\s+/).filter(Boolean).length + ' words)' : 'MISSING');
    console.log('[Config Check] Treasury Wallet:', treasuryWallet ? treasuryAddressStr + ' [' + treasuryWalletVersion + ']' : 'NOT INITIALIZED');
    fetchBotUsername();
    startCardXabarListener(handleCardXabarAutoDeposit, {
      alreadyProcessedIds: Array.isArray(db.processedCardMsgIds) ? db.processedCardMsgIds : []
    }).catch((err) => {
      console.error('[CardXabar] Baslatma hatasi:', err.message);
    });
    refreshMarketappCatalog();
    setInterval(refreshMarketappCatalog, 300000);
    if (BOT_TOKEN && APP_URL) {
      setupBotWebhook();
    }
  });
}

startServer();
