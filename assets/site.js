const $=id=>document.getElementById(id);
const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const url=value=>{try{const parsed=new URL(value);return parsed.protocol==='https:'?parsed.href:'#';}catch{return '#';}};
const number=value=>new Intl.NumberFormat('ko-KR').format(Number(value)||0);
const bytes=value=>{const n=Number(value)||0;return n>=1048576?`${(n/1048576).toFixed(1)} MiB`:n>=1024?`${(n/1024).toFixed(1)} KiB`:`${n} B`;};
const formatDay=value=>value?`${Number(value.slice(0,4))}년 ${Number(value.slice(5,7))}월 ${Number(value.slice(8,10))}일`:'-';
const formatTime=value=>{if(!value)return '-';const d=new Date(value);return Number.isNaN(d.getTime())?value:new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(d);};
const published=item=>item.date_precision==='day'?formatDay(item.published_at):formatTime(item.published_at);
const groupLabel={government:'정부·정책',energy:'에너지·공사',model:'AI 서비스',security:'보안',media_ko:'국내 언론',media_global:'해외 언론'};
const methodLabel={rss:'RSS',msrc_rss:'최초 공개 RSS',html:'웹 목록',aikorea_board:'공식 목록 API',iris_board:'공식 목록 API',law_promulgations:'공포법령 목록',nia_board:'공식 게시판',changelog:'변경 기록',cisa_kev:'JSON',github_advisories:'API',hf_models:'모델 API',ncloud_notices:'공개 공지',lg_news_api:'공식 뉴스 API',oecd_publications:'간행물 목록',verge_archive:'월별 보관 목록'};
const statusLabel={ok:'정상',partial:'부분 수집',error:'실패',disabled:'비활성'};
const S={index:null,sources:[],settings:null,selected:null,month:null,items:[],health:[],manifest:null,filter:'all',query:'',cache:new Map(),request:0};

