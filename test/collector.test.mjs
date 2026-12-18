import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { windowFor, parsePublished, inWindow, previousKstDate } from '../src/dates.mjs';
import { parseFeed, parseMsrcInitialFeed, parseCisa, parseHfModels, parseLgNews, parseM365Roadmap, parseOecdPublications, parseChangelog } from '../src/parse.mjs';
import { collectSource } from '../src/collector.mjs';
import { saveCollection } from '../src/storage.mjs';
import { planCollection } from '../src/plan.mjs';

test('KST day starts at previous UTC 15:00 and excludes next midnight', () => {
  const window=windowFor('2026-12-16');
  assert.equal(window.start.toISOString(),'2026-12-15T15:00:00.000Z');
  assert.equal(window.end.toISOString(),'2026-12-16T15:00:00.000Z');
  assert.equal(inWindow(parsePublished('2026-12-16T00:00:00+09:00'),window,'2026-12-16'),'in');
  assert.equal(inWindow(parsePublished('2026-12-17T00:00:00+09:00'),window,'2026-12-16'),'out');
  assert.equal(previousKstDate(new Date('2026-12-16T16:00:00Z')),'2026-12-16');
});

test('date-only is held when collection window is narrower than a day', () => {
  assert.equal(inWindow(parsePublished('2026.12.16'),windowFor('2026-12-16','07:00','24:00'),'2026-12-16'),'ambiguous');
  assert.equal(parsePublished('2026-02-30'),null);
  assert.equal(parsePublished('16 Dec 2026'),null);
  assert.equal(parsePublished('WED, 16 DEC 2026 16:00:00 KST').instant.toISOString(),'2026-12-16T07:00:00.000Z');
  assert.equal(parsePublished('2026-12-16T23:59:59.123+09:00').instant.toISOString(),'2026-12-16T14:59:59.123Z');
  assert.throws(() => windowFor('2026-12-16','00:99','24:00'));
});

test('feed items use publication timestamps, not collection time or link date', () => {
  const source={id:'T',name:'Test',group:'media_global',method:'rss',url:'https://example.org/feed',enabled:true,max_chars:200};
  const feed=`<rss><channel><item><title>AI item</title><link>https://example.org/a</link><pubDate>Wed, 16 Dec 2026 14:59:59 GMT</pubDate><description>News</description></item><item><title>Later item</title><link>https://example.org/b</link><pubDate>Wed, 16 Dec 2026 15:00:00 GMT</pubDate></item></channel></rss>`;
  const parsed=parseFeed(feed,source);
  assert.equal(parsed.length,2);
  assert.equal(inWindow(parsed[0].published,windowFor('2026-12-16'),'2026-12-16'),'in');
  assert.equal(inWindow(parsed[1].published,windowFor('2026-12-16'),'2026-12-16'),'out');
  assert.equal(parseFeed('<feed><entry><title>December 16, 2026</title><link rel="alternate" href="https://example.org/a"/><updated>2026-12-17T09:00:00Z</updated></entry></feed>',{...source,date_field:'title'})[0].published.day,'2026-12-16');
  assert.throws(() => parseFeed('<feed><entry><title>AI news</title><link rel="alternate" href="https://example.org/a"/><updated>2026-12-17T09:00:00Z</updated></entry></feed>',source),/no usable publication dates/);
  assert.deepEqual(parseFeed('<rss><channel></channel></rss>',source),[]);
});

test('short feed signals possible missing items earlier in the target day', async () => {
  const source={id:'T',name:'Short feed',group:'media_global',method:'rss',url:'https://example.org/feed',enabled:true};
  const context={settings:{},window:windowFor('2026-12-16'),targetDate:'2026-12-16',now:new Date('2026-12-17T00:00:00Z')};
  const feed='<rss><channel><item><title>AI update</title><link>https://example.org/a</link><pubDate>Wed, 16 Dec 2026 12:00:00 GMT</pubDate></item></channel></rss>';
  const result=await collectSource(source,context,async () => ({text:feed}));
  assert.equal(result.items.length,1);
  assert.equal(result.health.status,'partial');
  assert.match(result.health.errors[0].reason,/may be missing/);
});

