import { attribute, canonicalUrl, cleanHtml, decode, pageBody } from './text.mjs';
import { parsePublished } from './dates.mjs';

function xmlField(block, name) {
  const m = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i').exec(block);
  return m ? decode(m[1].replace(/^<!\[CDATA\[|\]\]>$/g, '')).trim() : '';
}

export function parseFeed(xml, source) {
  const blocks = [...String(xml).matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)];
  if (!blocks.length) throw new Error('Feed has no item/entry elements');
  const result = [];
  for (const [, kind, block] of blocks) {
    let rawLink = xmlField(block,'link');
    if (kind.toLowerCase() === 'entry') {
      const linkTag = /<link\b[^>]*rel=["']alternate["'][^>]*\/?>/i.exec(block)?.[0] || /<link\b[^>]*\/?>/i.exec(block)?.[0];
      rawLink = linkTag ? attribute(linkTag,'href') || rawLink : rawLink;
    }
    const url = canonicalUrl(rawLink, source.url);
    const title = cleanHtml(xmlField(block,'title'));
    const dateRaw = source.date_field === 'title' ? title : (xmlField(block,'pubDate') || xmlField(block,'published') || xmlField(block,'dc:date'));
    const published = parsePublished(dateRaw, 'unknown');
    if (!url || !title || !published) continue;
    const description = cleanHtml(xmlField(block,'description') || xmlField(block,'summary') || xmlField(block,'content:encoded'));
    result.push({title,url,published,date_evidence:source.date_field === 'title' ? 'feed:title-date' : 'feed:published',text:description});
  }
  return result;
}

function dateFromHeading(text, currentYear) {
  let m = /^(January|February|March|April|May|June|July|August|September|October|November|December),?\s+(20\d{2})$/i.exec(text);
  if (m) return {month:m[1],year:m[2],published:null};
  m = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2})(?:,?\s+(20\d{2}))?$/i.exec(text);
  if (m) return {published:parsePublished(`${m[1]} ${m[2]}, ${m[3] || currentYear}`)};
  const published = parsePublished(text);
  return {published};
}

export function parseChangelog(html, source) {
  if (source.id === 'M01a') return parseOpenAiChangelog(html,source);
  if (source.id === 'M03') return parseGeminiChangelog(html,source);
  const body = pageBody(html);
  const headings = [...body.matchAll(/<h([2-4])\b[^>]*>([\s\S]*?)<\/h\1>/gi)].map(m => ({start:m.index,end:m.index+m[0].length,level:Number(m[1]),text:cleanHtml(m[2])}));
  if (!headings.length) throw new Error('Changelog headings not found');
  let month = '', year = '';
  const items = [];
  for (let i = 0; i < headings.length; i++) {
    const h = headings[i];
    const dateInfo = dateFromHeading(h.text, year);
    if (dateInfo.month) {month=dateInfo.month;year=dateInfo.year;continue;}
    let published = dateInfo.published;
    if (!published && month && year && /^\d{1,2}$/.test(h.text)) published = parsePublished(`${month} ${h.text}, ${year}`);
    if (!published || !/^20\d{2}/.test(published.precision === 'day' ? published.day : published.instant.toISOString())) continue;
    let next = headings.length;
    for (let j = i+1; j < headings.length; j++) if (headings[j].level <= h.level) {next=j;break;}
    const raw = body.slice(h.end, next === headings.length ? Math.min(body.length,h.end+6000) : headings[next].start);
    const text = cleanHtml(raw).slice(0, source.max_chars || 1200);
    if (text.length < 15) continue;
    const url = source.url;
    items.push({title:`${source.name}: ${h.text}`,url,published,date_evidence:'changelog-heading',text});
  }
  return items;
}

function parseGeminiChangelog(html,source) {
  const matches=[...String(html).matchAll(/##\s+((?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s+20\d{2})\s*(?:\{#[^}]+\})?/gi)];
  const result=[];
  for (let i=0;i<matches.length;i++) {
    const published=parsePublished(matches[i][1]);
    if (!published) continue;
    const section=String(html).slice(matches[i].index+matches[i][0].length,matches[i+1]?.index ?? matches[i].index+5000);
    const text=decode(section).replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim().slice(0,source.max_chars || 1200);
    if (text.length < 15) continue;
    result.push({title:`${source.name} · ${matches[i][1]}`,url:source.url,published,date_evidence:'markdown-heading',text});
  }
  return result;
}

function parseOpenAiChangelog(html,source) {
  const body=pageBody(html);
  const months=[...body.matchAll(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi)]
    .map(m => ({index:m.index,text:cleanHtml(m[1])}))
    .filter(x => /^(January|February|March|April|May|June|July|August|September|October|November|December),?\s+20\d{2}$/i.test(x.text));
  const badges=[...body.matchAll(/<div\b[^>]*data-color="secondary"[^>]*data-size="md"[^>]*data-variant="outline"[^>]*>\s*((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2})\s*<\/div>/gi)];
  const items=[];
  for (let i=0;i<badges.length;i++) {
    const badge=badges[i];
    const month=months.filter(x => x.index < badge.index).at(-1);
    const year=/20\d{2}/.exec(month?.text || '')?.[0];
    if (!year) continue;
    const published=parsePublished(`${badge[1]}, ${year}`);
    if (!published) continue;
    const nextMonth=months.find(x => x.index > badge.index)?.index ?? body.length;
    const nextBadge=badges[i+1]?.index ?? body.length;
    const raw=body.slice(badge.index+badge[0].length,Math.min(nextMonth,nextBadge,badge.index+5000));
    const text=cleanHtml(raw).slice(0,source.max_chars || 1200);
    if (text.length < 15) continue;
    items.push({title:`${source.name} · ${badge[1]}: ${text.slice(0,100)}`,url:source.url,published,date_evidence:'changelog-date-badge',text});
  }
  return items;
}

export function parseCisa(json, source) {
  if (!Array.isArray(json?.vulnerabilities)) throw new Error('CISA vulnerabilities array missing');
  return json.vulnerabilities.map(v => ({
    title:`${v.cveID || 'CVE 미상'} · ${v.vendorProject || ''} ${v.product || ''}`.trim(),
    url:canonicalUrl(`https://www.cisa.gov/known-exploited-vulnerabilities-catalog?search_api_fulltext=${encodeURIComponent(v.cveID || '')}`, source.url),
    published:parsePublished(v.dateAdded), date_evidence:'dateAdded',
    text:[v.vulnerabilityName,v.shortDescription,v.requiredAction].filter(Boolean).join(' '),
    external_id:v.cveID
  })).filter(v => v.url && v.published);
}

export function parseGithubAdvisories(json) {
  if (!Array.isArray(json)) throw new Error('GitHub advisory array missing');
  return json.map(v => ({
    title:v.summary || v.ghsa_id,
    url:canonicalUrl(v.html_url,'https://github.com/'),
    published:parsePublished(v.published_at), date_evidence:'published_at',
    text:[v.description,...(v.vulnerabilities || []).map(x => x.package?.name)].filter(Boolean).join(' '),
    external_id:v.ghsa_id
  })).filter(v => v.url && v.published);
}
