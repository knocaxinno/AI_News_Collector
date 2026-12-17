import fs from 'node:fs/promises';
import path from 'node:path';

export async function planCollection(dataRoot, date, window, sources, forceAll = false) {
  if (forceAll) return {sources,skipped:[],previous:null};
  const dir=path.join(dataRoot,date);
  let manifest, health;
  try {
    manifest=JSON.parse(await fs.readFile(path.join(dir,'manifest.json'),'utf8'));
    health=JSON.parse(await fs.readFile(path.join(dir,'source_health.json'),'utf8'));
  } catch(error) {
    if (error.code === 'ENOENT') return {sources,skipped:[],previous:null};
    throw error;
  }
  if (manifest.window_start !== window.start.toISOString() || manifest.window_end_exclusive !== window.end.toISOString()) return {sources,skipped:[],previous:null};
  const byId=new Map(health.map(x => [x.source_id,x]));
  const skipped=sources.filter(x => x.enabled ? byId.get(x.id)?.status === 'ok' : byId.get(x.id)?.status === 'disabled');
  return {sources:sources.filter(x => !skipped.includes(x)),skipped,previous:manifest};
}
