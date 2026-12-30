#!/usr/bin/env node
// Optional offline index for agents. It shares the browser's stage inference.
const fs = require('node:fs');
const {resolve, join, basename} = require('node:path');
const {pathToFileURL} = require('node:url');
const {createHash} = require('node:crypto');
global.window = {};
if(fs.existsSync(join(__dirname,'../humanoid.js')))require('../humanoid.js');
const {progressOf}=require('../scan.js');

async function scan(dir) {
  const root=fs.realpathSync(dir);

  const entries=[];
  function walk(relative='') {
    for (const item of fs.readdirSync(join(root,relative),{withFileTypes:true})) {
      if (item.isSymbolicLink() || /^(\.|refs$|node_modules$|vendor$|__pycache__$|cache$|temp$)/i.test(item.name)) continue;
      const path=relative?relative+'/'+item.name:item.name;
      if(item.isDirectory()) {walk(path); continue}
      if(!item.isFile())continue;
      const filePath=join(root,path);
      const stat=fs.statSync(filePath);
      entries.push({path,file:{size:stat.size,lastModified:stat.mtimeMs,
        text:async()=>fs.readFileSync(filePath,'utf8')}});
      if(entries.length>100000)throw Error('目录过大，请指定项目文件夹');
    }
  }
  walk();
  return window.scanWorkspace(entries,basename(root));
}

async function archiveDetails(project,root){
  // Keep archival receipts and the original ledger private. Copy only counts and verification.
  function metadata(name){
    const file=join(root,'.legacy',name);
    const st=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!st?.isFile()||st.nlink!==1||st.size>16e6||fs.realpathSync(file)!==file)return;
    try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return}
  }
  const works=metadata('source.json')?.project?.works;
  project.legacy_versions=Array.isArray(works)?works.length:0;
  project.legacy_comments=metadata('critiques.json')?.items?.length||0;
  project.legacy_verified=false;
  const name=basename(project.delivery_file||'');
  if(project.stage!=='done'||!/^delivery\.(?:html|mp4|mov|webm)$/i.test(name))return;
  const files=metadata('files.json');
  const item=Array.isArray(files)&&files.find(f=>f?.role==='delivery'&&f.copy===name);
  if(!item || !/^[a-f0-9]{64}$/.test(item.sha256) || item.sha256!==item.registered_sha256)return;
  const file=join(root,name), st=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!st?.isFile() || st.nlink!==1 || st.size!==item.size || fs.realpathSync(file)!==file)return;
  const hash=createHash('sha256');
  for await(const chunk of fs.createReadStream(file))hash.update(chunk);
  project.legacy_verified=hash.digest('hex')===item.sha256;
}

async function index(dir) {
  const root=fs.realpathSync(dir);
  const target=resolve(__dirname,'../workspace.local.js');
  const projects=await scan(root);
  if(!projects.length)throw Error('没有可索引的项目。');
  const prefix='window.personal = ';
  for(const p of projects){
    if(p.legacy||p.migrated)await archiveDetails(p,join(root,p.legacy_folder||''));
    p.root=root;
    p.id='disk:'+JSON.stringify([root,p.id]);
    for(const a of p.artifacts){
      a.url=pathToFileURL(join(root,a.path)).href+'?v='+a.file.lastModified;
      if(/\.(md|json|txt|csv|srt|vtt)$/i.test(a.name)&&a.file.size<=500000)a.text=await a.file.text();
      if(/\.(glb|vrm)$/i.test(a.name)&&fs.existsSync(join(__dirname,'../motions.js'))){
        const details=require('../motions.js').inspectPath(join(root,a.path));
        if(details)a.motion=details;
      }
      delete a.file;
    }
  }
  const lock=join(__dirname,'../../director/scripts/feedback.cjs');
  const release=join(__dirname,'../../director/scripts/release.cjs');
  const manifest=join(root,'project.json');
  const single=projects.length===1&&fs.lstatSync(manifest,{throwIfNoEntry:false})?.isFile();
  // Keep media verification outside the shared index lock.
  if(single&&fs.existsSync(release)){
    const row=projects[0];
    try{
      const meta=JSON.parse(fs.readFileSync(manifest,'utf8').replace(/^\uFEFF/,''));
      const api=require(release);
      api.markChanges(root,meta,row);
      api.addBoardCopy?.(root,meta,row,()=>true);
      if(!row.recheck&&row.board_group!=='归档'){
        const helper=join(__dirname,'../../director/scripts/learning.cjs');
        if(fs.existsSync(helper))try{
          const notes=require(helper);
          notes.attach(notes.read(resolve(__dirname,'..')),meta,row);
        }catch{console.warn('制作复盘暂不可用。')}
      }
      if(row.recheck&&row.units)row.progress=progressOf(row);
    }catch{row.stale=true;row.next='project.json 无法读取，请修复原记录。'}
  }
  const merge=()=>{
    // A CLI reply or a browser post can land while large assets are scanned.
    // Read its final revision at commit time, never overwrite a newer conversation.
    for(const project of projects)project.managed=false;
    if(single){
      const project=projects[0], path='review/feedback.json', file=join(root,path);
      project.artifacts=project.artifacts.filter(a=>a.path!==path);
      const stat=fs.lstatSync(file,{throwIfNoEntry:false});
      if(stat?.isFile() && fs.realpathSync(file)===file && stat.size<=4000000){
        if(fs.existsSync(lock)){
          try{
            const items=require(lock).list(root);
            project.feedback=JSON.stringify({version:1,items});
            const repairs=join(__dirname,'../../director/scripts/repairs.cjs');
            if(project.units?.at(-1)?.kind==='episode'&&items.some(n=>n.cite)&&fs.existsSync(repairs))
              project.repair=require(repairs).projection(JSON.parse(fs.readFileSync(manifest,'utf8').replace(/^\uFEFF/,'')),items);
          }
          catch{project.stale=true;project.next='项目或批注无法读取，请修复原记录。'}
        }else project.feedback=fs.readFileSync(file,'utf8');
      }
      project.managed=!project.stale&&!project.legacy&&!['锁定','归档'].includes(project.board_group);
    }
    let old=[];
    if(fs.existsSync(target)){
      const prev=fs.readFileSync(target,'utf8').trim();
      if(!prev.startsWith(prefix)||!prev.endsWith(';'))throw Error('已有非标准本机索引，已停止更新。');
      old=JSON.parse(prev.slice(prefix.length,-1));
    }
    const tmp=target+'.'+process.pid+'.tmp';
    fs.writeFileSync(tmp,prefix+JSON.stringify([...projects,...old.filter(p=>p.root!==root)])+';\n',{mode:0o600,flag:'wx'});
    fs.renameSync(tmp,target);
  };
  if(fs.existsSync(lock))require(lock).withLock(target+'.lock',merge);
  else merge();
  // Keep the optional documentation snapshot independent of project updates.
  if(fs.existsSync(join(__dirname,'docs.cjs'))){
    try {require('./docs.cjs').refreshLocal()}
    catch {console.warn('能力文档更新失败。请单独运行 node scripts/docs.cjs --local')}
  }
  console.log('Indexed',projects.length,'projects.');
}
module.exports={scan};
if(require.main===module){
if(process.argv.length!==3){
  console.error('Usage: node scripts/index.cjs /path/to/work');
  process.exitCode=2;
}else index(process.argv[2]).catch(e=>{console.error(e.message);process.exitCode=1});
}
