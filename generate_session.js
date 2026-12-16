require('dotenv').config();
const { TelegramClient } = require('telegram');
const { StringSession } = require('telegram/sessions');
const input = require('input');

const apiId = Number(process.env.TG_API_ID || 35608676);
const apiHash = (process.env.TG_API_HASH || '').trim();

(async () => {
  const finalHash = apiHash || (await input.text('my.telegram.org api_hash kodun: ')).trim();
  console.log('Telegram MTProto oturumu baslatiliyor...');
  const stringSession = new StringSession('');
  const client = new TelegramClient(stringSession, apiId, finalHash, {
    connectionRetries: 5
  });

  await client.start({
    phoneNumber: async () => await input.text('Telefon numaran (+998...): '),
    password: async () => await input.text('2FA sifren (varsa, yoksa Enter): '),
    phoneCode: async () => await input.text('Telegram onay kodu: '),
    onError: (err) => console.error('Giris hatasi:', err)
  });

  console.log('\nBasariyla giris yapildi! Asagidaki satiri Render Environment Variables kismina ekle:\n');
  console.log(`TG_SESSION_STRING=${client.session.save()}\n`);
  process.exit(0);
})();
