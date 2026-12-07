'use strict';
const { fs, path, hash, memoryFile, readJson, atomicJson, redact, short, privateBlock, findRoot } = require('./io.cjs');
const store = require('./store.cjs');
const { packet, semanticRevision } = require('./packet.cjs');

function passive(prompt) {
  return prompt.length < 600 && !/(?<!\p{L})(?:создай|сделай|исправь|добавь|запиши|create|fix|write|implement|install)(?!\p{L})/iu.test(prompt) &&
    /где мы|(?:назови|напомни).{0,150}(?:проект|задач|следующ)|where.*(?:stop|left)|current.*task|handoff.*(?:test|verif)/iu.test(prompt);
}
function continuation(prompt) { return /^(?:продолж[а-яё]*|дальше|давай|да|ещ[ёе]|ок(?:ей)?|continue|resume|go on|okay|ok)(?=$|[\s:,.!?;—-])/iu.test(prompt.trim()); }
function normalize(agent,event,raw) {
  const tool=raw.toolCall||{};
  return {agent,event,cwd:raw.cwd||raw.workspacePaths?.[0]||process.cwd(),session:String(raw.session_id||raw.sessionId||raw.conversationId||''),
    prompt:raw.prompt??raw.userPrompt??raw.lastUserInput,tool:raw.tool_name||raw.toolName||tool.name||'',
    input:raw.tool_input||raw.toolInput||tool.args||{},response:raw.tool_response??raw.toolResponse??raw.toolResult,
    reply:raw.last_assistant_message||raw.lastAssistantMessage,transcript:raw.transcript_path||raw.transcriptPath,
    child:raw.agent_id||raw.agentId,error:raw.error,invocation:raw.invocationNum,source:raw.source};
}
function toolChanges(input) {
  const result={};
  const file=input.input.file_path||input.input.filePath||input.input.path;
  if(file&&/write|edit|patch|create/i.test(input.tool))result.file=redact(file,500);
  const command=input.input.command||input.input.cmd||input.input.CommandLine;
  const isCheck=/(?:^|[;\n&])\s*(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|lint|build|typecheck)\b|node\s+--test\b|(?:python(?:\d(?:\.\d+)?)?\s+-m\s+)?(?:pytest|unittest)\b|(?:npx\s+)?(?:playwright|vitest|jest|tsc)\b)/i;
  if(command&&isCheck.test(command)){
    const code=input.response?.exit_code??input.response?.exitCode;
    const failed=input.event==='PostToolUseFailure'||input.error||typeof code==='number'&&code!==0;
    result.check=`${redact(command,300)} — ${failed?'failed':typeof code==='number'?`exit ${code}`:'executed; exit status not provided'}`;
  }
  return result;
}
function replyFrom(input,root) {
  if(input.reply)return redact(input.reply,8192);
  // Transcript formats are host-specific. Only use a supplied file inside this
  // workspace or the user's known agent transcript folders, and bound the read.
  if(!input.transcript)return '';
  const os=require('node:os'),{within}=require('./io.cjs');let file;
  try{file=fs.realpathSync(input.transcript);}catch{return '';}
  const roots=[root,...['.codex/sessions','.claude/projects','.workbuddy-ai','.workbuddy','.gemini'].map(p=>path.join(os.homedir(),p))];
  if(!roots.some(dir=>within(file,dir)))return '';
  const fd=fs.openSync(file,'r');let buffer;
  try{const size=fs.fstatSync(fd).size,count=Math.min(size,128*1024);buffer=Buffer.alloc(count);fs.readSync(fd,buffer,0,count,size-count);}finally{fs.closeSync(fd);}
  for(const line of buffer.toString('utf8').split(/\r?\n/).reverse()){
    let row;try{row=JSON.parse(line);}catch{continue;}
    if(row.type==='user'||row.role==='user'||row.type==='USER_INPUT'||row.type==='response_item'&&row.payload?.role==='user')break;
    const content=row.type==='PLANNER_RESPONSE'?row.text:row.message?.content||row.payload?.content||row.content;
    if(row.type==='assistant'||row.role==='assistant'||row.type==='PLANNER_RESPONSE'||row.payload?.role==='assistant'){
      const value=typeof content==='string'?content:Array.isArray(content)?content.filter(c=>c.type==='text'||c.type==='output_text').map(c=>c.text||'').join('\n'):'';
      if(value)return redact(value,8192);
    }
  }
  return '';
}
function response(agent,event,text) {
  if(!text)return {};
  if(agent==='antigravity')return{injectSteps:[{systemMessage:{systemMessage:text}}]};
  return{hookSpecificOutput:{hookEventName:event==='PreInvocation'?'UserPromptSubmit':event,additionalContext:text}};
}
async function handle(agent,event,raw,{root:requestedRoot}={}) {
  const input=normalize(agent,event,raw);
  if(!input.session||input.child||process.env.CLAUDE_MEM_INTERNAL==='1')return {};
  let root;try{root=requestedRoot||findRoot(input.cwd);}catch{return {};}
  if(!root)return {};
  let current=store.read(root, {lazyProject:true});
  const sessionFile=memoryFile(current.dir,'sessions',hash(agent+':'+input.session).slice(0,24)+'.json');
  const session=readJson(sessionFile,{prompts:0,delivered:null,taskId:null});
  const isPrompt=['UserPromptSubmit','PreInvocation'].includes(event)&&typeof input.prompt==='string';
  if(isPrompt){
    if(event==='PreInvocation'&&input.invocation>0&&session.promptHash===hash(input.prompt))return {};
    session.private=privateBlock(input.prompt);session.passive=passive(input.prompt);
    if(session.private){atomicJson(sessionFile,session);return {};}
    const prompt=redact(input.prompt,current.config.capture.requestLimit||8192);session.promptHash=hash(input.prompt);session.prompts++;
    if(!session.passive){
      const explicitNew=/^(?:новая задача|новый проект|new task|switch task)\s*[:—-]/iu.test(prompt);
      current=await store.mutate(root,'request',state=>{
        if(!state.taskId||explicitNew||state.status==='complete'&&!continuation(prompt)){
          Object.assign(state,{taskId:require('node:crypto').randomUUID(),objective:prompt,summary:'',nextStep:prompt,
            decisions:[],blockers:[],files:[],checks:[]});
        }
        state.currentRequest=prompt;state.requestTruncated=input.prompt.length>prompt.length;state.status='working';
      }, {lazyProject:true});
    }
    session.taskId=current.state.taskId;
  }
  if(session.private)return {};
  if(['PostToolUse','PostToolUseFailure'].includes(event)&&!session.passive&&session.taskId){
    const changes=toolChanges(input);
    if(changes.file||changes.check){
      let sawPriorRevision = false;
      current=await store.mutate(root,'tool',state=>{
        sawPriorRevision = session.seenRevision === state.revision;
        if(changes.file){let file=changes.file;if(path.isAbsolute(file))file=path.relative(root,file).replace(/\\/g,'/');state.files=[...new Set([...state.files,file])].slice(-30);}
        if(changes.check)state.checks=[...new Set([...state.checks,changes.check])].slice(-20);
      },{expectedTaskId:session.taskId, lazyProject:true});
      if(sawPriorRevision)session.seenRevision=current.state.revision;
    }
  }
  if(['Stop','SessionEnd','PostInvocation','PreCompact','Interrupt'].includes(event)&&!session.passive&&session.taskId){
    const reply=replyFrom(input,root);
    let stale = false;
    current = await store.mutate(root,'checkpoint',state=>{
      stale = session.seenRevision !== undefined && session.seenRevision !== state.revision;
      if (stale || state.status === 'complete') return;
      if(reply){
        const next=reply.match(/(?:следующий\s+шаг|next\s+step)\s*[:—-]\s*([^\n]+)/iu);
        const summary=reply.match(/(?:результат|проверено|result|verified)\s*[:—-]\s*([^\n]+)/iu);
        state.summary=summary?summary[1]:short(reply,1800);if(next)state.nextStep=next[1];
      }
      if(state.status==='working')state.status='checkpoint';
    },{expectedTaskId:session.taskId, lazyProject:true});
    if(stale || current.superseded) session.refresh=true;
    else {
      session.seenRevision=current.state.revision;
      if(current.changed){store.enqueueMirror(current);await store.flushMirror(root);}
    }
  }
  if(['PreCompact','PostCompact','Interrupt'].includes(event))session.refresh=true;
  const revision=semanticRevision(current);
  const canDeliver=event==='SessionStart'||isPrompt||event==='PostToolUse'&&session.refresh;
  const shouldDeliver=event==='SessionStart'||session.refresh||session.delivered!==revision||session.prompts>=(current.config.reminderEveryPrompts||12);
  let text='';
  if(canDeliver&&shouldDeliver){text=packet(current);session.prompts=0;session.refresh=false;session.delivered=revision;}
  else if(!session.passive&&['Stop','PostInvocation','SessionEnd'].includes(event))session.delivered=revision;
  if (isPrompt || text) session.seenRevision=current.state.revision;
  atomicJson(sessionFile,session);
  return response(agent,event,text);
}
module.exports={handle,normalize,passive,continuation,toolChanges,response};
