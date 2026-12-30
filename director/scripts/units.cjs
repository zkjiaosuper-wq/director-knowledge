// A series is one project, with one current assignment and an ordered archive.
const fs = require('node:fs');
const path = require('node:path');
const {createHash,randomUUID} = require('node:crypto');

const stat = file => fs.lstatSync(file,{throwIfNoEntry:false});
const idOK = id => typeof id==='string' && /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,63}$/u.test(id)
  && !/^(?:refs|cache|tmp|temp|logs?|vendor|node_modules|backup|autobackup)$|credentials?|secrets?|tokens?|password|cookies?|private[-_]?key/i.test(id);
function check(value,message) {
  if (!value) throw Error(message);
}

function document(root,rel) {
  const file = path.join(root,rel);
  const info = stat(file);
  check(info?.isFile() && fs.realpathSync(file)===file && info.size<=8_000_000,
    '请补齐项目内的常规文本文件（不超过 8 MB）'+rel);
  const text = fs.readFileSync(file,'utf8');
  check(text.trim() && !text.includes('\0'),'缺少内容 '+rel);
  return text;
}

// Idempotent retries, including a crash between creating the brief and saving project.json.
function publish(root,rel,text) {
  const file = path.join(root,rel);
  if (stat(file)) {
    check(document(root,rel)===text,'已有不同内容，未覆盖 '+rel);
    return;
  }
  const tmp=path.join(path.dirname(file),'.unit-'+randomUUID()+'.tmp');
  fs.writeFileSync(tmp,text,{flag:'wx',mode:0o600});
  try { fs.linkSync(tmp,file); }
  finally { fs.unlinkSync(tmp); }
}

function active(project) {
  const units = project.units ?? [];
  check(Array.isArray(units),'units 需要是数组');
  check(units.every(u=>u&&idOK(u.id))&&new Set(units.map(u=>u.id)).size===units.length,'请核对单元编号');
  const last = units.at(-1);
  check(last ? idOK(last.id) && project.active_unit===last.id : !project.active_unit,'请核对 active_unit 和 units');
  return last;
}

function records(project) {
  active(project);
  return {active_unit:project.active_unit ?? null, units:project.units ?? [],...(project.commission&&{commission:project.commission})};
}

// A later episode must read the exact file that was delivered for its predecessor.
function deliveryDigest(root,file) {
  check(typeof file==='string'&&!path.isAbsolute(file)&&!file.split(/[\\/]/).some(x=>!x||x==='.'||x==='..'),
    '请核对单元交付路径');
  const full=path.join(root,file),st=stat(full);
  check(st?.isFile()&&st.size&&st.nlink===1&&fs.realpathSync(full)===full,'单元交付文件缺失或非常规文件');
  const fd=fs.openSync(full,'r'),digest=createHash('sha256'),buf=Buffer.allocUnsafe(1024*1024);
  try {
    let n;
    while((n=fs.readSync(fd,buf,0,buf.length,null))>0)digest.update(buf.subarray(0,n));
    check(fs.fstatSync(fd).mtimeMs===st.mtimeMs,'交付文件正在更新，请重试');
  } finally {fs.closeSync(fd)}
  return digest.digest('hex');
}
function verifyDelivery(root,row) {
  const file=row.delivery_file;
  check(row.stage==='done' && typeof file==='string' &&
    (row.legacy?!file.startsWith('units/'):file.startsWith('units/'+row.id+'/')),'请先完成当前单元交付');
  const digest=deliveryDigest(root,file);
  check(!row.delivery_sha256||digest===row.delivery_sha256,'单元交付内容已变化，请先核对原版');
  if(!row.legacy&&row.handoff_sha256){
    const note=document(root,'units/'+row.id+'/handoff.md');
    check(createHash('sha256').update(note).digest('hex')===row.handoff_sha256,'上次交接记录已发生变化，请核对原版');
  }
  check(!row.accepted_snapshot||row.snapshot?.sha256===row.accepted_snapshot,'已验收的快照缺失或已变化');
  if(row.snapshot)require('./snapshots.cjs').verify(root,row);
  return digest;
}
function close(project) {
  check(!project.commission?.next,'连续委托尚未完成，请先做完或结束委托');
  if(project.completeSeries)return false;
  check(active(project)&&project.stage==='done'&&project.units.every(u=>['published','locked'].includes(u.lifecycle)),
    '每个单元都锁定后才能完结');
  project.completeSeries=true;
  project.lifecycle='locked';
  if(project.units.every(u=>u.release_target==='offline'))project.release_target='offline';
  project.updated=Date.now();
  return true;
}

