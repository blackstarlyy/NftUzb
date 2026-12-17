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
  if (sortMode === 'asc') {
    return arr.sort((a, b) => a.uzsPerDay - b.uzsPerDay);
  }
  if (sortMode === 'desc') {
    return arr.sort((a, b) => b.uzsPerDay - a.uzsPerDay);
  }
  if (sortMode === 'attractive') {
    return arr.sort((a, b) => computeAttractiveScore(b) - computeAttractiveScore(a) || b.uzsPerDay - a.uzsPerDay);
  }
  if (sortMode === 'attractive_asc') {
    return arr.sort((a, b) => computeAttractiveScore(b) - computeAttractiveScore(a) || a.uzsPerDay - b.uzsPerDay);
  }
  if (sortMode === 'attractive_desc') {
    return arr.sort((a, b) => computeAttractiveScore(b) - computeAttractiveScore(a) || b.uzsPerDay - a.uzsPerDay);
  }
  if (sortMode === 'popular') {
    return arr.sort((a, b) => (b.uzsPerDay * (b.category === 'gifts' ? 1.2 : 1)) - (a.uzsPerDay * (a.category === 'gifts' ? 1.2 : 1)));
  }
  if (sortMode === 'newest') {
    return arr.reverse();
  }
  // Default: 'mixed' (Aralash — yuqori, o'rta va past narxlarni aralashtirib ko'rsatadi)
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

let cachedCatalog = [];
let isFetching = false;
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

app.get('/api/catalog', async (req, res) => {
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

console.log('FRENT Market server module syntax check OK');
