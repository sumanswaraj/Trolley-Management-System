import { reportData } from './Trolley-Management-Software/src/services/reports.mjs';
import { deadlines } from './Trolley-Management-Software/src/services/follow-up.mjs';
import { labelService } from './Trolley-Management-Software/src/services/labels.mjs';
import { sample } from './Trolley-Management-Software/sample.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
const { admin, db, policies, ops, readers, accounts, reports, masters } = await sample();
const q = new URLSearchParams();
const fixture = {
  state: await masters.state(admin),
  users: await accounts.list(admin),
  policies: await policies.describe(admin),
  readers: await readers.list(admin),
  history: await reports.history(admin, 'movements', q),
  audit: await reports.history(admin, 'audit', q),
  'reports/pm': await ops.report(q),
  'reports/summary': await reports.summary(admin, q),
};
fixture.deadlines = await deadlines(db);
fixture.reports = {};
for (const kind of [
  'daily',
  'history',
  'analytics',
  'exceptions',
  'utilization',
  'products',
  'locations',
  'outside',
  'returns',
  'pm',
  'overdue',
]) {
  fixture.reports[kind] = await reportData(db, ops, new URLSearchParams({ kind }));
}
const labels = labelService(db);
const labelImages = [];
for (const kind of ['trolleys', 'locations']) {
  for (const { id } of fixture.state[kind]) {
    const svg = await labels.svg(id, kind);
    labelImages.push([
      kind + '/' + id,
      'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'),
    ]);
  }
}
db.close();
const read = (name) => readFileSync('Trolley-Management-Software/public/' + name, 'utf8');
const data = (source) => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
const map = {};
const rewrite = (s) => s.replace(/from '\.\/(.*?)\.js'/g, "from 'preview-$1'");
for (const name of [
  'ui',
  'master-import',
  'insights',
  'operations',
  'views',
  'reader-views',
  'policy-views',
  'scanner',
])
  map['preview-' + name] = data(rewrite(read(name + '.js')));
map['preview-api'] = data(`
const images = new Map(${JSON.stringify(labelImages)});
export const labelUrl = (kind,id) => images.get(kind + '/' + id);
const fixture=${JSON.stringify(fixture)};
const delta=Date.now()-${Date.now()};
const adjusted=JSON.parse(JSON.stringify(fixture),(k,v)=>typeof v==='number'&&v>1000000000000?v+delta:v);
export async function api(path,body){
  if(body!==undefined)throw new Error("Use the offline ZIP to test changes.");
  const [key,search]=path.split('?');
  const query=new URLSearchParams(search);
  if(key==='scan'){
    const code=query.get('code').toLowerCase();
    if (code.startsWith('loc:')) {
      const place=adjusted.state.locations.find(l=>l.id.toLowerCase()===code.slice(4));
      if(place)return {kind:'location',id:place.id};
    }
    const tag=adjusted.readers.tags.find(t=>t.tag.toLowerCase()===code);
    const asset=adjusted.state.trolleys.find(t=>t.id.toLowerCase()===code||t.id===tag?.trolley);
    if(!asset)throw new Error('Unknown ID or tag');
    const station=query.get('station');
    if(station){
      const move=adjusted.state.activeMovements.find(m=>m.trolley===asset.id);
      if(move?.state==='Pending')throw new Error('Movement awaiting approval');
      if(move && station!==move.destination)throw new Error('Expected at '+move.destination+'. Check the station label.');
      if(move)return {id:asset.id,action:'receive',movement:move.id};
      if(asset.location!==station)throw new Error('Last confirmed at '+asset.location+'. Check the station label.');
      if(!asset.active || adjusted.state.jobs.some(j=>j.trolley===asset.id && !['Closed','Scheduled'].includes(j.stage)))throw new Error('Asset unavailable for departure.');
      return {id:asset.id,action:'depart'};
    }
    return {id:asset.id};
  }
  if(key==='reports/data')return structuredClone(adjusted.reports[query.get('kind')]);
  const result=structuredClone(adjusted[key]);
  if(key==='history'&&query.has('trolley'))result.items=result.items.filter(m=>m.trolley===query.get('trolley'));
  if(key==='history'||key==='audit'){
   const limit=Number(query.get('limit')||10);
   const rows=result.items.filter(r=>!query.has('before')||r.id<Number(query.get('before')));
   result.items=rows.slice(0,limit);result.nextCursor=rows.length>limit?result.items.at(-1).id:null;
  }
  return result;
}`);
let script = rewrite(read('app.js')).split('// Never redraw')[0];
script = script
  .replace(
    'application.innerHTML = workspaceView(state, currentPage);',
    `
application.innerHTML = workspaceView(state, currentPage);
document.getElementById('logout').remove();
document.getElementById('move')?.setAttribute('data-readonly','true');
document.querySelectorAll('a[href^="/api/"]').forEach(link=>link.remove());
document.querySelectorAll('button[type="submit"]:not(#lookup button),#start-camera,[data-follow],[data-download],[data-job],[data-action],[data-deactivate],[data-reader-rotate],[data-reader-disable],#unload').forEach(button=>{
  button.disabled=true;button.title='Use the ZIP for full testing';
});
`,
  )
  .replace(
    '  if (mutationPending) return;',
    "  if(event.target.getAttribute('id')!=='lookup')return;",
  );
const html = read('index.html')
  .replace(
    '<link rel="stylesheet" href="/style.css" />',
    '<style>' +
      read('style.css') +
      ' .sample{background:#e5f0ff;color:#174783;padding:8px;text-align:center;font-size:13px} button:disabled{cursor:default}</style>',
  )
  .replace(
    '<script src="/app.js" type="module"></script>',
    () =>
      '<script type="importmap">' +
      JSON.stringify({ imports: map }) +
      '</script><script type="module" src="' +
      data(script) +
      '"></script>',
  )
  .replace(
    '<body>',
    '<body><div class="sample"><b>Offline preview</b> · Sample data · Use the ZIP to save changes during a test session.</div>',
  )
  .replace('<title>', '<title>Offline preview · ');
writeFileSync('Trolley-Management-Software-Preview.html', html);
