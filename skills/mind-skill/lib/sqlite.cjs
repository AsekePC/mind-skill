'use strict';
const { fs, path, safeFile, readJson } = require('./io.cjs');
function sqlite() {
  try { return require('node:sqlite').DatabaseSync; }
  catch { throw Error('SQLite export needs Node 22.13+; file memory still works on Node 20'); }
}
function open(file) {
  const DatabaseSync = sqlite();
  const existing = fs.existsSync(file), db = new DatabaseSync(file);
  if (existing) {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
    if (tables.length && !tables.some(t=>t.name==='mind_documents')) { db.close(); throw Error('Refusing to write an unrelated database'); }
  }
  db.exec('PRAGMA busy_timeout=1000; CREATE TABLE IF NOT EXISTS mind_documents (id TEXT PRIMARY KEY, kind TEXT NOT NULL, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS mind_events (id TEXT PRIMARY KEY, body TEXT NOT NULL);');
  return db;
}
function write(db, current, eventList = []) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const put=db.prepare('INSERT INTO mind_documents(id,kind,body) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,body=excluded.body');
    put.run('project','project',JSON.stringify(current.project));put.run('task','task',JSON.stringify(current.state));
    for(const fact of current.project.facts)put.run('fact:'+fact.id,fact.category,JSON.stringify(fact));
    const add=db.prepare('INSERT OR IGNORE INTO mind_events(id,body) VALUES(?,?)');
    for(const event of eventList)add.run(event.id,JSON.stringify(event));
    db.exec('COMMIT');
  } catch(error) { db.exec('ROLLBACK');throw error; }
}
function sync(current) {
  const file = safeFile(current.root,'.mind/memory.sqlite'), db=open(file);
  try { write(db,current,current.event?[current.event]:[]); }
  finally { db.close(); }
  const pending=path.join(current.dir,'outbox/sqlite.json');if(fs.existsSync(pending))fs.unlinkSync(pending);
  return {file};
}
function exportDatabase(file,current,events=[]) {
  fs.mkdirSync(path.dirname(file),{recursive:true});const db=open(file);
  try { write(db,current,events);return{file,documents:db.prepare('SELECT count(*) AS count FROM mind_documents').get().count}; }
  finally{db.close();}
}
function readDatabase(file) {
  const DatabaseSync=sqlite(),db=new DatabaseSync(file,{readOnly:true});
  try { return db.prepare('SELECT id,kind,body FROM mind_documents').all().map(row=>({...row,body:JSON.parse(row.body)})); }
  finally { db.close(); }
}
module.exports={sync,exportDatabase,readDatabase};
