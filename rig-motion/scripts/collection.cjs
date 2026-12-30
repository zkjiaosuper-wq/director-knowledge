#!/usr/bin/env node
'use strict';
// A character is a clean GLB, a motion is a procedural template, and a saved pair is two pins.
const fs=require('node:fs');
const path=require('node:path');
const {parseArgs}=require('node:util');
const {createHash}=require('node:crypto');
const {bake}=require('./bake.cjs');
const {inspect,schema}=require('./rig.cjs');
const {upper,rotation}=require('./poses.cjs');
const locomotion=require('./locomotion.cjs');
const defaultCatalog=path.resolve(__dirname,'../assets/starter/catalog.json');
const format='director-combination/v1';
const sha=value=>createHash('sha256').update(value).digest('hex');
const check=(ok,msg)=>{if(!ok)throw Error(msg)};
const ref=x=>x.id+'@'+x.version;
const pin=({id,version,sha256})=>({id,version,sha256});
const MiB=1024*1024;
const titles={walk:'走路',run:'跑步',sit:'坐下',stand:'起身',idle:'待机',greet:'招呼'};
const code=file=>fs.readFileSync(path.join(__dirname,file),'utf8').replace(/\r\n/g,'\n');
const common=[code('bake.cjs'),code('poses.cjs'),code('humanoid.js')];
const lower=code('locomotion.cjs');
const pack=require('./motion-pack.cjs');
const actions=Object.freeze(Object.entries(titles).map(([id,name])=>{
  // Read timing from the generators. Geometry-dependent strides are resolved only at baking.
  const pose=upper[id]||locomotion.create(id,{thigh:1,shin:1},[0,0,0],rotation);
  const action={id,name,version:'1',clip:pose.name,duration:pose.duration,loop:pose.meta?.loop??true,
    rig:schema.id,source:'rig-motion/scripts/'+(upper[id]?'poses':'locomotion')+'.cjs#'+id};
  const sha256=sha(JSON.stringify([action,...common,upper[id]?null:lower]));
  return Object.freeze({...action,sha256});
}).concat(pack.actions));

