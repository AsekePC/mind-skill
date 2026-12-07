'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { entries, setup, SKILL_ROOT } = require('../skills/mind-skill/lib/install.cjs');
const store = require('../skills/mind-skill/lib/store.cjs');

function directories(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mind-preserve-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const project = path.join(base, 'project');
  const home = path.join(base, 'home');
  const target = path.join(project, '.agents/skills/mind-skill');
  fs.mkdirSync(project);
  fs.mkdirSync(home);
  return { base, project, home, target };
}

test('init preserves a customized installation and its neighboring skills', t => {
  const { project, target } = directories(t);
  assert.equal(entries(project).skill.status, 'installed');
  assert.equal(entries(project).skill.status, 'current');
  const skillFile = path.join(target, 'SKILL.md');
  const neighbor = path.join(target, '../project-review/SKILL.md');
  fs.mkdirSync(path.dirname(neighbor));
  fs.writeFileSync(neighbor, 'Independent reviewer');
  fs.writeFileSync(skillFile, 'Local skill instructions');
  assert.throws(() => entries(project), /preserved the existing skill/i);
  assert.equal(fs.readFileSync(skillFile, 'utf8'), 'Local skill instructions');
  assert.equal(fs.readFileSync(neighbor, 'utf8'), 'Independent reviewer');
});

test('an existing unrelated skill at the configured name is preserved on first setup', t => {
  const { project, target } = directories(t);
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'SKILL.md'), 'A different project skill');
  assert.throws(() => entries(project), /preserved the existing skill/i);
  assert.deepEqual(fs.readdirSync(target), ['SKILL.md']);
  assert.equal(fs.existsSync(path.join(project, 'AGENTS.md')), false);
});

test('an unchanged managed skill upgrades as a unit and keeps the previous copy', t => {
  const { base, project, target } = directories(t);
  const prior = path.join(base, 'older-package');
  fs.cpSync(SKILL_ROOT, prior, { recursive: true });
  fs.writeFileSync(path.join(prior, 'SKILL.md'), 'Previous version');
  fs.writeFileSync(path.join(prior, 'retired.md'), 'Removed in new version');
  require(path.join(prior, 'lib/install.cjs')).entries(project);
  const { skill } = entries(project);
  assert.equal(skill.status, 'updated');
  assert.equal(fs.readFileSync(path.join(skill.backup, 'SKILL.md'), 'utf8'), 'Previous version');
  assert.equal(fs.existsSync(path.join(target, 'retired.md')), false);
  assert.deepEqual(fs.readFileSync(path.join(target, 'SKILL.md')), fs.readFileSync(path.join(SKILL_ROOT, 'SKILL.md')));
  assert.equal(entries(project).skill.status, 'current');
});

test('setup preserves linked instruction files and directories', t => {
  const { base, project, target } = directories(t);
  const shared = path.join(base, 'shared');
  fs.mkdirSync(shared);
  const sharedFile = path.join(shared, 'SKILL.md');
  fs.writeFileSync(sharedFile, 'Shared instructions');
  fs.linkSync(sharedFile, path.join(project, 'AGENTS.md'));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(shared, path.join(project, '.github'), linkType);
  const result = entries(project);
  assert.deepEqual(result.preserved, ['AGENTS.md', '.github/copilot-instructions.md']);
  assert.equal(fs.readFileSync(sharedFile, 'utf8'), 'Shared instructions');
  assert.deepEqual(fs.readdirSync(shared), ['SKILL.md']);

  fs.rmSync(target, { recursive: true });
  fs.symlinkSync(shared, target, linkType);
  assert.throws(() => entries(project), /preserved a linked installation path/i);
  assert.deepEqual(fs.readdirSync(shared), ['SKILL.md']);
});

test('project copies can only reuse an already trusted, matching user hook runtime', async t => {
  const { project, target, home } = directories(t);
  await store.init(project);
  entries(project);
  const local = require(path.join(target, 'lib/install.cjs'));
  const options = { agents: 'codex', apply: true, home };
  assert.throws(() => local.setup(project, options), /trusted package or source checkout/);
  assert.equal(fs.existsSync(path.join(home, '.mind-skill')), false);
  setup(project, options);
  const dispatcher = path.join(home, '.mind-skill/dispatch.cjs');
  const trusted = fs.readFileSync(dispatcher, 'utf8');
  assert.equal(local.setup(project, options).mode, 'applied');
  fs.appendFileSync(path.join(target, 'SKILL.md'), '\nLocal changes');
  assert.throws(() => local.setup(project, options), /trusted package or source checkout/);
  assert.equal(fs.readFileSync(dispatcher, 'utf8'), trusted);
  fs.writeFileSync(dispatcher, 'My dispatcher');
  assert.throws(() => setup(project, options), /preserved the locally modified user hook dispatcher/i);
  assert.equal(fs.readFileSync(dispatcher, 'utf8'), 'My dispatcher');
});

test('profile merge preserves unfamiliar groups and hooks that reference the same path', async t => {
  const { project, home } = directories(t);
  await store.init(project);
  const file = path.join(home, '.codex/hooks.json');
  const script = path.join(home, '.mind-skill/dispatch.cjs').replace(/\\/g, '/');
  const windows = `node "${script}" codex Stop`;
  const foreign = { type: 'command', command: 'log-file ' + script };
  const dynamicGroup = { type: 'host-extension', id: 'other-skill' };
  const existingMind = { type: 'command', command: windows, commandWindows: windows, timeout: 30, customFlag: true };
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify({ hooks: { Stop: [dynamicGroup, { matcher: '*', hooks: [foreign, existingMind] }] } }));
  const options = { agents: 'codex', apply: true, home };
  setup(project, options);
  const first = fs.readFileSync(file, 'utf8');
  setup(project, options);
  assert.equal(fs.readFileSync(file, 'utf8'), first);
  const groups = JSON.parse(first).hooks.Stop;
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0], dynamicGroup);
  assert.equal(groups[1].hooks.length, 2);
  assert.deepEqual(groups[1].hooks[0], foreign);
  assert.equal(groups[1].hooks[1].commandWindows, windows);
  assert.equal(groups[1].hooks[1].timeout, 30);
  assert.equal(groups[1].hooks[1].customFlag, true);
});

test('Antigravity merge preserves additional named events and other tool handlers', async t => {
  const { project, home } = directories(t);
  if (/\s/.test(home)) return t.skip('Host adapter requires a space-free dispatcher path');
  await store.init(project);
  const file = path.join(home, '.gemini/config/hooks.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const custom = { type: 'command', command: 'keep-my-hook' };
  const otherGroup = { matcher: 'inspect', hooks: [custom] };
  fs.writeFileSync(file, JSON.stringify({ 'mind-skill': { Stop: [custom], PostToolUse: [otherGroup], CustomEvent: [custom] }, other: { enabled: true } }));
  const options = { agents: 'antigravity', apply: true, home };
  setup(project, options);
  const first = fs.readFileSync(file, 'utf8');
  setup(project, options);
  assert.equal(fs.readFileSync(file, 'utf8'), first);
  const data = JSON.parse(first);
  assert.deepEqual(data.other, { enabled: true });
  assert.deepEqual(data['mind-skill'].CustomEvent, [custom]);
  assert.deepEqual(data['mind-skill'].Stop[0], custom);
  assert.equal(data['mind-skill'].Stop.length, 2);
  assert.deepEqual(data['mind-skill'].PostToolUse[0], otherGroup);
});
