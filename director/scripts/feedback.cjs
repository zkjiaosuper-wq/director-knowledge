// Project notes are data. Only the director chooses whether to change a stage.
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');

const stages = ['idea','script','storyboard','build','review','done'];
const decisions = ['fixed','kept','clarify'];
const maxBytes = 4000000;
const stat = file => fs.lstatSync(file,{throwIfNoEntry:false});
const pending = item => item.status==='open' || item.status==='clarify';
const uuid = id => typeof id==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
const validText = s => typeof s==='string' && s.trim() && s.length<=4000 && !s.includes('\0');

function check(ok, message='批注格式无效，请检查 review/feedback.json') {
  if (!ok) throw Error(message);
}

// Publish a nonempty directory atomically. A contender may only remove the
// exact marker of a dead PID, never the marker of a subsequent owner.
function recover(lock) {
  if (!stat(lock)?.isDirectory()) return;
  const [owner] = fs.readdirSync(lock);
  const match = /^(\d+)\.([0-9a-f-]+)$/.exec(owner);
  if (!match || !uuid(match[2]) || +match[1]<=0) return;
  try { process.kill(+match[1],0); }
  catch (err) {
    if (err.code==='ESRCH') fs.unlinkSync(path.join(lock,owner));
  }
}

function withLock(lock, fn) {
  const wait = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now()+2000;
  const owner = process.pid+'.'+randomUUID();
  const staging = lock+'.'+owner;
  fs.mkdirSync(staging,{mode:0o700});
  try {
    fs.writeFileSync(path.join(staging,owner),'',{flag:'wx'});
    for (;;) {
      try { fs.renameSync(staging,lock); break; }
      catch (err) {
        if (!['EEXIST','ENOTEMPTY'].includes(err.code)) throw err;
        check(Date.now()<deadline,'文件正由其他进程更新，请稍后重试。锁目录 '+lock);
        try { recover(lock); } catch (e) { if (e.code!=='ENOENT') throw e; }
        Atomics.wait(wait,0,0,20);
      }
    }
    try { return fn(); }
    finally { fs.renameSync(lock,staging); }
  } finally {
    fs.rmSync(path.join(staging,owner),{force:true});
    fs.rmdirSync(staging);
  }
}

function project(dir,write=false,replyOnly=false) {
  const root = path.resolve(dir);
  check(stat(root)?.isDirectory(),'请选择项目目录，不支持软链接');
  const manifest = path.join(root,'project.json');
  check(stat(manifest)?.isFile(),'需要常规 project.json');
  const meta = JSON.parse(fs.readFileSync(manifest,'utf8').replace(/^\uFEFF/,''));
  check(meta && typeof meta==='object' && !Array.isArray(meta),'项目记录格式错误');
  check(!write || meta.legacy!==true || meta.read_only!==true,'历史档案只读，请在新项目接续');
  check(!write || (meta.paused!==true&&!['archived','discarded','paused'].includes(meta.lifecycle)&&(replyOnly||!sealed(meta))),'已锁定或归档的作品不接收新批注');
  const unit=meta.active_unit&&Array.isArray(meta.units)&&meta.units.find(x=>x.id===meta.active_unit);
  check(!write||replyOnly||!sealed(unit),'已锁定的单元不接收新批注');
  const review = path.join(root,'review');
  const info = stat(review);
  check(!info || info.isDirectory(),'review 必须是项目内的普通目录');
  return {meta, review, units:meta.units, unit:unit?.id, stage:meta.stage ?? 'idea', file:path.join(review,'feedback.json')};
}

function validPath(file) {
  return typeof file==='string' && file.length<=4096 && !/[\\:\0]/.test(file) &&
    file.split('/').every(part=>part && !part.startsWith('.'));
}

// Outside reviewers can keep their own short identifiers across versions.
const validSource = value => typeof value==='string' && value!=='director' && /^[a-z][a-z0-9_-]{0,63}$/.test(value);