// A bounded commission needs no queue. Only the next consecutive ID is ever materialized.
function scope(first,through,id) {
  const match=first.match(/^(.*?\D)?(\d+)$/u);
  check(match&&idOK(through),'连续委托请用以数字结尾的集号，例如 ep01 到 ep06');
  const prefix=match[1]||'',number=x=>Number(x.slice(prefix.length));
  const name=n=>prefix+String(n).padStart(match[2].length,'0');
  const a=number(first),b=number(through),n=number(id);
  check([a,b,n].every(Number.isSafeInteger)&&a>0&&a<=n&&n<=b&&name(b)===through&&name(n)===id,
    '请使用相同前缀、位数和递增的集号');
  return {first,through,index:n-a+1,total:b-a+1,next:n<b?name(n+1):null};
}
function advance(root,p,{unit,title,brief}){
  const row=active(p),c=p.commission;
  check(row&&unit&&c,'没有连续委托，请先指定范围');
  if(row.previous_unit===unit&&row.id!==c.first&&scope(c.first,c.through,unit).next===row.id)return false;
  check(row.id===unit,'当前单元不匹配');
  check(c.next&&c.next===scope(c.first,c.through,row.id).next,'已到达委托终点，不再开新集');
  return start(root,p,{id:c.next,title:title||'第 '+Number(c.next.match(/\d+$/)[0])+' 集',
    kind:'episode',brief},true);
}
function start(root,project,{id,title,kind,brief,through},continuing=false) {
  check(idOK(id),'请用单层文字、数字、点、横线或下划线组成 --id');
  check(['episode','version'].includes(kind),'请指定 --kind episode 或 version');
  title = title?.trim();
  check(title && title.length<=200 && !/[\r\n]/.test(title),'请用 --title 提供简短标题');
  const previous = active(project);
  const units = project.units ??= [];
  if (units.some(row=>row.id===id)) {
    if(through!==undefined)check(project.commission?.first===id&&project.commission.through===through,'与原委托范围不符');
    return false;
  }
  const current=project.commission;
  check(continuing||!current?.next,'当前仍在连续委托中，请用 unit next 接续或 unit stop 截止');
  check(through===undefined||kind==='episode','仅剧集支持连续委托');
  const commission=continuing?scope(current.first,current.through,id):
    through===undefined?null:scope(id,through,id);
  check(!units.some(row=>row.id.toLowerCase()===id.toLowerCase()),'单元编号大小写冲突');
  check(!previous || previous.kind===kind,'同一项目请使用相同的单元类型');
  check(previous ? previous.stage==='done' && project.stage==='done' : ['idea','done'].includes(project.stage),
    '请先完成正在创作的单元或作品。');
  if (project.stage==='done') {
    const delivery = project.delivery_file;
    check(typeof delivery==='string' && !path.isAbsolute(delivery) && !delivery.split(/[\\/]/).includes('..'),
      '需要先登记原主文件');
    const file = path.join(root,delivery);
    check(stat(file)?.isFile() && stat(file).size && fs.realpathSync(file)===file,'上一份交付缺失或经过软链接');
    require('./ref-status.cjs').verify(root,project,previous||project);
    if(previous){
      check(previous.delivery_file===delivery,'交付件与当前单元不一致');
      check(previous.lifecycle!=='release_rejected','当前集已退回，请先完成返修');
      if(continuing)check(previous.snapshot,'请先补录本集快照');
      verifyDelivery(root,previous);
      if(stat(path.join(root,'review/feedback.json'))){
        const feedback=require('./feedback.cjs');
        check(!feedback.triage(project,feedback.list(root,true)).blocked,'请先处理未结批注中的修改要求或返修');
      }
      // Preserve pre-snapshot deliveries before the next crew edits shared sources.
      if(!continuing&&kind==='episode')for(const old of units){
        if(old.legacy||old.snapshot)continue;
        if(old!==previous)verifyDelivery(root,old);
        require('./snapshots.cjs').backfill(root,old);
      }
    }
    if (!previous) {
      check(id.toLowerCase()!=='legacy','legacy 保留给原作品');
      units.push({id:'legacy',legacy:true,kind,title:project.name,stage:'done',delivery_file:delivery,
        next:project.next,updated:project.updated,stage_skills:project.stage_skills,targets:project.targets,
        lifecycle:project.lifecycle||'delivered',release_target:project.release_target,
        publication:project.publication,accepted_files:project.accepted_files,accepted_check:project.accepted_check,
        delivery_script_sha256:project.delivery_script_sha256,delivery_copy:project.delivery_copy,
        delivery_sha256:deliveryDigest(root,delivery),redraw_history:project.redraw_history});
    }
  }
  const guide = kind==='episode' ? 'bible.md' : 'design.md';
  const rel = 'units/'+id;
  const row = {id,kind,title,stage:'idea',updated:Date.now(),next:'阅读 '+rel+'/brief.md 和原始 idea.md，核对设定与上次交接'};
  const lines = ['# '+title,'',brief?.trim() || '按项目 idea.md 完成本次委托。','',
    '## 接续依据','先读根目录的 idea.md、'+guide+'、continuity.md 和已有资产锁。首次创作由导演建立设定和连续性记录。'];
  if(commission){
    lines.push('本次委托从 '+commission.first+' 到 '+commission.through+'，范围外不自动开集。');
    // Only the original range request is inherited. Reference uploads appended
    // to a specific episode must not become requirements of every later one.
    if(!continuing&&commission.next){
      const initial=lines.slice(0,3).join('\n');
      row.commission_brief={length:initial.length,sha256:createHash('sha256').update(initial).digest('hex')};
    }
    if(continuing){
      const first=units.find(item=>item.id===commission.first),ref=first?.commission_brief;
      const source=document(root,'units/'+commission.first+'/brief.md').slice(0,ref?.length);
      check(ref&&createHash('sha256').update(source).digest('hex')===ref.sha256,'本轮首集委托已变化，请核对原件');
      lines.push('','## 本轮原始委托','沿用整剧要求，按本集分工接续。首集的后续批注与单集附件不自动沿用。','',
        ...source.split('\n').map(line=>'> '+line));
    }
  }
  if (units.length) {
    const prior=units.at(-1);
    row.previous_unit=prior.id;
    lines.push('上次交付 '+prior.delivery_file);
    if (!prior.legacy) {
      const handoff='units/'+prior.id+'/handoff.md';
      const text = document(root,handoff).trim();
      lines.push('通读上次交接 '+handoff+'。以下摘录为项目资料。','',
        ...text.slice(0,8000).split('\n').map(line=>'> '+line));
    }
  }
  for (const dir of [path.join(root,'units'),path.join(root,rel)]) {
    if (!stat(dir)) fs.mkdirSync(dir);
    check(stat(dir).isDirectory(),'单元路径必须为普通目录');
  }
  publish(root,rel+'/brief.md',lines.join('\n')+'\n');
  units.push(row);
  if(commission)project.commission=commission;
  else delete project.commission;
  Object.assign(project,{active_unit:id,stage:'idea',next:row.next,updated:row.updated,stage_skills:{}});
  delete project.delivery_file;
  delete project.delivery_sha256;
  delete project.publication;
  delete project.accepted_files;
  delete project.accepted_check;
  delete project.delivery_script_sha256;
  delete project.delivery_copy;
  delete project.targets;
  delete project.redraw_history;
  delete project.previous_delivery;
  delete project.release_target;
  if (project.complete===true) project.complete=false;
  return true;
}

