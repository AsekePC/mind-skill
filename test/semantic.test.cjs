'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const store = require('../skills/mind-skill/lib/store.cjs');
const { semanticSearch } = require('../skills/mind-skill/lib/semantic.cjs');
const configured = process.env.MIND_SEMANTIC_PYTHON && process.env.MIND_SEMANTIC_MODEL;

test('requesting semantic search without an explicit Python path explains the required configuration', async () => {
  const saved = process.env.MIND_SEMANTIC_PYTHON;
  delete process.env.MIND_SEMANTIC_PYTHON;
  try {
    await assert.rejects(semanticSearch('.', 'payments'), /MIND_SEMANTIC_PYTHON/);
    process.env.MIND_SEMANTIC_PYTHON = 'relative-python';
    await assert.rejects(semanticSearch('.', 'payments'), /absolute MIND_SEMANTIC_PYTHON/);
  } finally {
    if (saved === undefined) delete process.env.MIND_SEMANTIC_PYTHON;
    else process.env.MIND_SEMANTIC_PYTHON = saved;
  }
});

test('installed MiniLM finds a paraphrase, reuses vectors across processes and invalidates edited facts', {
  skip: !configured && 'Set MIND_SEMANTIC_PYTHON and MIND_SEMANTIC_MODEL to exercise the local ONNX backend'
}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mind-semantic-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  await store.init(root);
  const invoice = { id: 'ledger-entry', title: 'Overdue invoices', detail: 'Customer bills remain unpaid.', category: 'workflow' };
  const database = { id: 'store-record', title: 'Database setup', detail: 'PostgreSQL indexes improve SQL queries.', category: 'database' };
  const inventory = { id: 'shelf-count', title: 'Warehouse bins', detail: 'Workers count the packages on each shelf.', category: 'workflow' };
  const first = await store.remember(root, invoice);
  await store.remember(root, database);
  await store.remember(root, inventory);
  const query = 'collecting outstanding payments';
  assert.equal(store.search(root, query).length, 0);
  assert.equal((await semanticSearch(root, query, 1))[0].id, invoice.id);
  assert.equal((await semanticSearch(root, database.id, 1))[0].id, database.id);
  const cache = path.join(root, '.mind/semantic-cache.sqlite');
  const inspect = script => {
    const result = spawnSync(process.env.MIND_SEMANTIC_PYTHON, ['-I', '-c',
      'import sqlite3,sys; db=sqlite3.connect(sys.argv[1]); ' + script, cache], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  assert.equal(inspect('print(db.execute("SELECT count(*) FROM mind_vectors WHERE length(vector)=1536").fetchone()[0])'), '3');
  // A second process must be able to answer without inserting or replacing any document vector.
  inspect(`db.execute("CREATE TRIGGER cached BEFORE INSERT ON mind_vectors BEGIN SELECT RAISE(ABORT, 'unexpected re-encoding'); END"); db.commit()`);
  const modulePath = require.resolve('../skills/mind-skill/lib/semantic.cjs');
  const other = spawnSync(process.execPath, ['-e',
    'require(process.argv[1]).semanticSearch(process.argv[2],process.argv[3],1).then(rows=>console.log(rows[0].id)).catch(e=>{console.error(e.message);process.exitCode=1})',
    modulePath, root, query], { encoding: 'utf8', timeout: 30000 });
  assert.equal(other.status, 0, other.stderr);
  assert.equal(other.stdout.trim(), invoice.id);
  inspect('db.execute("DROP TRIGGER cached"); db.commit()');
  await store.remember(root, { ...invoice, expectedFactHash: first.factHash, title: 'Cold weather', detail: 'Snow fell on the mountain.' });
  assert.equal((await semanticSearch(root, 'alpine winter snowfall', 1))[0].id, invoice.id);
  assert.equal(inspect('print(db.execute("SELECT count(*) FROM mind_vectors").fetchone()[0])'), '3');
});
