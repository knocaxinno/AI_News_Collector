import fs from 'node:fs/promises';
import path from 'node:path';

async function bytesIn(target) {
  let total=0;
  for (const item of await fs.readdir(target,{withFileTypes:true}).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error))) {
    const filename=path.join(target,item.name);
    if (item.isDirectory()) total+=await bytesIn(filename);
    else if (item.isFile()) total+=(await fs.stat(filename)).size;
  }
  return total;
}

async function writeJson(filename,value) {
  const tmp=`${filename}.tmp`;
  await fs.writeFile(tmp,JSON.stringify(value,null,2)+'\n','utf8');
  await fs.rename(tmp,filename);
}

export async function saveCollection(root,date,result,context) {
  const base=path.resolve(root);
  const dir=path.join(base,date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Unsafe date directory');
  await fs.mkdir(dir,{recursive:true});
  const oldManifest=await fs.readFile(path.join(dir,'manifest.json'),'utf8').then(JSON.parse).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
  const sameWindow=oldManifest?.window_start === context.window.start.toISOString() && oldManifest?.window_end_exclusive === context.window.end.toISOString();
  const oldItems=sameWindow ? await fs.readFile(path.join(dir,'items.json'),'utf8').then(JSON.parse).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error)) : [];
  const oldHealth=sameWindow ? await fs.readFile(path.join(dir,'source_health.json'),'utf8').then(JSON.parse).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error)) : [];
  const mergedHealth=[...new Map([...oldHealth,...result.health].map(x => [x.source_id,x])).values()];
  const retriedStatus=new Map(result.health.map(x => [x.source_id,x.status]));
  const disabled=new Set(mergedHealth.filter(x => x.status === 'disabled').map(x => x.source_id));
  const key=item => `${item.source_id}|${item.url}|${item.published_at}|${item.title}`;
  const retained=oldItems.filter(x => !disabled.has(x.source_id) && !['ok','disabled'].includes(retriedStatus.get(x.source_id)));
  const merged=[...new Map([...retained,...result.items].map(x => [key(x),x])).values()];
  merged.sort((a,b) => a.published_at.localeCompare(b.published_at) || a.source_id.localeCompare(b.source_id) || a.url.localeCompare(b.url));
  await writeJson(path.join(dir,'items.json'),merged);
  await writeJson(path.join(dir,'source_health.json'),mergedHealth);
  await writeJson(path.join(dir,'manifest.json'),{
    date,timezone:'Asia/Seoul',window_start:context.window.start.toISOString(),window_end_exclusive:context.window.end.toISOString(),
    collected_at:context.now.toISOString(),item_count:merged.length,retained_from_previous_run:merged.length-result.items.length,
    source_counts:{ok:mergedHealth.filter(x => x.status === 'ok').length,partial:mergedHealth.filter(x => x.status === 'partial').length,error:mergedHealth.filter(x => x.status === 'error').length,disabled:mergedHealth.filter(x => x.status === 'disabled').length},
    completeness:mergedHealth.some(x => x.status === 'error' || x.status === 'partial') ? 'partial' : 'complete'
  });
  const pruned=[];
  const maximum=context.settings.max_data_bytes;
  let total=await bytesIn(base);
  if (total > maximum * context.settings.prune_at_ratio) {
    const folders=(await fs.readdir(base,{withFileTypes:true})).filter(x => x.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(x.name) && x.name !== date).map(x => x.name).sort();
    for (const folder of folders) {
      if (total <= maximum * context.settings.prune_to_ratio) break;
      const old=path.join(base,folder);
      const size=await bytesIn(old);
      await fs.rm(old,{recursive:true,force:true});
      pruned.push(folder);total-=size;
    }
  }
  if (total > maximum) throw new Error(`Current data exceeds configured limit (${total} > ${maximum}); no more historical days can be removed`);
  const days=[];
  for (const folder of (await fs.readdir(base,{withFileTypes:true})).filter(x => x.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(x.name)).map(x => x.name).sort().reverse()) {
    const folderPath=path.join(base,folder);
    const manifestText=await fs.readFile(path.join(folderPath,'manifest.json'),'utf8').catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
    if (!manifestText) continue;
    const manifest=JSON.parse(manifestText);
    days.push({date:folder,item_count:manifest.item_count,source_counts:manifest.source_counts,completeness:manifest.completeness,collected_at:manifest.collected_at,bytes:await bytesIn(folderPath)});
  }
  await writeJson(path.join(base,'index.json'),{generated_at:context.now.toISOString(),days,max_data_bytes:maximum});
  total=await bytesIn(base);
  if (total > maximum) throw new Error(`Current data exceeds configured limit (${total} > ${maximum}); no more historical days can be removed`);
  return {dir,total_bytes:total,pruned};
}
