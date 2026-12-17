import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectAll } from './collector.mjs';
import { previousKstDate, windowFor } from './dates.mjs';
import { saveCollection } from './storage.mjs';
import { planCollection } from './plan.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const args=process.argv.slice(2);
if (args[0] !== 'collect') { console.error('Usage: node src/cli.mjs collect [--date YYYY-MM-DD] [--start HH:mm] [--end HH:mm] [--force-all] [--source ID (--dry-run|--force-all)]');process.exit(2); }
function option(name) {const i=args.indexOf(name);return i < 0 ? null : args[i+1];}
const settings=JSON.parse(await fs.readFile(path.join(root,'config/settings.json'),'utf8'));
const allSources=JSON.parse(await fs.readFile(path.join(root,'config/sources.json'),'utf8'));
const targetDate=option('--date') || previousKstDate();
const selected=option('--source');
const dryRun=args.includes('--dry-run');
if (selected && !dryRun && !args.includes('--force-all')) {console.error('--source requires --force-all to replace that source, or --dry-run to preview');process.exit(2);}
const requested=selected ? allSources.filter(x => x.id === selected) : allSources;
if (!requested.length) {console.error(`Unknown source: ${selected}`);process.exit(2);}
const now=new Date();
const window=windowFor(targetDate,option('--start') || settings.window_start,option('--end') || settings.window_end);
if (!dryRun && window.end > now) {
  console.error(`Collection window is still open; choose a completed KST publication period (ends ${window.end.toISOString()})`);
  process.exit(2);
}
const context={settings,targetDate,now,window};
const plan=dryRun ? {sources:requested,skipped:[]} : await planCollection(path.join(root,'data'),targetDate,window,requested,args.includes('--force-all'));
const sources=plan.sources;
if (!sources.length) {
  console.log(JSON.stringify({date:targetDate,items:0,attempted:0,skipped_ok:plan.skipped.filter(x => x.enabled).map(x => x.id),message:'All active sources already completed'},null,2));
  process.exit(0);
}
const result=await collectAll(sources,context);
let storage=null;
if (!dryRun) storage=await saveCollection(path.join(root,'data'),targetDate,result,context);
const debug=args.includes('--debug');
console.log(JSON.stringify({date:targetDate,window_start:window.start.toISOString(),window_end_exclusive:window.end.toISOString(),items:result.items.length,skipped_ok:plan.skipped.filter(x => x.enabled).map(x => x.id),sources:result.health.map(x => debug ? x : ({id:x.source_id,status:x.status,saved:x.saved,discovered:x.discovered,errors:x.errors?.length || 0})),...(debug ? {item_sample:result.items.slice(0,20)} : {}),storage},null,2));
if (result.health.some(x => x.status === 'error')) process.exitCode=1;
