const { TelegramClient } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { NewMessage } = require('telegram/events');
const { ConnectionTCPObfuscated } = require('telegram/network/connection/TCPObfuscated');

const MAX_PROCESSED_IDS = 2000;
const processedMessageIds = new Set();

function markMessageProcessed(msgId) {
  if (msgId === undefined || msgId === null) return;
  processedMessageIds.add(msgId);
  while (processedMessageIds.size > MAX_PROCESSED_IDS) {
    const oldest = processedMessageIds.values().next().value;
    processedMessageIds.delete(oldest);
  }
}

function parseLocalizedAmount(raw) {
  let clean = String(raw || '').replace(/[\s\u00A0\u202F]+/g, '');
  if (!clean) return 0;

  const lastComma = clean.lastIndexOf(',');
  const lastDot = clean.lastIndexOf('.');

  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) {
      // European format: 10.000,50
      clean = clean.replace(/\./g, '').replace(',', '.');
    } else {
      // US format: 10,000.50
      clean = clean.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    // Single separator type: comma
    if (/,\d{1,2}$/.test(clean) && (clean.match(/,/g) || []).length === 1) {
      clean = clean.replace(',', '.');
    } else {
      clean = clean.replace(/,/g, '');
    }
  } else if (lastDot !== -1) {
    // Single separator type: dot
    if (/\.\d{3}$/.test(clean)) {
      clean = clean.replace(/\./g, '');
    } else if ((clean.match(/\./g) || []).length > 1) {
      clean = clean.replace(/\./g, '');
    }
  }

  const num = Number(clean);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num);
}

function matchesCardLast4(text, expectedCardLast4) {
  if (!expectedCardLast4) return true;
  const last4 = String(expectedCardLast4).replace(/\D+/g, '').slice(-4);
  if (!last4) return true;
  const escaped = last4.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:\\*+|•+|x+|X+|\\b)${escaped}\\b`);
  return re.test(text);
}

function parseCardXabarMessage(text, expectedCardLast4 = '') {
  if (!text || typeof text !== 'string') return null;

  const normalized = text.replace(/[\u2018\u2019\u02BB\u02BC`]/g, "'");
  const isOutgoing =
    /Platezh|Spisanie|Списание|Плат[её]ж|Chiqim|Oplata|Оплата|Pul yechildi|Yechib olindi|Снятие/i.test(normalized) ||
    normalized.includes('🔴') ||
    normalized.includes('➖');
  const isIncoming =
    /Perevod na kartu|Перевод на карту|Popolnenie|Пополнение|Kirim|Zachislenie|Зачисление|Поступление|To'ldirildi|Qabul qilindi/i.test(normalized) ||
    normalized.includes('🟢') ||
    normalized.includes('➕') ||
    /(?:^|\n)\s*\+\s*[\d\s\u00A0\u202F.,]+\s*(?:UZS|so'm|som|сум|сўм)/im.test(normalized);

  if (isOutgoing && !isIncoming) return null;
  if (!isIncoming) return null;

  const cleanLast4 = String(expectedCardLast4 || '').replace(/\D+/g, '').slice(-4);
  if (cleanLast4 && !matchesCardLast4(normalized, cleanLast4)) {
    return null;
  }

  // Filter out balance/available lines before matching the transaction amount
  const candidateLines = normalized
    .split(/\r?\n/)
    .filter((line) => !/(?:balans|баланс|qoldiq|остаток|доступно|mavjud|💰|💵)/i.test(line));
  const amountSource = candidateLines.join('\n');

  const currencyRe = `(?:UZS|so'm|som|сум|сўм)`;
  const patterns = [
    new RegExp(`(?:[➕+]|🟢)\\s*([\\d\\s\\u00A0\\u202F.,]+)\\s*${currencyRe}`, 'i'),
    new RegExp(`(?:Perevod na kartu|Перевод на карту|Popolnenie|Пополнение|Zachislenie|Зачисление|Поступление|Kirim|Summa|Сумма)[^\\d\\n]{0,20}([\\d\\s\\u00A0\\u202F.,]+)\\s*${currencyRe}`, 'i')
  ];

  let amountMatch = null;
  for (const pat of patterns) {
    amountMatch = amountSource.match(pat);
    if (amountMatch) break;
  }
  if (!amountMatch) return null;

  const amount = parseLocalizedAmount(amountMatch[1]);
  if (!amount || amount <= 0) return null;

  return {
    amount,
    cardLast4: cleanLast4,
    rawText: text
  };
}

async function processIncomingMessage(message, getCardLast4, onPaymentConfirmed, source = 'live') {
  if (!message || !message.message) return;

  const msgId = message.id;
  if (msgId && processedMessageIds.has(msgId)) return;

  const cardLast4 = typeof getCardLast4 === 'function' ? getCardLast4() : String(getCardLast4 || '');
  const parsed = parseCardXabarMessage(message.message, cardLast4);
  if (!parsed) {
    const snippet = message.message.replace(/\n/g, ' | ').slice(0, 120);
    console.log(`[CardXabar][${source}][skip] MsgID=${msgId}: ${snippet}`);
    return;
  }

  markMessageProcessed(msgId);
  console.log(`[CardXabar][${source}][MATCH] Odeme yakalandi: ${parsed.amount} UZS (MsgID: ${msgId}, Kart: ***${parsed.cardLast4 || 'ANY'})`);
  await onPaymentConfirmed(parsed.amount, parsed, msgId);
}

