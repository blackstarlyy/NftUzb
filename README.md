# FRENT Market Pro — Telegram Mini App Bot

Telegram NFT / `@username` / `+888` kiralama, Telegram Stars, Premium ve Gift siparis botu (Node.js + Express + `@ton/ton` + GramJS `@CardXabarBot` dinleyici).

## Gereksinimler
- Node.js `>= 18`
- Telegram Bot Token (`@BotFather`)
- Opsiyonel ama onerilen:
  - Upstash Redis REST (`UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`) — kalici veritabani icin
  - Marketapp API Token (`MARKETAPP_TOKEN`) + TON cuzdan (`TON_WALLET_MNEMONIC`) — katalog ve avto-kiralama icin
  - `TG_API_ID`, `TG_API_HASH`, `TG_SESSION_STRING` — `@CardXabarBot` otomatik odeme takibi icin

## Kurulum
```bash
npm install
cp .env.example .env
# .env dosyasindaki degerleri doldurun
npm run check
npm start
```

### CardXabar MTProto Session Uretme
```bash
npm run session
```
Ciktidaki `TG_API_ID`, `TG_API_HASH` ve `TG_SESSION_STRING` degerlerini `.env` veya Render Environment Variables alanina ekleyin.

## Telegram Komutlari
**Kullanici:**
- `/start` — Mini App'i acar (referans `ref_ID` destekler)
- `/balance` — Bakiye ve aktif kiralamalar
- `/help` — Yardim ozeti

**Admin (`ADMIN_CHAT_ID`):**
- `/admin` veya `/stats` — Kullanici, bakiye, katalog, kasa cuzdan ve bekleyen islem ozeti
- `/pending` — Bekleyen top-up, kiralama ve servis siparislerini onay butonlariyla listeler
- `/setrate 55000` — TON → UZS kurunu canli gunceller
- `/setfee 2200` — Hizmet ucretini canli gunceller
- `/setcard 8600 1234 5678 9012 | Ism Familiya` — Odeme kartini ve CardXabar son 4 hane filtresini canli gunceller
- `/addbal USER_ID SUMMA` — Kullanici bakiyesini arttirir / azaltir

## Admin HTTP Endpointleri (`X-Admin-Key: <ADMIN_API_KEY>`)
- `GET /api/health` (acik health check)
- `GET /api/set-webhook`
- `GET /api/wallet-status`
- `GET /api/db-status`
- `GET /api/admin/pending`
- `POST /api/admin/topup/approve` (`{ orderId, action: 'approve' | 'reject' }`)
- `POST /api/admin/settings` (`{ rateUzs, serviceFeeUzs, cardNumber, cardHolder }`)
- `POST /api/topup/instant` (`{ userId, amountUzs }`) — sadece admin anahtari ile calisir

## Onemli Not
Stars, Premium ve Gift siparisleri icin kodda henuz harici tedarikci API (ornegin Fragment / Split) entegrasyonu **bulunmadigi** icin bu siparisler guvenlik ve durustluk acisindan `Jarayonda` durumunda acilir ve admin'e `✅ Bajarildi (Tasdiqlash)` inline butonu ile dusurulur. Admin onayladiginda kullaniciya otomatik bildirim gider.

## Render Deploy
- Build Command: `npm install`
- Start Command: `npm start`
- Health Check Path: `/api/health`
- Environment Variables: `.env.example` dosyasindaki degiskenleri ekleyin (`ALLOW_INSECURE_DEV_AUTH` kapali kalmali, `ADMIN_API_KEY` mutlaka set edilmelidir).
