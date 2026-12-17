/**
 * server.js - Hazır, tek parça Express sunucusu
 * İçerik:
 * 1. '/' kök dizini (JSON durum yanıtı, "Cannot GET /" hatasını önler)
 * 2. '/health' sağlık kontrolü
 * 3. '/api/marketapp' uç noktası (sıralı kuyruk + 429 otomatik retry + Retry-After desteği)
 * 4. Statik dosya desteği ('index.html' varsa otomatik sunar)
 */

const express = require('express');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

// Eğer aynı klasörde index.html varsa statik olarak sun
const publicIndex = path.join(__dirname, 'index.html');
if (fs.existsSync(publicIndex)) {
  app.use(express.static(__dirname));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Kiralama / ödeme isteklerini üst üste binmeden sıraya alan kuyruk
let marketappQueue = Promise.resolve();

function enqueueMarketappRequest(fn) {
  const task = marketappQueue.then(async () => {
    try {
      return await fn();
    } finally {
      await sleep(1500);
    }
  });
  marketappQueue = task.catch(() => {});
  return task;
}

/**
 * 429 Too Many Requests için Retry-After ve exponential backoff destekli istek fonksiyonu
 */
async function requestMarketappUrl(url, options = {}, retries = 5, initialBackoff = 4000) {
  return enqueueMarketappRequest(async () => {
    let backoff = initialBackoff;

    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        const response = await fetch(url, {
          ...options,
          headers: {
            'Authorization': `${process.env.MARKETAPP_TOKEN || ''}`.replace(/^Bearer\s+/i, ''),
            'Accept': 'application/json',
            ...(options.headers || {})
          }
        });

        if (response.status === 429) {
          if (attempt < retries) {
            const retryAfterHeader = response.headers.get('retry-after');
            let waitTime = backoff;

            if (retryAfterHeader) {
              const seconds = Number(retryAfterHeader);
              if (!Number.isNaN(seconds) && seconds > 0) {
                waitTime = Math.min(seconds * 1000, 45000);
              }
            }

            console.warn(`[Marketapp 429] ${url} -> Deneme ${attempt}/${retries}, ${waitTime}ms bekleniyor...`);
            await sleep(waitTime);
            backoff *= 2;
            continue;
          }
        }

        return response;
      } catch (error) {
        if (attempt === retries) {
          throw error;
        }
        console.warn(`[Marketapp Hata] ${url}: ${error.message}. Deneme ${attempt}/${retries}, ${backoff}ms bekleniyor...`);
        await sleep(backoff);
        backoff *= 2;
      }
    }
  });
}

function formatMarketappError(status) {
  if (status === 429) {
    return {
      code: 'RATE_LIMITED',
      userMessage: 'Marketapp tarafında şu an yoğunluk var (429). İşlem tekrar deneniyor, lütfen bekle.'
    };
  }
  return {
    code: `HTTP_${status}`,
    userMessage: `Marketapp isteği başarısız oldu (Kod: ${status}).`
  };
}

// Kök dizin ('/')
app.get('/', (req, res) => {
  if (fs.existsSync(publicIndex)) {
    return res.sendFile(publicIndex);
  }
  res.status(200).json({
    status: 'OK',
    message: 'Server is running properly.',
    endpoints: {
      root: '/',
      health: '/health',
      marketapp: '/api/marketapp'
    },
    timestamp: new Date().toISOString()
  });
});

// Marketapp proxy / istek ucu
app.get('/api/marketapp', async (req, res) => {
  try {
    const targetUrl = req.query.url || 'https://api.marketapp.org/v1/data';
    const response = await requestMarketappUrl(targetUrl);

    if (!response.ok) {
      const errInfo = formatMarketappError(response.status);
      return res.status(response.status).json({
        ok: false,
        error: errInfo.code,
        message: errInfo.userMessage
      });
    }

    const data = await response.json();
    res.json({ ok: true, data });
  } catch (error) {
    console.error('Marketapp isteği denemeler sonunda başarısız oldu:', error);
    res.status(500).json({
      ok: false,
      error: 'NETWORK_ERROR',
      message: 'Marketapp sunucusuna bağlanılamadı.',
      details: error.message
    });
  }
});

// Sağlık kontrolü
app.get('/health', (req, res) => {
  res.json({ status: 'OK', timestamp: new Date().toISOString() });
});

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});

module.exports = { requestMarketappUrl, formatMarketappError, enqueueMarketappRequest };
