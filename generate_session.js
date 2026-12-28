require('dotenv').config();
const { TelegramClient } = require('telegram');
const { StringSession } = require('telegram/sessions');
const input = require('input');

(async () => {
  const envApiId = Number(process.env.TG_API_ID || 0);
  const apiId = envApiId || Number((await input.text('my.telegram.org api_id: ')).trim());
  if (!Number.isInteger(apiId) || apiId <= 0) {
    throw new Error('Gecersiz TG_API_ID. my.telegram.org uzerinden sayisal api_id girin.');
  }

  const apiHash =
    (process.env.TG_API_HASH || '').trim() ||
    (await input.text('my.telegram.org api_hash kodun: ')).trim();
  if (!apiHash) {
    throw new Error('TG_API_HASH bos olamaz.');
  }

  console.log('Telegram MTProto oturumu baslatiliyor...');
  const stringSession = new StringSession('');
  const client = new TelegramClient(stringSession, apiId, apiHash, {
    connectionRetries: 5
  });

  await client.start({
    phoneNumber: async () => (await input.text('Telefon numaran (+998...): ')).trim(),
    password: async () => await input.text('2FA sifren (varsa, yoksa Enter): '),
    phoneCode: async () => (await input.text('Telegram onay kodu: ')).trim(),
    onError: (err) => console.error('Giris hatasi:', err)
  });

  console.log('\nBasariyla giris yapildi! Asagidaki satirlari .env veya Render Environment Variables kismina ekle:\n');
  console.log(`TG_API_ID=${apiId}`);
  console.log(`TG_API_HASH=${apiHash}`);
  console.log(`TG_SESSION_STRING=${client.session.save()}\n`);
  await client.disconnect();
  process.exit(0);
})().catch((err) => {
  console.error('Oturum olusturulamadi:', err.message);
  process.exit(1);
});
