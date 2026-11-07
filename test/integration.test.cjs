'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process'),http=require('node:http');
const store=require('../skills/mind-skill/lib/store.cjs');
const {entries,setup}=require('../skills/mind-skill/lib/install.cjs');
const {zeroLlmProfile}=require('../skills/mind-skill/lib/claude-mem.cjs');
const {createHandler,MODERN}=require('../skills/mind-skill/lib/mcp.cjs');
const {readJson,atomicJson}=require('../skills/mind-skill/lib/io.cjs');
const cli=path.resolve(__dirname,'../bin/mind.cjs');
async function fixture(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'mind-integration-'));fs.writeFileSync(path.join(root,'package.json'),'{"name":"memory-fixture","type":"commonjs"}');await store.init(root);return root;}
function run(root,args,input){const r=cp.spawnSync(process.execPath,[cli,...args,'--root',root],{input:input===undefined?'':JSON.stringify(input),encoding:'utf8',windowsHide:true,timeout:10000});assert.equal(r.status,0,r.stderr);return r.stdout;}
test('entry files and hook setup preserve existing settings and project isolation',async t=>{
 const root=await fixture(),home=fs.mkdtempSync(path.join(os.tmpdir(),'mind-user-'));
 fs.mkdirSync(path.join(home,'.workbuddy-ai'),{recursive:true});fs.mkdirSync(path.join(home,'.codex'));
 const file=path.join(home,'.workbuddy-ai/settings.json');fs.writeFileSync(file,JSON.stringify({unchanged:true,hooks:{Stop:[{hooks:[{type:'command',command:'echo existing-hook'}]}]}}));
 await t.test('managed entry updates retain unrelated instructions',()=>{
  fs.writeFileSync(path.join(root,'AGENTS.md'),'Existing project instructions.\n');entries(root);entries(root);
  const body=fs.readFileSync(path.join(root,'AGENTS.md'),'utf8');assert.match(body,/Existing project/);assert.equal((body.match(/<!-- mind-skill:start -->/g)||[]).length,1);
  assert.ok(fs.existsSync(path.join(root,'.agents/skills/mind-skill/lib/store.cjs')));
 });
 await t.test('preview does not modify user profiles',()=>{
  const before=fs.readFileSync(file,'utf8');const result=setup(root,{agents:'codex,workbuddy',home});assert.equal(result.mode,'preview');assert.equal(fs.readFileSync(file,'utf8'),before);
 });
 await t.test('installation is idempotent and keeps unrelated hooks',()=>{
  setup(root,{agents:'codex,workbuddy',home,apply:true});const before=fs.readFileSync(file,'utf8');setup(root,{agents:'codex,workbuddy',home,apply:true});
  assert.equal(fs.readFileSync(file,'utf8'),before);const data=readJson(file);assert.equal(data.unchanged,true);assert.equal(data.hooks.Stop.length,2);
  assert.ok(readJson(path.join(home,'.codex/hooks.json')).hooks.PostCompact);
 });
 await t.test('trusted dispatcher captures registered projects only',()=>{
  const dispatch=path.join(home,'.mind-skill/dispatch.cjs');
  const call=cwd=>cp.spawnSync(process.execPath,[dispatch,'codex','UserPromptSubmit'],{input:JSON.stringify({session_id:'registered',cwd,prompt:'Remember this task'}),encoding:'utf8',windowsHide:true,timeout:10000});
  assert.equal(call(root).status,0);assert.equal(store.read(root).state.objective,'Remember this task');
  const other=fs.mkdtempSync(path.join(os.tmpdir(),'unregistered-'));const out=call(other);assert.deepEqual(JSON.parse(out.stdout),{});
 });
 await t.test('bundled skill CLI works from a moved directory with spaces',()=>{
  const moved=path.join(root,'copy with spaces');fs.mkdirSync(moved);fs.cpSync(path.join(root,'.agents'),path.join(moved,'.agents'),{recursive:true});
  const r=cp.spawnSync(process.execPath,[path.join(moved,'.agents/skills/mind-skill/scripts/mind.cjs'),'init','--root',moved],{encoding:'utf8',windowsHide:true,timeout:10000});
  assert.equal(r.status,0,r.stderr);assert.ok(fs.existsSync(path.join(moved,'.mind/config.json')));
 });
 await t.test('an installed skill recognizes its destination through a directory alias',()=>{
  const alias=path.join(home,'linked project');
  fs.symlinkSync(root,alias,process.platform==='win32'?'junction':'dir');
  const r=cp.spawnSync(process.execPath,[path.join(root,'.agents/skills/mind-skill/scripts/mind.cjs'),'init','--root',alias],{encoding:'utf8',windowsHide:true,timeout:10000});
  assert.equal(r.status,0,r.stderr);
  assert.equal(store.read(alias).config.projectId,store.read(root).config.projectId);
 });
});
test('zero-LLM profile changes capture behavior without deleting memory or credentials',()=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'mind-profile-'));fs.mkdirSync(path.join(home,'.claude-mem'));
 const file=path.join(home,'.claude-mem/settings.json');atomicJson(file,{CLAUDE_MEM_PROVIDER:'custom-provider',private_key_setting:'unchanged',CLAUDE_MEM_OBSERVER_ENABLED:'true'});
 zeroLlmProfile({home});assert.equal(readJson(file).CLAUDE_MEM_OBSERVER_ENABLED,'true');
 const result=zeroLlmProfile({home,apply:true}),data=readJson(file);
 assert.ok(fs.existsSync(result.backup));assert.equal(data.CLAUDE_MEM_OBSERVER_ENABLED,'false');assert.equal(data.CLAUDE_MEM_WORK_VIEW_AGENT,'off');
 assert.equal(data.CLAUDE_MEM_PROVIDER,'custom-provider');assert.equal(data.private_key_setting,'unchanged');assert.equal(zeroLlmProfile({home,apply:true}).changes.length,0);
});
test('explicit false flags do not apply setup or accidentally enable mirrors',async()=>{
 const {parse}=require('../skills/mind-skill/scripts/mind.cjs');assert.equal(parse(['install','--apply=false']).flags.apply,false);
 const root=await fixture();run(root,['init','--claude-mem']);assert.equal(store.read(root).config.mirror.claudeMem,true);
 run(root,['init','--claude-mem=false']);assert.equal(store.read(root).config.mirror.claudeMem,false);
});
test('offline mirror keeps local state and retries manual saves without an observer',async t=>{
 const root=await fixture(),current=store.read(root);current.config.mirror.claudeMem=true;current.config.mirror.url='http://127.0.0.1:1';atomicJson(path.join(current.dir,'config.json'),current.config);
 const result=await store.checkpoint(root,{objective:'Mirror the task',summary:'Checkpoint ready',nextStep:'Resume here'});store.enqueueMirror(result);
 assert.ok((await store.flushMirror(root)).pending);assert.equal(store.read(root).state.nextStep,'Resume here');
 const received=[];const server=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;received.push(JSON.parse(body));res.writeHead(200,{'Content-Type':'application/json'});res.end('{"success":true}');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base=`http://127.0.0.1:${server.address().port}`;
 assert.equal((await store.flushMirror(root,{base})).saved,1);assert.equal(received.length,1);
 store.enqueueMirror(store.read(root));assert.equal((await store.flushMirror(root,{base})).saved,0);
 assert.match(received[0].text,/Resume here/);
});
test('SQLite mirror and JSON transfer preserve project knowledge and task state',async t=>{
 const root=await fixture();await store.checkpoint(root,{objective:'Database portability',summary:'Files are canonical',nextStep:'Check restored state'});
 await store.remember(root,{id:'data-boundary',category:'architecture',title:'File memory owns state',detail:'SQLite is a mirror, not a second source of truth.'});
 let hasSQLite=true;try{require('node:sqlite');}catch{hasSQLite=false;}
 await t.test('SQLite stores task and facts with bound values',{skip:!hasSQLite},()=>{
  const sqlite=require('../skills/mind-skill/lib/sqlite.cjs'),file=path.join(root,'export.sqlite');sqlite.exportDatabase(file,store.read(root),store.events(root));
  const rows=sqlite.readDatabase(file);assert.equal(rows.find(r=>r.id==='task').body.nextStep,'Check restored state');assert.ok(rows.some(r=>r.id==='fact:data-boundary'));
 });
 await t.test('auto mirror is retried without breaking the file source',{skip:!hasSQLite},async()=>{
  const current=store.read(root);current.config.storage.sqlite=true;atomicJson(path.join(current.dir,'config.json'),current.config);
  await store.checkpoint(root,{nextStep:'Auto mirror verified'});
  const sqlite=require('../skills/mind-skill/lib/sqlite.cjs');assert.equal(sqlite.readDatabase(path.join(current.dir,'memory.sqlite')).find(r=>r.id==='task').body.nextStep,'Auto mirror verified');
 });
 await t.test('export/import restores a clone without transferring home paths',async()=>{
  const expected=store.read(root).state.nextStep;const file=path.join(root,'portable.json');run(root,['export','--output',file,'--include-state']);const bundle=readJson(file);
  const moved=await fixture();const config=store.read(moved).config;config.projectId=store.read(root).config.projectId;atomicJson(path.join(moved,'.mind/config.json'),config);
  await store.restore(moved,bundle);assert.equal(store.read(moved).state.nextStep,expected);assert.equal(store.inspect(moved,'architecture')[0].id,'data-boundary');
  const other=await fixture();await assert.rejects(()=>store.restore(other,bundle),/different project/);
 });
});
test('MCP supports legacy and modern protocols with bounded selected reads',async t=>{
 const root=await fixture();await store.checkpoint(root,{objective:'MCP memory',nextStep:'Inspect stack'});
 await store.remember(root,{id:'long-fact',category:'architecture',title:'Large retained detail',detail:'Detail '.repeat(3000)});
 const handle=createHandler(root);let id=0;
 const request=(method,params={},modern=false)=>handle({jsonrpc:'2.0',id:++id,method,params:{...params,...modern?{_meta:{'io.modelcontextprotocol/protocolVersion':MODERN}}:{}}});
 await t.test('legacy initialization and tool calls',async()=>{
  assert.ok((await request('tools/list')).error);const init=await request('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}});
  assert.equal(init.result.protocolVersion,'2025-06-18');const tools=await request('tools/list');assert.equal(tools.result.tools.length,5);
  const result=await request('tools/call',{name:'mind_context',arguments:{}});assert.match(result.result.content[0].text,/MCP memory/);
 });
 await t.test('modern discovery is stateless and versions are checked',async()=>{
  const modern=createHandler(root);const response=await modern({jsonrpc:'2.0',id:1,method:'server/discover',params:{_meta:{'io.modelcontextprotocol/protocolVersion':MODERN}}});
  assert.ok(response.result.supportedVersions.includes(MODERN));
  const bad=await modern({jsonrpc:'2.0',id:2,method:'tools/list',params:{_meta:{'io.modelcontextprotocol/protocolVersion':'1900-01-01'}}});assert.equal(bad.error.code,-32022);
  const list=await request('tools/list',{},true);assert.equal(list.result.resultType,'complete');
 });
 await t.test('full fact detail is retrievable through pages, not silently lost',async()=>{
  const first=await request('tools/call',{name:'mind_read',arguments:{id:'long-fact',limit:1000}},true);
  const page=JSON.parse(first.result.content[0].text);assert.equal(page.text.length,1000);assert.equal(page.truncated,true);
  const second=await request('tools/call',{name:'mind_read',arguments:{id:'long-fact',offset:page.nextOffset,limit:1000}},true);
  assert.notEqual(JSON.parse(second.result.content[0].text).text,page.text);
 });
 await t.test('write tools persist explicit next steps and reject unknown fields',async()=>{
  const result=await request('tools/call',{name:'mind_checkpoint',arguments:{nextStep:'MCP write verified'}});
  assert.equal(result.result.isError,false);assert.equal(store.read(root).state.nextStep,'MCP write verified');
  const bad=await request('tools/call',{name:'mind_checkpoint',arguments:{next_step:'typo'}});assert.equal(bad.error.code,-32602);
 });
 await t.test('stdio process emits JSON-RPC only',async()=>{
  const lines=[{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'test',version:'1'}}},
    {jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'mind_context',arguments:{}}}];
  const r=cp.spawnSync(process.execPath,[cli,'mcp','--root',root],{input:lines.map(v=>JSON.stringify(v)).join('\n')+'\n',encoding:'utf8',windowsHide:true,timeout:10000});
  assert.equal(r.status,0,r.stderr);const output=r.stdout.trim().split('\n').map(v=>JSON.parse(v));assert.equal(output.length,2);assert.match(output[1].result.content[0].text,/MCP memory/);
 });
});
