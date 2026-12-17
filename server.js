/**
 * server.js - Complete Express server with root ('/') endpoint and automated 429 retry logic
 */

const express = require('express');
const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

/**
 * Root ('/') endpoint to prevent "Cannot GET /" errors on Render / health probes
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
 * requestMarketappUrl with automated 429 Too Many Requests retry logic and exponential backoff
 */
async function requestMarketappUrl(url, options = {}, retries = 3, initialBackoff = 2000) {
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
          console.warn(`Rate limited (429) for ${url}. Retrying attempt ${attempt}/${retries} in ${backoff}ms...`);
          await new Promise(resolve => setTimeout(resolve, backoff));
          backoff *= 2; // Exponential backoff multiplier
          continue;
        }
      }

      return response;
    } catch (error) {
      if (attempt === retries) throw error;
      console.warn(`Request failed for ${url}: ${error.message}. Attempt ${attempt}/${retries}. Retrying in ${backoff}ms...`);
      await new Promise(resolve => setTimeout(resolve, backoff));
      backoff *= 2;
    }
  }
}

app.get('/api/marketapp', async (req, res) => {
  try {
    const targetUrl = req.query.url || 'https://api.marketapp.example/v1/data';
    const response = await requestMarketappUrl(targetUrl);

    if (!response.ok) {
      return res.status(response.status).json({ error: `External API error: ${response.statusText}` });
    }

    const data = await response.json();
    res.json(data);
  } catch (error) {
    console.error('Marketapp request failed after retries:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

app.get('/health', (req, res) => {
  res.json({ status: 'OK', timestamp: new Date().toISOString() });
});

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});

module.exports = { requestMarketappUrl };
