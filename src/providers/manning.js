(function attachManning(global) {
  'use strict';

  function readEbooks(document) {
    const books = new Map();
    for (const row of document.querySelectorAll('.license-row')) {
      const product = row.querySelector('.product-data-column');
      const title = product?.querySelector('.product-title')?.textContent.trim().replace(/\s+/gu, ' ');
      if (!title || title.length > 500) continue;
      const formats = [...product.querySelectorAll('.downloads-and-more a[href]')]
        .map(link => /^download\s+(epub|pdf)$/iu.exec(link.textContent.trim())?.[1].toLowerCase())
        .filter(Boolean);
      if (!formats.length) continue;
      const slugs = new Set([...row.querySelectorAll('a[href^="/books/"]')]
        .map(link => /^\/books\/([a-z0-9-]{1,200})\/?$/u.exec(link.getAttribute('href'))?.[1])
        .filter(Boolean));
      if (slugs.size !== 1) continue;
      const [providerItemId] = slugs;
      const previous = books.get(providerItemId);
      books.set(providerItemId, {
        provider: 'manning', providerItemId, title: previous?.title ?? title, mediaType: 'book', ownership: 'owned',
        metadata: {
          source: 'manning-dashboard',
          formats: [...new Set([...(previous?.metadata.formats ?? []), ...formats])].sort(),
          detailUrl: 'https://www.manning.com/books/' + providerItemId
        }
      });
    }
    return [...books.values()];
  }

  global.GalacticManning = { readEbooks };
}(globalThis));