function read(file) {
  const info = stat(file);
  if (!info) return {version:1,items:[]};
  check(info.isFile() && info.nlink===1 && info.size<=maxBytes,'需要 4 MB 内无链接的批注文件');
  const data = JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  check(data?.version===1 && Array.isArray(data.items),'无法识别批注文件版本或条目');
  const ids = new Set();
  for (const item of data.items) {
    check(uuid(item?.id) && !ids.has(item.id) && validText(item.text));
    ids.add(item.id);
    check(stages.includes(item.stage) && validSource(item.source));
    check(item.kind==='suggestion' || (item.kind==='request' && item.source==='owner'));
    check((item.status==='open' || decisions.includes(item.status)) &&
      (item.reply===undefined ? item.status==='open' : validText(item.reply)));
    check(Number.isFinite(Date.parse(item.createdAt)) && Number.isFinite(Date.parse(item.updatedAt)));
    check(item.file===undefined || validPath(item.file));
    check(item.version===undefined || (item.file && typeof item.version==='string'));
    check(item.at===undefined || (item.file && Number.isFinite(item.at) && item.at>=0));
    check(item.history===undefined || Array.isArray(item.history));
    if(item.repair)check(uuid(item.repair.id)&&item.cite&&item.unit&&Array.isArray(item.repair.steps)&&
      item.repair.steps.every(step=>step&&typeof step.unit==='string'&&
        (step.action===undefined||(['revise','verify','keep'].includes(step.action)&&validText(step.reason)))));
  }
  return data;
}

// Derive the effective thread from registration order, including old projects.
// Keep the original file, replies and revision history intact.
function scriptRef(item) {
  if(item?.stage!=='idea'||item.kind!=='request'||item.source!=='owner')return;
  const m=/^必读完整剧本（[^）]+） (refs\/script-([a-f0-9]{64})\.(?:md|txt))。/.exec(item.text);
  if(m&&item.id===require('./refs.cjs').requestIdFor(m[2],item.unit))return m[1];
}
function effective(items){
  const seen=new Set(), result=items.slice();
  for(let i=items.length-1;i>=0;i--){
    const item=items[i];
    if(!scriptRef(item))continue;
    if(seen.has(item.unit)&&pending(item))result[i]={...item,status:'superseded'};
    seen.add(item.unit);
  }
  return result;
}
// Keep the original thread intact. The release receipt, not a second write to
// feedback.json, determines whether a late note can still affect the cut.
const sealed=u=>!!u&&(u.locked===true||['published','locked'].includes(u.lifecycle)||u.publication?.status==='published');
const blocks=n=>n.kind==='request'||!!n.repair||!!scriptRef(n);
function carried(p,n){
  if(!pending(n))return false;
  const owner=p.units?.find(u=>u.id===(n.unit||p.active_unit))||p;
  return sealed(owner)||sealed(p)||!!(p.active_unit&&n.unit&&n.unit!==p.active_unit&&!blocks(n));
}
function triage(p,items){
  const open=items.filter(pending);
  const carry=open.filter(n=>carried(p,n));
  const active=open.filter(n=>(!n.unit||n.unit===p.active_unit)&&!carried(p,n));
  return {active,carry,blocked:active.some(blocks)};
}
function list(dir, open=false) {
  const items=effective(read(project(dir).file).items);
  return open ? items.filter(pending) : items;
}