test('a valid empty feed is an ordinary zero item day', async () => {
  const source={id:'T',name:'Empty feed',group:'media_global',method:'rss',url:'https://example.org/feed',enabled:true};
  const context={settings:{},window:windowFor('2026-12-16'),targetDate:'2026-12-16',now:new Date('2026-12-17T00:00:00Z')};
  const result=await collectSource(source,context,async () => ({text:'<rss><channel></channel></rss>'}));
  assert.equal(result.items.length,0);
  assert.equal(result.health.status,'ok');
});

test('MSRC RSS retains initial disclosures and excludes revised notices', () => {
  const source={url:'https://api.msrc.microsoft.com/update-guide/rss'};
  const xml='<rss><channel><item Revision="1.0000000000"><title>Copilot vulnerability</title><link>https://msrc.microsoft.com/update-guide/vulnerability/CVE-2026-123</link><pubDate>Wed, 16 Dec 2026 08:00:00 -0800</pubDate></item><item Revision="1.1000000000"><title>Updated Copilot notice</title><link>https://msrc.microsoft.com/update-guide/vulnerability/CVE-2026-124</link><pubDate>Wed, 16 Dec 2026 08:00:00 -0800</pubDate></item></channel></rss>';
  const items=parseMsrcInitialFeed(xml,source);
  assert.equal(items.length,1);
  assert.match(items[0].date_evidence,/initial revision/);
});

test('paged RSS reads an older page before marking the target day covered', async () => {
  const source={id:'T',name:'Paged feed',group:'media_global',method:'rss',url:'https://example.org/feed',rss_page_param:'paged',max_pages:3,enabled:true};
  const context={settings:{},window:windowFor('2026-12-16'),targetDate:'2026-12-16',now:new Date('2026-12-17T00:00:00Z')};
  const first='<rss><channel><item><title>Today AI</title><link>https://example.org/a</link><pubDate>Wed, 16 Dec 2026 12:00:00 GMT</pubDate></item></channel></rss>';
  const second='<rss><channel><item><title>Yesterday AI</title><link>https://example.org/b</link><pubDate>Tue, 15 Dec 2026 14:00:00 GMT</pubDate></item></channel></rss>';
  const visited=[];
  const result=await collectSource(source,context,async url => {visited.push(url);return {text:url.includes('paged=2') ? second : first};});
  assert.equal(visited.length,2);
  assert.equal(result.items.length,1);
  assert.equal(result.health.status,'ok');
});

test('AWS announcement pages cover the entire KST date and deduplicate links', async () => {
  const source={id:'M04b',name:'AWS What\'s New',group:'model',method:'aws_whats_new',url:'https://aws.amazon.com/api/dirs/items/search',max_pages:3,enabled:true};
  const context={settings:{},window:windowFor('2026-12-01'),targetDate:'2026-12-01',now:new Date('2026-12-02T00:00:00Z')};
  const row=(slug,date)=>({item:{additionalFields:{headline:'Amazon Bedrock AI '+slug,headlineUrl:'/about-aws/whats-new/'+slug,postDateTime:date,postBody:'<p>Announcement detail</p>'}}});
  const visited=[];
  const result=await collectSource(source,context,async url=>{
    visited.push(new URL(url).searchParams.get('page'));
    return {text:JSON.stringify({items:url.includes('page=1')
      ? [row('b','2026-11-30T14:59:59Z')]
      : [row('a','2026-11-30T15:00:00Z'),row('a','2026-11-30T15:00:00Z')]})};
  });
  assert.deepEqual(visited,['0','1']);
  assert.equal(result.health.status,'ok');
  assert.equal(result.items.length,1);
  assert.equal(result.items[0].published_at,'2026-11-30T15:00:00.000Z');
});

test('paged government HTML reaches the target day before accepting zero matches', async () => {
  const source={id:'P05a',name:'Ministry',group:'energy',method:'html',url:'https://example.org/list',item_pattern:'/view/[0-9]+',page_param:'pageIndex',max_pages:3,enabled:true};
  const context={settings:{max_detail_pages_per_source:12},window:windowFor('2026-12-16'),targetDate:'2026-12-16',now:new Date('2026-12-17T00:00:00Z')};
  const row=(id,date)=>`<tr><td><a href="/view/${id}">AI policy ${id}</a></td><td>${date}</td></tr>`;
  const visited=[];
  const result=await collectSource(source,context,async url=>{
    visited.push(url);
    if(url.includes('/view/2'))return {text:'<html><script type="application/ld+json">{"datePublished":"2026-12-16"}</script><body>AI policy details</body></html>',contentType:'text/html'};
    return {text:`<html>${url.includes('pageIndex=2')?row(2,'2026-12-16')+row(3,'2026-12-15'):row(1,'2026-12-17')}</html>`,contentType:'text/html'};
  });
  assert.equal(result.health.status,'ok');
  assert.equal(result.items.length,1);
  assert.equal(visited.filter(url=>url.includes('pageIndex=2')).length,1);
});

