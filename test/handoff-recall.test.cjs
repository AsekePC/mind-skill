'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../skills/mind-skill/lib/store.cjs');
const { packet } = require('../skills/mind-skill/lib/packet.cjs');
const { handle } = require('../skills/mind-skill/lib/hooks.cjs');
const { createHandler, MODERN } = require('../skills/mind-skill/lib/mcp.cjs');

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mind-handoff-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({dependencies:{react:'19.0.0'}}));
  await store.init(root);
  return root;
}

test('handoffs bound escaped project names, expose fact IDs and omit out-of-date manifest versions', async t => {
  const root = await fixture(t);
  await store.remember(root, {id:'session-owner', category:'architecture', title:'Title for manual review', detail:'Stored detail for a selected read'});
  let current = store.read(root);
  assert.match(packet(current), /react 19.0.0/);
  fs.writeFileSync(path.join(root, 'package.json'), '{}');
  current.project.name = '"\\'.repeat(5000);
  current.state.objective = '"\\'.repeat(2048);
  current.state.nextStep = '"\\'.repeat(2048);
  const handoff = packet(current, 700);
  assert.ok(handoff.length <= 700);
  assert.doesNotThrow(() => JSON.parse(handoff.split('\n')[1]));
  const normal = packet(store.read(root));
  assert.match(normal, /session-owner/);
  assert.doesNotMatch(normal, /Title for manual review|Stored detail|react 19.0.0/);
});

test('an intervening tool event cannot let a late reply replace a newer checkpoint', async t => {
  const root = await fixture(t);
  const event = (name, args) => handle('codex', name, {session_id:'first', cwd:root, ...args});
  await event('UserPromptSubmit', {prompt:'Implement the parser'});
  await store.checkpoint(root, {summary:'Parser verified', nextStep:'Review serializer', status:'blocked'});
  await event('PostToolUse', {tool_name:'Read', tool_input:{path:'parser.js'}});
  await event('PostToolUse', {tool_name:'Bash', tool_input:{command:'npm test'}, tool_response:{exit_code:0}});
  await event('Stop', {last_assistant_message:'Result: older work.\nNext step: older plan.'});
  const state = store.read(root).state;
  assert.equal(state.nextStep, 'Review serializer');
  assert.equal(state.status, 'blocked');
  assert.match(state.checks.at(-1), /exit 0/);
});

test('a private turn stays private across compaction in the same session', async t => {
  const root = await fixture(t);
  const event = (name, args) => handle('codex', name, {session_id:'privacy', cwd:root, ...args});
  await event('UserPromptSubmit', {prompt:'Public task'});
  await event('UserPromptSubmit', {prompt:'<private>private example</private>'});
  await event('SessionStart', {source:'compact'});
  await event('Stop', {last_assistant_message:'Result: private assistant reply'});
  assert.doesNotMatch(JSON.stringify(store.read(root).state), /private assistant reply/);
  assert.doesNotMatch(fs.readFileSync(path.join(root,'.mind/events.jsonl'),'utf8'), /private assistant reply/);
  await event('UserPromptSubmit', {prompt:'Continue'});
  await event('Stop', {last_assistant_message:'Result: public progress'});
  assert.equal(store.read(root).state.summary, 'public progress');
});

test('ordinary tool and unchanged prompt events avoid re-reading the fact archive', async t => {
  const root = await fixture(t);
  const event = (name, args) => handle('codex', name, {session_id:'reader', cwd:root, ...args});
  await event('UserPromptSubmit', {prompt:'Refine keyboard focus'});
  const read = fs.readFileSync, archive = fs.realpathSync(path.join(root,'.mind/project.json'));
  let reads = 0;
  t.mock.method(fs, 'readFileSync', function(file, ...args) {
    if (file === archive) reads++;
    return read.call(fs, file, ...args);
  });
  for (let n=0; n<5; n++) {
    await event('PostToolUse', {tool_name:'Read', tool_input:{path:'report.txt'}});
    await event('UserPromptSubmit', {prompt:'Continue.'});
  }
  assert.equal(reads, 0);
  await event('SessionStart', {});
  assert.equal(reads, 1);
});

test('ranked search prefers identifiers and titles, refreshes on disk changes and supports Cyrillic', async t => {
  const root = await fixture(t);
  const fact = { category:'architecture', title:'Other', detail:'Mentions логика billing gateway and InvoiceReader' };
  await store.remember(root, {...fact, id:'alpha'});
  await store.remember(root, {...fact, id:'billing-gateway', title:'Расчёт счетов', detail:'InvoiceReader'});
  assert.equal(store.search(root,'billing-gateway')[0].id,'billing-gateway');
  assert.equal(store.search(root,'счетов')[0].id,'billing-gateway');
  assert.equal(store.search(root,'invoiceReader').length,2);
  assert.deepEqual(store.search(root,'neverseen'),[]);
  await store.remember(root, {...fact, id:'neverseen'});
  assert.equal(store.search(root,'neverseen')[0].id,'neverseen');
  assert.deepEqual(Object.keys(store.search(root,'neverseen')[0]).sort(),['category','id','score','title']);
});

test('MCP clients can safely create, read and revise durable facts', async t => {
  const root = await fixture(t), handle = createHandler(root);
  const call = async (name, args) => (await handle({id:1,jsonrpc:'2.0',method:'tools/call',
    params:{name,arguments:args,_meta:{'io.modelcontextprotocol/protocolVersion':MODERN}}})).result;
  const data = {id:'owner',category:'architecture',title:'Owner',detail:'Queue handles delivery'};
  assert.equal((await call('mind_remember',data)).isError,false);
  const page = JSON.parse((await call('mind_read',{id:data.id})).content[0].text);
  const hash = JSON.parse(page.text).factHash;
  assert.match(hash,/^[a-f0-9]{64}$/);
  assert.equal((await call('mind_remember',{...data,detail:'Worker handles delivery'})).isError,true);
  assert.equal((await call('mind_remember',{...data,detail:'Worker handles delivery',expectedFactHash:hash})).isError,false);
});

test('memory writers preserve linked project files and leave the active revision intact on refusal', async t => {
  const root = await fixture(t);
  const marker = path.join(root,'local-instructions.txt');
  fs.writeFileSync(marker,'local changes');
  fs.linkSync(marker, path.join(root,'.mind/events.jsonl'));
  const state = store.read(root).state;
  await assert.rejects(store.checkpoint(root,{objective:'New objective'}), /linked memory path/);
  assert.deepEqual(store.read(root).state,state);
  assert.equal(fs.readFileSync(marker,'utf8'),'local changes');
  const shared = path.join(root, 'shared');
  fs.mkdirSync(shared);
  fs.symlinkSync(shared,path.join(root,'.mind/sessions'),process.platform==='win32' ? 'junction' : 'dir');
  await assert.rejects(handle('codex','SessionStart',{cwd:root,session_id:'reader'}),/linked memory path/);
  assert.deepEqual(fs.readdirSync(shared),[]);
});
