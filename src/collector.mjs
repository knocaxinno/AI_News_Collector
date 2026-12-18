import crypto from 'node:crypto';
import { attribute, canonicalUrl, cleanHtml, extractLinks, htmlDocument } from './text.mjs';
import { parsePublished, inWindow, formatPublished, kstDate } from './dates.mjs';
import { parseFeed, parseMsrcInitialFeed, parseChangelog, parseCisa, parseGithubAdvisories, parseNcloudNotices, parseLgNews, parseM365Roadmap, parseOecdPublications, parseHfModels } from './parse.mjs';
import { fetchText } from './http.mjs';

const AI_TERMS = /(?:\bAI\b|\bAX\b|인공지능|생성형|머신러닝|기계학습|딥러닝|거대언어|대형언어|LLM|ChatGPT|Claude|Gemini|Copilot|디지털 트윈|digital twin|agentic|artificial intelligence)/i;
const SECURITY_TERMS = /(?:\b(?:AI|LLM|MCP|RAG)\b|WebMCP|Copilot|OpenAI|Anthropic|Gemini|LangChain|LlamaIndex|transformers|Hugging Face|Ollama|vLLM|ChromaDB|TensorFlow|PyTorch|Jupyter|prompt injection|생성형|인공지능)/i;

function relevant(item, source) {
  if (source.ai_filter) return AI_TERMS.test(`${item.title} ${item.text}`);
  if (source.group === 'government' || source.group === 'energy') return AI_TERMS.test(item.title);
  if (source.id === 'S03a') return SECURITY_TERMS.test(`${item.title} ${(item.package_names || []).join(' ')}`);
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
  const host = new URL(source.url).hostname;
  const items = [], errors = [], candidates = [], seen = new Set();
  const maxPages=source.max_pages || 1;
  const pageCache=new Map();
  async function readPage(page) {
    if (pageCache.has(page)) return pageCache.get(page);
    let listingUrl=source.url, requestSource=source;
    if (source.page_post_url) {
      listingUrl=new URL(source.page_post_url,source.url).toString();
      requestSource={...source,request_method:'POST',request_body:new URLSearchParams({pageIndex:String(page),gubun:'pressRelease'}).toString()};
    } else if (page > 1) {
      const url=new URL(source.url);url.searchParams.set(source.page_param,String(page));listingUrl=url.toString();
    }
    const listing=await fetcher(listingUrl,requestSource,settings);
    if (!/html/i.test(listing.contentType) && !/<html/i.test(listing.text.slice(0,500))) throw new Error('Expected HTML listing');
    const listingHtml=source.id === 'S01'
      ? listing.text.replace(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi,row => /<td\b[^>]*class=["'][^"']*\bnum\b[^"']*["'][^>]*>\s*공지\s*<\/td>/i.test(row) ? '' : row)
      : listing.text;
    let links=extractLinks(listingHtml,source.url,source.item_pattern,host);
    if (source.id === 'P03b') links=links.map(link => ({...link,url:link.url.replace(/;jsessionid=[^?]+/i,'')}));
    if (source.id === 'S01') links=links.map(link => {
      const raw=new URL(link.url);
      const id=raw.searchParams.get('nttId');
      return id ? {...link,url:`https://www.boho.or.kr/kr/bbs/view.do?bbsId=B0000133&menuNo=205020&nttId=${encodeURIComponent(id)}`} : link;
    });
    if (source.id === 'P03a') {
      const dateMap=new Map([...listing.text.matchAll(/\$\('#td_'\+'REG_DT'\+'_([0-9]+)'\)\.html\('([^']+)'\)/g)].map(x => [Number(x[1]),x[2]]));
      links=links.map((link,index) => ({...link,listingDate:dateMap.get(index) || link.listingDate}));
    }
    pageCache.set(page,links);
    return links;
  }
  let firstPage=1;
  if (source.page_post_url && maxPages > 1) {
    let lower=0, upper=1;
    while (true) {
      const links=await readPage(upper);
      const last=links.length ? parsePublished(links.at(-1).listingDate,'KST')?.day : null;
      if (links.length && !last) throw new Error(`HTML listing page ${upper}: last publication date missing`);
      if (!links.length || last <= targetDate || upper === maxPages) break;
      lower=upper;
      upper=Math.min(maxPages,upper*2);
    }
    while (upper-lower>1) {
      const middle=Math.floor((upper+lower)/2);
      const links=await readPage(middle);
      const last=links.length ? parsePublished(links.at(-1).listingDate,'KST')?.day : null;
      if (links.length && !last) throw new Error(`HTML listing page ${middle}: last publication date missing`);
      if (!links.length || last <= targetDate) upper=middle;
      else lower=middle;
    }
    firstPage=upper;
  }
  let covered=false;
  for (let page=firstPage;page<=maxPages;page++) {
    let links=await readPage(page);
    if (!links.length) {if(page===1) throw new Error('No detail links matched; listing parser may have changed');covered=true;break;}
    links=links.filter(link => {if(seen.has(link.url)) return false;seen.add(link.url);return true;});
    if (!links.length) {errors.push({reason:`HTML listing page ${page} repeated prior links`});break;}
    const dated=links.map(link => parsePublished(link.listingDate,'KST')?.day).filter(Boolean);
    if (source.max_pages && dated.length !== links.length) errors.push({reason:`HTML listing page ${page}: publication dates missing`});
    candidates.push(...links.filter(link => (!link.listingDate || parsePublished(link.listingDate,'KST')?.day === targetDate) && relevant({title:link.title,text:''},source)));
    if (dated.some(day => day < targetDate)) {covered=true;break;}
    if (!source.max_pages) {
      covered=!dated.length || dated.some(day => day <= targetDate);
      break;
    }
  }
  if (!covered) errors.push({reason:`HTML listing does not reach ${targetDate} within ${maxPages} page(s); results may be missing`});
  const detailLimit=source.max_detail_pages || settings.max_detail_pages_per_source;
  if (candidates.length > detailLimit) errors.push({reason:`Detail page limit ${detailLimit} reached`});
  for (const link of candidates.slice(0,detailLimit)) {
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
      if (link.listingDate && parsePublished(link.listingDate,'KST')?.day !== (published.precision === 'day' ? published.day : kstDate(published.instant))) {
        if (source.id === 'P03a') {
          published=parsePublished(link.listingDate,'KST');
          evidence='MSIT list publish-start date (detail metadata differs)';
        } else {errors.push({url:link.url,reason:'Detail publication date differs from listing'});continue;}
      }
      let text=doc.text, attachmentUrl=null;
      if (source.attachment === 'msit_md' && inWindow(published,window,targetDate) === 'in') {
        const tag=[...result.text.matchAll(/<a\b[^>]*>/gi)].map(x=>x[0]).find(x=>attribute(x,'data-ext') === 'md');
        attachmentUrl=tag ? canonicalUrl(attribute(tag,'href'),link.url) : null;
        if (attachmentUrl) {
          try { text=(await fetcher(attachmentUrl,source,settings)).text.replace(/^>[^\n]*\n/gm,'').replace(/!\[[^\]]*\]\([^)]+\)/g,'').trim(); }
          catch(error) { errors.push({url:attachmentUrl,reason:`MD attachment: ${String(error.message).slice(0,120)}`}); }
        } else errors.push({url:link.url,reason:'MD attachment not found; HTML has title only'});
      }
      const fullTitle=source.id === 'E01' ? cleanHtml(/<th\b[^>]*>\s*제&nbsp;&nbsp;목\s*<\/th>\s*<td\b[^>]*>([\s\S]*?)<\/td>/i.exec(result.text)?.[1] || link.title) : source.id === 'P02' ? doc.title : link.title;
      items.push({title:fullTitle,url:link.url,published,date_evidence:evidence,text,attachment_url:attachmentUrl});
    } catch (error) { errors.push({url:link.url,reason:String(error.message).slice(0,180)}); }
  }
  return {items,discovered:seen.size,errors};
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

async function irisItems(source, settings, fetcher, targetDate) {
  const rows=[],seen=new Set(),errors=[];
  for (const tab of ['ancmPre','ancmIng','ancmEnd']) {
    let covered=false;
    for (let page=1;page<=source.max_pages;page++) {
      const body=new URLSearchParams({pageIndex:String(page),ancmPrg:tab,prgmId:''}).toString();
      const response=await fetcher(source.url,{...source,request_method:'POST',request_body:body,accept:'application/json'},settings);
      const data=JSON.parse(response.text);
      const list=data.listBsnsAncmBtinSitu;
      if (!Array.isArray(list) || !data.paginationInfo) throw new Error(`IRIS ${tab} list response changed`);
      if (!list.length) {covered=true;break;}
      let oldest=null;
      for (const row of list) {
        const date=parsePublished(row.ancmDe,'KST');
        if (!row.ancmId || !date || date.precision !== 'day') {errors.push({reason:`IRIS ${tab} page ${page}: missing announcement date`});continue;}
        oldest=oldest && oldest < date.day ? oldest : date.day;
        if (seen.has(row.ancmId)) continue;
        seen.add(row.ancmId);
        if (date.day === targetDate && relevant({title:row.ancmTl || '',text:''},source)) rows.push({...row,published:date});
      }
      if (oldest && oldest < targetDate) {covered=true;break;}
      if (page >= Number(data.paginationInfo.totalPageCount || 0)) {covered=true;break;}
    }
    if (!covered) errors.push({reason:`IRIS ${tab} page limit ${source.max_pages} reached before target date`});
  }
  const items=[];
  for (const row of rows) {
    const url=canonicalUrl(`/contents/retrieveBsnsAncmView.do?ancmId=${encodeURIComponent(row.ancmId)}`,source.url);
    try {
      const detail=await fetcher(url,source,settings);
      const date=/<strong>\s*공고일자\s*<\/strong>\s*<span>\s*(20\d{2}-\d{1,2}-\d{1,2})\s*<\/span>/i.exec(detail.text)?.[1];
      const checked=parsePublished(date,'KST');
      if (!checked || checked.day !== row.published.day) {errors.push({url,reason:'IRIS detail date differs from list date'});continue;}
      const bodyStart=detail.text.indexOf('<div class="tb_contents">');
      const text=[row.blngGovdSeNm&&`소관부처 ${row.blngGovdSeNm}`,row.ancmNo&&`공고번호 ${row.ancmNo}`,bodyStart>=0&&cleanHtml(detail.text.slice(bodyStart,bodyStart+4000))].filter(Boolean).join(' · ');
      items.push({title:cleanHtml(row.ancmTl),url,published:row.published,date_evidence:'IRIS list/detail 공고일자',text});
    } catch(error) {errors.push({url,reason:String(error.message).slice(0,180)});}
  }
  return {items,discovered:seen.size,errors};
}

async function lawPromulgations(source, settings, fetcher, targetDate) {
  const items=[],errors=[],seen=new Set();
  let covered=false;
  for (let page=1;page<=source.max_pages;page++) {
    const url=new URL(source.url);
    url.searchParams.set('pg',String(page));
    const response=await fetcher(url.toString(),source,settings);
    const tableIndex=response.text.indexOf('공포법령 검색결과 목록');
    if (tableIndex < 0) throw new Error('Law promulgation table heading missing');
    const section=response.text.slice(tableIndex);
    const body=/<tbody>([\s\S]*?)<\/tbody>/i.exec(section)?.[1];
    if (!body) throw new Error('Law promulgation table missing');
    const rows=[...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
    if (!rows.length) {covered=true;break;}
    let oldest=null;
    for (const row of rows) {
      const cells=[...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(x=>x[1]);
      const id=/lawInfoPop\('([0-9]+)'/i.exec(cells[1] || '')?.[1];
      const title=cleanHtml(/<a\b[^>]*>([\s\S]*?)<\/a>/i.exec(cells[1] || '')?.[1] || '');
      const published=parsePublished(cleanHtml(cells[2] || ''),'KST');
      if (!id || !title || !published || published.precision !== 'day') {errors.push({reason:`Law page ${page}: invalid title, ID or promulgation date`});continue;}
      oldest=oldest && oldest < published.day ? oldest : published.day;
      if (seen.has(id)) continue;
      seen.add(id);
      if (published.day !== targetDate || !relevant({title,text:''},source)) continue;
      const detailUrl=canonicalUrl(`/LSW/lsInfoP.do?lsiSeq=${id}`,source.url);
      const text=`공포일 ${published.day} · ${cleanHtml(cells[3] || '')} ${cleanHtml(cells[4] || '')} · 시행일 ${cleanHtml(cells[5] || '')} · ${cleanHtml(cells[7] || '')}`;
      items.push({title,url:detailUrl,published,date_evidence:'Law Center promulgation date column',text});
    }
    if (oldest && oldest < targetDate) {covered=true;break;}
  }
  if (!covered) errors.push({reason:`Law listing page limit ${source.max_pages} reached before target date`});
  return {items,discovered:seen.size,errors};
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
    if (page === 1 && !pageItems.length) return {items:[],errors:[]};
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

async function pagedNcloudNotices(source, settings, fetcher, window, targetDate) {
  const items=[],errors=[],seen=new Set();
  let covered=false;
  for (let page=1;page<=source.max_pages;page++) {
    const url=new URL(source.url);
    url.searchParams.set('page',String(page));
    const response=await fetcher(url.toString(),source,settings);
    const pageItems=parseNcloudNotices(response.text,source);
    let added=0;
    for (const item of pageItems) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);items.push(item);added++;
    }
    if (!added) {errors.push({reason:`NAVER Cloud page ${page} repeated prior notices`});break;}
    if (pageItems.some(item=>beforeWindow(item,window,targetDate))) {covered=true;break;}
  }
  if (!covered) errors.push({reason:`NAVER Cloud notices do not reach the target KST day (limit ${source.max_pages})`});
  return {items,errors};
}

async function pagedAwsAnnouncements(source, settings, fetcher, window, targetDate) {
  const items=[],errors=[],seen=new Set();
  let covered=false;
  for (let page=0;page<source.max_pages;page++) {
    const url=new URL(source.url);
    url.search=new URLSearchParams({'item.directoryId':'whats-new-v2','item.locale':'en_US',sort_by:'item.additionalFields.postDateTime',sort_order:'desc',size:'100',page:String(page)}).toString();
    const response=await fetcher(url.toString(),source,settings);
    const data=JSON.parse(response.text);
    if (!Array.isArray(data.items)) throw new Error('AWS What\'s New listing changed');
    if (!data.items.length) {covered=true;break;}
    const pageItems=[];
    for (const entry of data.items) {
      const fields=entry.item?.additionalFields;
      const title=cleanHtml(fields?.headline || '');
      const itemUrl=canonicalUrl(fields?.headlineUrl || '', 'https://aws.amazon.com');
      const published=parsePublished(fields?.postDateTime);
      if (!title || !itemUrl || !published) {errors.push({reason:`AWS page ${page}: undated or unlinked announcement`});continue;}
      const item={title,url:itemUrl,published,date_evidence:'AWS What\'s New postDateTime',text:cleanHtml(fields.postBody || '')};
      pageItems.push(item);
      if (seen.has(itemUrl)) continue;
      seen.add(itemUrl);items.push(item);
    }
    if (!pageItems.length) {errors.push({reason:`AWS page ${page}: no usable announcements`});break;}
    if (pageItems.some(item=>beforeWindow(item,window,targetDate))) {covered=true;break;}
  }
  if (!covered) errors.push({reason:`AWS What's New does not reach ${targetDate} within ${source.max_pages} pages`});
  return {items,errors};
}

async function datedGithubAdvisories(source, settings, fetcher, window) {
  const items=[],errors=[],seen=new Set();
  let covered=false;
  const initialUrl=new URL(source.url);
  initialUrl.searchParams.set('published',`${window.start.toISOString().replace('.000Z','Z')}..${window.end.toISOString().replace('.000Z','Z')}`);
  let nextUrl=initialUrl.toString();
  for (let page=1;page<=source.max_pages;page++) {
    const response=await fetcher(nextUrl,source,settings);
    const raw=JSON.parse(response.text);
    if (!Array.isArray(raw)) throw new Error('GitHub advisory response changed');
    for (const item of parseGithubAdvisories(raw)) {
      if (seen.has(item.external_id)) continue;
      seen.add(item.external_id);items.push(item);
    }
    const link=response.linkHeader?.split(',').find(x=>/rel="next"/.test(x));
    const next=/<([^>]+)>/.exec(link || '')?.[1];
    if (!next) {covered=true;break;}
    if (next === nextUrl) {errors.push({reason:'GitHub advisory cursor repeated'});break;}
    nextUrl=next;
  }
  if (!covered) errors.push({reason:`GitHub advisory page limit ${source.max_pages} reached`});
  return {items,errors};
}

async function vergeArchiveItems(source, settings, fetcher, window, targetDate) {
  const months=[...new Set([targetDate.slice(0,7),window.start.toISOString().slice(0,7)])];
  const items=[],errors=[],seen=new Set();
  for (const month of months) {
    let covered=false;
    const [year,number]=month.split('-');
    for (let page=1;page<=source.max_pages;page++) {
      const url=`${source.url}/${year}/${Number(number)}/${page}`;
      const response=await fetcher(url,source,settings);
      const markers=[...response.text.matchAll(/<div class="duet--content-cards--content-card\b/gi)];
      if (!markers.length) {
        if (page === 1) throw new Error('The Verge archive cards missing');
        covered=true;
        break;
      }
      let oldest=null, found=0;
      for (let i=0;i<markers.length;i++) {
        const block=response.text.slice(markers[i].index,markers[i+1]?.index ?? response.text.length);
        const date=/<time\b[^>]*dateTime="([^"]+)"/i.exec(block)?.[1];
        const published=parsePublished(date);
        const anchor=[...block.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)]
          .map(x => ({url:attribute(x[0],'href'),title:cleanHtml(x[1]) || attribute(x[0],'aria-label')}))
          .find(x => x.url?.startsWith('/') && x.title?.length > 15);
        if (!published || !anchor) {errors.push({reason:`The Verge ${month} page ${page}: undated or untitled card`});continue;}
        found++;
        const itemUrl=canonicalUrl(anchor.url,source.url);
        if (!itemUrl || seen.has(itemUrl)) continue;
        seen.add(itemUrl);
        const excerpt=cleanHtml(/<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block)?.[1] || '');
        items.push({title:anchor.title,url:itemUrl,published,date_evidence:'The Verge archive time',text:excerpt});
        if (!oldest || published.instant < oldest) oldest=published.instant;
      }
      if (!found) {errors.push({reason:`The Verge ${month} page ${page}: no usable cards`});break;}
      if (oldest && oldest < window.start) {covered=true;break;}
      if (!/\bNext\b/.test(response.text.slice(markers.at(-1).index))) {covered=true;break;}
    }
    if (!covered) errors.push({reason:`The Verge ${month} page limit ${source.max_pages} reached before target day`});
  }
  return {items,errors};
}

export async function collectSource(source, context, fetcher = fetchText) {
  const {settings,window,targetDate,now} = context;
  if (!source.enabled) return {items:[],health:{source_id:source.id,status:'disabled',method:source.method,url:source.url,reason:source.reason || 'disabled',discovered:0,saved:0}};
  const health = {source_id:source.id,status:'ok',method:source.method,url:source.url,discovered:0,saved:0,irrelevant:0,out_of_window:0,ambiguous:0,undated:0,errors:[]};
  try {
    let parsed;
    if (['html','nia_board','iris_board','law_promulgations','aikorea_board','hf_models','verge_archive'].includes(source.method)) {
      parsed = source.method === 'nia_board' ? await niaItems(source,settings,fetcher) : source.method === 'iris_board' ? await irisItems(source,settings,fetcher,targetDate) : source.method === 'law_promulgations' ? await lawPromulgations(source,settings,fetcher,targetDate) : source.method === 'aikorea_board' ? await aiKoreaItems(source,settings,fetcher,targetDate) : source.method === 'hf_models' ? await hfItems(source,settings,fetcher) : source.method === 'verge_archive' ? await vergeArchiveItems(source,settings,fetcher,window,targetDate) : await htmlItems(source,settings,fetcher,window,targetDate);
      health.discovered=parsed.discovered ?? parsed.items.length;
      health.errors=parsed.errors;
    } else {
      const requestUrl=new URL(source.url);
      if (source.method === 'lg_news_api') {
        requestUrl.search=new URLSearchParams({pg:'1',pgSz:'30',schExpsYn:'Y',schLangTp:'KR',schExpsYmd:kstDate(now).replaceAll('-',''),schNotCatgCd:'BAAACC',sordFld:'sort',sordMetd:'ASC'}).toString();
      }
      const response = (source.method === 'rss' && source.rss_page_param) || ['ncloud_notices','github_advisories','aws_whats_new'].includes(source.method) ? null : await fetcher(requestUrl.toString(),source,settings);
      if (source.method === 'rss') parsed=source.rss_page_param ? await pagedFeedItems(source,settings,fetcher,window,targetDate) : {items:parseFeed(response.text,source),errors:[]};
      else if (source.method === 'msrc_rss') parsed={items:parseMsrcInitialFeed(response.text,source),errors:[]};
      else if (source.method === 'changelog') parsed={items:parseChangelog(response.text,source),errors:[]};
      else if (source.method === 'cisa_kev') parsed={items:parseCisa(JSON.parse(response.text),source),errors:[]};
      else if (source.method === 'github_advisories') parsed=await datedGithubAdvisories(source,settings,fetcher,window);
      else if (source.method === 'ncloud_notices') parsed=await pagedNcloudNotices(source,settings,fetcher,window,targetDate);
      else if (source.method === 'aws_whats_new') parsed=await pagedAwsAnnouncements(source,settings,fetcher,window,targetDate);
      else if (source.method === 'lg_news_api') parsed={items:parseLgNews(JSON.parse(response.text),source),errors:[]};
      else if (source.method === 'm365_roadmap') parsed={items:parseM365Roadmap(JSON.parse(response.text),source),errors:[]};
      else if (source.method === 'oecd_publications') parsed={items:parseOecdPublications(response.text,source),errors:[]};
      else throw new Error(`Unknown method: ${source.method}`);
      if (['changelog','ncloud_notices','lg_news_api','oecd_publications'].includes(source.method) && parsed.items.length === 0) throw new Error('No dated entries found; parser or feed may have changed');
      health.discovered=parsed.items.length;
      health.errors.push(...(parsed.errors || []));
      if (source.method === 'rss' && parsed.items.length && !source.rss_page_param && !parsed.items.some(item => beforeWindow(item,window,targetDate))) {
        health.errors.push({reason:'Feed does not reach the start of the target KST day; earlier publications may be missing'});
      }
      if (source.method !== 'rss' && !['aikorea_board','iris_board','verge_archive','github_advisories','ncloud_notices','aws_whats_new'].includes(source.method) && parsed.items.length && parsed.items.every(item => item.published.precision === 'day' ? item.published.day > targetDate : item.published.instant >= window.end)) {
        health.errors.push({reason:'Source listing does not reach the target KST day; zero matches cannot be confirmed'});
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
