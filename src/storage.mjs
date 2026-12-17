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
  await writeJson(path.join(dir,'items.json'),result.items);
  await writeJson(path.join(dir,'source_health.json'),result.health);
  await writeJson(path.join(dir,'manifest.json'),{
    date,timezone:'Asia/Seoul',window_start:context.window.start.toISOString(),window_end_exclusive:context.window.end.toISOString(),
    collected_at:context.now.toISOString(),item_count:result.items.length,
    source_counts:{ok:result.health.filter(x => x.status === 'ok').length,partial:result.health.filter(x => x.status === 'partial').length,error:result.health.filter(x => x.status === 'error').length,disabled:result.health.filter(x => x.status === 'disabled').length},
    completeness:result.health.some(x => x.status === 'error' || x.status === 'partial' || x.status === 'disabled') ? 'partial' : 'complete'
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
  return {dir,total_bytes:total,pruned};
}