function filePath(file){
  // macOS temp directories may use the OS aliases /tmp or /var.
  const absolute=path.resolve(file);
  const full=process.platform==='darwin'&&/^\/(tmp|var)\//.test(absolute)?'/private'+absolute:absolute;
  check(fs.realpathSync(path.dirname(full))===path.dirname(full),'路径中含符号链接。');
  return full;
}
function read(file,limit){
  const p=filePath(file),st=fs.lstatSync(p);
  check(st.isFile()&&st.nlink===1&&st.size>0&&st.size<=limit,'请选择非空、无链接且大小合规的常规文件。');
  const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
    const now=fs.fstatSync(fd);
    check(now.ino===st.ino&&now.dev===st.dev&&now.nlink===1&&now.size===st.size,'文件已变更，停止读取。');
    return fs.readFileSync(fd);
  }finally{fs.closeSync(fd)}
}
function relative(root,name,ext){
  check(typeof name==='string'&&ext.test(name)&&!/[\\:\x00-\x1f?#]/.test(name)&&
    name.split('/').every(s=>s&&s.trim()===s&&!s.startsWith('.')&&!/^refs$/i.test(s)),
    '清单仅接受库内相对路径，请排除隐藏文件、refs 和外部地址。');
  return path.join(root,name);
}
function loadJSON(file,limit){
  check(/\.json$/i.test(file),'需要 JSON 文件。');
  return JSON.parse(read(file,limit).toString('utf8').replace(/^\uFEFF/,''));
}
function checkModel(bytes){
  const valid='需要含网格的自包含 GLB 2.0。';
  const u=i=>bytes.readUInt32LE(i);
  check(bytes.length>=28&&u(0)===0x46546c67&&u(4)===2&&u(8)===bytes.length&&u(16)===0x4e4f534a,valid);
  const n=u(12),bin=28+n;
  check(n<=8*MiB&&n%4===0&&bin<=bytes.length&&u(bin-4)===0x004e4942&&u(bin-8)===bytes.length-bin,valid);
  const doc=JSON.parse(bytes.toString('utf8',20,20+n),(key,v)=>{
    check(key!=='uri','角色包含外部引用，请先打包。');
    return v;
  });
  const size=doc?.buffers?.[0]?.byteLength;
  check(doc?.asset?.version==='2.0'&&doc.buffers?.length===1&&Number.isSafeInteger(size)&&size>0&&
    Math.ceil(size/4)*4===bytes.length-bin&&Array.isArray(doc.meshes)&&doc.meshes.length&&Array.isArray(doc.nodes),valid);
  check(doc.animations===undefined||Array.isArray(doc.animations)&&!doc.animations.length,
    '角色原件不能包含动画，请在副本中分离动作后再登记。');
}
const valid=s=>typeof s==='string'&&/^[\p{L}0-9_-][\p{L}0-9_.-]{0,95}$/u.test(s);
const unlicensed=/待核|待定|未知|未授权|未确认|待确认|未核|不可复用|禁止复用|不得复用|不允许复用|无许可|仅供|仅限预览|未获|未授|pending|unknown|restricted|private|tbd|^none$|^n\/a$/i;
function ownedActor(x){
  if(!x||x.candidate||x.reusable===false||x.approved===false||x.private||
     !/^(可用|可复用|ready|approved)$/i.test(x.status)||typeof x.license!=='string'||x.license.length>500||
     !/自建|自有|原创|^owned$/i.test(x.license)||unlicensed.test(x.license)||
     /限|禁止|内部|库内|不允许|拒绝|非原创|非自有|非自建|不得|不准|不可|internal|only/i.test(x.license))return false;
  return true;
}
// A canonical path keeps ordinary assets, plugin files and external locations out of this reader.
function catalogActor(x,group){
  if(!ownedActor(x))return;
  if(group!=='characters'&&![x.kind,x.category,x.type].some(v=>/^(角色|character)$/i.test(v)))return;
  const id=x.id,version=String(x.version??'');
  if(!valid(id)||!valid(version)||version.length>40)return;
  const file=[x.glb,x.file,x.path].find(s=>typeof s==='string'&&s.trim());
  if(![`assets/${id}/model.glb`,id+'.glb',`models/${id}/${version}/model.glb`].includes(file))return;
  if(file.split('/').some(s=>/^(refs|tmp|candidates|source|checks)$/i.test(s)))return;
  if(x.sha256!=null&&!(typeof x.sha256==='string'&&/^[a-f0-9]{64}$/.test(x.sha256)))return;
  const name=x.name||x.title||id,source=x.source||x.source_project||id+'@'+version;
  if(![name,source,x.license].every(v=>typeof v==='string'&&v.trim()&&v.length<=500&&!/[\x00-\x1f]/.test(v)))return;
  return {id,version,file,sha256:x.sha256,license:x.license,status:x.status,name,source};
}
function readModels(catalogPath=defaultCatalog,{skipInvalid=false}={}){
  const data=loadJSON(catalogPath,8*MiB);
  const general=!Array.isArray(data?.models);
  const groups=['assets','characters'].filter(k=>Array.isArray(data?.[k]));
  check(!general||groups.length,'清单缺少 models 数组。');
  const models=general?groups.flatMap(k=>data[k].map(item=>catalogActor(item,k)).filter(Boolean)):data.models;
  const root=path.dirname(path.resolve(catalogPath)),seen=new Set(),duplicates=new Set();
  for(const row of models){
    if(!valid(row?.id)||!valid(row.version))continue;
    if(seen.has(ref(row)))duplicates.add(ref(row));
    seen.add(ref(row));
  }
  let remaining=256*MiB;
  function load(item){
    check(valid(item?.id)&&valid(item.version),'模型 ID 和版本须为短字符串。');
    const {id,version,name,source,license,file,cover}=item;
    check(!duplicates.has(ref(item)),'模型 ID 和版本重复。');
    check(!item.candidate&&!item.private&&item.reusable!==false&&item.approved!==false,'模型不可复用。');
    check([name,source,license].every(v=>typeof v==='string'&&v.trim()&&v.length<=500&&!/[\x00-\x1f]/.test(v)),
      '请补齐模型名称、来源及复用许可。');
    check(!unlicensed.test(license),'请先确认模型复用许可。');
    const bytes=read(relative(root,file,/\.glb$/i),Math.min((general?32:64)*MiB,remaining));
    remaining-=bytes.length;
    const sha256=sha(bytes);
    check(general&&item.sha256==null||item.sha256===sha256,'角色 '+ref(item)+' 的摘要与登记不符。');
    checkModel(bytes);
    if(cover!=null)relative(root,cover,/\.(?:png|jpe?g|webp)$/i);
    return {id,version,name,source,license,status:item.status??'可用',file,cover,sha256,bytes};
  }
  if(!general&&!skipInvalid)return models.map(load);
  const result=[];
  for(const item of models){
    try{result.push(load(item))}catch{ /* Skip only this invalid or non-bare entry. */ }
  }
  return result;
}

function exact(rows,key){
  const hits=rows.filter(x=>ref(x)===key);
  check(hits.length===1,'找不到唯一匹配的 ID@版本，请核对清单。');
  return hits[0];
}
function availableActions(model,report=inspect(model.bytes)){
  return actions.filter(a=>report.status==='native'&&report.template?.ready&&
    (upper[a.id]||report.locomotion?.ready));
}
function verifyModel(model){
  check(Buffer.isBuffer(model?.bytes)&&sha(model.bytes)===model.sha256,'角色原件已变化，请重新核验。');
  const report=inspect(model.bytes);
  check(report.status==='native'&&report.template?.ready,report.template?.reason||'需要适配的原生人形骨架。');
  return report;
}
function compose(model,actionIds){
  check(Array.isArray(actionIds)&&actionIds.length&&actionIds.length<=actions.length&&
    actionIds.every(id=>actions.some(x=>x.id===id))&&new Set(actionIds).size===actionIds.length,
    '请选择不重复的动作 ID。');
  const report=verifyModel(model);
  let bytes=model.bytes,pending=[];
  const flush=()=>{bytes=pack.append(bytes,report,pending);pending=[]};
  for(const id of actionIds){
    const extra=pack.actions.find(a=>a.id===id);
    if(extra)pending.push(extra);
    else {flush();bytes=bake(bytes,id)}
  }
  flush();
  const {clips}=inspect(bytes);
  check(clips?.length===actionIds.length&&actionIds.every((id,i)=>actions.find(a=>a.id===id).clip===clips[i]),
    '烘焙后的片段与组合不一致。');
  return bytes;
}
function resolveRecipe(value,models){
  check(value?.schema===format,'不支持的组合配方版本。');
  function resolve(rows,part){
    check(typeof part?.id==='string'&&typeof part.version==='string','配方缺少 ID 或版本。');
    const row=exact(rows,ref(part));
    check(part.id===row.id&&part.version===row.version&&part.sha256===row.sha256,
      '配方中的版本或摘要已失效，请重新选择角色和动作。');
    return row;
  }
  const model=resolve(models,value.model),action=resolve(actions,value.motion);
  const report=verifyModel(model);
  if(!upper[action.id])check(report.locomotion.ready,report.locomotion.reason);
  return {model,action};
}
function recipe(model,action){
  const value={schema:format,model:pin(model),motion:pin(action)};
  resolveRecipe(value,[model]);
  return value;
}
// Resolve either kind of binding inside an authenticated, already-published
// studio index. Return a local reference only. No controller or network access.
function locate(value,data){
  check(value?.schema===format&&Array.isArray(data?.assets)&&Array.isArray(data.motions),'请提供工作室组合和看板资产索引。');
  const resolve=(rows,p)=>{
    check(valid(p?.id)&&valid(p.version)&&/^[a-f0-9]{64}$/.test(p.sha256),'组合引用无效。');
    const row=exact(rows,ref(p));
    check(row.sha256===p.sha256,'登记版本已变化，请重新试配。');
    return row
  };
  const model=resolve(data.assets.filter(m=>m.type==='model'),value.model);
  const motion=resolve(data.motions,value.motion);
  check(model.rig==='humanoid-v1'&&model.rig===motion.rig&&
    ['native','adapted'].includes(model.binding?.status)&&/^data\/[a-f0-9]{64}\.glb$/.test(model.url),'当前角色没有可用的人形绑定。');
  const target=exact(motion.targets,ref(model));
  check(Number.isSafeInteger(target.index)&&target.index>=0,'无效的片段编号。');
  if(model.binding.status==='adapted'){
    check(model.url==='data/'+model.sha256+'.glb'&&model.binding.clips[target.index]===motion.clip&&
      model.binding.adapted.some(m=>m.id===motion.id&&m.index===target.index),'动作与预览不匹配。')
  }
  return {file:model.url,index:target.index,clip:motion.clip,model:pin(model),motion:pin(motion)}
}
module.exports={actions,readModels,compose,recipe,resolveRecipe,locate,catalogActor,ownedActor,availableActions};

const usage=`node collection.cjs list [--catalog catalog.json]
node collection.cjs locate <组合.json> --catalog <看板的 data/assets.json>
node collection.cjs save <角色@版本> <动作@版本> <新配方.json> [--catalog catalog.json]
node collection.cjs build <配方.json> <新文件.glb> [--catalog catalog.json]
node collection.cjs bake <角色@版本> walk,run,sit <新文件.glb> [--catalog catalog.json]`;
function main(args){
  const {positionals:[cmd,...rest],values}=parseArgs({args,allowPositionals:true,options:{
    catalog:{type:'string'},help:{type:'boolean',short:'h'}}});
  if(values.help||!cmd)return console.log(usage);
  const counts={list:0,locate:1,save:3,build:2,bake:3};
  check(Object.hasOwn(counts,cmd)&&counts[cmd]===rest.length,usage);
  if(cmd==='locate'){
    check(values.catalog,usage);
    const target=locate(loadJSON(rest[0],65536),loadJSON(values.catalog,16*MiB));
    const bytes=read(path.join(path.dirname(values.catalog),path.basename(target.file)),64*MiB);
    check(sha(bytes)===path.basename(target.file,'.glb'),'看板预览文件已变化。');
    const d=JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)));
    check(d.animations?.[target.index]?.name===target.clip,'片段索引已变化。');
    return target
  }
  const models=readModels(values.catalog);
  if(cmd==='list')return {actions,models:models.map(model=>{
    const report=inspect(model.bytes);
    return {...pin(model),name:model.name,license:model.license,source:model.source,
      rig:report.status,actions:availableActions(model,report).map(ref)};
  })};
  const output=rest.at(-1);
  const write=data=>fs.writeFileSync(filePath(output),data,{flag:'wx',mode:0o600});
  if(cmd==='save'){
    check(/\.json$/i.test(output),'请提供新的 .json 文件。');
    const value=recipe(exact(models,rest[0]),exact(actions,rest[1]));
    write(JSON.stringify(value,null,2)+'\n');
    return {output,...value};
  }
  check(/\.glb$/i.test(output),'请提供新的 .glb 文件。');
  let model,selected;
  if(cmd==='build'){
    const pair=resolveRecipe(loadJSON(rest[0],65536),models);
    model=pair.model;selected=[pair.action];
  }else{
    model=exact(models,rest[0]);
    selected=rest[1].split(',').map(id=>id.includes('@')?exact(actions,id):actions.find(a=>a.id===id));
    check(selected.every(Boolean),'请使用 list 列出的动作 ID。');
  }
  const bytes=compose(model,selected.map(a=>a.id));
  write(bytes);
  return {output,model:pin(model),motions:selected.map(pin),clips:selected.map(a=>a.clip),sha256:sha(bytes)};
}
if(require.main===module){
  try{
    const out=main(process.argv.slice(2));
    if(out)console.log(JSON.stringify(out,null,2));
  }catch(error){
    console.error(error.code==='EEXIST'?'目标已存在，请另选输出文件。':
      error.code==='ENOENT'?'找不到清单、文件或输出目录。':
      error instanceof SyntaxError?'JSON 格式错误，请核对清单或配方。':error.message);
    process.exitCode=1;
  }
}
