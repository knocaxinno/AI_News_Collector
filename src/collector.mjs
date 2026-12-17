import crypto from 'node:crypto';
import { attribute, canonicalUrl, cleanHtml, extractLinks, htmlDocument } from './text.mjs';
import { parsePublished, inWindow, formatPublished } from './dates.mjs';
import { parseFeed, parseChangelog, parseCisa, parseGithubAdvisories } from './parse.mjs';
import { fetchText } from './http.mjs';

const AI_TERMS = /(?:\bAI\b|\bAX\b|인공지능|생성형|머신러닝|기계학습|딥러닝|거대언어|대형언어|LLM|ChatGPT|Claude|Gemini|Copilot|디지털 트윈|digital twin|agentic|artificial intelligence)/i;
const SECURITY_TERMS = /(?:\bAI\b|LLM|MCP|RAG|Copilot|OpenAI|Anthropic|Gemini|LangChain|LlamaIndex|transformers|Hugging Face|Ollama|vLLM|ChromaDB|TensorFlow|PyTorch|Jupyter|prompt injection|생성형|인공지능)/i;

function relevant(item, source) {
  if (source.group === 'government' || source.group === 'energy') return AI_TERMS.test(item.title);
  if (source.group === 'security') return SECURITY_TERMS.test(`${item.title} ${item.text}`);
  if (source.id === 'M04b') return AI_TERMS.test(`${item.title} ${item.text}`);
  return true;
}

function normalize(item, source, now) {
  const text = (item.text || '').replace(/\s+/g,' ').trim().slice(0,source.max_chars || 1000);
  const key = `${source.id}\n${item.url}\n${formatPublished(item.published)}\n${item.title}`;
  return {
    id:crypto.createHash('sha256').update(key).digest('hex').slice(0,20),
    source_id:source.id, source_name:source.name, group:source.group,
    title:item.title.replace(/\s+/g,' ').replace(/\s+N$/,'').replace(/\s+부서 담당자 연락처$/,'').trim(), url:item.url,
    published_at:formatPublished(item.published), date_precision:item.published.precision,
    date_evidence:item.date_evidence, excerpt:text, collected_at:now.toISOString(),
    content_sha256:crypto.createHash('sha256').update(`${item.title}\n${text}`).digest('hex'),
    ...(item.external_id ? {external_id:item.external_id} : {}),
    ...(item.attachment_url ? {attachment_url:item.attachment_url} : {})
  };
}

async function htmlItems(source, settings, fetcher, window, targetDate) {
  const listing = await fetcher(source.url,source,settings);
  if (!/html/i.test(listing.contentType) && !/<html/i.test(listing.text.slice(0,500))) throw new Error('Expected HTML listing');
  const host = new URL(source.url).hostname;
  const links = extractLinks(listing.text,source.url,source.item_pattern,host);
  if (!links.length) throw new Error('No detail links matched; listing parser may have changed');
  const candidates = links.filter(x => relevant({title:x.title,text:''},source)).slice(0,settings.max_detail_pages_per_source);
  const items = [], errors = [];
  for (const link of candidates) {
    try {
      const result = await fetcher(link.url,source,settings);
      const doc = htmlDocument(result.text,link.title,source.content_class);
      if (source.id === 'P05c') {
        const date=/<span\b[^>]*class="infoDt"[^>]*>\s*(20\d{2}-\d{1,2}-\d{1,2})\s*<\/span>/i.exec(result.text)?.[1];
        if (date) doc.dates.unshift({value:date,evidence:'NIPA detail infoDt'});
        const body=/<td\b[^>]*>\s*내용\s*<\/td>\s*<td\b[^>]*>([\s\S]*?)<\/td>/i.exec(result.text)?.[1];
        if (body) doc.text=cleanHtml(body);
      }
      let published = null, evidence = null;
      for (const candidate of doc.dates) {
        published = parsePublished(candidate.value,source.date_format || 'unknown');
        if (published) {evidence=candidate.evidence;break;}
      }
      if (!published && link.listingDate) { published=parsePublished(link.listingDate,'KST'); evidence='listing-row'; }
      if (!published) {errors.push({url:link.url,reason:'published date not found'});continue;}
      let text=doc.text, attachmentUrl=null;
      if (source.attachment === 'msit_md' && inWindow(published,window,targetDate) === 'in') {
        const tag=[...result.text.matchAll(/<a\b[^>]*>/gi)].map(x=>x[0]).find(x=>attribute(x,'data-ext') === 'md');
        attachmentUrl=tag ? canonicalUrl(attribute(tag,'href'),link.url) : null;
        if (attachmentUrl) {
          try { text=(await fetcher(attachmentUrl,source,settings)).text.replace(/^>[^\n]*\n/gm,'').replace(/!\[[^\]]*\]\([^)]+\)/g,'').trim(); }
          catch(error) { errors.push({url:attachmentUrl,reason:`MD attachment: ${String(error.message).slice(0,120)}`}); }
        } else errors.push({url:link.url,reason:'MD attachment not found; HTML has title only'});
      }
      items.push({title:link.title,url:link.url,published,date_evidence:evidence,text,attachment_url:attachmentUrl});
    } catch (error) { errors.push({url:link.url,reason:String(error.message).slice(0,180)}); }
  }
  return {items,discovered:links.length,errors};
}

