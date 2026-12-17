const lastRequest = new Map();

export async function fetchText(url, source, settings, fetchImpl = fetch) {
  const origin = new URL(source.url);
  const permitted = new Set(source.allowed_hosts || [origin.hostname]);
  let target = url;
  for (let redirects = 0; redirects < 4; redirects++) {
    const parsed = new URL(target);
    if (parsed.protocol !== 'https:' || !permitted.has(parsed.hostname)) throw new Error(`Blocked host or scheme: ${parsed.hostname}`);
    const previous = lastRequest.get(parsed.hostname) || 0;
    const gap = (settings.min_request_gap_ms || 0) - (Date.now() - previous);
    if (gap > 0) await new Promise(resolve => setTimeout(resolve,gap));
    lastRequest.set(parsed.hostname,Date.now());
    let response;
    const headers={'user-agent':settings.user_agent,accept:source.accept || 'application/json, application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.9, */*;q=0.5'};
    if (parsed.hostname === 'api.github.com' && process.env.GITHUB_TOKEN) headers.authorization=`Bearer ${process.env.GITHUB_TOKEN}`;
    if (source.request_method === 'POST') headers['content-type']='application/x-www-form-urlencoded';
    for (let attempt=0;attempt<3;attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), settings.request_timeout_ms);
      try {
        response = await fetchImpl(target,{method:source.request_method || 'GET',body:source.request_body,redirect:'manual',signal:controller.signal,headers});
        break;
      } catch(error) {
        if (attempt === 2) throw error;
        await new Promise(resolve => setTimeout(resolve,(attempt+1)*1500));
      } finally { clearTimeout(timer); }
    }
    if (response.status >= 300 && response.status < 400) {
      target = new URL(response.headers.get('location'),target).toString();
      continue;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status} at ${parsed.hostname}`);
    const maximum=source.max_response_bytes || settings.max_response_bytes;
    const length = Number(response.headers.get('content-length') || 0);
    if (length > maximum) throw new Error('Response too large');
    const reader = response.body.getReader();
    const chunks = []; let size = 0;
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) { await reader.cancel(); throw new Error('Response too large'); }
      chunks.push(value);
    }
    const bytes = Buffer.concat(chunks.map(x => Buffer.from(x)));
    const contentType=response.headers.get('content-type') || '';
    const charset=/charset\s*=\s*([\w-]+)/i.exec(contentType)?.[1]?.toLowerCase();
    const encoding=charset === 'euc-kr' || charset === 'ks_c_5601-1987' ? 'euc-kr' : 'utf-8';
    return {text:new TextDecoder(encoding).decode(bytes),url:target,contentType,linkHeader:response.headers.get('link') || ''};
  }
  throw new Error('Too many redirects');
}
