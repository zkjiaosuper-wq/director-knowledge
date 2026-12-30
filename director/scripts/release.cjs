// Files and receipts only. No provider clients, credentials, submission or scheduler.
'use strict';
const fs=require('node:fs'), path=require('node:path');
const {createHash}=require('node:crypto');
const {deliveryDigest,verifyDelivery,active}=require('./units.cjs');
const stat=f=>fs.lstatSync(f,{throwIfNoEntry:false});
const accepted=p=>['accepted','ready_to_publish'].includes(p.lifecycle);
const linked=p=>p.publication?.id && p.publication?.sha256;
const check=(ok,message)=>{if(!ok)throw Error(message)};
const token=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x);
const frozen=p=>p.legacy||p.read_only||p.completeSeries||p.paused||p.locked||
  ['paused','archived','discarded','locked','published'].includes(p.lifecycle);

function select(project,unit) {
  if(!active(project)){
    check(!unit,'单篇不能指定 --unit');
    return project;
  }
  const found=project.units.filter(x=>x.id===unit);
  check(unit&&found.length===1,'请用 --unit 指定唯一集号或版本');
  return found[0];
}

function verify(root,project,row){
  const digest=row===project?deliveryDigest(root,row.delivery_file):verifyDelivery(root,row);
  check(!row.delivery_sha256||row.delivery_sha256===digest,'交付内容已变化，请核对原版');
  return digest;
}

// Only collect release materials local to the selected unit. Never borrow another cover.
function materials(root,project,row,copyOnly=false){
  const prefix=row===project||row.legacy?'':'units/'+row.id+'/';
  const result={};
  for(const [role,names] of [['cover',['cover.png','cover.jpg']],['proof',['review.md']],['title',['title.txt']],['caption',['caption.txt']]]){
    if(copyOnly&&role!=='title'&&role!=='caption')continue;
    if(role==='title'&&project.type!=='video')continue;
    const name=names.map(x=>prefix+x).find(rel=>stat(path.join(root,rel)));
    if(!name)continue;
    const size=stat(path.join(root,name)).size;
    if(role==='title'||role==='caption')check(size>0&&size<=8192,'发布文案 '+name+' 需为非空 UTF-8 文本，最多 8192 字节');
    else check(size<=(role==='cover'?20000000:8000000),'发布材料过大');
    result[role]={file:name,sha256:deliveryDigest(root,name)};
  }
  return result;
}

function item(root,p,u) {
  const unit=u===p?null:u.id;
  const title=u.delivery_copy?.title||[p.name,unit,unit&&u.title!==unit&&u.title].filter(Boolean).join(' · ');
  const row={project:path.basename(root),unit,type:p.type,title,stage:u.stage,
    lifecycle:u.lifecycle||(u.stage==='done'?'delivered':null),sha256:u.delivery_sha256};
  if(linked(u)){
    const {platform,id,status,revision,work_id,updated}=u.publication;
    row.publication={platform,id,status,revision,work_id,updated};
  }
  return row;
}

