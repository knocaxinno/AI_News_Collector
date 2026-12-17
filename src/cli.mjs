import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectAll } from './collector.mjs';
import { previousKstDate, windowFor } from './dates.mjs';
import { saveCollection } from './storage.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const args=process.argv.slice(2);
if (args[0] !== 'collect') { console.error('Usage: node src/cli.mjs collect [--date YYYY-MM-DD] [--start HH:mm] [--end HH:mm] [--source ID --dry-run]');process.exit(2); }
function option(name) {const i=args.indexOf(name);return i < 0 ? null : args[i+1];}
const settings=JSON.parse(await fs.readFile(path.join(root,'config/settings.json'),'utf8'));
const allSources=JSON.parse(await fs.readFile(path.join(root,'config/sources.json'),'utf8'));
const targetDate=option('--date') || previousKstDate();
const selected=option('--source');
const dryRun=args.includes('--dry-run');
if (selected && !dryRun) {console.error('--source requires --dry-run to avoid replacing a complete daily collection');process.exit(2);}
const sources=selected ? allSources.filter(x => x.id === selected) : allSources;
if (!sources.length) {console.error(`Unknown source: ${selected}`);process.exit(2);}
const now=new Date();
const window=windowFor(targetDate,option('--start') || settings.window_start,option('--end') || settings.window_end);
const context={settings,targetDate,now,window};
const result=await collectAll(sources,context);
let storage=null;
if (!dryRun) storage=await saveCollection(path.join(root,'data'),targetDate,result,context);
const debug=args.includes('--debug');
console.log(JSON.stringify({date:targetDate,window_start:window.start.toISOString(),window_end_exclusive:window.end.toISOString(),items:result.items.length,sources:result.health.map(x => debug ? x : ({id:x.source_id,status:x.status,saved:x.saved,discovered:x.discovered,errors:x.errors?.length || 0})),...(debug ? {item_sample:result.items.slice(0,20)} : {}),storage},null,2));
if (result.health.some(x => x.status === 'error')) process.exitCode=1;
