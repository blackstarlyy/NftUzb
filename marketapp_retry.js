const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let marketappQueue = Promise.resolve();

function enqueueMarketappRequest(fn, spacingMs = 120) {
  const task = marketappQueue.then(async () => {
    try {
      return await fn();
    } finally {
      if (spacingMs > 0) await sleep(spacingMs);
    }
  });
  marketappQueue = task.catch(() => {});
  return task;
}

async function requestMarketappUrl(url, options = {}, retries = 3, initialBackoff = 1000) {
  const {
    token,
    timeoutMs = 12000,
    spacingMs = 120,
    body,
    headers,
    method = 'GET',
    ...restOptions
  } = options;

  const cleanToken = String(token ?? process.env.MARKETAPP_TOKEN ?? '')
    .replace(/^Bearer\s+/i, '')
    .trim();

  const serializedBody =
    body === undefined || body === null
      ? undefined
      : typeof body === 'string'
        ? body
        : JSON.stringify(body);

  return enqueueMarketappRequest(async () => {
    let backoff = initialBackoff;

    for (let attempt = 1; attempt <= retries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const response = await fetch(url, {
          ...restOptions,
          method,
          signal: controller.signal,
          headers: {
            Authorization: cleanToken,
            Accept: 'application/json',
            ...(serializedBody !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...(headers || {})
          },
          body: serializedBody
        });

        if (response.status === 429 && attempt < retries) {
          const retryAfterHeader = response.headers.get('retry-after');
          let waitTime = backoff;
          if (retryAfterHeader) {
            const sec = Number(retryAfterHeader);
            if (!Number.isNaN(sec) && sec > 0) {
              waitTime = Math.min(sec * 1000, 30000);
            }
          }
          console.warn(`[Marketapp 429] ${url} -> Deneme ${attempt}/${retries}, ${waitTime}ms bekleniyor...`);
          await sleep(waitTime);
          backoff *= 2;
          continue;
        }

        return response;
      } catch (error) {
        if (attempt === retries) throw error;
        console.warn(`[Marketapp Hata] ${url}: ${error.message}. Deneme ${attempt}/${retries}, ${backoff}ms bekleniyor...`);
        await sleep(backoff);
        backoff *= 2;
      } finally {
        clearTimeout(timer);
      }
    }
  }, spacingMs);
}

module.exports = { requestMarketappUrl, enqueueMarketappRequest, sleep };
