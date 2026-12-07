'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw new Error(`Cannot read ${path.basename(file)}: ${error.message}`); }
}
function fileVersion(file) {
  const stat = fs.statSync(file, { bigint: true });
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}
function within(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return !rel || !rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel);
}
function privateBlock(value) { return /<private(?:\s|>)/i.test(String(value)); }
function redact(value, limit = 8192) {
  return String(value ?? '')
    .replace(/<private\b[^>]*>[\s\S]*?(?:<\/private>|$)/gi, '[private]')
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, '[redacted key]')
    .replace(/\b(?:sk-(?:proj-)?|gh[pousr]_)[A-Za-z0-9_-]{12,}\b/g, '[redacted token]')
    .replace(/\bBearer\s+[A-Za-z0-9_.~+\/-]{8,}=*/gi, 'Bearer [redacted]')
    .replace(/\b(api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret|authorization)\b(["']?\s*[=:]\s*)(["']?)[^\s,"';]+\3/gi, '$1$2[redacted]')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').slice(0, limit);
}
function short(value, size) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (size < 4) return text.slice(0, Math.max(0, size));
  if (text.length <= size) return text;
  const tail = Math.min(90, Math.floor(size / 4));
  return text.slice(0, size - tail - 3) + ' … ' + text.slice(-tail);
}
function safeFile(root, relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative)) throw Error('Expected a relative project path');
  const file = path.resolve(root, relative);
  if (!within(file, root)) throw Error('Path escapes project');
  if (fs.existsSync(file) && !within(fs.realpathSync(file), fs.realpathSync(root))) throw Error('External symlink is not allowed');
  return file;
}
// Project memory is private data. A link inside it may point at a skill,
// an instruction file or another project's state, even when it stays under root.
function memoryFile(dir, ...parts) {
  const target = path.join(dir, ...parts);
  if (!within(target, dir)) throw Error('Invalid memory path');
  let current = dir;
  const names = path.relative(dir, target).split(path.sep).filter(Boolean);
  for (let i = 0; i <= names.length; i++) {
    if (i) current = path.join(current, names[i - 1]);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1)) throw Error('Mind preserved a linked memory path: ' + path.basename(current));
    if (i < names.length ? !stat.isDirectory() : !stat.isFile() && !stat.isDirectory()) throw Error('Invalid memory path: ' + path.basename(current));
  }
  return target;
}
function atomicJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temp, file);
}
async function lock(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = memoryFile(dir, 'write.lock');
  for (let i = 0; i < 150; i++) {
    try {
      const fd = fs.openSync(file, 'wx', 0o600), owner=JSON.stringify({pid:process.pid,token:crypto.randomUUID()});
      fs.writeFileSync(fd,owner);
      return () => { fs.closeSync(fd); try{if(fs.readFileSync(file,'utf8')===owner)fs.unlinkSync(file);}catch(error){if(error.code!=='ENOENT')throw error;} };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        if(Date.now()-fs.statSync(file).mtimeMs>30000){
          const before=fs.readFileSync(file,'utf8');let alive=false;
          try{const owner=JSON.parse(before);if(owner.pid){try{process.kill(owner.pid,0);alive=true;}catch(error){alive=error.code==='EPERM';}}}catch{}
          if(!alive&&fs.readFileSync(file,'utf8')===before)fs.unlinkSync(file);
        }
      }
      catch (missing) { if (missing.code !== 'ENOENT') throw missing; }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
  throw Error('Mind state is busy; retry the checkpoint');
}
function findRoot(start) {
  let dir = fs.realpathSync(start);
  while (true) {
    if (fs.existsSync(path.join(dir, '.mind/config.json'))) return dir;
    const parent = path.dirname(dir); if (parent === dir) return null; dir = parent;
  }
}
module.exports = { fs, path, hash, readJson, fileVersion, within, privateBlock, redact, short, safeFile, memoryFile, atomicJson, lock, findRoot };