// Read the same bytes that were checked. Never borrow another episode's text or a production brief.
function text(root,entry){
  const bytes=fs.readFileSync(path.join(root,entry.file));
  check(createHash('sha256').update(bytes).digest('hex')===entry.sha256,'发布文案读取期间已变化');
  const raw=bytes.toString('utf8').replace(/\r\n/g,'\n');
  check(!/[\x00-\x09\x0b-\x1f\x7f\u0085\u2028\u2029\ufffd]/u.test(raw),'发布文案 '+entry.file+' 需要有效的 UTF-8 纯文本');
  return raw.trim();
}
function wording(root,p,u,files,finishing=false){
  // An older edition can keep its project / episode title. Never turn a title into a caption.
  check(files.title||(!finishing&&!u.delivery_copy),'请在本次交付目录补齐发布标题 title.txt');
  check(files.caption,'请在本次交付目录补齐作品说明 caption.txt，不能用片名代替');
  const title=files.title?text(root,files.title):item(root,p,u).title;
  const caption=text(root,files.caption);
  check(title&&!title.includes('\n')&&[...title].length<=120,'发布文案 title.txt 需要单行标题，最多 120 个字符');
  check(caption&&caption!==title&&!/\n\s*\n/.test(caption)&&[...caption].length<=1000,
    '发布文案 caption.txt 需要独立说明，最多 1000 个字符，行间不留空行');
  if(u.delivery_copy&&!finishing)check(u.delivery_copy.title===title&&
    u.delivery_copy.title_sha256===files.title.sha256&&u.delivery_copy.caption_sha256===files.caption.sha256,
    '交付后的发布文案已变化，请重新 finish 并验收');
  return {title,caption};
}
// Only hand the board the two selected texts. A directory scan must not rehash
// entire movies or expose release metadata, the inbox, or unrelated .txt files.
function addBoardCopy(root,p,row,allow){
  if(p.type!=='video'||p.legacy||p.release_target==='offline'||row.stale)return;
  for(const u of (p.units?.length?p.units:[p])){
    if(u.stage!=='done'||u.legacy||u.redraw||u.release_target==='offline'||!u.delivery_file)continue;
    const target=u===p?row:row.units?.find(x=>x.id===u.id);
    if(!target||target.recheck||!row.artifacts.some(a=>a.stage==='done'&&a.path===u.delivery_file&&
      a.unit===(u===p?undefined:u.id)&&/\.mp4$/i.test(a.name)))continue;
    try{
      const files=materials(root,p,u,true);
      if(!files.caption&&!files.title&&!u.delivery_copy&&!u.accepted_files?.caption)continue;
      if(u.accepted_files)for(const field of ['title','caption']){
        const pin=u.accepted_files[field], file=files[field];
        check(pin?.file===file?.file&&pin?.sha256===file?.sha256,'发布文案已变化');
      }
      const copy=wording(root,p,u,files);
      if(!allow(copy.title,copy.caption)){
        target.copy_unavailable=true;
        continue;
      }
      for(const role of ['title','caption']){
        if(!files[role])continue;
        const rel=files[role].file;
        row.artifacts.push({stage:'done',name:path.basename(rel),path:rel,copyRole:role,text:copy[role],
          ...(u!==p?{unit:u.id}:{}),...(!files.title?{inheritedTitle:copy.title}:{})});
      }
    }catch{
      // A missing or changed text must not take the film or a sibling episode offline.
      target.copy_unavailable=true;
    }
  }
}
function sealCopy(root,p,u){
  if(!require('./delivery.cjs').online(p,u))return;
  const files=materials(root,p,u);
  const {title}=wording(root,p,u,files,true);
  u.delivery_copy={title,title_sha256:files.title.sha256,caption_sha256:files.caption.sha256};
}
// Read-only preflight, including an already staged candidate. No path to a new candidate or receipt.
function preview(root,p,u,expected){
  check(require('./delivery.cjs').online(p,u)&&u.stage==='done'&&!frozen(p)&&!frozen(u)&&!u.redraw&&
    (!u.publication||u.publication.status==='candidate'),'仅能查看待验收、已验收或候选中的正式视频文案');
  require('./repairs.cjs').releaseGuard(root,p,u);
  const sha=verify(root,p,u);
  check(expected===undefined||expected===sha,'指定摘要与交付原片不符');
  require('./ref-status.cjs').verify(root,p,u);
  const files=accepted(u)||u.publication?checkedFiles(root,p,u):materials(root,p,u);
  return {...item(root,p,u),sha256:sha,...wording(root,p,u,files),
    title_source:files.title?.file||'project',caption_source:files.caption.file};
}

function available(p,u) {
  return !frozen(p)&&!frozen(u)&&u.stage==='done'&&accepted(u)&&!u.redraw&&
    u.release_target!=='offline'&&p.release_target!=='offline'&&!u.publication;
}

