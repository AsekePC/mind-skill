'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const store=require('../skills/mind-skill/lib/store.cjs');
const {packet,stackNames}=require('../skills/mind-skill/lib/packet.cjs');
const {handle}=require('../skills/mind-skill/lib/hooks.cjs');
function project(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'mind-test-'));fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'fixture-project',engines:{node:'>=20'},dependencies:{react:'^19.0.0'},scripts:{test:'node --test test/*.test.cjs'}}));fs.mkdirSync(path.join(root,'src'));fs.writeFileSync(path.join(root,'src/api.cjs'),'module.exports = {};\n');return root;}
const getText=result=>result.hookSpecificOutput?.additionalContext||result.injectSteps?.[0]?.systemMessage?.systemMessage||'';
test('project facts, stack and architecture persist independently of chat state',async t=>{
 const root=project();await store.init(root);
 await t.test('scan records declared stack with source evidence',()=>{
  const data=store.read(root);assert.ok(stackNames(data.project).includes('react ^19.0.0'));assert.equal(data.project.facts[0].sources[0].path,'package.json');
 });
 await t.test('architecture is stored in full, not truncated to startup budget',async()=>{
  const detail='API boundary and data flow. '.repeat(600);
  await store.remember(root,{id:'api-boundary',category:'architecture',title:'API owns persistence',detail,sources:['src/api.cjs']});
  assert.equal(store.inspect(root,'architecture')[0].detail,detail);
  assert.ok(packet(store.read(root)).length<=1800);
 });
 await t.test('manifest refresh preserves curated architecture',async()=>{
  const detail=store.inspect(root,'architecture')[0].detail;
  await store.refresh(root);assert.equal(store.inspect(root,'architecture')[0].detail,detail);
 });
 await t.test('changed source is reported stale without overwriting the remembered fact',()=>{
  fs.appendFileSync(path.join(root,'src/api.cjs'),'// changed\n');
  const fact=store.inspect(root,'architecture')[0];assert.equal(fact.sourceStatus[0].stale,true);assert.match(fact.detail,/API boundary/);
 });
 await t.test('path traversal and secret source files are rejected',async()=>{
  fs.writeFileSync(path.join(root,'.env'),'API_KEY=do-not-read');
  const value={id:'bad',category:'stack',title:'bad',detail:'bad'};
  await assert.rejects(()=>store.remember(root,{...value,sources:['../outside']}),/escapes/);
  await assert.rejects(()=>store.remember(root,{...value,sources:['.env']}),/Sensitive/);
 });
 await t.test('checkpoints reject stale revisions rather than lose a newer update',async()=>{
  const initial=store.read(root).state.revision;
  await store.checkpoint(root,{objective:'Implement keyboard navigation',nextStep:'Check focus',expectedRevision:initial});
  await assert.rejects(()=>store.checkpoint(root,{nextStep:'stale action',expectedRevision:initial}),/Stale/);
  assert.equal(store.read(root).state.nextStep,'Check focus');
 });
 await t.test('wrong boolean and revision types cannot reset the task',async()=>{
  const before=store.read(root).state;
  await assert.rejects(()=>store.checkpoint(root,{newTask:'false',objective:'Wrong reset'}),/boolean/);
  await assert.rejects(()=>store.checkpoint(root,{expectedRevision:'1',nextStep:'Wrong revision'}),/integer/);
  assert.deepEqual(store.read(root).state,before);
 });
 await t.test('a new task does not delete architectural facts',async()=>{
  const old=store.read(root).state;
  await store.checkpoint(root,{newTask:true,objective:'Create search',nextStep:'Index labels'});
  assert.equal(store.inspect(root,'architecture').length,1);
  assert.equal(store.task(root,old.taskId).nextStep,'Check focus');
  assert.equal(store.inspect(root,'tasks')[0].taskId,old.taskId);
 });
 await t.test('concurrent checkpoints retain independently merged checks',async()=>{
  await Promise.all(Array.from({length:12},(_,i)=>store.mutate(root,'test',state=>{state.checks.push('check-'+i);} )));
  assert.equal(store.read(root).state.checks.length,12);
 });
 await t.test('search returns selected fact ids, not the entire memory',()=>{
  const results=store.search(root,'API persistence');assert.equal(results[0].id,'api-boundary');assert.ok(!results[0].detail);
 });
});
test('cross-agent lifecycle keeps task, next step and compact delivery',async t=>{
 const root=project();await store.init(root);
 const event=(agent,session,name,data={})=>handle(agent,name,{session_id:session,cwd:root,...data});
 await event('workbuddy','a','UserPromptSubmit',{prompt:'Implement keyboard focus'});
 await event('workbuddy','a','Stop',{last_assistant_message:'Result: Arrow navigation works.\nNext step: Verify Escape.'});
 await t.test('new agent restores the task without a memory prompt',async()=>{
  const text=getText(await event('codex','b','SessionStart'));assert.match(text,/Implement keyboard focus/);assert.match(text,/Verify Escape/);assert.ok(text.length<=1800);
 });
 await t.test('first unchanged prompt does not duplicate startup context',async()=>{
  assert.equal(getText(await event('codex','b','UserPromptSubmit',{prompt:'Continue.'})), '');
 });
 await t.test('long continuations and Russian short replies retain the objective',async()=>{
  const objective=store.read(root).state.objective;
  for(const prompt of ['Давай','Да','Продолжай: '+ 'проверь доступность фокуса; '.repeat(30)]){
   await event('codex','b','UserPromptSubmit',{prompt});assert.equal(store.read(root).state.objective,objective);
  }
 });
 await t.test('status query does not replace the working task',async()=>{
  const before=fs.readFileSync(path.join(root,'.mind/state.json'),'utf8');
  await event('workbuddy','status','UserPromptSubmit',{prompt:'Где мы остановились? Назови проект, задачу и следующий шаг.'});
  await event('workbuddy','status','Stop',{last_assistant_message:'Only a status answer'});
  assert.equal(fs.readFileSync(path.join(root,'.mind/state.json'),'utf8'),before);
 });
 await t.test('compaction restores at a supported event rather than ignored output',async()=>{
  await event('codex','b','PreCompact');assert.equal(getText(await event('codex','b','PostCompact')),'');
  assert.match(getText(await event('codex','b','SessionStart',{source:'compact'})),/Implement keyboard focus/);
 });
 await t.test('periodic reminder is one packet for twelve unchanged requests',async()=>{
  const sizes=[];for(let i=0;i<12;i++)sizes.push(getText(await event('codex','b','UserPromptSubmit',{prompt:'Continue.'})).length);
  assert.deepEqual(sizes.slice(0,11),Array(11).fill(0));assert.ok(sizes[11]>0);
 });
 await t.test('another agent receives the changed next action',async()=>{
  await event('codex','b','Stop',{last_assistant_message:'Result: Escape passed.\nNext step: Check screen reader order.'});
  const text=getText(await event('workbuddy','a','UserPromptSubmit',{prompt:'Продолжай'}));assert.match(text,/screen reader/);
 });
 await t.test('a stale reply within the same task preserves a newer checkpoint and refreshes next time',async()=>{
  await store.checkpoint(root,{summary:'Newer verified result',nextStep:'Newer same-task action'});
  await event('codex','b','Stop',{last_assistant_message:'Result: outdated.\nNext step: outdated action.'});
  assert.equal(store.read(root).state.nextStep,'Newer same-task action');
  assert.match(getText(await event('codex','b','UserPromptSubmit',{prompt:'Continue'})),/Newer same-task action/);
 });
 await t.test('late reply from another task cannot overwrite a new task',async()=>{
  await store.checkpoint(root,{newTask:true,objective:'New task',nextStep:'New action'});
  await event('codex','b','Stop',{last_assistant_message:'Result: old result.\nNext step: old action.'});
  assert.equal(store.read(root).state.nextStep,'New action');
 });
 await t.test('private turns and child agents do not enter the journal',async()=>{
  await event('codex','secret','UserPromptSubmit',{prompt:'<private>private-marker-secret</private>'});
  await event('codex','secret','Stop',{last_assistant_message:'private-marker-secret'});
  await handle('codex','UserPromptSubmit',{session_id:'child',cwd:root,agent_id:'nested',prompt:'child-marker'});
  assert.doesNotMatch(fs.readFileSync(path.join(root,'.mind/events.jsonl'),'utf8'),/private-marker-secret|child-marker/);
 });
 await t.test('keys and passwords are redacted before persistence',async()=>{
  await store.checkpoint(root,{summary:'Configure api_key=example-secret-123 and password="never-share-me"'});
  assert.doesNotMatch(fs.readFileSync(path.join(root,'.mind/state.json'),'utf8'),/example-secret-123|never-share-me/);
 });
 await t.test('reading a test file is not recorded as a passing test',async()=>{
  await event('codex','c','UserPromptSubmit',{prompt:'Continue'});const before=store.read(root).state.checks.length;
  await event('codex','c','PostToolUse',{tool_name:'Bash',tool_input:{command:'Get-Content tests/a.test.cjs; Test-Path build.cjs'},tool_response:{exit_code:0}});
  assert.equal(store.read(root).state.checks.length,before);
  await event('codex','c','PostToolUse',{tool_name:'Bash',tool_input:{command:'node --test tests/a.test.cjs'},tool_response:{exit_code:1}});
  assert.match(store.read(root).state.checks.at(-1),/failed/);
 });
 await t.test('a different project never receives this task',async()=>{
  const other=project();await store.init(other);
  assert.doesNotMatch(getText(await handle('codex','SessionStart',{session_id:'other',cwd:other})),/New action|keyboard focus/);
 });
 await t.test('Antigravity uses its native injection shape',async()=>{
  const output=await handle('antigravity','SessionStart',{conversationId:'ag',workspacePaths:[root]});
  assert.ok(output.injectSteps);assert.ok(!output.hookSpecificOutput);
 });
});
module.exports={project};
