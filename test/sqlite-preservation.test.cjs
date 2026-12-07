'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const store = require('../skills/mind-skill/lib/store.cjs');
const mirror = require('../skills/mind-skill/lib/sqlite.cjs');
let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); } catch {}
const options = { skip: !DatabaseSync };

async function project(t, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mind-sqlite-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(root, name), body);
  await store.init(root);
  return root;
}

function eventIds(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare('SELECT id FROM mind_events ORDER BY rowid').all().map(row => row.id); }
  finally { db.close(); }
}

test('SQLite mirror replays old and missed events, removes retired facts and skips unchanged project reads', options, async t => {
  const root = await project(t, { 'package.json': '{"name":"old-package"}' });
  const initial = await store.checkpoint(root, { objective: 'Earlier checkpoint' });
  const { file } = mirror.sync(initial);
  assert.ok(eventIds(file).includes(initial.event.id));
  const token = 'архитектура🚀'.repeat(40);
  const events = Array.from({ length: 180 }, (_, i) => ({ id: 'gap-' + i, summary: token }));
  const journal = path.join(root, '.mind/events.jsonl');
  fs.appendFileSync(journal, events.map(event => JSON.stringify(event) + '\n').join(''));
  const latest = await store.checkpoint(root, { nextStep: 'Resume' });
  const unchangedProject = Object.defineProperty({ ...latest }, 'project', {
    get() { throw Error('Unchanged project should not be loaded by a task-only sync'); }
  });
  mirror.sync(unchangedProject);
  const ids = eventIds(file);
  assert.deepEqual(ids.slice(-181), [...events.map(event => event.id), latest.event.id]);
  const reopened = new DatabaseSync(file, { readOnly: true });
  try { assert.equal(JSON.parse(reopened.prepare('SELECT body FROM mind_events WHERE id=?').get('gap-70').body).summary, token); }
  finally { reopened.close(); }
  mirror.sync(unchangedProject);
  assert.deepEqual(eventIds(file), ids);
  fs.unlinkSync(path.join(root, 'package.json'));
  await store.refresh(root);
  mirror.sync(store.read(root));
  assert.ok(!mirror.readDatabase(file).some(row => row.id === 'fact:node-package'));
});

test('re-export replaces the selected event window and refuses a different known project', options, async t => {
  const root = await project(t, { 'go.mod': 'module example' });
  const other = await project(t);
  const file = path.join(root, 'out.sqlite');
  const first = await store.checkpoint(root, { objective: 'First' });
  const second = await store.checkpoint(root, { nextStep: 'Second' });
  mirror.exportDatabase(file, second, [first.event, second.event]);
  fs.unlinkSync(path.join(root, 'go.mod'));
  await store.refresh(root);
  mirror.exportDatabase(file, store.read(root), [second.event]);
  assert.deepEqual(eventIds(file), [second.event.id]);
  assert.ok(!mirror.readDatabase(file).some(row => row.id === 'fact:go-module'));
  assert.throws(() => mirror.exportDatabase(file, store.read(other)), /different project/);
  assert.deepEqual(eventIds(file), [second.event.id]);
  const live = mirror.sync(store.read(root)).file;
  assert.throws(() => mirror.exportDatabase(live, store.read(root), []), /live SQLite mirror/);
});

test('an existing pre-metadata mirror reconciles stale documents and events atomically', options, async t => {
  const root = await project(t);
  const current = await store.checkpoint(root, { objective: 'Canonical state' });
  const file = path.join(root, '.mind/memory.sqlite');
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE mind_documents (id TEXT PRIMARY KEY, kind TEXT NOT NULL, body TEXT NOT NULL);
    CREATE TABLE mind_events (id TEXT PRIMARY KEY, body TEXT NOT NULL);
    INSERT INTO mind_documents VALUES ('fact:retired','stack','{}');
    INSERT INTO mind_events VALUES ('retired','{}');
  `);
  old.close();
  mirror.sync(current);
  assert.ok(!mirror.readDatabase(file).some(row => row.id === 'fact:retired'));
  assert.deepEqual(eventIds(file), store.events(root, 100).map(event => event.id));

  const journal = path.join(root, '.mind/events.jsonl');
  const original = fs.readFileSync(journal);
  fs.appendFileSync(journal, '{"id":"new"}\ninvalid JSON\n');
  assert.throws(() => mirror.sync(current), SyntaxError);
  assert.ok(!eventIds(file).includes('new'));
  fs.writeFileSync(journal, original);
  fs.appendFileSync(journal, '{"id":"new"}\n');
  mirror.sync(current);
  assert.ok(eventIds(file).includes('new'));
});

test('linked SQLite sidecar is preserved before opening the database', options, async t => {
  const root = await project(t);
  const guard = path.join(root, 'preserve-this-file');
  fs.writeFileSync(guard, 'shared data');
  fs.linkSync(guard, path.join(root, '.mind/memory.sqlite-journal'));
  assert.throws(() => mirror.sync(store.read(root)), /linked memory path/);
  assert.equal(fs.readFileSync(guard, 'utf8'), 'shared data');
  assert.equal(fs.existsSync(path.join(root, '.mind/memory.sqlite')), false);
});
