'use strict';

const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { fs, path, memoryFile } = require('./io.cjs');
const store = require('./store.cjs');

function absoluteSetting(name) {
  const value = process.env[name];
  if (!value || !path.isAbsolute(value)) throw Error(`Offline semantic search requires an absolute ${name} path`);
  return value;
}

let worker;
let queue = Promise.resolve();

// One worker per Node process. Unreferenced pipes let short-lived CLI callers exit
// immediately; closing the parent closes stdin and ends the Python loop.
function openWorker(python, model, profile) {
  const script = path.join(__dirname, '../scripts/semantic_search.py');
  const child = spawn(python, ['-I', '-B', '-u', script, model, profile], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const lines = readline.createInterface({ input: child.stdout });
  child.unref();
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream.unref();
  let waiting, idle, diagnostic = '';
  const handle = { python, model, profile, close, query };
  function close() {
    clearTimeout(idle);
    if (worker === handle) worker = undefined;
    child.kill();
  }
  function finish(error, rows) {
    if (!waiting) return;
    const { resolve, reject, timeout } = waiting;
    waiting = undefined;
    clearTimeout(timeout);
    if (error) reject(error);
    else resolve(rows);
  }
  child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk.toString()).slice(-1000); });
  child.on('error', err => { close(); finish(Error('Cannot start semantic Python: ' + err.message)); });
  child.on('close', code => { close(); finish(Error(diagnostic.trim() || `Semantic worker exited (${code})`)); });
  child.stdin.on('error', err => { close(); finish(err); });
  lines.on('line', line => {
    try {
      const reply = JSON.parse(line);
      if (reply.error) finish(Error(reply.error));
      else if (Array.isArray(reply.rows)) finish(null, reply.rows);
      else throw Error('Invalid semantic search response');
    } catch (error) { close(); finish(error); }
  });
  async function query(payload) {
    clearTimeout(idle);
    try {
      return await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { close(); finish(Error('Offline semantic search timed out')); }, 180000);
        waiting = { resolve, reject, timeout };
        child.stdin.write(JSON.stringify(payload) + '\n');
      });
    } finally {
      idle = setTimeout(close, 30000);
      idle.unref();
    }
  }
  return handle;
}

async function search(root, query, limit) {
  const python = absoluteSetting('MIND_SEMANTIC_PYTHON'), model = absoluteSetting('MIND_SEMANTIC_MODEL');
  const profile = process.env.MIND_SEMANTIC_PROFILE || 'all-MiniLM-L6-v2';
  if (!['all-MiniLM-L6-v2', 'multilingual-e5-small'].includes(profile)) throw Error('Unknown MIND_SEMANTIC_PROFILE');
  if (!fs.existsSync(path.join(model, 'tokenizer.json')) || !fs.existsSync(path.join(model, 'model.onnx'))) {
    throw Error('MIND_SEMANTIC_MODEL must contain tokenizer.json and model.onnx for ' + profile);
  }
  if (typeof query !== 'string' || query.length > 1024) throw Error('Semantic query must be text up to 1024 characters');
  if (!query.trim()) return [];
  const count = Math.max(1, Math.min(20, Number.isInteger(limit) ? limit : 6));
  const dir = path.join(fs.realpathSync(root), '.mind');
  const cacheName = profile === 'multilingual-e5-small' ? 'semantic-cache-e5.sqlite' : 'semantic-cache.sqlite';
  const project = memoryFile(dir, 'project.json'), cache = memoryFile(dir, cacheName);
  for (const suffix of ['-journal', '-wal', '-shm']) memoryFile(dir, cacheName + suffix);
  const lexical = store.search(root, query, 20);
  if (worker && (worker.python !== python || worker.model !== model || worker.profile !== profile)) worker.close();
  if (!worker) worker = openWorker(python, model, profile);
  const dense = await worker.query({ project, cache, query });
  const ranked = new Map(dense.map(row => [row.id, { id: row.id, title: row.title, category: row.category, score: 0.75 * Math.max(0, row.score) }]));
  const maxLexical = Math.max(1, ...lexical.map(row => row.score));
  for (const { id, title, category, score } of lexical) {
    const item = ranked.get(id) || { id, title, category, score: 0 };
    item.score += 0.25 * score / maxLexical;
    ranked.set(id, item);
  }
  // Exact fact IDs retain their direct lookup semantics.
  const normalized = query.trim().normalize('NFKC').toLowerCase();
  const exact = id => Number(id.normalize('NFKC').toLowerCase() === normalized);
  return [...ranked.values()].sort((a, b) => exact(b.id) - exact(a.id) || b.score - a.score || a.id.localeCompare(b.id, 'en'))
    .slice(0, count).map(row => ({ ...row, score: Number(row.score.toFixed(4)) }));
}

function semanticSearch(root, query, limit = 6) {
  const result = queue.then(() => search(root, query, limit));
  queue = result.catch(() => {});
  return result;
}
module.exports = { semanticSearch };