function connectWithTimeout(client, ms = 15000) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`connect() ${ms / 1000}sn icinde yanit vermedi (timeout)`)), ms);
  });
  return Promise.race([client.connect(), timeoutPromise]).finally(() => clearTimeout(timer));
}

async function startCardXabarListener(onPaymentConfirmed, options = {}) {
  const apiId = Number(process.env.TG_API_ID);
  const apiHash = (process.env.TG_API_HASH || '').trim();
  const sessionStr = (process.env.TG_SESSION_STRING || '').trim();
  const getCardLast4 =
    typeof options.getCardLast4 === 'function'
      ? options.getCardLast4
      : () => (options.cardLast4 || process.env.CARD_LAST4 || '').trim();

  if (Array.isArray(options.alreadyProcessedIds)) {
    for (const id of options.alreadyProcessedIds) {
      if (id !== undefined && id !== null) markMessageProcessed(id);
    }
  }

  if (!apiId || !apiHash || !sessionStr) {
    console.warn('[CardXabar] TG_API_ID, TG_API_HASH veya TG_SESSION_STRING eksik — otomatik kart takibi kapali.');
    return null;
  }

  console.log(`[CardXabar] Baslatiliyor... (API_ID=${apiId}, Kart=***${getCardLast4() || 'ANY'}, SessionUzunluk=${sessionStr.length})`);

  const client = new TelegramClient(new StringSession(sessionStr), apiId, apiHash, {
    connectionRetries: 5,
    connection: ConnectionTCPObfuscated
  });

  try {
    console.log('[CardXabar] Telegram MTProto baglantisi kuruluyor (TCPObfuscated)...');
    await connectWithTimeout(client, 15000);
    console.log('[CardXabar] Baglanti BASARILI! @CardXabarBot dinleniyor...');
  } catch (err) {
    console.error('[CardXabar] TCPObfuscated baglanti hatasi:', err.message);
  }

  return attachHandlersAndPoll(client, getCardLast4, onPaymentConfirmed);
}

async function attachHandlersAndPoll(client, getCardLast4, onPaymentConfirmed) {
  let cachedBotId = null;
  let isPolling = false;
  let stopped = false;

  client.addEventHandler(async (event) => {
    if (stopped) return;
    try {
      const message = event.message;
      if (!message || !message.message) return;

      const senderId = message.senderId ? String(message.senderId) : '';
      if (cachedBotId && senderId && senderId !== cachedBotId) {
        return;
      }

      if (!cachedBotId || !senderId) {
        const sender = await message.getSender().catch(() => null);
        const username = (sender?.username || '').toLowerCase();
        if (username !== 'cardxabarbot') return;
        if (sender?.id) cachedBotId = String(sender.id);
      }

      await processIncomingMessage(message, getCardLast4, onPaymentConfirmed, 'live');
    } catch (err) {
      console.error('[CardXabar] Canli mesaj hatasi:', err.message);
    }
  }, new NewMessage({ incoming: true }));

  const pollRecentMessages = async () => {
    if (stopped || isPolling) return;
    isPolling = true;
    try {
      if (!client.connected) {
        console.log('[CardXabar][poll] Client bagli degil, baglaniyor...');
        await connectWithTimeout(client, 12000).catch(() => {});
        if (!client.connected) return;
      }
      const messages = await client.getMessages('CardXabarBot', { limit: 10 });
      const nowSec = Math.floor(Date.now() / 1000);
      let checked = 0;

      // Process oldest first for FIFO matching
      for (const msg of [...messages].reverse()) {
        if (!msg || !msg.message) continue;
        if (!cachedBotId && msg.senderId) cachedBotId = String(msg.senderId);
        if (msg.id && processedMessageIds.has(msg.id)) continue;
        if (msg.date && nowSec - msg.date > 15 * 60) continue;
        checked++;
        await processIncomingMessage(msg, getCardLast4, onPaymentConfirmed, 'poll');
      }
      if (checked > 0) {
        console.log(`[CardXabar][poll] Tarama tamamlandi. Kontrol edilen mesaj: ${checked}`);
      }
    } catch (err) {
      console.error('[CardXabar][poll] Hata:', err.message);
    } finally {
      isPolling = false;
    }
  };

  const initialTimer = setTimeout(pollRecentMessages, 3000);
  const pollInterval = setInterval(pollRecentMessages, 15000);

  client.stopCardXabar = async () => {
    stopped = true;
    clearTimeout(initialTimer);
    clearInterval(pollInterval);
    try {
      await client.disconnect();
    } catch (e) {}
  };

  return client;
}

module.exports = {
  startCardXabarListener,
  parseCardXabarMessage,
  parseLocalizedAmount,
  matchesCardLast4
};
