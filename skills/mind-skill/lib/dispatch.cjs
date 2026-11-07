'use strict';
const {fs,path,readJson,findRoot,redact}=require('./io.cjs');
const {handle}=require('./hooks.cjs');
async function main(base){
 try{
  const [agent,event]=process.argv.slice(2);let input='',size=0;
  for await(const chunk of process.stdin){size+=chunk.length;if(size>2*1024*1024)throw Error('Hook payload too large');input+=chunk;}
  const raw=JSON.parse(input||'{}'),cwd=raw.cwd||raw.workspacePaths?.[0];
  if(!cwd||!path.isAbsolute(cwd)||!fs.existsSync(cwd)){process.stdout.write('{}\n');return;}
  const root=findRoot(cwd),registry=readJson(path.join(base,'projects.json'),{});
  const key=root&&(process.platform==='win32'?root.toLowerCase():root),entry=key&&registry.projects?.[key];
  if(!entry||readJson(path.join(root,'.mind/config.json'))?.projectId!==entry.projectId){process.stdout.write('{}\n');return;}
  process.stdout.write(JSON.stringify(await handle(agent,event,raw,{root}))+'\n');
 }catch(error){process.stderr.write('mind-skill: '+redact(error.message,200)+'\n');process.stdout.write('{}\n');}
}
module.exports={main};
