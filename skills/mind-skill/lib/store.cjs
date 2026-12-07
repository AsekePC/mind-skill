'use strict';
const crypto = require('node:crypto');
const { fs, path, hash, readJson, fileVersion, memoryFile, redact, privateBlock, atomicJson, lock, safeFile } = require('./io.cjs');
const { scan, evidence, factStatus, SENSITIVE } = require('./scan.cjs');
const { saveNote, workerUrl } = require('./claude-mem.cjs');
const VERSION = 1;
const FACT_ID = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
const FACT_HASH = /^[a-f0-9]{64}$/;
const CATEGORIES = ['architecture', 'stack', 'decision', 'database', 'workflow', 'constraint'];
const at = () => new Date().toISOString();
function directory(root) {
  root = fs.realpathSync(root);
  const dir = path.join(root, '.mind');
  if (fs.existsSync(dir) && !fs.lstatSync(dir).isDirectory()) throw Error('.mind must be a real directory');
  return dir;
}
function read(root, { lazyProject = false } = {}) {
  const dir = directory(root), config = readJson(memoryFile(dir, 'config.json'));
  if (!config) throw Error('Mind is not initialized here; run mind-skill init');
  if (config.schemaVersion !== VERSION) throw Error('Unsupported Mind schema; do not overwrite newer memory');
  const file = memoryFile(dir, 'project.json');
  const snapshot = { root, dir, config, state: readJson(memoryFile(dir, 'state.json')) };
  if (!lazyProject) return { ...snapshot, project: readJson(file) };
  // Unchanged lifecycle events need a version, not the entire fact archive.
  snapshot.projectFileVersion = fileVersion(file);
  let project;
  Object.defineProperty(snapshot, 'project', { enumerable: true, get() { return project ??= readJson(file); } });
  return snapshot;
}
function initialState() {
  return { schemaVersion: VERSION, revision: 0, taskId: null, objective: '', currentRequest: '', summary: '', nextStep: '',
    status: 'idle', decisions: [], blockers: [], files: [], checks: [], updatedAt: at() };
}
function appendEvent(dir, kind, state, extra = {}) {
  const event = { id: crypto.randomUUID(), at: at(), kind, revision: state.revision, taskId: state.taskId, ...extra };
  fs.appendFileSync(memoryFile(dir, 'events.jsonl'), JSON.stringify(event) + '\n', { mode: 0o600 }); return event;
}
async function init(root, { name, claudeMem = false } = {}) {
  root = fs.realpathSync(root); const dir = directory(root); fs.mkdirSync(dir, { recursive: true });
  const release = await lock(dir);
  try {
    const old = readJson(memoryFile(dir, 'config.json'));
    if (old) { if (old.schemaVersion !== VERSION) throw Error('Unsupported schema'); return read(root); }
    const result = scan(root);
    const config = { schemaVersion: VERSION, projectId: crypto.randomUUID(), name: name || path.basename(root),
      maxContextChars: 1800, reminderEveryPrompts: 12, storage: { sqlite: false }, mirror: { claudeMem, url: null }, capture: { requestLimit: 8192 } };
    const project = { schemaVersion: VERSION, revision: 1, name: config.name, purpose: '', architecture: [],
      facts: result.facts, commands: result.commands, map: result.map, updatedAt: at() };
    atomicJson(memoryFile(dir, 'project.json'), project); atomicJson(memoryFile(dir, 'state.json'), initialState());
    atomicJson(memoryFile(dir, 'config.json'), config);
    return read(root);
  } finally { release(); }
}
function comparable(value) { const { updatedAt, revision, ...data } = value; return JSON.stringify(data); }
function archiveTask(dir,state){
  if(!state?.taskId)return;
  const file=memoryFile(dir,'tasks',hash(state.taskId)+'.json');atomicJson(file,state);
  const indexFile=memoryFile(dir,'tasks/index.json'),index=readJson(indexFile,[]).filter(t=>t.taskId!==state.taskId);
  index.push({taskId:state.taskId,objective:state.objective,status:state.status,updatedAt:state.updatedAt});atomicJson(indexFile,index);
}
function tasks(root){return readJson(memoryFile(directory(root),'tasks/index.json'),[]);}
function task(root,id){const value=readJson(memoryFile(directory(root),'tasks',hash(String(id))+'.json'));if(!value)throw Error('Unknown archived task');return value;}
async function mutate(root, kind, update, { expectedRevision, expectedTaskId, lazyProject = false } = {}) {
  const dir = directory(root), release = await lock(dir);
  try {
    const current = read(root, { lazyProject }), state = structuredClone(current.state || initialState());
    if (expectedTaskId && state.taskId !== expectedTaskId) return Object.assign(current, { changed: false, superseded: true });
    if (expectedRevision !== undefined && state.revision !== expectedRevision) throw Error('Stale checkpoint revision; reread current state');
    const before = comparable(state); update(state, current);
    if (before === comparable(state)) return Object.assign(current, { changed: false });
    memoryFile(dir, 'events.jsonl');
    state.revision++; state.updatedAt = at();
    if(current.state.taskId&&current.state.taskId!==state.taskId)archiveTask(dir,current.state);
    atomicJson(memoryFile(dir, 'state.json'), state);
    const event = appendEvent(dir, kind, state, { objective: state.objective, summary: state.summary, nextStep: state.nextStep });
    const result = Object.assign(current, { state, changed: true, event });
    syncOptionalDatabase(result); return result;
  } finally { release(); }
}
function text(value, max, name) {
  if (typeof value !== 'string' || value.length > max) throw Error(`${name} must be text up to ${max} characters`);
  if (privateBlock(value)) throw Error('Private text is not recorded in memory');
  const clean = redact(value, Infinity);
  if (clean.length > max) throw Error(`${name} exceeds ${max} characters after redaction`);
  return clean;
}
async function checkpoint(root, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('Expected a checkpoint object');
  const allowed=['objective','currentRequest','summary','nextStep','decisions','blockers','files','checks','status','newTask','taskId','expectedRevision'];
  if(Object.keys(patch).some(key=>!allowed.includes(key)))throw Error('Unknown checkpoint field');
  if(patch.newTask!==undefined&&typeof patch.newTask!=='boolean')throw Error('newTask must be a boolean');
  if(patch.taskId!==undefined&&(typeof patch.taskId!=='string'||!patch.taskId.trim()))throw Error('taskId must be a nonempty string');
  if(patch.expectedRevision!==undefined&&(!Number.isInteger(patch.expectedRevision)||patch.expectedRevision<0))throw Error('expectedRevision must be a nonnegative integer');
  const result = await mutate(root, 'checkpoint', state => {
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
  if (result.superseded) throw Error('Stale checkpoint task ID; reread the current task');
  return result;
}
// Content-based, so older files and exported facts need no revision migration.
function factHash(fact) {
  const sources = (fact.sources || []).map(s => [s.path, s.sha256]).sort();
  return hash(JSON.stringify([fact.id, fact.category, fact.title, fact.detail, fact.origin, sources]));
}
function describeFact(root, fact) {
  return { ...fact, factHash: factHash(fact), sourceStatus: factStatus(root, fact) };
}
async function remember(root, patch) {
  if (typeof patch?.id !== 'string' || !FACT_ID.test(patch.id)) throw Error('Fact needs a stable id');
  if (!CATEGORIES.includes(patch.category)) throw Error('Invalid fact category');
  if (patch.expectedFactHash !== undefined && (typeof patch.expectedFactHash !== 'string' || !FACT_HASH.test(patch.expectedFactHash))) throw Error('Invalid expectedFactHash');
  if (patch.sources !== undefined && !Array.isArray(patch.sources)) throw Error('sources must be an array');
  if (patch.origin !== undefined && !['user', 'agent'].includes(patch.origin)) throw Error('Invalid fact origin');
  const dir = directory(root), release = await lock(dir);
  try {
    const current = read(root), project = current.project;
    const index = project.facts.findIndex(f => f.id === patch.id);
    const existing = project.facts[index];
    const fact = { id: patch.id, category: patch.category, title: text(patch.title, 500, 'title'),
      detail: text(patch.detail, 32768, 'detail'),
      sources: patch.sources === undefined ? existing?.sources || [] : patch.sources.map(source => evidence(root, typeof source === 'string' ? source : source.path)),
      origin: patch.origin || 'agent', updatedAt: at() };
    const previousHash = existing && factHash(existing), nextHash = factHash(fact);
    // Retrying the same content is harmless. Changed text defaults to attribution
    // to the writing agent, even when the earlier version was user-attributed.
    if (existing && (previousHash === nextHash || (!patch.origin && existing.origin !== fact.origin &&
        previousHash === factHash({ ...fact, origin: existing.origin })))) {
      return { ...existing, factHash: previousHash };
    }
    if (patch.expectedFactHash !== previousHash) {
      throw Error(`Fact conflict for ${patch.id}; read the fact and supply its current factHash as expectedFactHash to revise it`);
    }
    memoryFile(dir, 'events.jsonl');
    if (index >= 0) project.facts[index] = fact; else project.facts.push(fact);
    project.revision++; project.updatedAt = at(); atomicJson(memoryFile(dir, 'project.json'), project);
    const event = appendEvent(dir, 'fact', current.state, { factId: fact.id, category: fact.category });
    const result = { ...current, project, event }; syncOptionalDatabase(result); return { ...fact, factHash: nextHash };
  } finally { release(); }
}
async function refresh(root) {
  const dir = directory(root), release = await lock(dir);
  try {
    const current = read(root), result = scan(root), project = current.project;
    const curatedIds = new Set(project.facts.filter(f => f.origin !== 'manifest').map(f => f.id));
    const scanned = new Map(result.facts.filter(f => !curatedIds.has(f.id)).map(f => [f.id, f]));
    const facts = [];
    for (const old of project.facts) {
      if (old.origin !== 'manifest') facts.push(old);
      else if (scanned.has(old.id)) {
        const fresh = scanned.get(old.id);
        facts.push(factHash(fresh) === factHash(old) ? old : fresh);
        scanned.delete(old.id);
      }
    }
    facts.push(...scanned.values());
    if (facts.length === project.facts.length && facts.every((f, i) => f === project.facts[i])
        && JSON.stringify(project.commands) === JSON.stringify(result.commands)
        && JSON.stringify(project.map) === JSON.stringify(result.map)) return project;
    project.facts = facts;
    Object.assign(project, { map: result.map, commands: result.commands, revision: project.revision + 1, updatedAt: at() });
    atomicJson(memoryFile(dir, 'project.json'), project); syncOptionalDatabase({ ...current, project }); return project;
  } finally { release(); }
}
function events(root, limit = 20) {
  const file = memoryFile(directory(root), 'events.jsonl');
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
  return current.project.facts.filter(f => f.category === categories[section]).map(f => describeFact(root, f));
}
function search(root, query, limit = 6) {
  return require('./search.cjs').searchFacts(root, query, limit, () => read(root).project);
}
function importedFact(root, fact) {
  if (!fact || typeof fact.id !== 'string') throw Error('Invalid fact id');
  // Older scanners used the .NET project filename verbatim, including spaces.
  const dotnetName = fact.sources?.[0]?.path;
  const scannedDotnet = fact.origin === 'manifest' && typeof dotnetName === 'string'
    && !/[\\/]/.test(dotnetName) && /\.(csproj|fsproj|sln)$/i.test(dotnetName) && fact.id === 'dotnet-' + dotnetName;
  if (!FACT_ID.test(fact.id) && !scannedDotnet) throw Error('Invalid fact id');
  if (!CATEGORIES.includes(fact.category)) throw Error('Invalid imported fact category');
  if (fact.sources !== undefined && !Array.isArray(fact.sources)) throw Error('Invalid imported sources');
  const sources = (fact.sources || []).map(source => {
    if (typeof source?.path !== 'string') throw Error('Invalid imported source path');
    const relative = source.path.replace(/\\/g, '/');
    safeFile(root, relative);
    if (SENSITIVE.test(relative)) throw Error('Sensitive source paths are not indexed');
    if (typeof source.sha256 !== 'string' || !FACT_HASH.test(source.sha256)) throw Error('Invalid source hash');
    return { path: relative, sha256: source.sha256 };
  });
  return { id: fact.id, category: fact.category, title: text(fact.title, 500, 'title'), detail: text(fact.detail, 32768, 'detail'),
    origin: ['manifest', 'agent', 'user'].includes(fact.origin) ? fact.origin : 'imported', sources, updatedAt: at() };
}
function mergeFacts(local, incoming) {
  const byId = new Map();
  // Scans can recreate manifest facts. A curated record takes precedence, including in old exports containing both.
  for (const fact of [...local, ...incoming]) {
    const existing = byId.get(fact.id);
    if (!existing) byId.set(fact.id, fact);
    else if (fact.origin !== 'manifest' && factHash(existing) !== factHash(fact)) {
      if (existing.origin !== 'manifest') throw Error(`Import conflict for fact ${fact.id}; reconcile the two versions before importing`);
      byId.set(fact.id, fact);
    }
  }
  return [...byId.values()];
}
function taskData(state) {
  const { taskId, ...fields } = state;
  return comparable(fields);
}
async function restore(root, bundle) {
  const dir = directory(root), release = await lock(dir);
  try {
    const current = read(root);
    if (bundle?.schemaVersion !== VERSION || bundle.projectId !== current.config.projectId) throw Error('Import belongs to a different project or schema');
    if (!Array.isArray(bundle.project?.facts) || !bundle.state) throw Error('Import needs project facts and an explicit working-state export');
    const project = current.project;
    const facts = mergeFacts(project.facts, bundle.project.facts.map(fact => importedFact(root, fact)));
    const projectChanged = facts.length !== project.facts.length || facts.some((fact, i) => fact !== project.facts[i]);
    const state = initialState();
    for (const key of ['objective', 'currentRequest', 'summary', 'nextStep']) state[key] = text(bundle.state[key] ?? '', 8192, key);
    for (const key of ['decisions', 'blockers', 'files', 'checks']) {
      if (!Array.isArray(bundle.state[key]) || bundle.state[key].length > 30) throw Error('Invalid imported ' + key);
      state[key] = bundle.state[key].map(value => text(value, 1000, key));
    }
    if (!['idle', 'working', 'checkpoint', 'blocked', 'complete'].includes(bundle.state.status)) throw Error('Invalid imported task status');
    state.status = bundle.state.status;
    const stateChanged = taskData(state) !== taskData(current.state);
    if (!projectChanged && !stateChanged) return { project, state: current.state };
    memoryFile(dir, 'events.jsonl');
    if (projectChanged) {
      project.facts = facts;
      project.revision++;
      project.updatedAt = at();
      atomicJson(memoryFile(dir, 'project.json'), project);
    }
    if (stateChanged) {
      state.taskId = crypto.randomUUID();
      state.revision = current.state.revision + 1;
      archiveTask(dir, current.state);
      atomicJson(memoryFile(dir, 'state.json'), state);
    }
    const active = stateChanged ? state : current.state;
    const event = appendEvent(dir, 'import', active, { restoredTaskId: bundle.state.taskId || null });
    syncOptionalDatabase({ ...current, project, state: active, event });
    return { project, state: active };
  } finally { release(); }
}
function syncOptionalDatabase(current) {
  if (!current.config.storage?.sqlite) return;
  try { require('./sqlite.cjs').sync(current); }
  catch (error) { atomicJson(memoryFile(current.dir, 'outbox/sqlite.json'), { error: redact(error.message, 200), at: at(), pending: true }); }
}
function enqueueMirror(current) {
  if (!current.config.mirror?.claudeMem || !current.state.summary) return;
  const data = { projectId: current.config.projectId, taskId: current.state.taskId, objective: current.state.objective,
    summary: current.state.summary, nextStep: current.state.nextStep, checks: current.state.checks };
  const fingerprint = hash(JSON.stringify(data));
  const file = memoryFile(current.dir, 'outbox', `memory-${fingerprint}.json`);
  if (fs.existsSync(file + '.sent')) return;
  atomicJson(file, { title: 'Mind checkpoint: ' + current.state.objective.slice(0,90), text: redact(JSON.stringify(data), 16000),
    project: `mind:${current.config.projectId}`, metadata: { source: 'mind-skill', sourceFingerprint: fingerprint } });
}
async function flushMirror(root, { base, limit = 1 } = {}) {
  const current = read(root, { lazyProject: true }), folder = memoryFile(current.dir, 'outbox');
  if (!fs.existsSync(folder)) return { saved: 0, pending: 0 };
  let saved = 0;
  for (const file of fs.readdirSync(folder).filter(f => /^memory-[a-f0-9]+\.json$/.test(f))) {
    if (saved >= limit) break;
    const full = memoryFile(current.dir, 'outbox', file);
    try {
      await saveNote(base || current.config.mirror.url || workerUrl(), readJson(full));
      fs.renameSync(full, full + '.sent'); saved++;
    } catch (error) { return { saved, pending: true, error: redact(error.message, 150) }; }
  }
  return { saved, pending: fs.readdirSync(folder).filter(f => /^memory-.*\.json$/.test(f)).length };
}
module.exports = { VERSION, init, read, checkpoint, mutate, remember, refresh, describeFact, inspect, search, events, tasks, task, restore, enqueueMirror, flushMirror, syncOptionalDatabase };
