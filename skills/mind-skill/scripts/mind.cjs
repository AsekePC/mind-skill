#!/usr/bin/env node
'use strict';
const {fs,path,findRoot,memoryFile,readJson,atomicJson}=require('../lib/io.cjs');
const store=require('../lib/store.cjs');
const {packet}=require('../lib/packet.cjs');
const {entries,setup,VERSION}=require('../lib/install.cjs');
const BOOL=new Set(['apply','claude-mem','sqlite','include-state','new-task','online','help','version','semantic']);
const VALUE=new Set(['root','name','agents','section','id','task','query','limit','chars','output','format','agent','event','input']);
function parse(argv){
 const flags={},args=[];
 for(let i=0;i<argv.length;i++){
  const arg=argv[i];if(!arg.startsWith('--')){args.push(arg);continue;}
  const [key,...parts]=arg.slice(2).split('=');
  if(BOOL.has(key)){
    if(parts.length&&!['true','false'].includes(parts.join('=')))throw Error('Boolean option --'+key+' expects true or false');
    flags[key]=parts.length?parts.join('=')==='true':true;continue;
  }
  if(!VALUE.has(key))throw Error('Unknown option --'+key);
  const value=parts.length?parts.join('='):argv[++i];if(value===undefined)throw Error('Missing value for --'+key);flags[key]=value;
 }
 return{flags,args};
}
async function inputJson(){let value='';for await(const chunk of process.stdin){value+=chunk;if(value.length>1024*1024)throw Error('Input exceeds 1 MB');}return JSON.parse(value||'{}');}
const print=value=>process.stdout.write((typeof value==='string'?value:JSON.stringify(value,null,2))+'\n');
const HELP=`Mind Skill ${VERSION}\n\nProject memory, no background model. Node 20+; SQLite needs Node 22.13+.\n\n  init [--root PATH] [--name NAME] [--agents all|codex,workbuddy,...] [--apply]\n       [--claude-mem] [--sqlite]\n  context [--chars 1800]\n  read --section task|architecture|stack|map|decisions|database|events\n  read --id FACT_ID\n  checkpoint [--new-task]     Read a checkpoint JSON object from stdin\n  remember                  Read a JSON fact (id, category, title, detail, sources) from stdin\n                            To correct it, include expectedFactHash from read --id\n  search QUERY [--semantic]\n  scan                      Refresh manifest facts; preserve architecture\n  install [--agents all] [--apply]\n  doctor [--online]\n  export --format json|sqlite --output FILE [--include-state]\n  claude-mem [--apply]       Preview/apply the zero-LLM observer profile\n  flush                     Retry queued Claude Mem saves\n  mcp                       Serve JSON-RPC over stdio\n  mcp-config                Show a client configuration for this project\n  menu                      Inspect memory sections in a terminal\n\n--root may be supplied to every project command.\n`;
async function main(argv=process.argv.slice(2)){
 const {flags,args}=parse(argv),command=args[0]||'help';
 if(flags.version){print(VERSION);return;}
 if(command==='help'||flags.help){print(HELP);return;}
 if(command==='claude-mem'){print(require('../lib/claude-mem.cjs').zeroLlmProfile({apply:!!flags.apply}));return;}
 const start=path.resolve(flags.root||process.cwd());
 const root=command==='init'?start:findRoot(start);
 if(!root)throw Error('No .mind/config.json found. Initialize this project first.');
 if(command==='init'){
  let current=await store.init(root,{name:flags.name,claudeMem:!!flags['claude-mem']});const entryFiles=entries(root);
  if(flags.sqlite){try{require('node:sqlite');}catch{throw Error('SQLite needs Node 22.13+; local file memory is initialized');}}
  if(Object.hasOwn(flags,'sqlite'))current.config.storage.sqlite=flags.sqlite;
  if(Object.hasOwn(flags,'claude-mem'))current.config.mirror.claudeMem=flags['claude-mem'];
  if(Object.hasOwn(flags,'sqlite')||Object.hasOwn(flags,'claude-mem')){atomicJson(memoryFile(current.dir,'config.json'),current.config);store.syncOptionalDatabase(current);}
  const hooks=flags.agents?setup(root,{agents:flags.agents,apply:!!flags.apply}):null;
  print({initialized:true,project:current.config.name,projectId:current.config.projectId,hooks,entryFiles,
   next:'Save a short objective/next step, map the actual architecture, and let each agent read AGENTS.md.'});return;
 }
 if(command==='context'){print(packet(store.read(root),flags.chars));return;}
 if(command==='read'){
  if(flags.task)print(store.task(root,flags.task));
  else if(flags.id){const fact=store.read(root).project.facts.find(f=>f.id===flags.id);if(!fact)throw Error('Unknown fact id');print(store.describeFact(root,fact));}
  else print(store.inspect(root,flags.section||'task'));return;
 }
 if(command==='checkpoint'){
  const value=await inputJson();if(flags['new-task'])value.newTask=true;
  const result=await store.checkpoint(root,value);store.enqueueMirror(result);const mirror=await store.flushMirror(root);
  print({saved:true,revision:result.state.revision,taskId:result.state.taskId,nextStep:result.state.nextStep,mirror});return;
 }
 if(command==='remember'){print(await store.remember(root,await inputJson()));return;}
 if(command==='search'){
  const query=flags.query||args.slice(1).join(' '), limit=Number(flags.limit)||6;
  if(flags.semantic)print(await require('../lib/semantic.cjs').semanticSearch(root,query,limit));
  else print(store.search(root,query,limit));
  return;
 }
 if(command==='scan'){const project=await store.refresh(root);print({refreshed:true,facts:project.facts.length,revision:project.revision});return;}
 if(command==='install'){print(setup(root,{agents:flags.agents||'all',apply:!!flags.apply}));return;}
 if(command==='flush'){print(await store.flushMirror(root));return;}
 if(command==='mcp'){await require('../lib/mcp.cjs').serve(root);return;}
 if(command==='mcp-config'){
  print({mcpServers:{mind:{command:process.execPath,args:[path.join(root,'.agents/skills/mind-skill/scripts/mind.cjs'),'mcp','--root',root]}}});return;
 }
 if(command==='doctor'){
  const current=store.read(root),{factStatus}=require('../lib/scan.cjs');
  const stale=current.project.facts.flatMap(f=>factStatus(root,f).filter(s=>s.stale).map(s=>({factId:f.id,...s})));
  const result={project:current.config.name,taskId:current.state.taskId,revision:current.state.revision,contextChars:packet(current).length,
    facts:current.project.facts.length,staleSources:stale,sqlite:!!current.config.storage.sqlite,mirror:!!current.config.mirror.claudeMem,
    sqlitePending:readJson(memoryFile(current.dir,'outbox/sqlite.json'))};
  if(flags.online){
    try{const url=current.config.mirror.url||require('../lib/claude-mem.cjs').workerUrl();const parsed=new URL(url);
      if(!['127.0.0.1','localhost','[::1]'].includes(parsed.hostname))throw Error('Expected a loopback worker');
      const response=await fetch(new URL('/api/processing-status',url),{signal:AbortSignal.timeout(1500)});
      const data=await response.json();result.worker={status:response.status,isProcessing:data.isProcessing,queueDepth:data.queueDepth};
    }catch(error){result.worker={error:error.message};}
  }
  print(result);return;
 }
 if(command==='export'){
  if(!flags.output)throw Error('--output is required');const current=store.read(root),file=path.resolve(flags.output);
  if(flags.format==='sqlite')print(require('../lib/sqlite.cjs').exportDatabase(file,current,store.events(root,100)));
  else if(!flags.format||flags.format==='json'){
    const data={schemaVersion:1,projectId:current.config.projectId,project:current.project,...flags['include-state']?{state:current.state}: {}};
    atomicJson(file,data);print({file,includesWorkingState:!!flags['include-state']});
  }else throw Error('Supported export formats: json, sqlite');return;
 }
 if(command==='import'){
  if(!flags.input)throw Error('--input is required');const bundle=readJson(path.resolve(flags.input));
  const restored=await store.restore(root,bundle);print({restored:true,taskId:restored.state.taskId,nextStep:restored.state.nextStep});return;
 }
 if(command==='menu'){
  const sections=['task','architecture','stack','map','decisions','database','tasks','events'];
  if(!process.stdin.isTTY){print({sections,usage:'mind-skill read --section NAME'});return;}
  const readline=require('node:readline/promises'),terminal=readline.createInterface({input:process.stdin,output:process.stdout});
  try{print(sections.map((s,i)=>`${i+1}. ${s}`).join('\n'));const choice=await terminal.question('Section number: ');const section=sections[Number(choice)-1];if(!section)throw Error('Unknown section');print(store.inspect(root,section));}finally{terminal.close();}return;
 }
 throw Error('Unknown command: '+command);
}
module.exports={main,parse,HELP};
if(require.main===module)main().catch(error=>{process.stderr.write(error.message+'\n');process.exitCode=1;});
