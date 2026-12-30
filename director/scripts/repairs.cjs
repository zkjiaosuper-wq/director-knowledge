// A cited note owns one serial pass. The series cursor never moves backwards.
// Decisions live on the note; a successful finish stamps its own episode.
// Deriving the next step from these two facts avoids a two-file completion transaction.
'use strict';
const {randomUUID}=require('node:crypto');
const {verifyDelivery,deliveryDigest}=require('./units.cjs');
const check=(ok,message)=>{if(!ok)throw Error(message)};
const pending=n=>['open','clarify'].includes(n.status);
const actions=['revise','verify','keep'];
const frozen=u=>u.legacy||u.locked||u.read_only||u.paused||u.release_target==='offline'||
  ['locked','published','archived','paused','discarded','pending_review','release_unknown'].includes(u.lifecycle)||
  (u.publication&&u.publication.status!=='rejected');
function span(p,n){
  if(!n?.cite||n.unit!==p.active_unit||!Array.isArray(p.units))return [];
  if(p.units.at(-1)?.kind!=='episode')return [];
  const i=p.units.findIndex(u=>u.id===n.cite&&u.kind==='episode'&&!u.legacy);
  return i<0||i>=p.units.length-1?[]:p.units.slice(i);
}
function steps(p,n){
  const range=span(p,n);
  check(!n.repair||n.repair.steps?.length===range.length,'返修计划与分集不一致');
  return range.map((u,i)=>{
    const step=n.repair?.steps[i];
    check(!n.repair||(step?.unit===u.id&&(step.action===undefined||actions.includes(step.action))),'返修计划与分集不一致');
    const action=step?.action;
    const done=!!action&&(action!=='revise'||(u.repaired===n.repair.id&&u.stage==='done'&&!!u.snapshot));
    return {unit:u.id,action:action||'pending',done:!!done,protected:!!frozen(u),
      ...(u.stage!=='done'&&{draft:true})};
  });
}
function progress(p,notes){
  const open=notes.filter(n=>pending(n)&&span(p,n).length&&(n.repair||n.kind==='request'));
  if(!open.length)return;
  const n=open.find(n=>n.repair)||open.find(n=>n.status==='open')||open[0];
  const items=steps(p,n);
  return {id:n.repair?.id,feedback:n.id,from:n.cite,waiting:n.status==='clarify',
    cursor:items.find(s=>!s.done)?.unit??null,items,
    held:[...new Set(open.flatMap(note=>span(p,note).filter(u=>!frozen(u)||u.publication?.status==='candidate').map(u=>u.id)))]};
}
// The monitoring index never carries a message, prompt, file path or ticket identifier.
function projection(p,notes){
  const work=progress(p,notes);
  if(work){
    const {id,feedback,...visible}=work;
    return {...visible,started:!!id};
  }
  const prior=notes.filter(n=>n.repair&&['fixed','kept'].includes(n.status)&&span(p,n).length)
    .sort((a,b)=>Date.parse(a.updatedAt)-Date.parse(b.updatedAt)).at(-1);
  if(!prior)return;
  const items=steps(p,prior),range=span(p,prior);
  // After an independent revision the old conclusion belongs only in the original thread.
  if(items.every((s,i)=>s.done&&range[i].delivery_sha256===prior.repair.steps[i].after))
    return {from:prior.cite,finished:true,held:[],items};
}
const notes=root=>require('./feedback.cjs').list(root,true);
function releaseGuard(root,p,u){
  if(u.legacy||['locked','published'].includes(u.lifecycle))return;
  const entries=notes(root);
  if(u.kind==='episode')check(!progress(p,entries)?.held.includes(u.id),'跨集修改要求尚未处理，暂缓验收、锁定和取片');
  const unit=u===p?undefined:u.id;
  // Uploaded scripts have a separate digest and read-receipt check.
  check(!entries.some(n=>n.kind==='request'&&(!n.unit?unit===p.active_unit:n.unit===unit)&&
    !require('./feedback.cjs').scriptRef(n)),'本单元修改要求尚未处理，暂缓验收、锁定、取片和提交');
}
function current(root,p){
  return progress(p,notes(root));
}
function original(root,step){
  if(step.file)check(deliveryDigest(root,step.file)===step.before,'返修须保留原片，请从旧版快照恢复原件');
}
function unchanged(root,u,step){
  check(u.delivery_sha256===step.before&&u.snapshot?.sha256===step.snapshot&&
    (!step.stage||step.stage===u.stage),'分集已换版，请重新核对影响范围');
  if(u.stage==='done')verifyDelivery(root,u);
  else check(step.stage&&!step.before,'请核对未完成单元');
}
// Invoked by the CLI only, never by a board POST.
function decide(root,p,items,n,action,v){
  check(n?.status==='open'&&span(p,n).length,'请选择当前集收到的、引用前集的未处理批注');
  const range=span(p,n);
  if(action==='revise'){
    if(n.repair)return n;
    check(!range.at(-1).redraw,'请先处理当前集已退回的试景');
    check(!items.some(i=>pending(i)&&i.repair),'已有进行中的跨集返修，先继续原批注');
    const first=range[0];
    // A pre-existing note can predate the release hold. A locked source
    // can still be assessed, but the write path always checks frozen().
    check(first.stage==='done','请先核对原集交付');
    check((first.delivery_file===n.file&&(!n.cited_sha256||first.delivery_sha256===n.cited_sha256))||
      (v.base&&v.base===first.delivery_sha256),'引用的是旧版，请先回看新旧版本，用 --base 指明当前原片摘要');
    for(const u of range){
      if(u.stage==='done'&&!frozen(u))check(u.snapshot&&u.delivery_sha256,'修改前请用 unit snapshot 补录 '+u.id);
    }
    n.repair={id:randomUUID(),steps:range.map(u=>({unit:u.id,stage:u.stage,before:u.delivery_sha256,
      file:u.delivery_file,snapshot:u.snapshot?.sha256}))};
    return n;
  }
  check(n.repair?.id&&v.repair===n.repair.id,'返修编号已变化，请重新读取 status');
  const step=n.repair.steps.find(s=>s.unit===v.unit);
  check(step&&actions.includes(v.action)&&v.reason?.trim()&&v.reason.length<=1000,
    '请指定 --unit、--action revise|verify|keep 和 --reason');
  if(step.action){
    check(step.action===v.action&&step.reason===v.reason.trim(),'已记录该集结论，请检查当前返修进度');
    return n;
  }
  check(steps(p,n).find(s=>!s.done)?.unit===v.unit,'请按集序先处理上一集');
  const u=range.find(u=>u.id===v.unit);
  if(u.stage==='done'){
    if(v.action==='revise'){
      check(!frozen(u),'锁定或发布中的集只能复核，不能修改');
      check(u.snapshot,'修改前请用 unit snapshot 保留原版');
    }
  }else check(!step.before&&u.id===p.active_unit&&!frozen(u),'只能接续当前未交付的单元');
  unchanged(root,u,step);
  Object.assign(step,{action:v.action,reason:v.reason.trim()});
  return n;
}
function resolve(root,p,n,v){
  if(!n||!pending(n))return;
  check(!v.repair||v.repair===n.repair?.id,'返修编号已变化，请重新读取 status');
  if(n.repair)check(v.repair===n.repair.id,'请指定当前 --repair 编号');
  if(v.status==='clarify')return;
  if(!n.repair){
    check(!span(p,n).length||(n.kind!=='request'&&v.status==='kept'),'请先逐集评估，再回复处理结果');
    return;
  }
  const state=steps(p,n);
  check(state.length&&state.every(s=>s.done),'尚有分集未返修或复核');
  const changed=state.some(s=>s.action==='revise');
  check(v.status===(changed?'fixed':'kept'),'有改动请回复 fixed，无改动请回复 kept');
  for(const step of n.repair.steps){
    const u=p.units.find(u=>u.id===step.unit);
    if(step.action==='revise'){
      original(root,step);
      check(!frozen(u)&&u.lifecycle==='delivered'&&u.repaired===n.repair.id&&u.snapshot?.sha256!==step.snapshot,'请先完成并校验新版');
      verifyDelivery(root,u);
    }else unchanged(root,u,step);
    step.after=u.delivery_sha256;
    step.result=u.snapshot?.sha256;
  }
}
// Scope the existing sync/finish validators to the one authorized row. Keep all
// real project metadata and the supervisor's assignment on the latest episode.
function editing(root,p,v,finishing){
  const list=notes(root);
  const r=progress(p,list);
  if(!v.repair){
    check(!r?.id,'请用 --repair 和 --unit 接续当前跨集返修');
    return;
  }
  check(r?.id===v.repair&&!r.waiting&&r.cursor&&r.cursor===v.unit,'返修或集号已变化，请重读 status');
  const step=list.find(n=>n.id===r.feedback).repair.steps.find(s=>s.unit===v.unit);
  const index=p.units.findIndex(u=>u.id===v.unit);
  const row=p.units[index];
  check(step.action==='revise'&&!frozen(row),'请先用 unit impact 登记本集需要返修');
  original(root,step);
  if(row.stage==='done'){
    unchanged(root,row,step);
    check(v.stage&&!finishing,'先 sync 回到需要修改的阶段，再制作新版');
  }
  const view=index===p.units.length-1?p:{...p,units:p.units.slice(0,index+1),active_unit:row.id,
    stage:row.stage,stage_skills:row.stage_skills,next:row.next,delivery_file:row.delivery_file};
  return {view,step};
}
function finish(root,p,v,step){
  const row=p.units.find(u=>u.id===step.unit);
  original(root,step);
  check(row.delivery_file!==step.file&&row.delivery_sha256!==step.before,'请用新文件名交付实际返修后的新版，保留原片');
  row.repaired=v.repair;
}
module.exports={progress,projection,current,releaseGuard,decide,resolve,editing,finish};