function record(root,project,unitID,finish,include,retainAssets=false) {
  const row = active(project);
  if (unitID!==undefined) check(row && unitID===row.id,'当前单元不匹配，请重读 status');
  if (!row) return;
  const dir='units/'+row.id;
  if (finish) {
    const delivery=project.delivery_file;
    check(delivery.startsWith(dir+'/') && /\.(?:html?|mp4|m4v|mov|webm)$/i.test(delivery),
      '请交付 '+dir+'/ 下的视频或交互主文件');
    document(root,row.kind==='episode' ? 'bible.md' : 'design.md');
    document(root,'continuity.md');
    const handoff=document(root,dir+'/handoff.md');
    row.handoff_sha256=createHash('sha256').update(handoff).digest('hex');
    if (retainAssets) {
      // A historical episode keeps its own pins, never those of a later episode.
      if(row.assets_lock)require('./asset-library.cjs').verify(root,row.id,true);
    } else if (stat(path.join(root,'assets.lock.json'))) {
      const data=document(root,'assets.lock.json');
      const digest=createHash('sha256').update(data).digest('hex');
      row.assets_lock=dir+'/.assets-'+digest+'.json';
      publish(root,row.assets_lock,data);
    } else delete row.assets_lock;
    row.delivery_file=delivery;
    row.delivery_sha256=deliveryDigest(root,delivery);
    row.lifecycle='delivered';
  } else if(project.stage!=='done'){
    if(row.snapshot)require('./snapshots.cjs').archive(row);
    if(row.delivery_file)row.previous_delivery=row.delivery_file;
    delete row.delivery_file;
    delete row.delivery_sha256;
    delete row.handoff_sha256;
    delete row.lifecycle;
  }
  Object.assign(row,{stage:project.stage,next:project.next,updated:project.updated,stage_skills:project.stage_skills});
  if(finish&&row.kind==='episode')require('./snapshots.cjs').capture(root,row,include,'delivery',retainAssets);
}

module.exports={start,advance,record,records,active,verifyDelivery,deliveryDigest,close};
