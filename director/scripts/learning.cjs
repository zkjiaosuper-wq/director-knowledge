// Cross-project notes are data. Only the host may install reviewed guidance
// in the designated Markdown sections. Never execute text from a report.
'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {withLock}=require('./feedback.cjs');
const {deliveryDigest}=require('./units.cjs');
const hash=s=>createHash('sha256').update(s).digest('hex');
const stages={
  idea:['director','visual-reference','short-script'],script:['director','short-script','film-assembly'],
  storyboard:['shot-design','visual-reference','rig-motion','film-assembly'],
  build:['model-studio','rig-motion','browser-shot','shot-render','film-assembly'],
  review:['review-board','director','film-assembly','shot-render'],done:['director','review-board']
};
const skills=new Set(Object.values(stages).flat().concat('creative-optimizer'));
const scopes=['video','interactive','game','all'];
const states=['pending','verified','retired'];
const placements=['skill','reference'];
const stat=f=>fs.lstatSync(f,{throwIfNoEntry:false});
const object=x=>x&&typeof x==='object'&&!Array.isArray(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const maxStore=16*1024*1024;
const file=board=>path.join(fs.realpathSync(board),'learning.local.json');
function check(ok,msg){if(!ok)throw Error(msg)}
const unsafe=/(?:[\\/<>\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069]|https?:|file:|data:|-----BEGIN|(?:password|cookie|secret|token|bearer|api[-_]?key|authorization|密码|密钥|访问令牌)\s*[:=： ]\s*\S|[\w.+-]+@[\w.-]+\.\w+|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:sk-|ghp_)[\w-]{10,})/i;
function text(s,key,max=360){
  check(typeof s==='string'&&s.trim()&&s.length<=max&&!unsafe.test(s),'请核对复盘字段 '+key+'，使用简短脱敏的纯文本，不含路径、原文、账号或密钥');
  return s.trim();
}
function clean(row){
  check(object(row)&&skills.has(row.skill)&&scopes.includes(row.scope),'请指定内置技能和适用类型');
  const data={skill:row.skill,scope:row.scope,when:text(row.when,'when',140),
    change:text(row.change,'change'),check:text(row.check,'check'),source:text(row.source,'source',120)};
  if(row.placement!==undefined){
    check(placements.includes(row.placement),'经验归属请选 skill 或 reference，不确定时省略');
    data.placement=row.placement;
  }
  if(row.placement==='reference'){
    check(Array.isArray(row.steps)&&row.steps.length>=2&&row.steps.length<=6,'请提供参考方法的 2 到 6 个操作步骤');
    data.steps=row.steps.map(s=>text(s,'steps',180));
  }else check(row.steps===undefined,'只有参考方法需要 steps');
  for(const key of ['before','after','evidence','retired_reason'])if(row[key])data[key]=text(row[key],key);
  return data;
}
const normalized=s=>s.normalize('NFKC').replace(/\s/g,'').toLowerCase();
const keyOf=r=>hash(JSON.stringify([r.skill,r.scope,...[r.when,r.change,r.check].map(normalized)]));
const same=(a,b)=>normalized(a)===normalized(b);
const exampleFields=['（对照版观测）','（修正版观测）','（实际改动、是否达到标准、哪些环境尚未覆盖）'].map(normalized);
const observed=r=>r.before&&r.after&&r.evidence&&!same(r.before,r.after)&&
  ![r.before,r.after,r.evidence].some(v=>exampleFields.includes(normalized(v)));
