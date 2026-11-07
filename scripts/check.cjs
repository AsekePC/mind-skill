'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..');
function files(dir){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>{if(['.git','.mind','.local','.agents','node_modules'].includes(e.name))return[];const p=path.join(dir,e.name);return e.isDirectory()?files(p):[p];});}
const all=files(root),scripts=all.filter(p=>p.endsWith('.cjs'));
for(const file of scripts){const result=cp.spawnSync(process.execPath,['--check',file],{encoding:'utf8',windowsHide:true});if(result.status!==0)throw Error(result.stderr);}
const skill=fs.readFileSync(path.join(root,'skills/mind-skill/SKILL.md'),'utf8');if(!skill.startsWith('---\nname: mind-skill\n'))throw Error('Invalid skill entry');
const unexpected=all.filter(p=>/\.env(?:\.|$)|\.pem$|\.pfx$/.test(path.basename(p)));if(unexpected.length)throw Error('Unexpected credential-like file');
console.log(JSON.stringify({syntaxChecks:scripts.length,skill:'valid',runtimeDependencies:Object.keys(require('../package.json').dependencies||{}).length}));
