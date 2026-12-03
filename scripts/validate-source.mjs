import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('..',import.meta.url));
const executable=process.env.BOARDGUARD_EDA_EXE || (process.platform==='win32'?'lceda-pro.exe':'lceda-pro');
const run=args=>{
  const result=spawnSync(executable,args,{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:8*1024*1024});
  if(result.error)throw result.error;
  if(result.status!==0)throw new Error(result.stderr||result.stdout||'EDA command failed');
  return {args,status:result.status,stdout:result.stdout,stderr:result.stderr};
};
const help=run(['format','validate','--help']);
if(!help.stdout.includes('--file'))throw new Error('Installed CLI does not document --file');
const walk=dir=>readdirSync(resolve(root,dir),{withFileTypes:true}).flatMap(entry=>entry.isDirectory()
  ?walk(join(dir,entry.name)):[join(dir,entry.name)]);
const results=[];
for(const dir of ['docs/demo/before-project','docs/demo/after-project']){
  for(const path of walk(dir).filter(path=>path.endsWith('.esch2'))){
    const execution=run(['format','validate','--file',resolve(root,path).replaceAll('\\','/')]);
    const envelope=JSON.parse(execution.stdout.trim());
    if(envelope.ok!==true || envelope.value?.ok!==true || envelope.value.summary.error!==0)
      throw new Error(`Source validation failed: ${path}`);
    results.push({path:path.replaceAll('\\','/'),...execution,result:envelope.value});
  }
}
const record={validatedAt:new Date().toISOString(),command:'node scripts/validate-source.mjs',help,results};
mkdirSync(resolve(root,'out'),{recursive:true});
writeFileSync(resolve(root,'out/source-validation.json'),JSON.stringify(record,null,2)+'\n');
console.log(JSON.stringify({files:results.length,summary:results.map(r=>({path:r.path,...r.result.summary})),
  record:'out/source-validation.json'},null,2));
