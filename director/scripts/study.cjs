// Small, public shot notes. The source code and the originals stay in .draft/.
'use strict';
const {randomUUID}=require('node:crypto');
function check(ok,reason){if(!ok)throw Error(reason)}
function line(s,len=180){
  check(typeof s==='string'&&s.trim().length>=2&&s.length<=len&&!/[\x00-\x1f]|(?:https?:|file:|data:|\/Users\/|\/home\/|\/srv\/|\/etc\/|password|cookie|token|api[-_]?key|密钥|密码)/i.test(s),
    '试景说明请用简短的可公开文字，不含路径、网址或密钥');
  return s.trim();
}
function notes(data){
  const {engine,basis,limits,frames,cover}=data||{};
  check(['WebGL','WebGPU','Canvas','DOM'].includes(engine),'请写明浏览器实际使用的渲染方式');
  check(Array.isArray(frames)&&frames.length,'请为每张试景分别写下取景目的');
  const grid=require('./targets.cjs').layout(frames.length,data.columns);
  const clean=frames.map(x=>line(x,96));
  check(new Set(clean).size===frames.length,'取景目的重复，检查是否用相邻画面凑数');
  const picks=cover||[1];
  check(Array.isArray(picks)&&[1,2,3,4].includes(picks.length)&&new Set(picks).size===picks.length&&
    picks.every(x=>Number.isInteger(x)&&x>=1&&x<=frames.length),'封面请从实际画面中选择一到四格');
  return {engine,basis:line(basis),limits:line(limits),frames:clean,cover:picks,...(data.columns===undefined?{}:{columns:grid.columns})};
}
function current(p){return p.active_unit?p.units?.at(-1):p}
function pending(p){return current(p)?.redraw}
function checkGate(p){
  check(!pending(p),'该版试景已退回。请按意见重画并同步新图，自审通过后用 approve-targets 继续');
}
function request(root,p,{unit,digest,text,frame}){
  const plan=require('./model-plan.cjs');
  check(p&&!p.legacy&&!p.read_only&&!p.paused&&!p.locked&&!p.completeSeries&&
    !['published','locked','discarded','archived','paused','accepted','ready_to_publish','pending_review','release_unknown'].includes(p.lifecycle)&&
    ['script','storyboard','build','review','done'].includes(p.stage),'当前项目已只读或不能退回');
  const {owner,file}=plan.plan(root,p,unit);
  if(owner.kind==='episode')check(!require('./repairs.cjs').current(root,p)?.id,'正在跨集返修，请先用批注补充意见');
  check(!['locked','published','accepted','ready_to_publish','pending_review','release_unknown'].includes(owner.lifecycle),'当前集已验收、待核实或锁定');
  check(/^[0-9a-f]{64}$/.test(digest)&&owner.targets?.sha256===digest,'试景版本已更新，请先刷新');
  const n=frame==null?0:Number(frame);
  const count=owner.targets.grid?.count??16;
  check(Number.isInteger(n)&&n>=0&&n<=count,'请使用格号 1–'+count+' 或全图');
  check(!owner.redraw||owner.redraw.status==='review','本版已有重画请求，请等待新试景');
  plan.checkImage(file,owner.targets);
  const now=Date.now();
  const entry={id:randomUUID(),from:digest,frame:n,reason:line(text,500),status:'requested',time:now};
  if(owner.redraw)archive(owner,{...owner.redraw,status:'returned'});
  owner.redraw=entry;
  const next='已退回试景，先按意见重画并自审，暂停沿用原图';
  for(const x of new Set([p,owner])){
    if(x.delivery_file)x.previous_delivery=x.delivery_file;
    delete x.delivery_file;
    if(x.lifecycle==='delivered')delete x.lifecycle;
    Object.assign(x,{stage:'storyboard',updated:now,next});
    if(x.complete===true)x.complete=false;
  }
  return entry;
}
function archive(owner,row){owner.redraw_history=[...(owner.redraw_history||[]),row].slice(-32)}
function approve(root,p,{unit,digest,review}){
  const plan=require('./model-plan.cjs');
  const {owner}=plan.plan(root,p,unit),ticket=owner.redraw;
  check(ticket?.status==='review'&&ticket.replacement===digest&&owner.targets?.sha256===digest,
    '需要先同步新试景，并指定待自审的当前版本');
  plan.requireTargets(root,p,unit);
  const t=Date.now();
  archive(owner,{...ticket,status:'approved',review:line(review,500),approved:t});
  delete owner.redraw;
  for(const x of new Set([p,owner]))Object.assign(x,{updated:t,next:'新试景自审通过，按新图继续制作'});
}
// The web action shares the same short lock as sync. Never dispatch a worker inside it.
function submit(root,args){
  const fs=require('node:fs'),path=require('node:path');
  const manifest=path.join(root,'project.json');
  return require('./feedback.cjs').withLock(path.join(root,'.project.lock'),()=>{
    const stat=fs.lstatSync(manifest);
    check(stat.isFile()&&stat.nlink===1&&fs.realpathSync(manifest)===manifest&&stat.size<4*1024*1024,'项目目录异常');
    const p=JSON.parse(fs.readFileSync(manifest,'utf8'));
    const row=request(root,p,args);
    const tmp=path.join(root,'.project.'+randomUUID()+'.tmp');
    fs.writeFileSync(tmp,JSON.stringify(p,null,2)+'\n',{flag:'wx',mode:0o600});
    try{fs.renameSync(tmp,manifest)}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp)}
    return row;
  })
}
module.exports={notes,current,pending,checkGate,submit,approve};
