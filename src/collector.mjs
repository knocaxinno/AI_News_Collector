import crypto from 'node:crypto';
import { attribute, canonicalUrl, cleanHtml, extractLinks, htmlDocument } from './text.mjs';
import { parsePublished, inWindow, formatPublished, kstDate } from './dates.mjs';
import { parseFeed, parseChangelog, parseCisa, parseGithubAdvisories, parseNcloudNotices, parseLgNews, parseOecdPublications, parseHfModels } from './parse.mjs';
import { fetchText } from './http.mjs';

const AI_TERMS = /(?:\bAI\b|\bAX\b|인공지능|생성형|머신러닝|기계학습|딥러닝|거대언어|대형언어|LLM|ChatGPT|Claude|Gemini|Copilot|디지털 트윈|digital twin|agentic|artificial intelligence)/i;
const SECURITY_TERMS = /(?:\bAI\b|LLM|MCP|RAG|Copilot|OpenAI|Anthropic|Gemini|LangChain|LlamaIndex|transformers|Hugging Face|Ollama|vLLM|ChromaDB|TensorFlow|PyTorch|Jupyter|prompt injection|생성형|인공지능)/i;

function relevant(item, source) {
  if (source.ai_filter) return AI_TERMS.test(`${item.title} ${item.text}`);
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
      const fullTitle=source.id === 'E01' ? cleanHtml(/<th\b[^>]*>\s*제&nbsp;&nbsp;목\s*<\/th>\s*<td\b[^>]*>([\s\S]*?)<\/td>/i.exec(result.text)?.[1] || link.title) : link.title;
      items.push({title:fullTitle,url:link.url,published,date_evidence:evidence,text,attachment_url:attachmentUrl});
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

async function irisItems(source, settings, fetcher) {
  const links=[],seen=new Set(),errors=[];
  let reachedLimit=false;
  for (let page=1;page<=source.max_pages;page++) {
    const pageUrl=new URL(source.url);
    pageUrl.searchParams.set('pageIndex',String(page));
    const listing=await fetcher(pageUrl.toString(),source,settings);
    let found=0, rawCount=0;
    for (const match of listing.text.matchAll(/<a\b[^>]*onclick="f_bsnsAncmListForm_view\('(\d+)'[^"<>]*"[^>]*>([\s\S]*?)<\/a>/gi)) {
      rawCount++;
      const url=canonicalUrl(`/contents/retrieveBsnsAncmView.do?ancmId=${match[1]}`,source.url);
      const title=cleanHtml(match[2]);
      if (!url || !title || seen.has(url)) continue;
      links.push({url,title});seen.add(url);found++;
    }
    if (!found) {
      if (rawCount) errors.push({reason:`IRIS page ${page} contains only repeated announcement IDs; later pages not verified`});
      break;
    }
    if (page === source.max_pages) reachedLimit=true;
  }
  if (!links.length) throw new Error('IRIS announcement links missing');
  if (reachedLimit) errors.push({reason:`IRIS page limit ${source.max_pages} reached; remaining announcements not checked`});
  const items=[];
  for (const link of links.filter(x=>relevant({title:x.title,text:''},source)).slice(0,settings.max_detail_pages_per_source)) {
    try {
      const detail=await fetcher(link.url,source,settings);
      const date=/<strong>\s*공고일자\s*<\/strong>\s*<span>\s*(20\d{2}-\d{1,2}-\d{1,2})\s*<\/span>/i.exec(detail.text)?.[1];
      const published=parsePublished(date,'KST');
      if (!published) {errors.push({url:link.url,reason:'IRIS announcement date missing'});continue;}
      const agency=/<strong>\s*소관부처\s*<\/strong>\s*<span>([^<]+)<\/span>/i.exec(detail.text)?.[1];
      const number=/<strong>\s*공고번호\s*<\/strong>\s*<span>([^<]+)<\/span>/i.exec(detail.text)?.[1];
      const period=/<strong>\s*접수기간\s*<\/strong>\s*<span>([^<]+)<\/span>/i.exec(detail.text)?.[1];
      const bodyStart=detail.text.indexOf('<div class="tb_contents">');
      const text=[agency&&`소관부처 ${agency}`,number&&`공고번호 ${number}`,period&&`접수기간 ${cleanHtml(period)}`,bodyStart>=0&&cleanHtml(detail.text.slice(bodyStart,bodyStart+4000))].filter(Boolean).join(' · ');
      items.push({title:link.title,url:link.url,published,date_evidence:'IRIS detail 공고일자',text});
    } catch(error) {errors.push({url:link.url,reason:String(error.message).slice(0,180)});}
  }
  return {items,discovered:links.length,errors};
}

async function aiKoreaItems(source, settings, fetcher, targetDate) {
  const items=[],errors=[],seen=new Set();
  let exhausted=false;
  for (let page=1;page<=source.max_pages;page++) {
    const apiUrl=new URL('/web/renew/ajax/list.do',source.url);
    apiUrl.search=new URLSearchParams({menu_cd:'000012',currentPage:String(page),searchData:'data',searchText:''}).toString();
    const response=await fetcher(apiUrl.toString(),source,settings);
    const data=JSON.parse(response.text);
    if (!Array.isArray(data.brdList) || !data.pagingInfoVO) throw new Error('AI Korea board list changed');
    if (!data.brdList.length) {exhausted=true;break;}
    let oldest=null;
    for (const row of data.brdList) {
      const title=cleanHtml(row.title || '');
      const published=parsePublished(row.disp_write_dt,'KST');
      if (!row.num || !title || !published) {errors.push({reason:`AI Korea page ${page}: invalid row`});continue;}
      if (published.precision !== 'day') {errors.push({reason:`AI Korea page ${page}: date precision changed`});continue;}
      oldest=oldest && oldest < published.day ? oldest : published.day;
      if (seen.has(row.num)) continue;
      seen.add(row.num);
      if (published.day !== targetDate) continue;
      const url=canonicalUrl(`/news/press_view.html?num=${encodeURIComponent(row.num)}`,source.url);
      try {
        const detail=await fetcher(url,{...source,accept:'text/html'},settings);
        const detailDate=/<div\b[^>]*class="write-info"[^>]*>\s*<span>\s*(20\d{2}[.\/-]\d{1,2}[.\/-]\d{1,2})\s*<\/span>/i.exec(detail.text)?.[1];
        const checked=parsePublished(detailDate,'KST');
        if (!checked || checked.day !== published.day) {errors.push({url,reason:'AI Korea detail date differs from listing'});continue;}
        const body=/<div\b[^>]*class="sub-write-cont board_read"[^>]*>([\s\S]*?)<\/article>/i.exec(detail.text)?.[1];
        if (!body) {errors.push({url,reason:'AI Korea detail body missing'});continue;}
        items.push({title,url,published,date_evidence:'AI Korea list/detail publication date',text:cleanHtml(body)});
      } catch(error) {errors.push({url,reason:String(error.message).slice(0,180)});}
    }
    if (oldest && oldest < targetDate) {exhausted=true;break;}
    if (page >= Number(data.pagingInfoVO.totalPageCount || 0)) {exhausted=true;break;}
  }
  if (!exhausted) errors.push({reason:`AI Korea page limit ${source.max_pages} reached; later pages not checked`});
  return {items,discovered:seen.size,errors};
}

async function hfItems(source, settings, fetcher) {
  const items=[],errors=[];
  for (const author of source.authors) {
    try {
      const url=new URL(source.url);
      url.search=new URLSearchParams({author,sort:'createdAt',direction:'-1',limit:'30',full:'true',cardData:'true'}).toString();
      const response=await fetcher(url.toString(),source,settings);
      items.push(...parseHfModels(JSON.parse(response.text),source,author));
    } catch(error) {errors.push({author,reason:String(error.message).slice(0,180)});}
  }
  if (errors.length === source.authors.length) throw new Error('All Hugging Face authors failed');
  return {items,errors};
}

function beforeWindow(item, window, targetDate) {
  return item.published.precision === 'day' ? item.published.day < targetDate : item.published.instant < window.start;
}

async function pagedFeedItems(source, settings, fetcher, window, targetDate) {
  const items=[],errors=[],seen=new Set();
  let reachedEarlierDate=false;
  for (let page=1;page<=source.max_pages;page++) {
    const url=new URL(source.url);
    if (page > 1) url.searchParams.set(source.rss_page_param,String(page));
    const response=await fetcher(url.toString(),source,settings);
    const pageItems=parseFeed(response.text,source);
    let added=0;
    for (const item of pageItems) {
      const key=`${item.url}|${formatPublished(item.published)}`;
      if (seen.has(key)) continue;
      seen.add(key);items.push(item);added++;
    }
    if (!added) {errors.push({reason:`RSS page ${page} repeated prior items`});break;}
    if (pageItems.some(item => beforeWindow(item,window,targetDate))) {reachedEarlierDate=true;break;}
  }
  if (!reachedEarlierDate) errors.push({reason:`RSS pages do not reach the start of the target KST day (limit ${source.max_pages})`});
  return {items,errors};
}

export async function collectSource(source, context, fetcher = fetchText) {
  const {settings,window,targetDate,now} = context;
  if (!source.enabled) return {items:[],health:{source_id:source.id,status:'disabled',method:source.method,url:source.url,reason:source.reason || 'disabled',discovered:0,saved:0}};
  const health = {source_id:source.id,status:'ok',method:source.method,url:source.url,discovered:0,saved:0,irrelevant:0,out_of_window:0,ambiguous:0,undated:0,errors:[]};
  try {
    let parsed;
    if (['html','nia_board','iris_board','aikorea_board','hf_models'].includes(source.method)) {
      parsed = source.method === 'nia_board' ? await niaItems(source,settings,fetcher) : source.method === 'iris_board' ? await irisItems(source,settings,fetcher) : source.method === 'aikorea_board' ? await aiKoreaItems(source,settings,fetcher,targetDate) : source.method === 'hf_models' ? await hfItems(source,settings,fetcher) : await htmlItems(source,settings,fetcher,window,targetDate);
      health.discovered=parsed.discovered ?? parsed.items.length;
      health.errors=parsed.errors;
    } else {
      const requestUrl=new URL(source.url);
      if (source.method === 'lg_news_api') {
        requestUrl.search=new URLSearchParams({pg:'1',pgSz:'30',schExpsYn:'Y',schLangTp:'KR',schExpsYmd:kstDate(now).replaceAll('-',''),schNotCatgCd:'BAAACC',sordFld:'sort',sordMetd:'ASC'}).toString();
      }
      const response = source.method === 'rss' && source.rss_page_param ? null : await fetcher(requestUrl.toString(),source,settings);
      if (source.method === 'rss') parsed=source.rss_page_param ? await pagedFeedItems(source,settings,fetcher,window,targetDate) : {items:parseFeed(response.text,source),errors:[]};
      else if (source.method === 'changelog') parsed={items:parseChangelog(response.text,source),errors:[]};
      else if (source.method === 'cisa_kev') parsed={items:parseCisa(JSON.parse(response.text),source),errors:[]};
      else if (source.method === 'github_advisories') parsed={items:parseGithubAdvisories(JSON.parse(response.text)),errors:[]};
      else if (source.method === 'ncloud_notices') parsed={items:parseNcloudNotices(response.text,source),errors:[]};
      else if (source.method === 'lg_news_api') parsed={items:parseLgNews(JSON.parse(response.text),source),errors:[]};
      else if (source.method === 'oecd_publications') parsed={items:parseOecdPublications(response.text,source),errors:[]};
      else throw new Error(`Unknown method: ${source.method}`);
      if (['changelog','rss','ncloud_notices','lg_news_api','oecd_publications'].includes(source.method) && parsed.items.length === 0) throw new Error('No dated entries found; parser or feed may have changed');
      health.discovered=parsed.items.length;
      health.errors.push(...(parsed.errors || []));
      if (source.method === 'rss' && !source.rss_page_param && !parsed.items.some(item => beforeWindow(item,window,targetDate))) {
        health.errors.push({reason:'Feed does not reach the start of the target KST day; earlier publications may be missing'});
      }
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
    const cause=error.cause?.code ? ` (${error.cause.code})` : '';
    health.errors.push({reason:`${String(error.message)}${cause}`.slice(0,240)});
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
