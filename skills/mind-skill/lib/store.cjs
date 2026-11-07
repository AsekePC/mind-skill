'use strict';
const crypto = require('node:crypto');
const { fs, path, hash, readJson, redact, privateBlock, atomicJson, lock, safeFile } = require('./io.cjs');
const { scan, evidence, factStatus } = require('./scan.cjs');
const { saveNote, workerUrl } = require('./claude-mem.cjs');
const VERSION = 1;
const at = () => new Date().toISOString();
function directory(root) {
  root = fs.realpathSync(root);
  const dir = path.join(root, '.mind');
  if (fs.existsSync(dir) && !fs.lstatSync(dir).isDirectory()) throw Error('.mind must be a real directory');
  return dir;
}
function read(root) {
  const dir = directory(root), config = readJson(safeFile(root, '.mind/config.json'));
  if (!config) throw Error('Mind is not initialized here; run mind-skill init');
  if (config.schemaVersion !== VERSION) throw Error('Unsupported Mind schema; do not overwrite newer memory');
  return { root, dir, config, project: readJson(safeFile(root, '.mind/project.json')), state: readJson(safeFile(root, '.mind/state.json')) };
}
function initialState() {
  return { schemaVersion: VERSION, revision: 0, taskId: null, objective: '', currentRequest: '', summary: '', nextStep: '',
    status: 'idle', decisions: [], blockers: [], files: [], checks: [], updatedAt: at() };
}
function appendEvent(dir, kind, state, extra = {}) {
  const event = { id: crypto.randomUUID(), at: at(), kind, revision: state.revision, taskId: state.taskId, ...extra };
  fs.appendFileSync(path.join(dir, 'events.jsonl'), JSON.stringify(event) + '\n', { mode: 0o600 }); return event;
}
async function init(root, { name, claudeMem = false } = {}) {
  root = fs.realpathSync(root); const dir = directory(root); fs.mkdirSync(dir, { recursive: true });
  const release = await lock(dir);
  try {
    const old = readJson(path.join(dir, 'config.json'));
    if (old) { if (old.schemaVersion !== VERSION) throw Error('Unsupported schema'); return read(root); }
    const result = scan(root);
    const config = { schemaVersion: VERSION, projectId: crypto.randomUUID(), name: name || path.basename(root),
      maxContextChars: 1800, reminderEveryPrompts: 12, storage: { sqlite: false }, mirror: { claudeMem, url: null }, capture: { requestLimit: 8192 } };
    const project = { schemaVersion: VERSION, revision: 1, name: config.name, purpose: '', architecture: [],
      facts: result.facts, commands: result.commands, map: result.map, updatedAt: at() };
    atomicJson(path.join(dir, 'project.json'), project); atomicJson(path.join(dir, 'state.json'), initialState());
    atomicJson(path.join(dir, 'config.json'), config);
    return read(root);
  } finally { release(); }
}
function comparable(value) { const { updatedAt, revision, ...data } = value; return JSON.stringify(data); }
function archiveTask(dir,state){
  if(!state?.taskId)return;
  const file=path.join(dir,'tasks',hash(state.taskId)+'.json');atomicJson(file,state);
  const indexFile=path.join(dir,'tasks/index.json'),index=readJson(indexFile,[]).filter(t=>t.taskId!==state.taskId);
  index.push({taskId:state.taskId,objective:state.objective,status:state.status,updatedAt:state.updatedAt});atomicJson(indexFile,index);
}
function tasks(root){return readJson(path.join(directory(root),'tasks/index.json'),[]);}
function task(root,id){const value=readJson(path.join(directory(root),'tasks',hash(String(id))+'.json'));if(!value)throw Error('Unknown archived task');return value;}
async function mutate(root, kind, update, { expectedRevision, expectedTaskId } = {}) {
  const dir = directory(root), release = await lock(dir);
  try {
    const current = read(root), state = structuredClone(current.state || initialState());
    if (expectedTaskId && state.taskId !== expectedTaskId) return { ...current, changed: false, superseded: true };
    if (expectedRevision !== undefined && state.revision !== expectedRevision) throw Error('Stale checkpoint revision; reread current state');
    const before = comparable(state); update(state, current);
    if (before === comparable(state)) return { ...current, changed: false };
    state.revision++; state.updatedAt = at();
    if(current.state.taskId&&current.state.taskId!==state.taskId)archiveTask(dir,current.state);
    atomicJson(path.join(dir, 'state.json'), state);
    const event = appendEvent(dir, kind, state, { objective: state.objective, summary: state.summary, nextStep: state.nextStep });
    const result = { ...current, state, changed: true, event };
    syncOptionalDatabase(result); return result;
  } finally { release(); }
}
function text(value, max, name) {
  if (typeof value !== 'string' || value.length > max) throw Error(`${name} must be text up to ${max} characters`);
  if (privateBlock(value)) throw Error('Private text is not recorded in a checkpoint'); return redact(value, max);
}
async function checkpoint(root, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('Expected a checkpoint object');
  const allowed=['objective','currentRequest','summary','nextStep','decisions','blockers','files','checks','status','newTask','taskId','expectedRevision'];
  if(Object.keys(patch).some(key=>!allowed.includes(key)))throw Error('Unknown checkpoint field');
  if(patch.newTask!==undefined&&typeof patch.newTask!=='boolean')throw Error('newTask must be a boolean');
  if(patch.expectedRevision!==undefined&&(!Number.isInteger(patch.expectedRevision)||patch.expectedRevision<0))throw Error('expectedRevision must be a nonnegative integer');
  return mutate(root, 'checkpoint', state => {
    if (patch.newTask) {
      if (!patch.objective) throw Error('A new task needs an objective');
      Object.assign(state, initialState(), { revision: state.revision, taskId: crypto.randomUUID() });
    }
    for (const key of ['objective', 'currentRequest', 'summary', 'nextStep']) if (patch[key] !== undefined) state[key] = text(patch[key], key === 'currentRequest' ? 8192 : 2048, key);
    for (const key of ['decisions', 'blockers', 'files', 'checks']) if (patch[key] !== undefined) {
      if (!Array.isArray(patch[key]) || patch[key].length > 30) throw Error(`${key} must be an array up to 30 entries`);
      state[key] = [...new Set(patch[key].map(value => text(value, 1000, key)))];
    }
    if (patch.status !== undefined) {
      if (!['idle', 'working', 'checkpoint', 'blocked', 'complete'].includes(patch.status)) throw Error('Invalid task status');
      state.status = patch.status;
      if (patch.status === 'complete' && patch.nextStep === undefined) state.nextStep = '';
    }
    if (state.objective && !state.taskId) state.taskId = crypto.randomUUID();
  }, { expectedRevision: patch.expectedRevision, expectedTaskId: patch.taskId });
}
async function remember(root, patch) {
  if (!patch || !/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(patch.id || '')) throw Error('Fact needs a stable id');
  const categories = ['architecture', 'stack', 'decision', 'database', 'workflow', 'constraint'];
  if (!categories.includes(patch.category)) throw Error('Invalid fact category');
  const dir = directory(root), release = await lock(dir);
  try {
    const current = read(root), project = current.project;
    const fact = { id: patch.id, category: patch.category, title: text(patch.title, 500, 'title'),
      detail: text(patch.detail, 32768, 'detail'), sources: (patch.sources || []).map(source => evidence(root, typeof source === 'string' ? source : source.path)),
      origin: patch.origin === 'user' ? 'user' : 'agent', updatedAt: at() };
    const index = project.facts.findIndex(f => f.id === fact.id);
    if (index >= 0) project.facts[index] = fact; else project.facts.push(fact);
    project.revision++; project.updatedAt = at(); atomicJson(path.join(dir, 'project.json'), project);
    const event = appendEvent(dir, 'fact', current.state, { factId: fact.id, category: fact.category });
    const result = { ...current, project, event }; syncOptionalDatabase(result); return fact;
  } finally { release(); }
}
async function refresh(root) {
  const dir = directory(root), release = await lock(dir);
  try {
    const current = read(root), result = scan(root), project = current.project;
    // Refresh scanner-owned facts only; agent-written architecture is never replaced by inference.
    project.facts = [...project.facts.filter(f => f.origin !== 'manifest'), ...result.facts];
    Object.assign(project, { map: result.map, commands: result.commands, revision: project.revision + 1, updatedAt: at() });
    atomicJson(path.join(dir, 'project.json'), project); syncOptionalDatabase({ ...current, project }); return project;
  } finally { release(); }
}
function events(root, limit = 20) {
  const file = safeFile(root, '.mind/events.jsonl');
  if (!fs.existsSync(file)) return [];
  const fd = fs.openSync(file, 'r'); let buffer;
  try {
    const size = fs.fstatSync(fd).size, count = Math.min(size, 512 * 1024); buffer = Buffer.alloc(count);
    fs.readSync(fd, buffer, 0, count, size - count);
  } finally { fs.closeSync(fd); }
  return buffer.toString('utf8').split(/\r?\n/).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } }).slice(-Math.max(1, Math.min(100, limit)));
}
function inspect(root, section = 'task') {
  const current = read(root);
  if (section === 'task') return current.state;
  if (section === 'map') return { map: current.project.map, commands: current.project.commands };
  if (section === 'events') return events(root);
  if (section === 'tasks') return tasks(root);
  if (section === 'all') return { project: current.project, state: current.state };
  const categories = { architecture: 'architecture', stack: 'stack', decisions: 'decision', database: 'database', workflow: 'workflow', constraints: 'constraint' };
  if (!categories[section]) throw Error('Unknown memory section');
  return current.project.facts.filter(f => f.category === categories[section]).map(f => ({ ...f, sourceStatus: factStatus(root, f) }));
}
function search(root, query, limit = 6) {
  const words = String(query).toLowerCase().match(/[\p{L}\p{N}_.-]+/gu) || [];
  if (!words.length) return [];
  const current = read(root);
  return current.project.facts.map(f => {
    const body = `${f.id} ${f.title} ${f.detail}`.toLowerCase();
    return { id: f.id, category: f.category, title: f.title, score: words.filter(word => body.includes(word)).length };
  }).filter(f => f.score).sort((a,b) => b.score - a.score).slice(0, Math.max(1,Math.min(20,limit)));
}
async function restore(root,bundle){
  const current=read(root);
  if(bundle?.schemaVersion!==VERSION||bundle.projectId!==current.config.projectId)throw Error('Import belongs to a different project or schema');
  if(!Array.isArray(bundle.project?.facts)||!bundle.state)throw Error('Import needs project facts and an explicit working-state export');
  const dir=directory(root),release=await lock(dir);
  try{
    const project=structuredClone(current.project);
    project.facts=bundle.project.facts.map(f=>{
      if(!/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(f.id||''))throw Error('Invalid fact id');
      return{id:f.id,category:text(f.category,30,'category'),title:text(f.title,500,'title'),detail:text(f.detail,32768,'detail'),
        origin:['manifest','agent','user'].includes(f.origin)?f.origin:'imported',updatedAt:at(),sources:(f.sources||[]).map(s=>{
          safeFile(root,s.path);if(!/^[a-f0-9]{64}$/.test(s.sha256))throw Error('Invalid source hash');return{path:s.path,sha256:s.sha256};
        })};
    });
    project.revision++;project.updatedAt=at();
    const state=initialState();
    for(const key of ['objective','currentRequest','summary','nextStep'])state[key]=text(bundle.state[key]||'',8192,key);
    for(const key of ['decisions','blockers','files','checks']){
      if(!Array.isArray(bundle.state[key])||bundle.state[key].length>30)throw Error('Invalid imported '+key);
      state[key]=bundle.state[key].map(v=>text(v,1000,key));
    }
    state.taskId=crypto.randomUUID();state.revision=(current.state.revision||0)+1;state.status=bundle.state.status==='complete'?'complete':'checkpoint';
    archiveTask(dir,current.state);
    atomicJson(path.join(dir,'project.json'),project);atomicJson(path.join(dir,'state.json'),state);
    const event=appendEvent(dir,'import',state,{restoredTaskId:bundle.state.taskId||null});
    syncOptionalDatabase({...current,project,state,event});return{project,state};
  }finally{release();}
}
function syncOptionalDatabase(current) {
  if (!current.config.storage?.sqlite) return;
  try { require('./sqlite.cjs').sync(current); }
  catch (error) { atomicJson(path.join(current.dir, 'outbox/sqlite.json'), { error: redact(error.message, 200), at: at(), pending: true }); }
}
function enqueueMirror(current) {
  if (!current.config.mirror?.claudeMem || !current.state.summary) return;
  const data = { projectId: current.config.projectId, taskId: current.state.taskId, objective: current.state.objective,
    summary: current.state.summary, nextStep: current.state.nextStep, checks: current.state.checks };
  const fingerprint = hash(JSON.stringify(data));
  const file = path.join(current.dir, 'outbox', `memory-${fingerprint}.json`);
  if (fs.existsSync(file + '.sent')) return;
  atomicJson(file, { title: 'Mind checkpoint: ' + current.state.objective.slice(0,90), text: redact(JSON.stringify(data), 16000),
    project: `mind:${current.config.projectId}`, metadata: { source: 'mind-skill', sourceFingerprint: fingerprint } });
}
async function flushMirror(root, { base, limit = 1 } = {}) {
  const current = read(root), folder = path.join(current.dir, 'outbox');
  if (!fs.existsSync(folder)) return { saved: 0, pending: 0 };
  let saved = 0;
  for (const file of fs.readdirSync(folder).filter(f => /^memory-[a-f0-9]+\.json$/.test(f))) {
    if (saved >= limit) break;
    const full = path.join(folder, file);
    try {
      await saveNote(base || current.config.mirror.url || workerUrl(), readJson(full));
      fs.renameSync(full, full + '.sent'); saved++;
    } catch (error) { return { saved, pending: true, error: redact(error.message, 150) }; }
  }
  return { saved, pending: fs.readdirSync(folder).filter(f => /^memory-.*\.json$/.test(f)).length };
}
module.exports = { VERSION, init, read, checkpoint, mutate, remember, refresh, inspect, search, events, tasks, task, restore, enqueueMirror, flushMirror, syncOptionalDatabase };
