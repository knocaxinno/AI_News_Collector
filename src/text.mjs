const ENTITIES = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',hellip:'…',mdash:'—',ndash:'–',ldquo:'“',rdquo:'”',lsquo:'‘',rsquo:'’'};

export function decode(value = '') {
  return String(value).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (_, key) => {
    if (key.startsWith('#x')) return String.fromCodePoint(parseInt(key.slice(2), 16));
    if (key.startsWith('#')) return String.fromCodePoint(parseInt(key.slice(1), 10));
    return ENTITIES[key.toLowerCase()] ?? `&${key};`;
  });
}

export function cleanHtml(html = '') {
  return decode(String(html)
    .replace(/<\/?(?:p|div|li|br|h[1-6]|tr|section|article)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')).trim();
}

export function pageBody(html = '') {
  const withoutNoise = String(html).replace(/<(script|style|svg|nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  const article = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(withoutNoise);
  if (article) return article[1];
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(withoutNoise);
  return main ? main[1] : withoutNoise;
}

export function attribute(tag, name) {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? decode(m[1] ?? m[2] ?? m[3]) : null;
}

export function canonicalUrl(raw, base) {
  let url;
  try { url = new URL(raw, base); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  url.hash = url.hash && !/^(#?utm|#?ref)/i.test(url.hash) ? url.hash : '';
  for (const key of [...url.searchParams.keys()]) if (/^utm_|^(fbclid|gclid|mc_cid|mc_eid)$/i.test(key)) url.searchParams.delete(key);
  return url.toString();
}

export function extractLinks(html, base, pattern, allowedHost) {
  const regex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  const out = [], seen = new Set();
  for (const m of String(html).matchAll(regex)) {
    const href = attribute(m[1], 'href');
    if (!href || !new RegExp(pattern, 'i').test(href)) continue;
    const url = canonicalUrl(href, base);
    if (!url || new URL(url).hostname !== allowedHost || seen.has(url)) continue;
    const title = cleanHtml(m[2]);
    if (title.length < 5) continue;
    seen.add(url);
    const before = String(html).slice(Math.max(0,m.index - 1200),m.index);
    const tagIndex = Math.max(before.lastIndexOf('<tr'),before.lastIndexOf('<li'));
    const after = String(html).slice(m.index + m[0].length,m.index + m[0].length + 1200);
    const close = /<\/(?:tr|li)>/i.exec(after);
    const neighborhood = tagIndex >= 0 && close ? cleanHtml(before.slice(tagIndex) + m[0] + after.slice(0,close.index)) : '';
    const listingDate = /\b20\d{2}[.\/-]\s?\d{1,2}[.\/-]\s?\d{1,2}\b/.exec(neighborhood)?.[0] || null;
    out.push({ url, title, listingDate });
  }
  return out;
}

function metaValue(html, key) {
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    if ((attribute(tag,'property') || attribute(tag,'name') || '').toLowerCase() === key.toLowerCase()) return attribute(tag,'content');
  }
  return null;
}

export function htmlDocument(html, fallbackTitle = '', contentClass = null) {
  const head = String(html).slice(0, 200000);
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(pageBody(html));
  const title = metaValue(head,'og:title') || (h1 && cleanHtml(h1[1])) || fallbackTitle || cleanHtml(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1] || '');
  const dates = [];
  for (const key of ['article:published_time','datePublished','pubdate','publishdate','dc.date','date']) {
    const value = metaValue(head,key);
    if (value) dates.push({value, evidence:`meta:${key}`});
  }
  for (const m of head.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const root = JSON.parse(m[1]);
      const nodes = Array.isArray(root) ? root : [root];
      for (const node of nodes.flatMap(x => x?.['@graph'] || [x])) if (node?.datePublished) dates.push({value:node.datePublished,evidence:'jsonld:datePublished'});
    } catch { /* malformed JSON-LD is not a date */ }
  }
  const main = pageBody(html);
  const time = /<time\b[^>]*datetime=["']([^"']+)["']/i.exec(main);
  if (time) dates.push({value:time[1],evidence:'time:datetime'});
  const specific = contentClass ? new RegExp(`<td\\b[^>]*class=["'][^"']*${contentClass}[^"']*["'][^>]*>([\\s\\S]*?)<\\/td>`, 'i').exec(main)?.[1] : null;
  const plain = cleanHtml(specific || main);
  const labeled = /(?:등록일|게시일|작성일|발행일|입력|Published|Publication date|Date published)\s*[:：]?\s*((?:20\d{2}[.\/-]\s?\d{1,2}[.\/-]\s?\d{1,2})(?:\s+\d{1,2}:\d{2})?|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+20\d{2})/i.exec(cleanHtml(main).slice(0,5000));
  if (labeled) dates.push({value:labeled[1],evidence:'labeled-date'});
  return { title: title.trim(), dates, text: plain };
}
