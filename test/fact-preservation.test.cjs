'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../skills/mind-skill/lib/store.cjs');
const { atomicJson, lock } = require('../skills/mind-skill/lib/io.cjs');

async function fixture(t, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mind-facts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(root, name), content);
  await store.init(root);
  return root;
}
const fact = { id: 'db-owner', category: 'architecture', title: 'Persistence owner', detail: 'Accounts owns the DB.' };
function bundle(root) {
  const { config, state, project } = store.read(root);
  return { schemaVersion: 1, projectId: config.projectId, project, state };
}
const projectBytes = root => fs.readFileSync(path.join(root, '.mind/project.json'), 'utf8');

test('an identical remember is a no-op and concurrent revisions require the observed fact', async t => {
  const root = await fixture(t);
  const first = await store.remember(root, fact);
  const before = projectBytes(root);
  assert.equal((await store.remember(root, fact)).factHash, first.factHash);
  assert.equal(projectBytes(root), before);
  assert.equal(store.events(root).length, 1);
  assert.equal(store.inspect(root, 'architecture')[0].factHash, first.factHash);
  await assert.rejects(store.remember(root, { ...fact, detail: 'New owner' }), /expectedFactHash/);
  await assert.rejects(store.remember(root, { ...fact, id: 'typo', expectedFactHash: first.factHash }), /conflict/);
  const edits = ['A', 'B'].map(detail => store.remember(root, { ...fact, detail, expectedFactHash: first.factHash }));
  const results = await Promise.allSettled(edits);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.match(results.find(r => r.status === 'rejected').reason.message, /conflict/);
  const winner = results.find(r => r.status === 'fulfilled').value;
  assert.notEqual(winner.factHash, first.factHash);
  const retry = await store.remember(root, { ...fact, detail: winner.detail, expectedFactHash: first.factHash });
  assert.equal(retry.factHash, winner.factHash);
  assert.equal(store.events(root).length, 2);
});

test('editing text retains source evidence and leaves a changed source stale until explicitly rechecked', async t => {
  const root = await fixture(t, { 'db.txt': 'v1' });
  const first = await store.remember(root, { ...fact, origin: 'user', sources: ['db.txt'] });
  assert.equal((await store.remember(root, fact)).origin, 'user');
  fs.writeFileSync(path.join(root, 'db.txt'), 'v2');
  const edit = { ...fact, detail: 'Clarified owner', expectedFactHash: first.factHash };
  const changed = await store.remember(root, edit);
  assert.equal(changed.origin, 'agent');
  assert.deepEqual(changed.sources, first.sources);
  assert.equal(store.inspect(root, 'architecture')[0].sourceStatus[0].stale, true);
  const checked = await store.remember(root, { ...edit, expectedFactHash: changed.factHash, sources: ['db.txt'] });
  assert.notEqual(checked.factHash, changed.factHash);
  assert.equal(store.inspect(root, 'architecture')[0].sourceStatus[0].stale, false);
});

test('unchanged scans keep the project revision and old manifest collisions retain the curated version', async t => {
  const root = await fixture(t, { 'package.json': '{"name":"stable"}' });
  const original = store.read(root).project;
  const manifest = original.facts[0];
  assert.equal((await store.refresh(root)).revision, original.revision);
  // This layout comes from editing a manifest-owned ID and rescanning with v0.1.
  const curated = { ...fact, id: manifest.id, origin: 'agent', sources: [], updatedAt: original.updatedAt };
  original.facts = [curated, manifest];
  atomicJson(path.join(root, '.mind/project.json'), original);
  const cleaned = await store.refresh(root);
  assert.deepEqual(cleaned.facts, [curated]);
  assert.deepEqual(await store.refresh(root), cleaned);
  assert.equal(store.inspect(root, 'architecture')[0].factHash.length, 64);
});

test('import merges destination facts and an identical import does not re-archive the active task', async t => {
  const root = await fixture(t);
  await store.remember(root, fact);
  await store.checkpoint(root, { objective: 'Original task', nextStep: 'Check source', status: 'blocked' });
  const snapshot = bundle(root);
  await store.remember(root, { ...fact, id: 'new-local' });
  const { state: newer } = await store.checkpoint(root, { objective: 'Local progress', nextStep: 'Run tests', status: 'working' });
  const first = await store.restore(root, snapshot);
  assert.equal(first.state.status, 'blocked');
  assert.equal(store.task(root, newer.taskId).nextStep, 'Run tests');
  assert.deepEqual(first.project.facts.map(f => f.id), ['db-owner', 'new-local']);
  const count = store.events(root).length;
  assert.deepEqual(await store.restore(root, snapshot), first);
  assert.equal(store.events(root).length, count);
});

test('conflicting imports preserve the active task, local facts and archive before writing anything', async t => {
  const root = await fixture(t);
  await store.remember(root, fact);
  const snapshot = bundle(root);
  snapshot.project.facts.unshift({ ...snapshot.project.facts[0], id: 'would-be-new' });
  snapshot.project.facts[1].detail = 'Divergent claim';
  snapshot.state.objective = 'Imported task';
  const before = store.read(root);
  await assert.rejects(store.restore(root, snapshot), /Import conflict for fact db-owner/);
  assert.deepEqual(store.read(root), before);
  assert.deepEqual(store.tasks(root), []);
  assert.equal(store.events(root).length, 1);
});

test('an import waits for the current writer before taking the destination snapshot', async t => {
  const root = await fixture(t);
  const snapshot = bundle(root);
  const { project, dir } = store.read(root);
  const release = await lock(dir);
  const restore = store.restore(root, snapshot);
  try {
    project.facts.push({ ...fact, sources: [], origin: 'agent', updatedAt: new Date().toISOString() });
    project.revision++;
    atomicJson(path.join(dir, 'project.json'), project);
  } finally { release(); }
  await restore;
  assert.equal(store.inspect(root, 'architecture')[0].detail, fact.detail);
});

test('a v1 export containing a .NET project filename with spaces round-trips', async t => {
  const root = await fixture(t, { 'Core Service.csproj': '<Project />' });
  const snapshot = bundle(root);
  assert.equal(snapshot.project.facts[0].id, 'dotnet-Core Service.csproj');
  assert.deepEqual((await store.restore(root, snapshot)).project, snapshot.project);
});

test('an explicit checkpoint with the previous task ID reports a conflict', async t => {
  const root = await fixture(t);
  const { state: first } = await store.checkpoint(root, { objective: 'First' });
  const { state: second } = await store.checkpoint(root, { newTask: true, objective: 'Second' });
  await assert.rejects(store.checkpoint(root, { taskId: first.taskId, summary: 'Late result' }), /Stale checkpoint task ID/);
  assert.deepEqual(store.read(root).state, second);
});