async function getJson(path,version=''){
  const response=await fetch(`${path}${version?`?v=${encodeURIComponent(version)}`:''}`,{cache:'no-store'});
  if(!response.ok)throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

function renderStats(){
  const days=S.index?.days||[];
  const newest=days[0];
  const used=days.reduce((sum,day)=>sum+(day.bytes||0),0);
  const active=S.sources.filter(source=>source.enabled).length;
  const cards=[
    ['최근 게시일',newest?formatDay(newest.date):'-',newest?`수집 자료 ${number(newest.item_count)}건`:'아직 수집 기록 없음'],
    ['저장된 자료',`${number(days.reduce((sum,day)=>sum+(day.item_count||0),0))}건`,`${number(days.length)}개 날짜 폴더`],
    ['활성 수집 경로',`${number(active)}곳`,`${number(S.sources.length)}곳 등록`],
    ['현재 데이터',bytes(used),`한도 ${bytes(S.index?.max_data_bytes||S.settings?.max_data_bytes)}`]
  ];
  $('stats').innerHTML=cards.map(([k,v,s])=>`<div class="stat"><span class="k">${esc(k)}</span><strong class="v">${esc(v)}</strong><span class="s">${esc(s)}</span></div>`).join('');
  const limit=S.index?.max_data_bytes||S.settings?.max_data_bytes||1;
  const ratio=Math.min(100,used/limit*100);
  $('storageText').textContent=`${bytes(used)} / ${bytes(limit)}`;
  $('storagePercent').textContent=`${ratio.toFixed(1)}% 사용`;
  $('storageBar').style.width=`${ratio}%`;
}

function renderCalendar(){
  const days=new Map((S.index?.days||[]).map(day=>[day.date,day]));
  if(!S.month)return;
  const [year,month]=S.month.split('-').map(Number);
  $('calTitle').textContent=`${year}년 ${month}월`;
  const offset=new Date(Date.UTC(year,month-1,1)).getUTCDay();
  const count=new Date(Date.UTC(year,month,0)).getUTCDate();
  let html=['일','월','화','수','목','금','토'].map(label=>`<span class="cal-dow">${label}</span>`).join('');
  html+='<span></span>'.repeat(offset);
  for(let day=1;day<=count;day++){
    const date=`${S.month}-${String(day).padStart(2,'0')}`;
    const row=days.get(date);
    const classes=['cal-day',row?'has-data':'',row?.completeness==='partial'?'partial':'',date===S.selected?'selected':''].filter(Boolean).join(' ');
    html+=`<button type="button" class="${classes}" data-date="${date}" ${row?'':'disabled'} aria-label="${esc(formatDay(date))} ${row?`${number(row.item_count)}건`:'수집 기록 없음'}"><span class="number">${day}</span>${row?`<span class="count">${number(row.item_count)}건</span>`:''}</button>`;
  }
  $('calendar').innerHTML=html;
  const months=(S.index?.days||[]).map(day=>day.date.slice(0,7));
  const first=months.length?months.at(-1):S.month;
  const last=months.length?months[0]:S.month;
  $('calPrev').disabled=S.month<=first;
  $('calNext').disabled=S.month>=last;
}

function renderDay(){
  const m=S.manifest;
  $('dayTitle').textContent=S.selected?`${formatDay(S.selected)} 게시 자료`:'선택한 날짜';
  const state=$('dayState');
  state.className=`badge ${m?.source_counts?.error?'error':m?.source_counts?.partial?'partial':'ok'}`;
  state.textContent=!m?'미수집':m.source_counts?.error?'일부 실패':m.source_counts?.partial?'부분 확인':'수집 완료';
  const counts=m?.source_counts||{};
  const metrics=[['수집 자료',m?.item_count||0,'건'],['정상 경로',counts.ok||0,'곳'],['확인 필요',(counts.partial||0)+(counts.error||0),'곳']];
  $('daySummary').innerHTML=metrics.map(([k,v,u])=>`<div class="day-metric"><div class="k">${k}</div><div class="v">${number(v)}<small>${u}</small></div></div>`).join('');
  $('dayNote').textContent=m?`게시 기간: ${formatDay(S.selected)} 00:00–23:59 KST · 최근 수집: ${formatTime(m.collected_at)} · 비활성 경로 ${number(counts.disabled||0)}곳`: '이 날짜의 수집 기록이 없습니다. GitHub Actions에서 날짜를 지정해 수집할 수 있습니다.';
  if(S.selected)$('manualDate').value=S.selected;
}

function renderFilters(){
  const categories=[['all','전체'],...Object.entries(groupLabel)];
  $('groupFilters').innerHTML=categories.map(([key,label])=>`<button type="button" class="filter-button" data-filter="${esc(key)}" aria-pressed="${key===S.filter}">${esc(label)}</button>`).join('');
}

function renderArticles(){
  const query=S.query.trim().toLocaleLowerCase();
  const items=S.items.filter(item=>(S.filter==='all'||item.group===S.filter)&&(!query||`${item.title} ${item.source_name} ${item.excerpt||''}`.toLocaleLowerCase().includes(query)));
  $('itemCount').textContent=`${number(items.length)}건`;
  if(!items.length){$('articles').innerHTML=`<div class="empty-state"><strong>${S.items.length?'일치하는 자료가 없습니다':'게시된 자료가 없습니다'}</strong><span>${S.items.length?'다른 검색어나 분야를 선택하세요.':'해당 날짜에 확인된 자료는 0건입니다. 경로별 상태는 아래에서 확인할 수 있습니다.'}</span></div>`;return;}
  $('articles').innerHTML=items.map(item=>{
    const link=url(item.url);
    return `<article class="article"><div class="article-meta"><span class="group-tag">${esc(groupLabel[item.group]||item.group)}</span><span>${esc(item.source_name)}</span><span>·</span><time>${esc(published(item))}</time></div><h3><a href="${esc(link)}" target="_blank" rel="noopener noreferrer">${esc(item.title)} ↗</a></h3>${item.excerpt?`<p>${esc(item.excerpt)}</p>`:''}<div class="article-footer">원문 보기 · ${esc(item.date_evidence||'게시일 확인')}</div></article>`;
  }).join('');
}

function renderSources(){
  const byId=new Map(S.health.map(row=>[row.source_id,row]));
  const counts=new Map();for(const item of S.items)counts.set(item.source_id,(counts.get(item.source_id)||0)+1);
  $('sourceRows').innerHTML=S.sources.map(source=>{
    const row=byId.get(source.id);
    const status=row?.status||'none';
    const reason=status==='disabled'?source.reason:row?.errors?.map(error=>error.reason).join(' / ');
    const detail=reason||((status==='ok'&&(counts.get(source.id)||0)===0)?'해당 날짜 자료 없음':'—');
    return `<tr><td><a class="source-link" href="${esc(url(source.url))}" target="_blank" rel="noopener noreferrer"><strong>${esc(source.name)}</strong> ↗</a><small>${esc(source.id)}</small></td><td>${esc(groupLabel[source.group]||source.group)}</td><td>${esc(methodLabel[source.method]||source.method)}</td><td class="numeric">${status==='disabled'?'—':number(counts.get(source.id)||0)}</td><td><span class="badge ${esc(status)}">${esc(statusLabel[status]||'미확인')}</span></td><td class="reason">${esc(detail)}</td></tr>`;
  }).join('');
}

async function selectDate(date){
  if(!S.index?.days?.some(row=>row.date===date))return;
  S.selected=date;S.month=date.slice(0,7);S.filter='all';S.query='';$('searchInput').value='';
  history.replaceState(null,'',`#date=${date}`);
  renderCalendar();renderFilters();
  const request=++S.request;
  $('articles').innerHTML='<div class="empty-state">자료를 불러오는 중입니다.</div>';
  try{
    if(!S.cache.has(date)){
      const version=S.index.generated_at;
      const [items,health,manifest]=await Promise.all(['items.json','source_health.json','manifest.json'].map(file=>getJson(`data/${date}/${file}`,version)));
      S.cache.set(date,{items,health,manifest});
    }
    if(request!==S.request)return;
    Object.assign(S,S.cache.get(date));
    renderDay();renderArticles();renderSources();
  }catch(error){if(request!==S.request)return;$('articles').innerHTML=`<div class="empty-state"><strong>자료를 불러오지 못했습니다</strong><span>${esc(error.message)}</span></div>`;}
}

function shiftMonth(delta){
  const [year,month]=S.month.split('-').map(Number);
  S.month=new Date(Date.UTC(year,month-1+delta,1)).toISOString().slice(0,7);
  renderCalendar();
}

function bind(){
  const lastComplete=new Date(Date.now()+9*3600000-86400000).toISOString().slice(0,10);
  $('manualDate').max=lastComplete;
  $('calPrev').addEventListener('click',()=>shiftMonth(-1));
  $('calNext').addEventListener('click',()=>shiftMonth(1));
  $('calendar').addEventListener('click',event=>{const button=event.target.closest('button[data-date]');if(button&&!button.disabled)selectDate(button.dataset.date);});
  $('groupFilters').addEventListener('click',event=>{const button=event.target.closest('button[data-filter]');if(!button)return;S.filter=button.dataset.filter;renderFilters();renderArticles();});
  $('searchInput').addEventListener('input',event=>{S.query=event.target.value;renderArticles();});
  $('themeButton').addEventListener('click',()=>{const next=document.documentElement.dataset.theme==='dark'?'light':'dark';document.documentElement.dataset.theme=next;try{localStorage.setItem('ax-news-theme',next)}catch{}});
  $('manualRun').addEventListener('click',async()=>{
    const date=$('manualDate').value;
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date>lastComplete){$('manualDate').focus();return;}
    window.open('https://github.com/knocaxinno/AI_News_Collector/actions/workflows/collect.yml','_blank','noopener');
    try{await navigator.clipboard.writeText(date);$('manualRun').textContent='날짜 복사됨 · Actions 열림';setTimeout(()=>$('manualRun').textContent='날짜 복사 · Actions 열기 ↗',3500)}catch{$('manualRun').textContent=`Actions의 date에 ${date} 입력`;setTimeout(()=>$('manualRun').textContent='날짜 복사 · Actions 열기 ↗',5000)}
  });
}

async function main(){
  bind();
  try{
    const [index,sources,settings]=await Promise.all([getJson('data/index.json',Date.now()),getJson('config/sources.json'),getJson('config/settings.json')]);
    Object.assign(S,{index,sources,settings});
    renderStats();
    const fromHash=/^#date=(\d{4}-\d{2}-\d{2})$/.exec(location.hash)?.[1];
    const first=index.days?.some(row=>row.date===fromHash)?fromHash:index.days?.[0]?.date;
    if(first)await selectDate(first);
    else{S.month=new Date().toISOString().slice(0,7);renderCalendar();renderDay();renderArticles();renderSources();}
  }catch(error){$('stats').innerHTML=`<div class="empty-state"><strong>수집 현황을 불러오지 못했습니다</strong><span>${esc(error.message)}</span></div>`;$('articles').innerHTML='<div class="empty-state">데이터 파일을 확인해 주세요.</div>';}
}

main();
