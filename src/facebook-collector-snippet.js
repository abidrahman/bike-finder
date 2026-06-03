(() => {
  const normalizeUrl = (url) => {
    try {
      const parsed = new URL(url, location.origin);
      const match = parsed.pathname.match(/\/marketplace\/item\/(\d+)/i);
      return match ? `https://www.facebook.com/marketplace/item/${match[1]}/` : parsed.href;
    } catch {
      return url;
    }
  };

  const readText = (element) => (element?.innerText || element?.textContent || '').replace(/\s+/g, ' ').trim();
  const cards = [...document.querySelectorAll('a[href*="/marketplace/item/"]')].map((anchor) => {
    const container = anchor.closest('[role="article"], [data-testid], div') || anchor;
    const text = readText(container);
    const priceText = text.match(/\$\s*[0-9][0-9,]*(?:\.\d{1,2})?/)?.[0];
    return {
      url: normalizeUrl(anchor.href),
      title: readText(container.querySelector('span, div')) || undefined,
      priceText,
      text,
      imageUrl: container.querySelector('img')?.src,
      collectedAt: new Date().toISOString(),
      pageUrl: location.href,
    };
  });

  const detail = location.href.includes('/marketplace/item/')
    ? [{
        url: normalizeUrl(location.href),
        title: document.querySelector('h1')?.innerText?.trim(),
        text: document.body.innerText,
        imageUrl: document.querySelector('img')?.src,
        collectedAt: new Date().toISOString(),
        pageUrl: location.href,
      }]
    : [];

  const listings = [...new Map([...detail, ...cards].filter((item) => item.url).map((item) => [item.url, item])).values()];
  const payload = { exportedAt: new Date().toISOString(), pageUrl: location.href, listings };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `bike-finder-facebook-${Date.now()}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(link.href);
  console.log(`Bike Finder exported ${listings.length} listing(s). Move the downloaded JSON into data/imports/ and rerun npm run start.`);
})();
