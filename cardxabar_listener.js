const { TelegramClient } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { NewMessage } = require('telegram/events');
const { ConnectionTCPObfuscated } = require('telegram/network/connection/TCPObfuscated');

const processedMessageIds = new Set();

function parseCardXabarMessage(text, expectedCardLast4 = '5852') {
  if (!text) return null;

  const isOutgoing = /Platezh|Spisanie|Списание|Chiqim|Oplata|Оплата/i.test(text) || text.includes('🔴') || text.includes('➖');
  const isIncoming =
    /Perevod na kartu|Popolnenie|Пополнение|Kirim|Zachislenie|Зачисление/i.test(text) ||
    text.includes('🟢') ||
    text.includes('➕') ||
    /(?:^|\n)\s*\+\s*[\d\s.,]+\s*(?:UZS|so'm|som|сум)/im.test(text);

  if (isOutgoing && !isIncoming) return null;
  if (!isIncoming) return null;

  if (expectedCardLast4 && !text.includes(expectedCardLast4)) {
    return null;
  }

  const amountMatch = text.match(/(?:[➕+]|Perevod na kartu[^\d]{0,15})\s*([\d\s.,]+)\s*(?:UZS|so'm|som|сум)/i);
  if (!amountMatch) return null;

  let rawNum = amountMatch[1].replace(/\s+/g, '');
  if (rawNum.includes(',') && rawNum.includes('.')) {
    rawNum = rawNum.replace(/,/g, '');
  } else if (rawNum.includes(',')) {
    rawNum = /,\d{2}$/.test(rawNum) ? rawNum.replace(',', '.') : rawNum.replace(/,/g, '');
  }

  const amount = Math.round(parseFloat(rawNum));
  if (!amount || isNaN(amount) || amount <= 0) return null;

  return {
    amount,
    cardLast4: expectedCardLast4,
    rawText: text
  };
}

async function processIncomingMessage(message, cardLast4, onPaymentConfirmed, source = 'live') {
  if (!message || !message.message) return;

  const msgId = message.id;
  if (msgId && processedMessageIds.has(msgId)) return;

  const parsed = parseCardXabarMessage(message.message, cardLast4);
  if (!parsed) {
    const snippet = message.message.replace(/\n/g, ' | ').slice(0, 120);
    console.log(`[CardXabar][${source}][skip] MsgID=${msgId}: ${snippet}`);
    return;
  }

  if (msgId) processedMessageIds.add(msgId);
  console.log(`[CardXabar][${source}][MATCH] Odeme yakalandi: ${parsed.amount} UZS (MsgID: ${msgId}, Kart: ***${parsed.cardLast4})`);
  await onPaymentConfirmed(parsed.amount, parsed, msgId);
}

function connectWithTimeout(client, ms = 15000) {
  return Promise.race([
    client.connect(),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`connect() ${ms / 1000}sn icinde yanit vermedi (timeout)`)), ms)
    )
  ]);
}

async function startCardXabarListener(onPaymentConfirmed, options = {}) {
  const apiId = Number(process.env.TG_API_ID);
  const apiHash = (process.env.TG_API_HASH || '').trim();
  const sessionStr = (process.env.TG_SESSION_STRING || '').trim();
  const cardLast4 = (process.env.CARD_LAST4 || '5852').trim();

  if (Array.isArray(options.alreadyProcessedIds)) {
    for (const id of options.alreadyProcessedIds) {
      if (id !== undefined && id !== null) processedMessageIds.add(id);
    }
  }

  if (!apiId || !apiHash || !sessionStr) {
    console.warn('[CardXabar] TG_API_ID, TG_API_HASH veya TG_SESSION_STRING eksik.');
    return null;
  }

  console.log(`[CardXabar] Baslatiliyor... (API_ID=${apiId}, Kart=***${cardLast4}, SessionUzunluk=${sessionStr.length})`);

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

  return attachHandlersAndPoll(client, cardLast4, onPaymentConfirmed);
}

async function attachHandlersAndPoll(client, cardLast4, onPaymentConfirmed) {
  client.addEventHandler(async (event) => {
    try {
      const message = event.message;
      if (!message || !message.message) return;
      const sender = await message.getSender();
      const username = (sender?.username || '').toLowerCase();
      if (username !== 'cardxabarbot') return;
      await processIncomingMessage(message, cardLast4, onPaymentConfirmed, 'live');
    } catch (err) {
      console.error('[CardXabar] Canli mesaj hatasi:', err.message);
    }
  }, new NewMessage({ incoming: true }));

  const pollRecentMessages = async () => {
    try {
      if (!client.connected) {
        console.log('[CardXabar][poll] Client bagli degil, baglaniyor...');
        await connectWithTimeout(client, 12000).catch(() => {});
        if (!client.connected) return;
      }
      const messages = await client.getMessages('CardXabarBot', { limit: 5 });
      const nowSec = Math.floor(Date.now() / 1000);
      let checked = 0;

      for (const msg of messages) {
        if (!msg || !msg.message) continue;
        if (msg.id && processedMessageIds.has(msg.id)) continue;
        if (msg.date && nowSec - msg.date > 5 * 60) continue;
        checked++;
        await processIncomingMessage(msg, cardLast4, onPaymentConfirmed, 'poll');
      }
      if (checked > 0) {
        console.log(`[CardXabar][poll] Tarama tamamlandi. Kontrol edilen mesaj: ${checked}`);
      }
    } catch (err) {
      console.error('[CardXabar][poll] Hata:', err.message);
    }
  };

  setTimeout(pollRecentMessages, 3000);
  setInterval(pollRecentMessages, 15000);

  return client;
}

module.exports = { startCardXabarListener, parseCardXabarMessage };
