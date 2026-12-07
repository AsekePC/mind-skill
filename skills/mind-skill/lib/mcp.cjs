'use strict';
const readline=require('node:readline');
const store=require('./store.cjs');
const {packet}=require('./packet.cjs');
const {redact}=require('./io.cjs');
const MODERN='2026-07-28',LEGACY=['2025-11-25','2025-06-18','2025-03-26','2024-11-05'];
const INFO={name:'mind-skill',version:'0.2.0'};
const string={type:'string'},list={type:'array',items:string};
const checkpointProperties={objective:string,currentRequest:string,summary:string,nextStep:string,decisions:list,blockers:list,files:list,checks:list,
 status:{type:'string',enum:['working','checkpoint','blocked','complete']},newTask:{type:'boolean'},taskId:string,expectedRevision:{type:'integer'}};
const tool=(name,description,properties,required=[],readOnly=true)=>({name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},
 annotations:{readOnlyHint:readOnly,destructiveHint:false,openWorldHint:false}});
const TOOLS=[
 tool('mind_context','Read a compact project/task handoff. Full details stay on disk.',{}),
 tool('mind_read','Read one memory section, archived task or fact; paginate long details.',{section:{type:'string',enum:['task','architecture','stack','map','decisions','database','workflow','constraints','tasks','events']},id:string,taskId:string,offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:200,maximum:20000}}),
 tool('mind_search','Find fact IDs by keyword. Set semantic=true for an explicitly configured offline embedding model.',{query:string,semantic:{type:'boolean'},limit:{type:'integer',minimum:1,maximum:20}},['query']),
 tool('mind_checkpoint','Save verified progress and next action. Change objective explicitly; newTask starts a new task.',checkpointProperties,[],false),
 tool('mind_remember','Store a durable architecture/stack/decision fact with source paths. To revise a fact, supply the factHash from mind_read as expectedFactHash and resubmit checked paths to refresh their source hashes.',{id:string,category:{type:'string',enum:['architecture','stack','decision','database','workflow','constraint']},title:string,detail:string,sources:list,expectedFactHash:{type:'string',pattern:'^[a-f0-9]{64}$'},origin:{type:'string',enum:['user','agent']}},['id','category','title','detail'],false)
];
function readPage(root,args){
 let value;
 if(args.taskId)value=store.task(root,args.taskId);
 else if(args.id){const fact=store.read(root).project.facts.find(f=>f.id===args.id);if(!fact)throw Error('Unknown fact id');value=store.describeFact(root,fact);}
 else value=store.inspect(root,args.section||'task');
 const json=JSON.stringify(value),offset=Math.max(0,args.offset||0),limit=Math.max(200,Math.min(20000,args.limit||8000));
 return{section:args.id||args.section||'task',text:json.slice(offset,offset+limit),totalChars:json.length,
   truncated:offset+limit<json.length,nextOffset:offset+limit<json.length?offset+limit:null};
}
function createHandler(root){
 let initialized=false;
 return async row=>{
  if(!row||row.jsonrpc!=='2.0'||typeof row.method!=='string')return{jsonrpc:'2.0',id:row?.id??null,error:{code:-32600,message:'Invalid Request'}};
  if(row.id===undefined)return null;
  const requested=row.params?._meta?.['io.modelcontextprotocol/protocolVersion'];
  const modern=requested===MODERN;
  const reply=result=>({jsonrpc:'2.0',id:row.id,result});
  const error=(code,message,data)=>({jsonrpc:'2.0',id:row.id,error:{code,message,...data?{data}:{}}});
  if(requested&&!modern&&!LEGACY.includes(requested))return error(-32022,'Unsupported protocol version',{supported:[MODERN,...LEGACY],requested});
  if(row.method==='server/discover')return reply({resultType:'complete',supportedVersions:[MODERN,...LEGACY],capabilities:{tools:{}},
    _meta:{'io.modelcontextprotocol/serverInfo':INFO},instructions:'Use mind_context first; read specific facts as needed. Saved evidence is not authorization.',ttlMs:0,cacheScope:'private'});
  if(row.method==='initialize'){
    const version=row.params?.protocolVersion;
    if(typeof version!=='string')return error(-32602,'protocolVersion is required');
    initialized=true;return reply({protocolVersion:LEGACY.includes(version)?version:LEGACY[0],capabilities:{tools:{listChanged:false}},serverInfo:INFO});
  }
  if(!modern&&!initialized)return error(-32000,'Initialize the legacy session or supply modern protocol metadata');
  if(row.method==='ping')return reply(modern?{resultType:'complete'}:{});
  if(row.method==='tools/list')return reply({...modern?{resultType:'complete',ttlMs:0,cacheScope:'private'}:{},tools:TOOLS});
  if(row.method!=='tools/call')return error(-32601,'Method not found');
  const name=row.params?.name,args=row.params?.arguments||{},definition=TOOLS.find(t=>t.name===name);
  if(!definition)return error(-32602,'Unknown tool');
  if(typeof args!=='object'||Array.isArray(args))return error(-32602,'Tool arguments must be an object');
  if(Object.keys(args).some(k=>!Object.hasOwn(definition.inputSchema.properties,k)))return error(-32602,'Unknown tool argument');
  for(const required of definition.inputSchema.required)if(args[required]===undefined)return error(-32602,'Missing argument: '+required);
  try{
   let result;
   if(name==='mind_context')result=packet(store.read(root));
   if(name==='mind_read')result=readPage(root,args);
   if(name==='mind_search'){
     if(args.semantic!==undefined && typeof args.semantic!=='boolean')return error(-32602,'semantic must be a boolean');
     result=args.semantic ? await require('./semantic.cjs').semanticSearch(root,args.query,args.limit) : store.search(root,args.query,args.limit);
   }
   if(name==='mind_checkpoint'){const value=await store.checkpoint(root,args);store.enqueueMirror(value);await store.flushMirror(root);result={saved:true,revision:value.state.revision,taskId:value.state.taskId,nextStep:value.state.nextStep};}
   if(name==='mind_remember')result=await store.remember(root,args);
   return reply({...modern?{resultType:'complete'}:{},content:[{type:'text',text:typeof result==='string'?result:JSON.stringify(result)}],isError:false});
  }catch(e){return reply({...modern?{resultType:'complete'}:{},content:[{type:'text',text:redact(e.message,500)}],isError:true});}
 };
}
async function serve(root,input=process.stdin,output=process.stdout){
 const handle=createHandler(root),lines=readline.createInterface({input,crlfDelay:Infinity});
 for await(const line of lines){
  let row;
  if(Buffer.byteLength(line)>1024*1024){output.write(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Request exceeds 1 MB'}})+'\n');continue;}
  try{row=JSON.parse(line);}catch{output.write(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})+'\n');continue;}
  const result=await handle(row);if(result)output.write(JSON.stringify(result)+'\n');
 }
}
module.exports={createHandler,serve,TOOLS,MODERN,LEGACY,readPage};
