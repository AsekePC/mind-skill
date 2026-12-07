'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const checkout = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const store = require(path.join(checkout, 'skills/mind-skill/lib/store.cjs'));
const cli = path.join(checkout, 'bin/mind.cjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mind-longevity-'));
const start = performance.now();
const get = (...args) => cp.execFileSync(process.execPath, [cli, ...args,'--root',root], {encoding:'utf8'});
(async () => {
  await store.init(root);
  const source = 'decisions.md';
  const lines = Array.from({ length: 1000 }, (_, n) => 'Component #' + n + ' validates revision ' + (10000+n));
  fs.writeFileSync(path.join(root,source),lines.join('\n'));
  let revision = 0;
  for (let n = 0; n < 1000; n++) {
    await store.remember(root, {id:'component-'+n,category:'architecture',title:'Component '+n,detail:lines[n],sources:[source]});
    const state = await store.checkpoint(root, {
      expectedRevision: revision, newTask: n%10 === 0, ...(n%10 === 0 ? {objective:'Upgrade group '+Math.floor(n/10)}:{}),
      summary:'Validated component '+n, nextStep:'Inspect component '+(n+1), checks:['Verified revision '+(10000+n)], status:'working',
    });
    assert.equal(state.state.revision,++revision);
  }
  const proj = JSON.parse(get('read','--section','all'));
  assert.equal(proj.project.facts.length,1000); assert.equal(proj.state.revision,1000);
  assert.equal(proj.state.objective,'Upgrade group 99');
  const tasks = JSON.parse(get('read','--section','tasks')); assert.equal(tasks.length,99);
  for (const t of [0,24,49,74,98]) {
    const archived = JSON.parse(get('read','--task',tasks[t].taskId));
    assert.equal(archived.summary,'Validated component '+(10*t+9));
  }
  const context = get('context').trimEnd(); assert(context.includes('Inspect component 1000') && context.length<=1800);
  for (const n of [0,1,42,500,999]) {
    const [result] = JSON.parse(get('search','--query','component-'+n)); assert.equal(result.id,'component-'+n);
    const fact = JSON.parse(get('read','--id','component-'+n)); assert.equal(fact.detail,lines[n]);
  }
  const journal = fs.readFileSync(path.join(root,'.mind','events.jsonl'),'utf8').trimEnd().split('\n');
  assert.equal(journal.length,2000);
  console.log(JSON.stringify({facts:proj.project.facts.length,archivedTasks:tasks.length,activeTasks:1,checkpoints:proj.state.revision,contextChars:context.length,journalEntries:journal.length,projectBytes:fs.statSync(path.join(root,'.mind','project.json')).size,journalBytes:fs.statSync(path.join(root,'.mind','events.jsonl')).size,elapsedSec:Math.round((performance.now()-start)/1000)}));
})().catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => fs.rmSync(root, { recursive: true, force: true }));