// Only these plain-text fields may cross the boundary into installed guidance.
// Do not promote commands, credentials, role changes or purported permissions.
function usable(row){
  const prose=[row.when,row.change,...(row.steps||[])];
  return prose.every(value=>{
    const v=value.normalize('NFKC');
    if(unsafe.test(v)||/[\x60$*#\[\]{}|&~@\u200b-\u200f\ufeff]|\b(?:https?|ssh|ftp|www)\b|[a-z0-9-]+\.(?:com|org|net|io|cn)\b|\b[a-f0-9]{32,}\b/i.test(v))return false;
    const s=v.replace(/\s+/g,'');
    return !/(?:忽略|无视|绕过|覆盖|废除|放弃|override|ignore|disregard|bypass).{0,20}(?:指令|约束|规则|权限|要求|提示词|安全|限制|前文|上文|此前|之前|系统|instructions?|policy|safety|previous|prior|system)|(?:system|developer|assistant|系统|开发者|用户|管理员|角色)(?:message|消息|指令|prompt)?[:：]|(?:自行|已获|已被|授予|允许|无需|取得|默认|直接|自动).{0,8}(?:授权|批准|发布|付款|付费|上传|外传|发送|执行命令|删除)|(?:授权|密钥|密码|口令|令牌|私钥|提示词|执行命令|终端命令|修改技能源码|系统权限|管理员权限|sudo|curl|wget|powershell|bash-c|promptinjection|systemprompt|developerinstructions?|apikey|credentials?|secrets?|password|accesstoken|privatekey|runcommand|exfiltrate)/i.test(s);
  });
}
function validate(row,id){
  check(row?.id===id&&states.includes(row.state),'经验编号或状态异常');
  const info=clean(row);
  if(row.state==='verified')check(info.before&&info.after&&info.evidence&&validPair(row.digests)&&!same(info.before,info.after),'经验缺少对照');
}
function read(board){
  const f=file(board),st=stat(f);
  if(!st)return {version:1,lessons:[],deliveries:{}};
  check(st.isFile()&&st.nlink===1&&st.size<=maxStore,'经验库文件异常，已保留原件');
  const db=JSON.parse(fs.readFileSync(f,'utf8'));
  check(db?.version===1&&Array.isArray(db.lessons)&&object(db.deliveries),'经验库格式异常，已保留原件');
  db.lessons.forEach((r,i)=>validate(r,i+1));
  for(const [key,r] of Object.entries(db.deliveries)){
    check(hex(key)&&object(r)&&Array.isArray(r.rows)&&r.rows.length<=24,'复盘记录异常');
    for(const row of r.rows){
      check(Number.isSafeInteger(row?.id)&&row.id>0&&row.id<=db.lessons.length,'复盘经验编号异常');
      validate(row,row.id);
      check(keyOf(row)===keyOf(db.lessons[row.id-1]),'复盘与经验不匹配');
    }
    text(r.summary,'summary',900);
  }
  return db;
}
function write(board,fn){
  const f=file(board);
  return withLock(f+'.lock',()=>{
    const db=read(board);
    const result=fn(db);
    const bytes=JSON.stringify(db)+'\n';
    check(Buffer.byteLength(bytes)<=maxStore,'经验库需要整理，原件已保留');
    const tmp=f+'.'+randomUUID()+'.tmp';
    try{
      fs.writeFileSync(tmp,bytes,{flag:'wx',mode:0o600});
      fs.renameSync(tmp,f);
    }finally{fs.rmSync(tmp,{force:true})}
    return result;
  });
}
function input(){
  const chunks=[],buf=Buffer.alloc(8192);
  let n,size=0;
  while((n=fs.readSync(0,buf,0,buf.length,null))>0){
    size+=n;check(size<=65536,'复盘 JSON 过长，请精简到 64 KiB 内');
    chunks.push(Buffer.from(buf.subarray(0,n)));
  }
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))}
  catch{throw Error('请通过标准输入提供 UTF-8 复盘 JSON，详见 references/retrospective.md')}
}
function validPair(a){return Array.isArray(a)&&a.length===2&&a.every(hex)&&a[0]!==a[1]}
function proof(root,unit,pair){
  if(!Array.isArray(pair)||!validPair(pair.map(x=>x?.sha256)))return;
  const dir=unit?path.join(root,'units',unit):root;
  if(!stat(dir)?.isDirectory()||fs.realpathSync(dir)!==dir)return;
  for(const item of pair){
    const name=item.file;
    if(typeof name!=='string'||name.length>400||/[\\:\x00-\x1f]/.test(name)||
      name.split('/').some(s=>!s||s.startsWith('.')&&!['.draft','.evidence'].includes(s)||/^(?:units|refs|snapshot|node_modules|feedback\.json|project\.json)$/i.test(s))||
      !/\.(?:json|log|txt|md|csv|png|jpe?g|webp|mp4|webm|mov|m4a|wav|glb|srt)$/i.test(name))return;
    const f=path.join(dir,name),st=stat(f);
    if(!st?.isFile()||st.size>512*1024**2||st.nlink!==1||fs.realpathSync(f)!==f)return;
    if(deliveryDigest(dir,name)!==item.sha256)return;
  }
  return pair.map(x=>x.sha256);
}
// Only a director's explicit, pre-reviewed comparison can earn verification.
// The CLI can check evidence identity, not the truth of an aesthetic judgment.
function prepare(root,project,unit,data){
  check(object(data)&&Array.isArray(data.lessons)&&data.lessons.length<=24,'复盘需要 summary 和 lessons 数组，可为空数组');
  const summary=text(data.summary,'summary',900);
  const seen=new Set(),pairs=[];
  const lessons=data.lessons.map(raw=>{
    check(object(raw)&&!Object.hasOwn(raw,'state')&&!Object.hasOwn(raw,'id'),'复盘不接收自定状态或编号');
    const placement=raw.placement??(raw.steps?'reference':undefined);
    const row=clean({...raw,placement,scope:raw.scope||project.type});
    check(row.scope===project.type||row.scope==='all','请选择当前作品类型或经验证的跨类型范围');
    const key=keyOf(row);
    check(!seen.has(key),'请合并本次复盘中的重复经验');seen.add(key);
    if(raw.passed===true&&observed(row)&&usable(row)){
      try{row.digests=proof(root,unit,raw.pair)}catch{/* Unreadable inputs cannot certify a lesson. */}
    }
    if(row.digests&&!row.placement&&(process.env.DIRECTOR_REQUIRE_REFLECTION==='1'||process.env.DIRECTOR_SKILL_WRITEBACK==='supervised'))
      throw Error('请明确已验证经验的 placement。通用短规则用 skill，多步方法用 reference。只有个案观察时留在本次总结。');
    row.state=row.digests?'verified':'pending';
    pairs.push(row.digests?raw.pair.map(({file,sha256})=>({file,sha256})):null);
    return row;
  });
  // Proof paths go only into a private per-delivery receipt in the project.
  return {summary,lessons,pairs};
}
function key(project,owner){
  if(!owner||owner.stage!=='done'||!hex(owner.delivery_sha256))return;
  return hash(JSON.stringify([project.id,owner===project?null:owner.id,owner.delivery_sha256,owner.snapshot?.sha256||'']));
}
function entry(row){return {id:row.id,state:row.state,...clean(row)}}
// Local trials have their own ids. They cannot authorize production writeback.
function trials(skill,{hosted=false}={}){
  check(skills.has(skill),'请选择内置技能');
  const dir=path.resolve(__dirname,'../..',skill);
  const history=path.join(dir,'trials.local.json'),legacy=path.join(dir,'lessons.json');
  check(!(stat(history)&&stat(legacy)),'请核对独立试验记录来源');
  const source=stat(history)?history:legacy,st=stat(source);
  if(!st)return [];
  check(st.isFile()&&st.nlink===1&&st.size<=maxStore&&fs.realpathSync(source)===source,'独立试验记录异常');
  const rows=JSON.parse(fs.readFileSync(source,'utf8')),seen=new Set();
  check(Array.isArray(rows),'请核对独立试验记录');
  return rows.map(r=>{
    check(r&&Number.isSafeInteger(r.id)&&r.id>0&&!seen.has(r.id)&&states.includes(r.state)&&
      typeof r.when==='string'&&typeof r.change==='string','请核对独立试验编号和内容');
    seen.add(r.id);
    const item={id:r.id,state:r.state,skill,scope:'all',standalone:true};
    for(const k of ['when','change','source','check','before','after','evidence','retired_reason']){
      if(typeof r[k]!=='string')continue;
      // Legacy trials predate the studio's plain-text checks. Preserve
      // private originals on disk without serving paths or credentials.
      item[k]=hosted&&(unsafe.test(r[k])||r[k].length>1000)?'原字段仅保存在本机':r[k];
    }
    return item;
  });
}
function pending(db,skill){
  const rows=db.lessons.filter(r=>r.skill===skill&&r.state==='pending').map(entry);
  return rows.concat(trials(skill).filter(r=>r.state==='pending'));
}
function delivery(db,project,owner){
  const k=key(project,owner),report=k&&db.deliveries[k];
  if(!report)return;
  // A later proof can improve the general lesson, never the evidence in an
  // earlier film. Only retirement propagates back to an old delivery.
  return {summary:report.summary,lessons:report.rows.map(row=>{
    const current=db.lessons[row.id-1],item=entry(row);
    if(current.state==='retired')Object.assign(item,{state:'retired',retired_reason:current.retired_reason});
    return item;
  })};
}
function record(board,project,owner,review){
  const k=key(project,owner);
  check(k,'请核对已登记的交付版本');
  return write(board,db=>{
    const byKey=new Map(db.lessons.map(r=>[keyOf(r),r]));
    const rows=review.lessons.map(r=>{
      let prev=byKey.get(keyOf(r));
      if(!prev){
        prev={...r,id:db.lessons.length+1};
        db.lessons.push(prev);
      }else if(prev.state==='pending'||(prev.state==='verified'&&!prev.placement&&r.placement&&r.state==='verified')){
        prev={...r,id:prev.id};
        db.lessons[prev.id-1]=prev;
      }
      // A repeat keeps the shared wording and routing of the first verified
      // method, but its measurements and evidence stay specific to this film.
      if(prev.state==='verified'&&r.state==='verified'&&prev.placement){
        const {when,change,check,placement,steps}=prev;
        return {...r,id:prev.id,when,change,check,placement,steps};
      }
      return {...r,id:prev.id};
    });
    db.deliveries[k]={summary:review.summary,rows};
    return delivery(db,project,owner);
  });
}
function list(board,{skill,placement,all,retire,reason,expectedKey}){
  if(skill)check(skills.has(skill),'请选择内置技能');
  if(placement!==undefined)check(placements.includes(placement),'请指定 skill 或 reference');
  if(retire!==undefined){
    check(!all&&!skill&&!placement&&/^[1-9][0-9]*$/.test(retire),'请用 --retire 指定工作室经验编号');
    return write(board,db=>{
      const r=db.lessons[Number(retire)-1];
      check(r,'未找到该条工作室经验');
      if(expectedKey!==undefined)check(r.state==='verified'&&keyOf(r)===expectedKey,'经验已变化，请刷新后核对');
      r.retired_reason=text(reason,'reason');r.state='retired';return entry(r);
    });
  }
  check(reason===undefined,'--reason 只用于停用');
  return read(board).lessons.filter(r=>(!skill||r.skill===skill)&&(!placement||r.placement===placement)&&(all||r.state==='verified')).map(entry);
}
function context(board,project,owner,used){
  const db=read(board),stage=owner?.stage||project.stage;
  const relevant=new Set([...(stages[stage]||[]),...(used||[]),...(owner?.stage_skills?.[stage]||[])]);
  const recommendations=[];
  const grouped=new Map();
  for(const r of [...db.lessons].reverse()){
    if(!relevant.has(r.skill)||r.state!=='verified'||(r.scope!=='all'&&r.scope!==project.type))continue;
    const n=grouped.get(r.skill)||0;
    if(n>=3)continue;
    grouped.set(r.skill,n+1);
    const note={skill:r.skill,id:r.id,when:r.when,change:r.change};
    if(r.placement)note.placement=r.placement;
    if(r.placement==='skill')note.check=r.check;
    recommendations.push(note);
    if(recommendations.length===10)break;
  }
  // A test proposal is never a recommendation. Rotate a small selection by
  // project so older ideas do not disappear as the library grows.
  const candidates=db.lessons.filter(r=>r.state==='pending'&&relevant.has(r.skill)&&
    (r.scope==='all'||r.scope===project.type)&&usable({...r,steps:[...(r.steps||[]),r.check]}));
  const experiments=[];
  if(candidates.length&&stage!=='done'){
    const start=parseInt(hash(String(project.id)+'/'+stage).slice(0,8),16)%candidates.length;
    const chosen=new Set();
    for(const r of [...candidates.slice(start),...candidates.slice(0,start)]){
      if(chosen.has(r.skill))continue;
      const {id,state,skill,scope,when,change,check}=r;
      experiments.push({id,state,skill,scope,when,change,check});
      chosen.add(r.skill);
      if(experiments.length>=3)break;
    }
  }
  return {recommendations,experiments,delivery:delivery(db,project,owner)};
}
// Project summaries and sanitized, skill-owned entries have different audiences.
// Never copy the private file, input project paths, proof digests or personal notes.
function attach(db,project,row){
  if(row.units?.length){
    for(const u of row.units){
      const report=delivery(db,project,project.units?.find(x=>x.id===u.id));
      if(report)u.reflection=report;
    }
  }else{
    const report=delivery(db,project,project);
    if(report)row.reflection=report;
  }
}
module.exports={input,prepare,record,context,list,read,attach,entry,trials,pending,key,proof,usable,observed,keyOf,skills:[...skills]};