function checkedFiles(root,p,u){
  const files=materials(root,p,u);
  if(u.accepted_files)check(JSON.stringify(files)===JSON.stringify(u.accepted_files),'验收后的封面、文案或审片记录已变化，请重新验收');
  if(require('./delivery.cjs').online(p,u))check(u.accepted_files&&files.cover&&files.proof,'缺少已验收的封面或审片记录，请重新验收');
  return files;
}
// Project only public reasons. The source record and its acceptance date stay intact.
function markChanges(dir,p,row){
  if(row.legacy||['锁定','归档'].includes(row.board_group))return;
  for(const u of (p.units?.length?p.units:[p])){
    if(u.stage!=='done'||!['accepted','ready_to_publish'].includes(u.lifecycle)||u.publication)continue;
    const dest=u===p?row:row.units?.find(item=>item.id===u.id);
    if(!dest)continue;
    try{
      if(!u.delivery_sha256)throw Error('交付无摘要');
      // A stamp-checked, content-addressed player already verified this master.
      const shown=row.artifacts.find(a=>a.path===u.delivery_file&&a.stage==='done')?.url;
      if(!shown?.startsWith('data/watch/'+u.delivery_sha256+'.')||u.snapshot||u.handoff_sha256)
        verify(dir,p,u);
      checkedFiles(dir,p,u);
      require('./ref-status.cjs').verify(dir,p,u);
    }catch(e){
      const reason=/封面|文案|审片/.test(e.message)?'封面、文案或审片记录缺失或已变化':
        /剧本|原稿/.test(e.message)?'请核对当前必读剧本':'交付文件或交接记录缺失或已变化';
      dest.board_state='需复验';
      dest.recheck=reason;
      row.recheck??=(dest===row?'':dest.id+' · ')+reason;
      if(u===p||p.active_unit===u.id||row.board_state==='已验收')row.board_state='需复验';
      if(u===p||u.id===row.preview_unit||(!row.preview_unit&&u.id===row.active_unit)){
        delete row.preview;
        delete row.preview_unit;
      }
    }
  }
}

function get(root,p,u,expected){
  require('./repairs.cjs').releaseGuard(root,p,u);
  check(available(p,u),'仅可取用已验收、未取片的在线交付');
  const file=u.delivery_file;
  check(/\.(?:html?|mp4|mov|m4v|webm)$/i.test(file)&&
    (u!==p||!file.startsWith('units/')),'无效交付主件');
  check(u.delivery_sha256,'缺少验收时的交付摘要，请确认原版并补验');
  const sha=verify(root,p,u);
  check(!expected||expected===sha,'指定摘要与验收原片不符');
  require('./ref-status.cjs').verify(root,p,u);
  const files=checkedFiles(root,p,u);
  if(u.accepted_check!==1){
    const media=require('./delivery.cjs');
    check(media.inspect(root,p,u,file)===sha,'交付内容已变化，请核对原版');
    media.materials(root,p,u,files);
  }
  const row=item(root,p,u);
  const copy=p.type==='video'?wording(root,p,u,files):{caption:files.caption?text(root,files.caption):row.title};
  return {...row,delivery_file:file,files,...copy};
}

