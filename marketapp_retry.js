async function requestMarketappUrl(url, options = {}, retries = 3, backoff = 3000) {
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
          const waitTime = backoff * attempt;
          console.warn(`Rate limited (429) for ${url}. Retrying attempt ${attempt}/${retries} in ${waitTime}ms...`);
          await new Promise(resolve => setTimeout(resolve, waitTime));
          continue;
        }
      }

      return response;
    } catch (error) {
      if (attempt === retries) throw error;
      const waitTime = backoff * attempt;
      console.warn(`Request failed for ${url}: ${error.message}. Attempt ${attempt}/${retries}. Retrying in ${waitTime}ms...`);
      await new Promise(resolve => setTimeout(resolve, waitTime));
    }
  }
}
