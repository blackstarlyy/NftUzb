const { TelegramClient } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { NewMessage } = require('telegram/events');

/**
 * @CardXabarBot mesaj metninden gelen havale tutarini ayristirir.
 * Ornek format:
 * 🟢 Perevod na kartu
 * ➕ 3 000.00 UZS
 * 💳 ***5852
 */
function parseCardXabarMessage(text, expectedCardLast4 = '5852') {
  if (!text) return null;

  // Sadece gelen transferleri yakala (Harcamalari / Platezh mesajlarini yoksay)
  const isIncoming =
    /Perevod na kartu|Popolnenie|Пополнение|Kirim/i.test(text) ||
    (text.includes('🟢') && text.includes('➕'));

  if (!isIncoming) return null;

  // Kart son 4 hanesi kontrolu (tanimliysa)
  if (expectedCardLast4 && !text.includes(`***${expectedCardLast4}`)) {
    return null;
  }

  // "➕ 3 000.00 UZS" veya "+ 50 137.00 UZS" satirindan tutari cek
  const amountMatch = text.match(/[➕+]\s*([\d\s.,]+)\s*UZS/i);
  if (!amountMatch) return null;

  // Bosluklari temizle ("3 000.00" -> 3000)
  const normalized = amountMatch[1].replace(/\s+/g, '').replace(',', '.');
  const amount = Math.round(parseFloat(normalized));

  if (!amount || isNaN(amount) || amount <= 0) return null;

  return {
    amount,
    cardLast4: expectedCardLast4,
    rawText: text
  };
}

/**
 * Telegram Userbot dinleyicisini baslatir
 * @param {Function} onPaymentConfirmed - Eslesen odeme bulundugunda cagrilacak async fonksiyon (amount, meta)
 */
async function startCardXabarListener(onPaymentConfirmed) {
  const apiId = Number(process.env.TG_API_ID);
  const apiHash = (process.env.TG_API_HASH || '').trim();
  const sessionStr = (process.env.TG_SESSION_STRING || '').trim();
  const cardLast4 = (process.env.CARD_LAST4 || '5852').trim();

  if (!apiId || !apiHash || !sessionStr) {
    console.warn('[CardXabar] TG_API_ID, TG_API_HASH veya TG_SESSION_STRING eksik. Otomatik CardXabar dinleyici baslatilmadi.');
    return null;
  }

  const client = new TelegramClient(new StringSession(sessionStr), apiId, apiHash, {
    connectionRetries: 5
  });

  await client.connect();
  console.log('[CardXabar] MTProto Userbot baglantisi aktif, @CardXabarBot odemeleri dinleniyor...');

  client.addEventHandler(async (event) => {
    try {
      const message = event.message;
      if (!message || !message.message) return;

      const sender = await message.getSender();
      const username = (sender?.username || '').toLowerCase();

      // Sadece @CardXabarBot'tan gelen mesajlari isle
      if (username !== 'cardxabarbot') return;

      const parsed = parseCardXabarMessage(message.message, cardLast4);
      if (!parsed) return;

      console.log(`[CardXabar] Yeni odeme yakalandi: ${parsed.amount} UZS (Kart: ***${parsed.cardLast4})`);
      await onPaymentConfirmed(parsed.amount, parsed);
    } catch (err) {
      console.error('[CardXabar] Mesaj isleme hatasi:', err.message);
    }
  }, new NewMessage({ incoming: true }));

  return client;
}

module.exports = { startCardXabarListener, parseCardXabarMessage };
