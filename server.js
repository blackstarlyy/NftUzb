/**
 * server.js - Express server with root ('/') endpoint, marketapp 429 retry/backoff,
 * and user-friendly error handling for payment/rent requests.
 */

const express = require('express');
const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

/**
 * Root ('/') endpoint
 */
app.get('/', (req, res) => {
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

/**
 * Helper to sleep for `ms` milliseconds
 */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * requestMarketappUrl with automated 429 retry logic, Retry-After support,
 * and exponential backoff.
 */
async function requestMarketappUrl(url, options = {}, retries = 4, initialBackoff = 3000) {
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
              waitTime = Math.min(seconds * 1000, 30000);
            }
          }

          console.warn(`[Marketapp 429] Rate limited on ${url}. Retry ${attempt}/${retries} in ${waitTime}ms...`);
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
      console.warn(`[Marketapp Error] ${url}: ${error.message}. Retry ${attempt}/${retries} in ${backoff}ms...`);
      await sleep(backoff);
      backoff *= 2;
    }
  }
}

/**
 * Formats external API errors cleanly so raw status strings don't confuse users
 */
function formatMarketappError(status, rawText = '') {
  if (status === 429) {
    return {
      code: 'RATE_LIMITED',
      userMessage: 'Marketapp tarafında şu an yoğunluk var (429). İşlem tekrar deneniyor, lütfen biraz bekle.'
    };
  }
  return {
    code: `HTTP_${status}`,
    userMessage: `Marketapp isteği başarısız oldu (Kod: ${status}).`
  };
}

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
    console.error('Marketapp request failed after retries:', error);
    res.status(500).json({
      ok: false,
      error: 'NETWORK_ERROR',
      message: 'Marketapp sunucusuna bağlanılamadı.',
      details: error.message
    });
  }
});

app.get('/health', (req, res) => {
  res.json({ status: 'OK', timestamp: new Date().toISOString() });
});

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});

module.exports = { requestMarketappUrl, formatMarketappError };
