// Host-side installer for the fixed, built-in Markdown targets. Never load
// code, paths, templates, or shell arguments supplied by a project or a note.
'use strict';
const fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {withLock}=require('./feedback.cjs');
const {deliveryDigest,active}=require('./units.cjs');
const learning=require('./learning.cjs');
const {split,render,method,hash}=require('./skill-pages.cjs');
const skills=path.resolve(__dirname,'../..'),board=path.join(skills,'review-board');
const folder=path.resolve(skills,'../var/skill-writeback');
const manifest=path.join(folder,'installed.json');
const receiptDir='.skill-receipts';
const stat=f=>fs.lstatSync(f,{throwIfNoEntry:false});
// Standalone skill installations have no publisher. Never resolve a module,
// remote or working directory from the incoming project.
const versioned=()=>!!stat(path.join(folder,'knowledge/enabled'))?.isFile();
const versions=()=>require('../../../scripts/knowledge/repository.cjs');
function knowledge(b){
  if(!canonical(b)||!versioned())return;
  try{return versions().status()}catch{return {state:'blocked'}}
}
const hexdigest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const eligible=r=>r?.state==='verified'&&['skill','reference'].includes(r.placement);
const canonical=b=>fs.realpathSync(b)===board&&fs.realpathSync(skills)===skills;
const signature=r=>hash(JSON.stringify([r.id,r.skill,r.scope,r.when,r.change,r.check,r.placement,r.steps||[]]));
const recordHash=rows=>hash(JSON.stringify(rows));
const targets=r=>[r.skill+'/SKILL.md',...(r.placement==='reference'?[r.skill+'/'+method(r.id)]:[])];
function check(ok,reason){if(!ok)throw Error(reason)}
function directory(dir,create=false){
  if(create&&!stat(dir)){
    try{fs.mkdirSync(dir,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
  }
  check(stat(dir)?.isDirectory()&&fs.realpathSync(dir)===dir,'技能或记录目录异常，不能使用软链接');
}
function read(file,limit=1024*1024){
  const s=stat(file);
  if(!s)return null;
  check(s.isFile()&&s.nlink===1&&s.size<=limit&&fs.realpathSync(file)===file,'请核对常规文件 '+path.basename(file));
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(fs.readFileSync(file));
}
function replace(file,next,prev,limit,permissions){
  directory(path.dirname(file));
  const temp=path.join(path.dirname(file),'.studio-'+randomUUID()+'.tmp');
  try{
    if(next!==null){
      const mode=permissions||(stat(file)?.mode&0o777)||0o600;
      const fd=fs.openSync(temp,'wx',0o600);
      try{fs.writeFileSync(fd,next);fs.fchmodSync(fd,mode);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
    }
    check(read(file,limit)===prev,'写入前文件发生变化，已停止');
    if(next===null)fs.unlinkSync(file);
    else if(prev===null)fs.linkSync(temp,file);
    else fs.renameSync(temp,file);
  }finally{fs.rmSync(temp,{force:true})}
}
function validName(rel){
  const [name,...rest]=rel.split('/');
  return learning.skills.includes(name)&&/^(?:SKILL\.md|references\/production-[1-9]\d*\.md)$/.test(rest.join('/'));
}
function index(){
  const raw=read(manifest);
  const state=raw===null?{version:1,accepted:{},files:{}}:JSON.parse(raw);
  check(state.version===1&&Object.entries(state.accepted).every(([id,v])=>/^[1-9]\d*$/.test(id)&&hexdigest(v))&&
      Object.entries(state.files).every(([name,v])=>validName(name)&&hexdigest(v)),'技能写回索引异常，原文件已保留');
  return {state,raw};
}
// The child can submit only evidence and a digest-bound receipt. No output
// name or Markdown text is accepted in this handoff.
function submit(root,project,owner,review){
  const k=learning.key(project,owner),saved=learning.read(board).deliveries[k];
  check(saved&&saved.rows.length===review.lessons.length,'复盘记录发生变化，请重新核对');
  const proofs=[];
  for(const [i,row] of saved.rows.entries()){
    if(!eligible(row))continue;
    check(learning.keyOf(row)===learning.keyOf(review.lessons[i])&&review.pairs[i],'需要本次复盘的实测依据');
    proofs.push({id:row.id,pair:review.pairs[i]});
  }
  // An otherwise empty delivery also gives an interrupted push a chance to
  // finish. Such a receipt doesn't authorize any new file.
  if(!proofs.length&&!versioned()&&!saved.rows.some(r=>r.state==='pending'))return false;
  const dir=path.join(root,receiptDir);
  directory(dir,true);
  const file=path.join(dir,k+'.json');
  const value=JSON.stringify({version:1,key:k,rows:recordHash(saved.rows),proofs})+'\n';
  replace(file,value,read(file));
  return true;
}
function authorize(root,db,approved){
  check(!stat(root)?.isSymbolicLink(),'请使用正式项目目录');
  root=fs.realpathSync(root);
  const dir=path.join(root,receiptDir);
  directory(dir);
  const meta=path.join(root,'project.json');
  const original=read(meta,16*1024*1024);
  const project=JSON.parse(original.replace(/^\uFEFF/,''));
  check(project.id===path.basename(root)&&!['archived','discarded'].includes(project.lifecycle),'项目状态或编号不符');
  const owners=active(project)?project.units:[project];
  const accepted={};
  for(const owner of owners){
    const k=learning.key(project,owner);
    const report=db.deliveries[k];
    if(!k||!report)continue;
    const candidates=report.rows.filter(row=>eligible(row)&&eligible(db.lessons[row.id-1])&&!approved[row.id]);
    if(!candidates.length)continue;
    const raw=read(path.join(dir,k+'.json'),128*1024);
    if(raw===null)continue;
    const receipt=JSON.parse(raw);
    check(receipt.version===1&&receipt.key===k&&receipt.rows===recordHash(report.rows)&&Array.isArray(receipt.proofs),'复盘与交付凭据不一致');
    const unit=owner===project?undefined:owner.id;
    check(!unit||owner.delivery_file?.startsWith('units/'+unit+'/'),'单元目录不匹配');
    check(deliveryDigest(root,owner.delivery_file)===owner.delivery_sha256,'主件与复盘交付版本不一致');
    for(const r of candidates){
      const row=db.lessons[r.id-1],pair=receipt.proofs.find(x=>x?.id===r.id)?.pair;
      check(signature(row)===signature(r)&&learning.usable(r)&&learning.observed(r)&&(r.scope===project.type||r.scope==='all'),'仅接受同一条脱敏经验和对应作品类型');
      const digests=learning.proof(root,unit,pair);
      check(digests&&digests.every((v,i)=>v===r.digests[i]),'实测对照已变化，请重新核对');
      accepted[r.id]=signature(r);
    }
  }
  check(read(meta,16*1024*1024)===original,'核验期间项目已变化，请重试');
  return accepted;
}
function materialize(db,accepted){
  const activeRows=[];
  for(const [id,expected] of Object.entries(accepted)){
    const row=db.lessons[id-1];
    check(row&&signature(row)===expected,'经验与已核验版本不符，保留技能原文');
    if(row.state==='retired')continue;
    check(eligible(row)&&learning.usable(row),'已核验的经验状态异常');
    activeRows.push(row);
  }
  return render(activeRows);
}
// A managed section is part of the actual SKILL.md. Preserve every byte on
// both sides, and never replace an unknown module or a human-edited section.
function plan(state,wanted){
  const changes=[];
  for(const rel of new Set([...wanted.keys(),...Object.keys(state.files)])){
    check(validName(rel),'仅支持内置技能的指定 Markdown 文件');
    const file=path.join(skills,rel),main=rel.endsWith('/SKILL.md');
    directory(path.dirname(file));
    const prev=read(file),requested=wanted.get(rel)||null;
    let old=prev,next=requested;
    if(main){
      const {base,before,after,block}=split(prev||'');
      check(base.replace(/^\uFEFF/,'').startsWith('---')&&base.split(/\r?\n---\s*\r?\n/)[0].split(/\r?\n/).some(line=>line.trim()==='name: '+rel.split('/')[0]),'技能原文缺失或名称不符 '+rel);
      old=block||null;
      next=before+(requested||'')+after;
    }
    check(!old||hash(old)===state.files[rel]||old===requested,'保留已修改的文件，请核对 '+rel);
    check(next===null||Buffer.byteLength(next)<=1024*1024,'技能文档容量不足，保留原件');
    if(prev!==next)changes.push({file,rel,prev,next,main});
  }
  // Create references before linking, and remove links before retiring files.
  return changes.sort((a,b)=>(a.next===null?2:a.main?1:0)-(b.next===null?2:b.main?1:0));
}
// Private pending views are separate from the verified file registry. Each
// write shares the target skill's lock with its portable learn.py editor.
function refreshPending(){
  const db=learning.read(board),failed=[],limit=16*1024*1024;
  for(const skill of learning.skills){
    const dir=path.join(skills,skill);
    if(!stat(path.join(dir,'SKILL.md')))continue;
    try{
      directory(dir);
      const file=path.join(dir,'pending.json'),lock=path.join(dir,'.learning.lock');
      const serialize=()=>JSON.stringify(learning.pending(db,skill),null,2)+'\n';
      if(read(file,limit)===serialize())continue;
      fs.mkdirSync(lock,{mode:0o700});
      try{
        const prior=read(file,limit),next=serialize();
        if(prior!==next){
          check(Buffer.byteLength(next)<=limit,'待验证文件过大');
          if(prior!==null)check(Array.isArray(JSON.parse(prior)),'待验证文件异常');
          replace(file,next,prior,limit,0o600);
        }
      }finally{fs.rmdirSync(lock)}
    }catch{failed.push(skill)}
  }
  return failed;
}
function apply(root,mode='sync',retirement=null){
  check(process.env.DIRECTOR_SKILL_WRITEBACK!=='supervised','由派工程序核验写入，导演会话无需调用维护命令');
  check(canonical(board),'仅支持本工作室的正式技能目录');
  check(['sync','base','check'].includes(mode),'未知维护操作');
  const db=learning.read(board);
  const initial=index().state;
  const additions=root?authorize(root,db,initial.accepted):{};
  if(mode!=='check'){
    directory(path.dirname(folder),true);
    directory(folder,true);
    directory(path.join(folder,'history'),true);
  }
  const sync=()=>{
    const {state,raw}=index();
    const accepted={...state.accepted,...additions};
    const current=learning.read(board);
    if(retirement){
      const {id,reason,expected}=retirement;
      check(!root&&mode==='sync'&&versioned()&&Number.isSafeInteger(id)&&id>0&&
        typeof reason==='string'&&reason.trim()&&reason.length<=240,'请指定经验与撤回依据');
      const v=versions(),entry=current.lessons[id-1];
      check(eligible(entry)&&accepted[id]===signature(entry)&&v.catalog().public.includes(id),'这条经验已变更或尚未公开');
      check(v.status().state==='synced'&&expected===v.head(),'版本已变化，请同步后重新核对');
      // Preflight the complete file plan before retiring the record.
      entry.state='retired';
    }
    for(const [id,digest] of Object.entries(accepted)){
      const r=current.lessons[id-1];
      check(r&&signature(r)===digest,'已核验经验发生变化，保留技能文件');
      if(r.state==='retired'){
        check(!root,'请先由维护者核对停用记录');
        delete accepted[id];
      }
    }
    const wanted=mode==='base'?new Map():materialize(current,accepted);
    const changes=plan(state,wanted);
    const files=Object.fromEntries(Array.from(wanted,([k,text])=>[k,hash(text)]));
    const next=JSON.stringify({version:1,accepted,files})+'\n';
    const changed=changes.map(x=>'skills/'+x.rel);
    if(mode==='check'){
      check(!changes.length&&(!raw||next===raw),'已验证内容和已安装文件有差异');
    }else if(changes.length||next!==raw){
      const log=path.join(folder,'history',Date.now()+'-'+randomUUID()+'.json');
      // This recovery copy stays outside the project, viewer and served docs.
      fs.writeFileSync(log,JSON.stringify({state,files:changes.map(({rel,prev,next})=>({rel,prev,after:next&&hash(next)}))})+'\n',{flag:'wx',mode:0o600});
      const done=[];
      let saved=false;
      try{
        for(const step of changes){
          replace(step.file,step.next,step.prev);done.push(step);
        }
        for(const item of done)check(read(item.file)===item.next,'回读技能文件不一致');
        if(next!==raw){replace(manifest,next,raw);saved=true}
        if(retirement)learning.list(board,{retire:String(retirement.id),reason:retirement.reason,
          expectedKey:learning.keyOf(current.lessons[retirement.id-1])});
      }catch(err){
        if(saved)try{replace(manifest,raw,next)}catch{/* keep the recovery copy */}
        for(const {file,next,prev} of done.reverse()){
          try{replace(file,prev,next)}catch{/* preserve concurrent edits and the backup */}
        }
        throw err;
      }
    }
    if(mode!=='check'&&(changed.length||next!==raw)){
      const workspace=path.join(board,'workspace.local.js');
      const st=stat(workspace);
      if(st?.isFile()&&st.nlink===1){
        try{fs.utimesSync(workspace,st.atime,new Date())}catch{console.warn('技能文件已更新，请刷新看板索引。')}
      }
    }
    return {state:mode==='base'?'base':'written',changed,files:Object.keys(files).map(f=>'skills/'+f),confirmed:Object.keys(additions).map(Number)};
  };
  if(mode==='check')return sync();
  const result=withLock(path.join(folder,'apply.lock'),()=>{
    const done=sync();
    if(mode==='sync'){
      const failed=refreshPending();
      if(failed.length)done.pending_errors=failed;
    }
    if(mode==='sync'&&versioned()){
      try{done.knowledge=versions().record()}catch{done.knowledge={state:'blocked'}}
    }
    return done;
  });
  // Keep network latency and a divergent remote outside production locks.
  if(result.knowledge?.state==='pending'){
    try{result.knowledge=versions().flush()}catch{/* retry on next delivery */}
  }
  return result;
}
function describe(b,report){
  const items=report.lessons.filter(eligible);
  if(!items.length)return {state:'no_changes',files:[]};
  if(!canonical(b))return {state:'separate_board',files:[]};
  const {state}=index();
  const files=new Set();
  for(const row of items){
    if(state.accepted[row.id]!==signature(row))return {state:'submitted',files:[]};
    for(const rel of targets(row)){
      check(validName(rel),'技能名不匹配');
      const text=read(path.join(skills,rel));
      if(!text||hash(rel.endsWith('SKILL.md')?split(text).block:text)!==state.files[rel])
        return {state:'conflict',files:[]};
      files.add('skills/'+rel);
    }
  }
  return {state:'written',files:[...files]};
}
// Only publish exact, installed fragments to the authenticated viewer. Never
// send arbitrary contents of the skills directory, the registry or receipts.
function projection(b,db){
  if(!canonical(b)||!stat(manifest))return;
  const {state}=index(),result={};
  const wanted=materialize(db,state.accepted);
  for(const [rel,text] of wanted){
    if(state.files[rel]!==hash(text))continue;
    const content=read(path.join(skills,rel));
    if(!content||(rel.endsWith('/SKILL.md')?split(content).block:content)!==text)continue;
    result[rel]=text;
  }
  const ids=db.lessons.filter(r=>eligible(r)&&state.accepted[r.id]===signature(r)&&targets(r).every(k=>result[k])).map(r=>r.id);
  return ids.length?{files:result,ids}:undefined;
}
module.exports={canonical,submit,apply,describe,projection,knowledge};
if(require.main===module){
  try{
    const [cmd,root,...extra]=process.argv.slice(2);
    check(!extra.length&&(cmd==='apply'?!!root:!root&&['sync','base','check'].includes(cmd)),'skill-writeback.cjs apply <project> | sync | base | check');
    const report=cmd==='apply'?apply(root):apply(null,cmd);
    console.log(JSON.stringify(report));
  }catch(e){console.error(e.message);process.exitCode=1}
}
