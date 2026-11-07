'use strict';
const os = require('node:os');
const { fs, path, readJson, atomicJson } = require('./io.cjs');

const ZERO_LLM = {
  CLAUDE_MEM_OBSERVER_ENABLED: 'false',
  CLAUDE_MEM_OBSERVE_BARE_PROMPTS: 'false',
  CLAUDE_MEM_WORK_VIEW_AGENT: 'off',
  CLAUDE_MEM_MEDIA_INFERENCE_ENABLED: 'false',
  CLAUDE_MEM_SEMANTIC_INJECT: 'false',
  CLAUDE_MEM_CONTEXT_OBSERVATIONS: '0',
  CLAUDE_MEM_CONTEXT_SESSION_COUNT: '0',
  CLAUDE_MEM_CONTEXT_FULL_COUNT: '0',
  CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY: 'false',
  CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE: 'false',
  CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED: 'false',
  CLAUDE_MEM_WORK_STATE_ENABLED: 'false'
};
function zeroLlmProfile({ home = os.homedir(), apply = false } = {}) {
  const file = path.join(home, '.claude-mem/settings.json');
  const value = readJson(file);
  if (!value) return { applied: false, skipped: 'Claude Mem is not installed. Mind local persistence does not require it.' };
  if(typeof value!=='object'||Array.isArray(value)||value.env&&typeof value.env!=='object'||Array.isArray(value.env))throw Error('Invalid Claude Mem settings; not replacing them');
  const settings = value.env && typeof value.env === 'object' ? value.env : value;
  const changes = Object.entries(ZERO_LLM).filter(([key, next]) => String(settings[key]) !== next)
    .map(([key, after]) => ({ key, before: settings[key] ?? '(default)', after }));
  let backup = null;
  if (apply && changes.length) {
    const folder = path.join(home, '.mind-skill/backups', new Date().toISOString().replace(/[:.]/g, '-'));
    fs.mkdirSync(folder, { recursive: true }); backup = path.join(folder, 'claude-mem-settings.json');
    fs.copyFileSync(file, backup); Object.assign(settings, ZERO_LLM); atomicJson(file, value);
  }
  return { applied: apply, scope: 'Claude Mem user settings', changes, backup,
    next: 'Restart the local Claude Mem worker. Existing memories and search stay available; queued calls may already be in flight.',
    modelCalls: 'Mind does not call a model. This profile disables new Claude Mem observer/summary calls and its My Work agent refresh.' };
}
function workerUrl(home = os.homedir()) {
  const settings = readJson(path.join(home, '.claude-mem/settings.json'), {}) || {};
  const flat = settings.env || settings;
  return `http://127.0.0.1:${Number(flat.CLAUDE_MEM_WORKER_PORT) || 37777}`;
}
async function saveNote(base, body, timeout = 1500) {
  const url = new URL(base);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw Error('Memory mirror must be loopback-only');
  const response = await fetch(new URL('/api/memory/save', url), { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw Error(`Claude Mem HTTP ${response.status}`);
  const result = await response.json(); if (result.success !== true) throw Error('Memory server did not confirm persistence'); return result;
}
module.exports = { ZERO_LLM, zeroLlmProfile, workerUrl, saveNote };
