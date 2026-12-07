'use strict';
const { fs, path, fileVersion, memoryFile } = require('./io.cjs');

function sqlite() {
  try { return require('node:sqlite').DatabaseSync; }
  catch { throw Error('SQLite export needs Node 22.13+; file memory still works on Node 20'); }
}

function open(file) {
  const DatabaseSync = sqlite();
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=1000');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
    if (tables.length && !tables.some(t => t.name === 'mind_documents')) throw Error('Refusing to write an unrelated database');
    db.exec(`
      CREATE TABLE IF NOT EXISTS mind_documents (id TEXT PRIMARY KEY, kind TEXT NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS mind_events (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS mind_snapshot (
        id INTEGER PRIMARY KEY CHECK(id=1), project_id TEXT NOT NULL, project_version TEXT,
        journal_key TEXT, journal_offset INTEGER NOT NULL
      )
    `);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function replaceProject(db, put, project) {
  put.run('project', 'project', JSON.stringify(project));
  const remaining = new Set(db.prepare("SELECT id FROM mind_documents WHERE id LIKE 'fact:%'").all().map(row => row.id));
  for (const fact of project.facts) {
    const id = 'fact:' + fact.id;
    put.run(id, fact.category, JSON.stringify(fact));
    remaining.delete(id);
  }
  const remove = db.prepare('DELETE FROM mind_documents WHERE id=?');
  for (const id of remaining) remove.run(id);
}

// Store the offset in the same SQL transaction as the corresponding events.
// On a new mirror or after an outage the canonical JSONL can be replayed in chunks.
function syncJournal(db, dir, last, add) {
  const journal = memoryFile(dir, 'events.jsonl');
  const fd = fs.existsSync(journal) ? fs.openSync(journal, 'r') : null;
  try {
    const stat = fd === null ? null : fs.fstatSync(fd, { bigint: true });
    const key = stat ? stat.dev + ':' + stat.ino : '';
    const size = stat ? Number(stat.size) : 0;
    let offset = last?.journal_offset ?? 0;
    if (!last || key !== last.journal_key || size < offset) {
      db.exec('DELETE FROM mind_events');
      offset = 0;
    }
    if (offset === size) return { key, offset };
    const block = Buffer.allocUnsafe(Math.min(64 * 1024, size - offset));
    let carry = Buffer.alloc(0);
    let position = offset;
    while (position < size) {
      const count = fs.readSync(fd, block, 0, Math.min(block.length, size - position), position);
      if (!count) break;
      position += count;
      const bytes = Buffer.concat([carry, block.subarray(0, count)]);
      let start = 0;
      for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10, start)) {
        const line = bytes.toString('utf8', start, end).trim();
        if (line) {
          const event = JSON.parse(line);
          if (typeof event.id !== 'string') throw Error('Invalid event in Mind journal');
          add.run(event.id, line);
        }
        start = end + 1;
      }
      carry = bytes.subarray(start);
      if (carry.length > 1024 * 1024) throw Error('Mind journal record exceeds 1 MiB');
      offset = position - carry.length;
    }
    return { key, offset };
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

function write(db, current, snapshotEvents) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const last = db.prepare('SELECT * FROM mind_snapshot WHERE id=1').get();
    if (last && last.project_id !== current.config.projectId) throw Error('SQLite file belongs to a different project; use a separate output file');
    const put = db.prepare(`INSERT INTO mind_documents(id,kind,body) VALUES(?,?,?)
      ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,body=excluded.body
      WHERE kind<>excluded.kind OR body<>excluded.body`);
    const isExport = snapshotEvents !== undefined;
    const projectVersion = isExport ? null : current.projectFileVersion ?? fileVersion(memoryFile(current.dir, 'project.json'));
    if (isExport || !last || last.project_version !== projectVersion) {
      replaceProject(db, put, current.project);
    }
    put.run('task', 'task', JSON.stringify(current.state));
    const add = db.prepare('INSERT OR IGNORE INTO mind_events(id,body) VALUES(?,?)');
    let journal = { key: null, offset: 0 };
    if (isExport) {
      db.exec('DELETE FROM mind_events');
      for (const event of snapshotEvents) add.run(event.id, JSON.stringify(event));
    } else {
      journal = syncJournal(db, current.dir, last, add);
    }
    db.prepare('INSERT OR REPLACE INTO mind_snapshot VALUES (1,?,?,?,?)').run(
      current.config.projectId, projectVersion, journal.key, journal.offset);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function sync(current) {
  const file = memoryFile(current.dir, 'memory.sqlite');
  for (const suffix of ['-journal', '-wal', '-shm']) memoryFile(current.dir, 'memory.sqlite' + suffix);
  const db = open(file);
  try { write(db, current); }
  finally { db.close(); }
  const pending = memoryFile(current.dir, 'outbox', 'sqlite.json');
  if (fs.existsSync(pending)) fs.unlinkSync(pending);
  return { file };
}

function exportDatabase(file, current, events = []) {
  const mirror = path.resolve(current.root, '.mind/memory.sqlite');
  const live = fs.statSync(mirror, { throwIfNoEntry: false, bigint: true });
  const dest = fs.statSync(file, { throwIfNoEntry: false, bigint: true });
  if (path.resolve(file) === mirror || (live && dest && live.dev === dest.dev && live.ino === dest.ino)) {
    throw Error('Use a separate output file for export; this path is the live SQLite mirror');
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = open(file);
  try {
    write(db, current, events);
    return { file, documents: db.prepare('SELECT count(*) AS count FROM mind_documents').get().count };
  } finally { db.close(); }
}

function readDatabase(file) {
  const DatabaseSync = sqlite(), db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare('SELECT id,kind,body FROM mind_documents').all().map(row => ({ ...row, body: JSON.parse(row.body) }));
  } finally { db.close(); }
}
module.exports = { sync, exportDatabase, readDatabase };