async function niaItems(source, settings, fetcher) {
  const listing=await fetcher(source.url,source,settings);
  const links=[];
  const seen=new Set();
  for (const match of listing.text.matchAll(/<a\b[^>]*onclick="doBbsFView\('90549','(\d+)','[^']+','(\d+)'\)[^>]*>[\s\S]*?<\/a>/gi)) {
    const url=canonicalUrl(`/site/nia_kor/ex/bbs/View.do?cbIdx=90549&bcIdx=${match[1]}&parentSeq=${match[2]}`,source.url);
    const subject=/<span\b[^>]*class="[^"]*subject[^"]*"[^>]*>([\s\S]*?)<\/span>/i.exec(match[0])?.[1];
    const title=cleanHtml(subject || match[0]).replace(/\s+/g,' ').trim();
    if (!url || !title || seen.has(url)) continue;
    links.push({url,title});seen.add(url);
  }
  if (!links.length) throw new Error('No NIA board links matched');
  const items=[], errors=[];
  for (const link of links.filter(x=>relevant({title:x.title,text:''},source)).slice(0,settings.max_detail_pages_per_source)) {
    try {
      const detail=await fetcher(link.url,source,settings);
      const dateRaw=/<div\b[^>]*class="write_area"[^>]*>[\s\S]*?<em>\s*(20\d{2}[.\/-]\d{1,2}[.\/-]\d{1,2})\s*<\/em>/i.exec(detail.text)?.[1];
      const published=parsePublished(dateRaw,'KST');
      if (!published) {errors.push({url:link.url,reason:'NIA publication date not found'});continue;}
      const body=/<div\b[^>]*class="con_area"[^>]*>([\s\S]*?)<div\b[^>]*class="buttonArea_type01"/i.exec(detail.text)?.[1];
      items.push({title:link.title,url:link.url,published,date_evidence:'NIA detail write_area',text:cleanHtml(body || '')});
    } catch(error) {errors.push({url:link.url,reason:String(error.message).slice(0,180)});}
  }
  return {items,discovered:links.length,errors};
}

export async function collectSource(source, context, fetcher = fetchText) {
  const {settings,window,targetDate,now} = context;
  if (!source.enabled) return {items:[],health:{source_id:source.id,status:'disabled',method:source.method,url:source.url,reason:source.reason || 'disabled',discovered:0,saved:0}};
  const health = {source_id:source.id,status:'ok',method:source.method,url:source.url,discovered:0,saved:0,irrelevant:0,out_of_window:0,ambiguous:0,undated:0,errors:[]};
  try {
    let parsed;
    if (source.method === 'html' || source.method === 'nia_board') {
      parsed = source.method === 'nia_board' ? await niaItems(source,settings,fetcher) : await htmlItems(source,settings,fetcher,window,targetDate);
      health.discovered=parsed.discovered;
      health.errors=parsed.errors;
    } else {
      const response = await fetcher(source.url,source,settings);
      if (source.method === 'rss') parsed={items:parseFeed(response.text,source),errors:[]};
      else if (source.method === 'changelog') parsed={items:parseChangelog(response.text,source),errors:[]};
      else if (source.method === 'cisa_kev') parsed={items:parseCisa(JSON.parse(response.text),source),errors:[]};
      else if (source.method === 'github_advisories') parsed={items:parseGithubAdvisories(JSON.parse(response.text)),errors:[]};
      else throw new Error(`Unknown method: ${source.method}`);
      if ((source.method === 'changelog' || source.method === 'rss') && parsed.items.length === 0) throw new Error('No dated entries found; parser or feed may have changed');
      health.discovered=parsed.items.length;
    }
    health.date_sample=parsed.items.slice(0,5).map(x => ({title:x.title.slice(0,90),published_at:formatPublished(x.published),evidence:x.date_evidence}));
    const results = [];
    for (const item of parsed.items) {
      if (!relevant(item,source)) {health.irrelevant++;continue;}
      const state = inWindow(item.published,window,targetDate);
      if (state !== 'in') {health[state === 'out' ? 'out_of_window' : state]++;continue;}
      if (source.detail_fetch === 'kisa_html') {
        try {
          const detail=await fetcher(item.url,source,settings);
          const start=detail.text.indexOf('<div class="content_html">');
          if (start < 0) throw new Error('KISA content_html missing');
          const end=detail.text.indexOf('<div class="content">',start+1);
          item.text=cleanHtml(detail.text.slice(start,end > start ? end : start+6000));
          if (item.text.length < 30) throw new Error('KISA detail body too short');
        } catch(error) {health.errors.push({url:item.url,reason:String(error.message).slice(0,180)});continue;}
      }
      results.push(normalize(item,source,now));
    }
    health.saved=results.length;
    if (health.errors.length) health.status='partial';
    return {items:results,health};
  } catch (error) {
    health.status='error';
    health.errors.push({reason:String(error.message).slice(0,240)});
    return {items:[],health};
  }
}

export async function collectAll(sources, context, fetcher = fetchText) {
  const items = [], health = [];
  for (const source of sources) {
    const result = await collectSource(source,context,fetcher);
    items.push(...result.items); health.push(result.health);
  }
  const unique = [...new Map(items.map(x => [`${x.source_id}|${x.url}|${x.published_at}|${x.title}`,x])).values()];
  unique.sort((a,b) => a.published_at.localeCompare(b.published_at) || a.source_id.localeCompare(b.source_id) || a.url.localeCompare(b.url));
  return {items:unique,health};
}