function add(items, review, current, input, now) {
  const {source='collaborator',kind='suggestion',stage=current,text,file,at,version,requestId=randomUUID()} = input;
  check(uuid(requestId),'requestId 必须是 UUID');
  check(validText(text),'请提供 1–4000 字符的批注');
  check(validSource(source) && stages.includes(stage),'来源或阶段无效');
  check(kind==='suggestion' || (kind==='request' && source==='owner'),'只有用户可以提出明确要求');
  const item = {id:requestId,source,kind,stage,text:text.trim(),status:'open',createdAt:now,updatedAt:now};
  if(input.unit)item.unit=input.unit;
  if(input.cite){item.cite=input.cite;item.cited_sha256=input.digest}
  if (file!==undefined) {
    check(validPath(file) && file!=='review/feedback.json','请使用项目内产物的相对路径');
    if(file.startsWith('units/'))check(file.split('/')[1]===(input.cite??input.unit),'请在当前单元提交批注');
    item.file=file;
  }
  if (at!==undefined) {
    check(file && (typeof at==='number' || (typeof at==='string' && at.trim())) &&
      Number.isFinite(+at) && +at>=0,'请指定产物和非负时码（秒）');
    item.at=+at;
  }
  if (version!==undefined) check(file && typeof version==='string','版本需要指定产物');
  const prior = items.find(row=>row.id===requestId);
  if (prior) {
    check(['source','kind','text','file','at','unit','cite'].every(k=>item[k]===prior[k]) &&
      (input.stage===undefined || prior.stage===stage) &&
      (version===undefined || version===prior.version),'同一请求编号对应了不同批注');
    return prior;
  }
  if (file) {
    const target = path.join(path.dirname(review),file);
    const info = stat(target);
    check(info?.isFile() && fs.realpathSync(target)===path.join(fs.realpathSync(path.dirname(review)),file),
      '产物不存在或经过软链接');
    item.version=String(info.mtimeMs);
    check(version===undefined || version===item.version,'产物已更新，请刷新后再批注');
  }
  items.push(item);
  return item;
}

function change(items, action, {id,status,reply}, now) {
  const item = items.find(row=>row.id===id);
  check(item,'没有找到该批注');
  const reopen = action==='reopen';
  if (reopen) check(item.status!=='open','该批注已在待处理列表');
  else check(pending(item) && decisions.includes(status),'请使用有效的处理结果，已关闭的批注须先重新打开');
  check((reopen && reply===undefined) || validText(reply),'请提供 1–4000 字符的处理理由');
  const past=reopen&&item.repair&&!pending(item)?item.repair:undefined;
  (item.history ??= []).push({status:item.status,reply:item.reply,updatedAt:item.updatedAt,...(past&&{repair:past})});
  if(past)delete item.repair;
  item.status=reopen?'open':status;
  if (reply===undefined) delete item.reply;
  else item.reply=reply.trim();
  item.updatedAt=now;
  return item;
}