test('KISA pinned notices do not end an older date search early', async () => {
  const source={id:'S01',name:'KISA',group:'security',method:'html',url:'https://www.boho.or.kr/kr/bbs/list.do?bbsId=B0000133',item_pattern:'/kr/bbs/view\\.do\\?.*bbsId=B0000133',page_param:'pageIndex',max_pages:3,enabled:true};
  const context={settings:{max_detail_pages_per_source:12},window:windowFor('2026-12-01'),targetDate:'2026-12-01',now:new Date('2026-12-02T00:00:00Z')};
  const row=(id,date,number)=>`<tr><td class="num">${number}</td><td><a href="/kr/bbs/view.do?bbsId=B0000133&amp;nttId=${id}">AI notice ${id}</a></td><td class="date">${date}</td></tr>`;
  const visited=[];
  const result=await collectSource(source,context,async url=>{
    visited.push(url);
    if(url.includes('/view.do')) return {text:'<html><body>AI notice detail</body></html>',contentType:'text/html'};
    return {text:`<html><table>${url.includes('pageIndex=2')
      ? row(2,'2026-12-01','2')+row(3,'2026-11-30','3')
      : row(1,'2025-12-01','공지')+row(4,'2026-12-02','4')}</table></html>`,contentType:'text/html'};
  });
  assert.equal(result.health.status,'ok');
  assert.equal(result.items.length,1);
  assert.ok(visited.some(url=>url.includes('pageIndex=2')));
});

test('policy briefing locates an older date without reading every newer page', async () => {
  const source={id:'P02',name:'Policy Briefing',group:'government',method:'html',url:'https://example.org/list',page_post_url:'/listing',item_pattern:'/briefing/pressReleaseView\\.do',max_pages:32,enabled:true};
  const context={settings:{max_detail_pages_per_source:12},window:windowFor('2026-12-01'),targetDate:'2026-12-01',now:new Date('2026-12-02T00:00:00Z')};
  const visited=[];
  const result=await collectSource(source,context,async (url,requestSource)=>{
    if(url.includes('pressReleaseView')) return {text:'<html><head><title>AI policy</title></head><body>Policy details</body></html>',contentType:'text/html'};
    const page=Number(new URLSearchParams(requestSource.request_body).get('pageIndex'));
    visited.push(page);
    const date=page<16?'2026.12.02':page===16?'2026.12.01':'2026.11.30';
    return {text:`<html><table><tr><td><a href="/briefing/pressReleaseView.do?newsId=${page}">AI policy ${page}</a></td><td>${date}</td></tr></table></html>`,contentType:'text/html'};
  });
  assert.equal(result.health.status,'ok');
  assert.equal(result.items.length,1);
  assert.ok(visited.length<12);
  assert.ok(visited.includes(16));
});

test('law listing uses promulgation date instead of enforcement date', async () => {
  const source={id:'P04b',name:'Law Center',group:'government',method:'law_promulgations',url:'https://www.law.go.kr/LSW/lsSc.do?menuId=1&subMenuId=23',max_pages:2,enabled:true};
  const context={settings:{},window:windowFor('2026-12-16'),targetDate:'2026-12-16',now:new Date('2026-12-17T00:00:00Z')};
  const row=(id,title,published,enforced)=>`<tr><td>1</td><td class="tit"><a onclick="lawInfoPop('${id}','20261216')">${title}</a></td><td>${published}</td><td>법률</td><td>제123호</td><td>${enforced}</td><td>제정</td><td>과학기술정보통신부</td></tr>`;
  const table=rows=>`<html>공포법령 검색결과 목록<table><tbody>${rows}</tbody></table></html>`;
  const result=await collectSource(source,context,async url=>({text:table(url.includes('pg=2') ? row('22','인공지능 기본법','2026. 12. 16.','2027. 1. 1.')+row('23','일반법','2026. 12. 15.','2027. 1. 1.') : row('21','일반법','2026. 12. 17.','2027. 1. 1.'))}));
  assert.equal(result.health.status,'ok');
  assert.equal(result.items.length,1);
  assert.equal(result.items[0].published_at,'2026-12-16');
  assert.match(result.items[0].url,/lsiSeq=22/);
});

