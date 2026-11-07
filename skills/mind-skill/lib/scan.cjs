'use strict';
const { fs, path, readJson, safeFile, hash, redact } = require('./io.cjs');
const IGNORED = new Set(['.git', '.mind', '.local', 'node_modules', 'vendor', '.venv', 'venv', '__pycache__', 'dist', 'build', 'coverage', '.next']);
const SENSITIVE = /(?:^|\/)(?:\.env(?:\..*)?|\.ssh|\.aws|credentials(?:\..*)?|id_rsa|id_ed25519)(?:\/|$)|\.(?:pem|p12|pfx)$/i;
function evidence(root, relative) {
  const normalized = relative.replace(/\\/g, '/');
  if (SENSITIVE.test(normalized)) throw Error('Sensitive source paths are not indexed');
  const file = safeFile(root, normalized), info = fs.statSync(file);
  if (!info.isFile() || info.size > 4 * 1024 * 1024) throw Error('Source must be a file below 4 MB');
  return { path: normalized, sha256: hash(fs.readFileSync(file)) };
}
function scan(root) {
  const facts = [], commands = {}, sources = [];
  const add = (id, category, title, detail, file) => {
    if(detail.length>32768)throw Error(`${file} exceeds the automatic fact limit; record selected facts explicitly`);
    const source = evidence(root, file); sources.push(source);
    facts.push({ id, category, title: redact(title, 500), detail: redact(detail, 32768), sources: [source], origin: 'manifest', updatedAt: new Date().toISOString() });
  };
  const packageFile = path.join(root, 'package.json');
  if (fs.existsSync(packageFile)) {
    const pkg = readJson(packageFile);
    add('node-package', 'stack', 'Node.js package', JSON.stringify({ name: pkg.name, type: pkg.type || 'commonjs', engines: pkg.engines || {}, dependencies: pkg.dependencies || {}, devDependencies: pkg.devDependencies || {} }), 'package.json');
    for (const [name, command] of Object.entries(pkg.scripts || {})) commands[name] = redact(String(command), 1000);
  }
  const files = fs.readdirSync(root, { withFileTypes: true }).filter(e => !IGNORED.has(e.name) && !e.isSymbolicLink());
  const manifests = [
    ['pyproject.toml', 'python-project', 'Python project'], ['requirements.txt', 'python-requirements', 'Python requirements'],
    ['go.mod', 'go-module', 'Go module'], ['Cargo.toml', 'rust-package', 'Rust package'],
    ['composer.json', 'php-package', 'PHP package'], ['pom.xml', 'java-project', 'Java project'],
    ['build.gradle', 'gradle-project', 'Gradle project'], ['Gemfile', 'ruby-project', 'Ruby project'],
    ['Dockerfile', 'container', 'Container build'], ['compose.yaml', 'compose', 'Compose services'],
    ['docker-compose.yml', 'docker-compose', 'Compose services']
  ];
  for (const [file, id, title] of manifests) if (fs.existsSync(path.join(root, file))) {
    const stat = fs.statSync(path.join(root, file));
    if (stat.size > 32768) throw Error(`${file} is too large for automatic indexing; record selected facts explicitly`);
    add(id, 'stack', title, fs.readFileSync(safeFile(root, file), 'utf8'), file);
  }
  for (const entry of files.filter(e => /\.(?:csproj|fsproj|sln)$/.test(e.name))) {
    if (fs.statSync(path.join(root, entry.name)).size <= 32768) add('dotnet-' + entry.name, 'stack', '.NET project', fs.readFileSync(safeFile(root, entry.name), 'utf8'), entry.name);
  }
  const map = files.filter(e => !SENSITIVE.test(e.name)).slice(0, 60).map(e => ({ path: e.name + (e.isDirectory() ? '/' : ''), kind: e.isDirectory() ? 'directory' : 'file' }));
  return { facts, commands, map, scannedSources: [...new Map(sources.map(s => [s.path, s])).values()] };
}
function factStatus(root, fact) {
  return (fact.sources || []).map(source => {
    try { return { path: source.path, stale: evidence(root, source.path).sha256 !== source.sha256 }; }
    catch { return { path: source.path, stale: true }; }
  });
}
module.exports = { scan, evidence, factStatus, SENSITIVE };