function list(dir,all=false){
  const root=fs.realpathSync(dir),items=[],blocked=[];
  for(const entry of fs.readdirSync(root,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
    if(!entry.isDirectory()||entry.name.startsWith('.'))continue;
    const base=path.join(root,entry.name),file=path.join(base,'project.json');
    const info=stat(file);
    if(!info?.isFile()||info.nlink!==1||info.size>4000000)continue;
    try{
      const p=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
      if(frozen(p)&&!all)continue;
      const rows=active(p)?p.units:[p];
      for(const u of rows){
        if(u.stage!=='done')continue;
        const ready=available(p,u);
        if(!all&&!ready)continue;
        const rec=item(base,p,u);
        if(u.publication?.status==='candidate'||ready){
          try{require('./repairs.cjs').releaseGuard(base,p,u)}catch{rec.repair_hold=true}
        }
        rec.ready=ready;
        // Earlier standalone deliveries had no recorded hash. Allow inspection,
        // never implicit acceptance, and do not write to the source during listing.
        if(all&&!rec.sha256&&!frozen(p)&&!frozen(u)&&u===p&&
           typeof u.delivery_file==='string'&&/\.mp4$/i.test(u.delivery_file)){
          try{rec.sha256=verify(base,p,u)}
          catch{blocked.push({project:entry.name,unit:null,reason:'请核对交付原件'})}
        }
        if(ready){
          try{
            const pack=get(base,p,select(p,rec.unit));
            rec.title=pack.title;
            rec.delivery_file=pack.delivery_file;
            rec.materials=Object.keys(pack.files);
          }catch(e){
            rec.ready=false;
            blocked.push({project:entry.name,unit:rec.unit,reason:e.message});
          }
        }
        if(all||rec.ready)items.push(rec);
      }
    }catch(e){blocked.push({project:entry.name,reason:'请核对项目记录及单元编号'})}
  }
  return {items,blocked};
}

// The trusted caller correlates provider evidence. This side enforces local identity,
// order, monotonic revision and content, and stores no raw response or account data.
function record(root,p,u,r){
  const unit=u===p?null:u.id;
  check(r&&r.project===path.basename(root)&&r.unit===unit,'回执项目或单元不匹配');
  check(token(r.id)&&typeof r.platform==='string'&&/^[a-z][a-z0-9_-]{0,30}$/.test(r.platform)&&
    Number.isSafeInteger(r.revision)&&r.revision>0,'需要发布方、发布包编号和修订号');
  check(u.delivery_sha256&&r.sha256===u.delivery_sha256&&verify(root,p,u)===r.sha256,'回执版本与原片不符');
  const prev=u.publication, status=r.status;
  const next={candidate:'accepted',pending_review:'pending_review',unknown:'release_unknown',
    rejected:'release_rejected',published:'published'};
  check(typeof status==='string'&&Object.hasOwn(next,status),'未知回执状态');
  check(status==='published'?r.published===true:r.published!==true,'未确认发布结果或回执矛盾');
  check(!r.work_id||(status==='published'&&token(r.work_id)),'平台作品编号无效');
  if(prev){
    check(prev.platform===r.platform&&prev.id===r.id&&prev.sha256===r.sha256,'发布包或原片不匹配');
    check(r.revision>=prev.revision,'忽略过期回执');
    check(!prev.work_id||prev.work_id===r.work_id,'平台作品编号不匹配');
    if(prev.status===status&&prev.revision===r.revision&&(prev.work_id||null)===(r.work_id||null))return false;
    check(!['rejected','published'].includes(prev.status)||
      (prev.status==='published'&&status==='published'&&!prev.work_id&&r.work_id),'终态不可覆盖');
    check(status!=='candidate'||prev.status==='candidate','不能退回发布候选');
  }else{
    check(status==='candidate','请先绑定已验收的发布候选');
    get(root,p,u,r.sha256);
    check(!p.units?.some(x=>x.publication?.id===r.id&&x.publication?.platform===r.platform),'同一发布包不能绑定多集');
  }
  check((!frozen(p)&&!frozen(u))||prev?.status==='published','已归档或锁定，无法写入发布记录');
  if(u!==p&&u.kind==='episode'&&!u.legacy&&!u.snapshot&&['candidate','published'].includes(status))
    require('./snapshots.cjs').backfill(root,u);
  const now=Date.now();
  u.publication={platform:r.platform,id:r.id,revision:r.revision,sha256:r.sha256,status,
    ...(r.work_id?{work_id:r.work_id}:{}),updated:now};
  u.lifecycle=next[status];
  p.updated=u.updated=now;
  return true;
}
module.exports={select,get,list,record,verify,materials,checkedFiles,markChanges,wording,sealCopy,preview,addBoardCopy};