function mutate(dir, action, input) {
  check(['add','resolve','reopen','revise','impact'].includes(action),'批注操作无效');
  const replyOnly=action==='resolve'&&input.status==='kept';
  const {meta,review,file,stage,unit,units} = project(dir,true,replyOnly);
  if(action!=='impact'&&input.unit!==undefined)check(unit===input.unit,'当前单元已变化，请刷新后重试');
  // Only the current thread receives the note. A reference to a prior
  // delivery never selects that unit for editing or resumes its work.
  if (input.cite!==undefined) {
    const ref=Array.isArray(units)&&units.at(-1)?.id===unit&&units.find(u=>u.id===input.cite);
    check(action==='add'&&unit&&input.unit===unit&&typeof input.cite==='string'&&
      ref&&ref.id!==unit&&!ref.legacy&&['delivered','accepted'].includes(ref.lifecycle)&&
      ref.stage==='done'&&/^[0-9a-f]{64}$/.test(ref.delivery_sha256)&&
      (input.file===undefined||input.file===ref.delivery_file)&&
      (input.stage===undefined||input.stage==='done'),'请指定当前单元并引用未锁定的前次交付');
    require('./units.cjs').verifyDelivery(fs.realpathSync(dir),ref);
    if(ref.kind==='episode'&&input.kind==='request')
      check(!ref.publication&&(!units.at(-1).publication||units.at(-1).publication.status==='rejected'),
        '交付已进入发布流程，请先核对原发布包');
    input={...input,digest:ref.delivery_sha256,file:ref.delivery_file,stage:'done'};
  }
  if (action==='add') fs.mkdirSync(review,{recursive:true,mode:0o700});
  check(stat(review)?.isDirectory(),'没有可用的项目批注目录');
  return withLock(path.join(review,'.feedback.lock'),()=>{
    const data = read(file);
    const now = new Date().toISOString();
    const before = data.items.length;
    const note=data.items.find(x=>action==='impact'?input.repair&&x.repair?.id===input.repair:x.id===input.id);
    const carry=note&&carried(meta,note);
    if(carry)check(replyOnly,'旧集或锁定版只允许回复 kept，修改请在新单元处理');
    else if(action!=='add'&&unit&&note?.unit)check(note.unit===unit,'这是其他单元的批注');
    if(action==='reopen'&&note?.cite&&note.kind==='request'&&units?.at(-1)?.kind==='episode'){
      const cited=units.find(u=>u.id===note.cite);
      check(note.repair&&pending(note)||(cited?.stage==='done'&&!cited.publication&&
        ['accepted','delivered'].includes(cited.lifecycle)&&!units.at(-1).publication),'该版已锁定、换版中或正在发布，请重新引用可修改的交付');
    }
    if(action==='resolve'&&note?.cite&&!carry)require('./repairs.cjs').resolve(dir,meta,note,input);
    let result;
    if(action==='impact'||action==='revise'){
      const old=JSON.stringify(note);
      result=require('./repairs.cjs').decide(dir,meta,data.items,note,action,input);
      if(JSON.stringify(result)===old)return result;
      result.updatedAt=now;
    }else result=action==='add'?add(data.items,review,stage,{...input,unit},now):change(data.items,action,input,now);
    if (action==='add' && before===data.items.length) return result;
    const json = JSON.stringify(data,null,2)+'\n';
    check(Buffer.byteLength(json)<=maxBytes,'批注将超过 4 MB，请先归档已有记录');
    const tmp = path.join(review,'.feedback.'+randomUUID()+'.tmp');
    try {
      fs.writeFileSync(tmp,json,{mode:0o600,flag:'wx'});
      fs.renameSync(tmp,file);
    } finally { fs.rmSync(tmp,{force:true}); }
    return result;
  });
}
// CLI and file-board originate outside the existing project transaction.
function write(dir,action,input){
  const root=fs.realpathSync(dir);
  check(stat(path.resolve(dir))?.isDirectory(),'请选择常规项目目录');
  return withLock(path.join(root,'.project.lock'),()=>mutate(root,action,input));
}
// One read-only pass over direct children. No board, job store or artifact scan.
function inbox(parent){
  const base=fs.realpathSync(parent),projects=[],blocked=[];
  for(const entry of fs.readdirSync(base,{withFileTypes:true})){
    const id=entry.name;
    if(!entry.isDirectory()||id.startsWith('.'))continue;
    try{
      const root=path.join(base,id),st=stat(path.join(root,'project.json'));
      if(!st)continue;
      check(st.isFile()&&st.nlink===1&&st.size<=4*1024*1024);
      const {meta,file,unit}=project(root);
      const units=meta.units??[],row=units.at(-1)??meta;
      check((!meta.id||meta.id===id)&&stages.includes(meta.stage)&&Array.isArray(units)&&
        (!units.length?!meta.active_unit:!!unit&&unit===meta.active_unit));
      const {active:items}=triage(meta,effective(read(file).items));
      const redraw=['requested','review'].includes(row.redraw?.status)?row.redraw.status:undefined;
      if(!items.length&&!redraw)continue;
      const open=items.filter(n=>n.status==='open'&&!scriptRef(n));
      const references=items.filter(n=>n.status==='open'&&scriptRef(n)).length;
      const clarify=items.filter(n=>n.status==='clarify').length;
      projects.push({project:id,unit,open:open.length,requests:open.filter(n=>n.kind==='request').length,
        clarify,references,redraw,oldest:open.map(n=>n.updatedAt).sort()[0]});
    }catch{blocked.push({project:id,reason:'请检查项目和批注记录'})}
  }
  projects.sort((a,b)=>Number(!!b.redraw)-Number(!!a.redraw)||
    Number(!!b.requests)-Number(!!a.requests)||(a.oldest||'~').localeCompare(b.oldest||'~')||
    a.project.localeCompare(b.project));
  return {projects,blocked};
}
module.exports={mutate,write,list,inbox,withLock,effective,scriptRef,triage};