test('source collection reports explicit failure, and filters out-of-window records', async () => {
  const source={id:'S02',name:'CISA',group:'security',method:'cisa_kev',url:'https://example.org/kev.json',enabled:true,max_chars:300};
  const json={vulnerabilities:[{cveID:'CVE-2026-0001',vendorProject:'OpenAI',product:'Example',dateAdded:'2026-12-16',shortDescription:'AI issue'},{cveID:'CVE-2026-0002',vendorProject:'OpenAI',product:'Example',dateAdded:'2026-12-15',shortDescription:'AI issue'}]};
  assert.equal(parseCisa(json,source).length,2);
  const context={settings:{},window:windowFor('2026-12-16'),targetDate:'2026-12-16',now:new Date('2026-12-17T00:00:00Z')};
  const result=await collectSource(source,context,async () => ({text:JSON.stringify(json)}));
  assert.equal(result.items.length,1);
  assert.equal(result.health.out_of_window,1);
  const error=await collectSource(source,context,async () => {throw new Error('HTTP 403');});
  assert.equal(error.health.status,'error');
});

test('official model and publication adapters use original publication dates', () => {
  const hfSource={url:'https://huggingface.co/api/models'};
  const models=parseHfModels([{id:'LGAI-EXAONE/Test',createdAt:'2026-12-15T15:00:00.123Z',private:false,gated:false,cardData:{license:'apache-2.0'}}],hfSource,'LGAI-EXAONE');
  assert.equal(models.length,1);
  assert.equal(inWindow(models[0].published,windowFor('2026-12-16'),'2026-12-16'),'in');
  assert.match(models[0].text,/apache-2.0/);
  const lg=parseLgNews({data:{list:[{seq:12,ttl:'AI 모델 공개',expsYmd:'20261216',cont:'<p>공식 발표</p>'}]}},{url:'https://www.lgresearch.ai/api/board/blog/list'});
  assert.equal(lg[0].published.day,'2026-12-16');
  assert.equal(lg[0].url,'https://www.lgresearch.ai/news/view?seq=12');
  const html='<app-ai-publication-card><a href="/en/ai-publications/test"><h3>AI policy</h3><div class="ghost excerpt-wrapper"><p>Brief</p></div><span class="mr-3">December 16, 2026</span></a></app-ai-publication-card>';
  const oecd=parseOecdPublications(html,{url:'https://oecd.ai/en/ai-publications'});
  assert.equal(oecd[0].published.day,'2026-12-16');
});

test('Microsoft roadmap uses UTC creation, not later modification or rollout date', () => {
  const source={url:'https://www.microsoft.com/releasecommunications/api/v2/m365'};
  const items=parseM365Roadmap({value:[{id:583238,title:'Microsoft Copilot AI feature',description:'<p>New capability</p>',created:'2026-12-16T15:00:00Z',modified:'2026-12-17T08:00:00Z',publicDisclosureAvailabilityDate:'2027-01-01'}]},source);
  assert.equal(items.length,1);
  assert.equal(inWindow(items[0].published,windowFor('2026-12-17'),'2026-12-17'),'in');
  assert.equal(items[0].date_evidence,'Microsoft roadmap API created UTC');
  assert.match(items[0].url,/id=583238/);
  assert.throws(() => parseM365Roadmap({value:[{id:1,title:'Copilot',created:'2026-12-17T00:00:00'}]},source),/UTC creation date/);
});

test('OpenAI API and ChatGPT release notes use their distinct date layouts', () => {
  const api='<article><h3>December, 2026</h3><div data-color="secondary" data-size="md" data-variant="outline">Dec 16</div><p>New API feature published today.</p></article>';
  const chat='<article><h1>ChatGPT release notes</h1><div class="article-content"><h1>December 16, 2026</h1><h2>New feature</h2><p>Available in ChatGPT today.</p><h1>December 15, 2026</h1><p>Earlier feature released yesterday.</p></div></article>';
  assert.equal(parseChangelog(api,{id:'M01a',name:'API',url:'https://example.org',max_chars:1200})[0].published.day,'2026-12-16');
  const notes=parseChangelog(chat,{id:'M01b',name:'ChatGPT',url:'https://example.org',max_chars:1200});
  assert.equal(notes.length,2);
  assert.equal(notes[0].published.day,'2026-12-16');
});

