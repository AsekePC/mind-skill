'use strict';

// Measure archive reads by the default lifecycle hook after its first handoff.
// Example: node benchmarks/handoff.cjs /absolute/path/to/mind-skill
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const runtime = path.resolve(process.argv[2] || path.join(__dirname, '..'), 'skills/mind-skill/lib');
const store = require(path.join(runtime, 'store.cjs'));
const { handle } = require(path.join(runtime, 'hooks.cjs'));

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mind-handoff-benchmark-'));
  const original = fs.readFileSync;
  try {
    await store.init(root);
    const file = fs.realpathSync(path.join(root, '.mind/project.json'));
    const project = store.read(root).project;
    for (let i = 0; i < 2500; i++) {
      project.facts.push({ id:'boundary-' + i, category:'architecture', title:'Boundary ' + i,
        detail:'Stored implementation detail. '.repeat(64), origin:'agent', sources:[] });
    }
    fs.writeFileSync(file, JSON.stringify(project));
    const event = (name, data) => handle('codex', name, {session_id:'benchmark', cwd:root, ...data});
    const first = await event('UserPromptSubmit', {prompt:'Verify the project handoff'});
    let reads = 0;
    fs.readFileSync = function(location, ...args) {
      if (location === file) reads++;
      return original.call(fs, location, ...args);
    };
    const start = performance.now();
    for (let i = 0; i < 100; i++) {
      await event('PostToolUse', {tool_name:'Read', tool_input:{path:'module.js'}});
    }
    const elapsedMs = performance.now() - start;
    console.log(JSON.stringify({node:process.version,facts:project.facts.length,archiveBytes:fs.statSync(file).size,
      handoffChars:first.hookSpecificOutput.additionalContext.length,toolEvents:100,fullArchiveReads:reads,elapsedMs:Math.round(elapsedMs)}));
  } finally {
    fs.readFileSync = original;
    fs.rmSync(root, {recursive:true,force:true});
  }
}
main().catch(error => {console.error(error.message); process.exitCode=1;});