test('retention removes oldest date folders and keeps current day', async () => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ax-news-test-'));
  try {
    for (const date of ['2026-12-14','2026-12-15']) {
      await fs.mkdir(path.join(root,date));
      await fs.writeFile(path.join(root,date,'items.json'),'x'.repeat(900));
    }
    const context={window:windowFor('2026-12-16'),now:new Date(),settings:{max_data_bytes:2000,prune_at_ratio:0.9,prune_to_ratio:0.8}};
    const saved=await saveCollection(root,'2026-12-16',{items:[],health:[]},context);
    assert.ok(saved.pruned.includes('2026-12-14'));
    assert.equal((await fs.stat(path.join(root,'2026-12-16'))).isDirectory(),true);
  } finally {await fs.rm(root,{recursive:true,force:true});}
});

test('a failed rerun keeps already collected items for the same date window', async () => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ax-news-rerun-'));
  const settings={max_data_bytes:100000,prune_at_ratio:0.9,prune_to_ratio:0.8};
  const context={window:windowFor('2026-12-16'),now:new Date('2026-12-17T00:00:00Z'),settings};
  const item={source_id:'P01',url:'https://example.org/a',published_at:'2026-12-16',title:'AI policy'};
  try {
    await saveCollection(root,'2026-12-16',{items:[item],health:[{source_id:'P01',status:'ok'}]},context);
    await saveCollection(root,'2026-12-16',{items:[],health:[{source_id:'P01',status:'error'}]},context);
    const items=JSON.parse(await fs.readFile(path.join(root,'2026-12-16','items.json'),'utf8'));
    const manifest=JSON.parse(await fs.readFile(path.join(root,'2026-12-16','manifest.json'),'utf8'));
    assert.deepEqual(items,[item]);
    assert.equal(manifest.retained_from_previous_run,1);
  } finally {await fs.rm(root,{recursive:true,force:true});}
});

test('a successful rerun replaces stale items for its source', async () => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ax-news-replace-'));
  const context={window:windowFor('2026-12-16'),now:new Date('2026-12-17T00:00:00Z'),settings:{max_data_bytes:100000,prune_at_ratio:0.9,prune_to_ratio:0.8}};
  const stale={source_id:'A',url:'https://example.org/old',published_at:'2026-12-16',title:'Old'};
  const untouched={source_id:'B',url:'https://example.org/keep',published_at:'2026-12-16',title:'Keep'};
  try {
    await saveCollection(root,'2026-12-16',{items:[stale,untouched],health:[{source_id:'A',status:'partial'},{source_id:'B',status:'ok'}]},context);
    await saveCollection(root,'2026-12-16',{items:[],health:[{source_id:'A',status:'ok'}]},context);
    const items=JSON.parse(await fs.readFile(path.join(root,'2026-12-16','items.json'),'utf8'));
    assert.deepEqual(items,[untouched]);
  } finally {await fs.rm(root,{recursive:true,force:true});}
});

test('date rerun skips completed sources and preserves their health', async () => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ax-news-plan-'));
  const context={window:windowFor('2026-12-14'),now:new Date('2026-12-15T00:00:00Z'),settings:{max_data_bytes:100000,prune_at_ratio:0.9,prune_to_ratio:0.8}};
  const sources=[{id:'A',enabled:true},{id:'B',enabled:true},{id:'C',enabled:false}];
  try {
    await saveCollection(root,'2026-12-14',{items:[],health:[{source_id:'A',status:'ok',saved:0},{source_id:'B',status:'partial',saved:0},{source_id:'C',status:'disabled',saved:0}]},context);
    const plan=await planCollection(root,'2026-12-14',context.window,sources);
    assert.deepEqual(plan.sources.map(x => x.id),['B']);
    assert.deepEqual(plan.skipped.map(x => x.id),['A','C']);
    await saveCollection(root,'2026-12-14',{items:[],health:[{source_id:'B',status:'ok',saved:0}]},context);
    const health=JSON.parse(await fs.readFile(path.join(root,'2026-12-14','source_health.json'),'utf8'));
    assert.deepEqual(health.map(x => [x.source_id,x.status]),[['A','ok'],['B','ok'],['C','disabled']]);
    assert.equal((await planCollection(root,'2026-12-14',context.window,sources)).sources.length,0);
  } finally {await fs.rm(root,{recursive:true,force:true});}
});
