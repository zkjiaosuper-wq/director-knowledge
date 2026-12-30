// Immutable, project-local episode inputs. The board sees only three document copies.
'use strict';
const fs=require('node:fs'), path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const stat=f=>fs.lstatSync(f,{throwIfNoEntry:false});
const digest=(dir,rel)=>require('./units.cjs').deliveryDigest(dir,rel);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const object=h=>'.snapshots/objects/'+h.slice(0,2)+'/'+h;
const manifest=h=>'.snapshots/manifests/'+h+'.json';
const context=['idea.md','bible.md','continuity.md'];
const privateName=/(^|\/)(?:\.env|\.git|node_modules|__pycache__|\.snapshots|\.ssh|credentials?|cookies?|secrets?|password|private[-_]?key|tokens?|auth\.json|feedback\.json)(?:[.\/_-]|$)|\.(pem|key|p12|pfx)$/i;
function check(ok,why){if(!ok)throw Error(why)}
function safe(rel,id){
  check(typeof rel==='string'&&rel.length<=1024&&!/[\\:\0-\x1f]/.test(rel)&&!privateName.test(rel)&&
    !rel.split('/').some(x=>!x||x==='.'||x==='..'||(x.startsWith('.')&&x!=='.draft'&&!/^\.assets-[a-f0-9]{64}\.json$/.test(x)))&&
    !/^project\.json$|^review\/feedback\.json$/.test(rel)&&
    (!rel.startsWith('units/')||rel.startsWith('units/'+id+'/')),'无效的快照依赖路径');
  return rel;
}
function directory(root,rel){
  let dir=root;
  for(const name of rel.split('/')){
    dir=path.join(dir,name);
    if(!stat(dir))fs.mkdirSync(dir,{mode:0o700});
    check(stat(dir)?.isDirectory()&&fs.realpathSync(dir)===dir,'快照目录不能使用软链接');
  }
  return dir;
}
function install(root,rel,sha,source,bytes){
  const file=path.join(root,rel);
  const dir=directory(root,path.posix.dirname(rel));
  if(!stat(file)){
    const tmp=path.join(dir,'.write-'+randomUUID());
    try{
      if(source)fs.copyFileSync(source,tmp,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE);
      else fs.writeFileSync(tmp,bytes,{flag:'wx'});
      fs.chmodSync(tmp,0o400);
      check(digest(dir,path.basename(tmp))===sha,'复制时源文件发生变化，请重试');
      fs.linkSync(tmp,file);
    }finally{fs.rmSync(tmp,{force:true})}
  }
  check(digest(root,rel)===sha,'已有快照内容不一致，禁止覆盖');
}
function paths(root,row,extra,origin,retainAssets){
  const prefix='units/'+row.id+'/', files=new Map();
  function add(rel,as=rel){
    safe(rel,row.id);safe(as,row.id);
    const file=path.join(root,rel),s=stat(file);
    check(s?.isFile()&&s.size>0&&s.nlink===1&&fs.realpathSync(file)===file,'快照依赖缺失或路径异常 '+rel);
    check(!files.has(as)||files.get(as)===rel,'快照依赖重名 '+as);
    files.set(as,rel);
  }
  function walk(dir){
    const base=path.join(root,dir);
    if(!stat(base))return;
    check(stat(base).isDirectory()&&fs.realpathSync(base)===base,'快照来源目录异常 '+dir);
    for(const e of fs.readdirSync(base,{withFileTypes:true})){
      const rel=dir+'/'+e.name;
      if(privateName.test(rel)||/^(\.|snapshot$|cache$|logs?$|temp$|tmp$|renders?$|frames$|preview$|backup$)/i.test(e.name))continue;
      if(e.isDirectory())walk(rel);
      else if(/\.(md|txt|json|csv|srt|vtt|[mc]?js|tsx?|jsx|py|sh|html?|css|glsl|wgsl|wasm|blend|gltf|glb|vrm|obj|mtl|fbx|bvh|bin|jpe?g|png|webp|avif|hdr|exr|ktx2|woff2?|ttf|otf|wav|mp3|aac|ogg|flac|m4a|opus|pdf)$/i.test(e.name)){
        if(e.isFile()&&!stat(path.join(root,rel)).size)continue;
        add(rel);
      }
    }
  }
  for(const name of context)add(name);
  for(const name of ['brief.md','handoff.md'])add(prefix+name);
  add(row.delivery_file);
  walk(prefix.slice(0,-1));
  for(const p of ['src','.draft/set',prefix+'.draft'])walk(p);
  if(stat(path.join(root,'.draft/BUILD.md')))add('.draft/BUILD.md');
  if(row.assets_lock){
    const {assets}=require('./asset-library.cjs').verify(root,origin==='delivery'&&!retainAssets?undefined:row.id,retainAssets);
    add(row.assets_lock,'assets.lock.json');
    for(const item of assets)add(item.file);
  }
  for(const file of ['idea.md',prefix+'brief.md']){
    const text=fs.readFileSync(path.join(root,file),'utf8');
    for(const line of text.split(/\r?\n/)){
      const scope=line.match(/^必读完整剧本（仅限单元 ([^）]+)）/);
      if(scope&&scope[1]!==row.id)continue;
      for(const [ref] of line.matchAll(/refs\/[\p{L}\p{N}_.\/-]+\.[a-zA-Z0-9]{1,10}/gu)){
        if(stat(path.join(root,ref))||/^refs\/script-[0-9a-f]{64}\./.test(ref))add(ref);
      }
    }
  }
  for(const rel of extra){
    check(rel!=='assets.lock.json'&&!/(?:^|\/)(?:snapshot\/|\.assets-)/.test(rel),'请勿手动指定快照内部文件');
    add(rel);
  }
  return [...files].sort(([a],[b])=>a<b?-1:a>b?1:0);
}
function archive(row){
  if(row.snapshot){
    (row.snapshot_history??=[]).push(row.snapshot);
    delete row.snapshot;
    delete row.accepted_snapshot;
  }
}
function capture(root,row,extra=[],origin='delivery',retainAssets=false){
  check(row?.kind==='episode'&&!row.legacy&&row.stage==='done','仅支持已交付的独立分集');
  if(row.snapshot&&origin==='backfill')return verify(root,row);
  const files=[];
  for(const [file,source] of paths(root,row,extra,origin,retainAssets)){
    const sha256=digest(root,source);
    const script=/^refs\/script-([a-f0-9]{64})\.(md|txt)$/.exec(source);
    check(!script||sha256===script[1],'登记的原稿已变化 '+source);
    if(file==='assets.lock.json')check(source==='units/'+row.id+'/.assets-'+sha256+'.json','分集资产锁已变化');
    install(root,object(sha256),sha256,path.join(root,source));
    files.push({file,sha256});
  }
  const delivery=files.find(x=>x.file===row.delivery_file);
  check(delivery?.sha256===row.delivery_sha256&&files.find(x=>x.file==='units/'+row.id+'/handoff.md')?.sha256===row.handoff_sha256,
    '交付或交接已变化，未生成快照');
  const data={version:1,unit:row.id,title:row.title,origin,delivery:row.delivery_file,files};
  const bytes=Buffer.from(JSON.stringify(data,null,2)+'\n'),sha256=hash(bytes);
  check(bytes.length<=8_000_000,'快照清单过大，请排除临时文件');
  install(root,manifest(sha256),sha256,null,bytes);
  const docs={};
  for(const name of context){
    const key=files.find(x=>x.file===name).sha256;
    install(root,'units/'+row.id+'/snapshot/'+sha256+'/'+name,key,path.join(root,object(key)));
    docs[name]=key;
  }
  if(row.snapshot?.sha256!==sha256){
    archive(row);
    row.snapshot={sha256,origin,files:files.length,docs,created:Date.now()};
  }
  return row.snapshot;
}
// Pre-snapshot episodes keep their status. The first explicit acceptance or
// finalisation binds what is still available, without claiming historic provenance.
function backfill(root,row,extra){
  if(row?.kind!=='episode'||row.legacy||row.snapshot)return false;
  capture(root,row,extra,'backfill');
  if(['accepted','published','locked','ready_to_publish','pending_review','release_unknown'].includes(row.lifecycle))
    row.accepted_snapshot=row.snapshot.sha256;
  return true;
}
function load(root,row,key){
  const ref=key?[row.snapshot,...(row.snapshot_history||[])].find(x=>x?.sha256===key):row.snapshot;
  check(ref&&hex(ref.sha256),'该集没有对应快照，历史交付可用 unit snapshot 补录');
  const name=manifest(ref.sha256);
  check(digest(root,name)===ref.sha256,'快照清单已改变');
  const data=JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
  check(data.version===1&&data.unit===row.id&&data.files.length===ref.files&&data.origin===ref.origin,'快照归属或版本不一致');
  for(const item of data.files){
    safe(item.file,row.id);
    check(hex(item.sha256)&&digest(root,object(item.sha256))===item.sha256,'快照文件已变化 '+item.file);
  }
  return {ref,data};
}
function verify(root,row){
  const {ref,data}=load(root,row);
  check((!row.accepted_snapshot||ref.sha256===row.accepted_snapshot)&&row.delivery_file===data.delivery&&
    data.files.some(x=>x.file===row.delivery_file&&x.sha256===row.delivery_sha256),'快照不属于此交付版');
  // Current root documents and shared sources may evolve. Only episode files and pinned assets are fixed.
  for(const {file,sha256} of data.files){
    if(file.startsWith('units/')||file.startsWith('assets/pinned/')||file==='assets.lock.json')
      check(digest(root,file==='assets.lock.json'?row.assets_lock:file)===sha256,'交付后的文件已变化 '+file);
    if(context.includes(file)){
      check(ref.docs?.[file]===sha256&&digest(root,'units/'+row.id+'/snapshot/'+ref.sha256+'/'+file)===sha256,'分集依据已变化 '+file);
    }
  }
  return ref;
}
// A recovery copy may add missing inputs and an updated build guide. Keep the
// delivery, project manifest, archive status and original snapshot immutable.
const supplementPath=base=>'.snapshots/supplements/'+base+'.json';
function added(root,base){
  check(hex(base),'原快照摘要无效');
  const rel=supplementPath(base),file=path.join(root,rel),info=stat(file);
  if(!info)return;
  check(info.isFile()&&info.nlink===1&&info.size<1024&&fs.realpathSync(file)===file,'补件索引无效');
  const ref=JSON.parse(fs.readFileSync(file,'utf8'));
  check(ref.base===base&&hex(ref.sha256)&&ref.origin==='supplement','补件归属无效');
  return ref;
}
function supplement(root,row,base,dir){
  check(row.kind==='episode'&&row.stage==='done'&&row.lifecycle==='delivered'&&!row.publication&&
    !row.legacy&&hex(base)&&base===row.snapshot?.sha256,'仅支持指定当前待验收分集的原快照摘要');
  const {data}=load(root,row,base);
  check(dir&&path.isAbsolute(dir)&&fs.realpathSync(dir)===dir&&stat(dir)?.isDirectory()&&
    !dir.startsWith(root+path.sep)&&dir!==root,'请指定工程外的补件目录');
  const input=path.join(dir,'inputs');
  check(stat(input)?.isDirectory()&&fs.realpathSync(input)===input,'请提供 inputs 目录');
  const names=fs.readdirSync(input).sort();
  check(names.length&&names.length<=64,'请指定 1–64 份复拍输入');
  const map=new Map(data.files.map(f=>[f.file,f.sha256]));
  for(const rel of ['BUILD.md',...names.map(n=>'inputs/'+n)]){
    const file=safe('units/'+row.id+'/.draft/'+rel,row.id);
    check(rel==='BUILD.md'||(!map.has(file)&&/\.(mp4|webm|mov|m4a|wav|mp3|flac|ogg|glb|blend|png|jpe?g|webp|bin)$/i.test(rel)),
      '只能新增媒体输入和更新 BUILD.md，禁止覆盖已有素材');
    const sha=digest(dir,rel);
    install(root,object(sha),sha,path.join(dir,rel));
    map.set(file,sha);
  }
  data.files=[...map].map(([file,sha256])=>({file,sha256}));
  const bytes=Buffer.from(JSON.stringify({...data,origin:'supplement',base},null,2)+'\n');
  check(bytes.length<=8_000_000,'补件清单过大');
  const sha256=hash(bytes),ref={base,sha256,files:map.size,origin:'supplement'};
  const link=Buffer.from(JSON.stringify(ref)+'\n');
  const old=added(root,base);
  check(!old||old.sha256===sha256,'该版已有不同补件，禁止覆盖');
  install(root,manifest(sha256),sha256,null,bytes);
  // Publish only the small pointer while holding the project write lock.
  return ()=>{
    install(root,supplementPath(base),hash(link),null,link);
    return ref;
  };
}
function exportVersion(root,row,key){
  const history=[row.snapshot,...(row.snapshot_history||[])].filter(Boolean);
  if(key&&history.some(r=>r.sha256===key))return load(root,row,key);
  const extra=key?history.map(r=>added(root,r.sha256)).find(s=>s?.sha256===key):
    row.snapshot&&added(root,row.snapshot.sha256);
  if(!extra)return load(root,row,key);
  const result=load(root,{...row,snapshot:extra});
  check(result.data.base===extra.base,'补件与原版不一致');
  return result;
}
function restore(root,row,out,key){
  const {ref,data}=exportVersion(root,row,key);
  check(out&&path.isAbsolute(out),'请提供全新的绝对路径 --out');
  const dest=path.resolve(out),parent=path.dirname(dest);
  check(fs.realpathSync(parent)===parent&&!stat(dest)&&dest!==root&&!dest.startsWith(root+path.sep),'请导出到原项目外的新目录');
  const tmp=fs.mkdtempSync(path.join(parent,'.episode-'));
  try{
    for(const {file,sha256} of data.files){
      if(file.includes('/'))directory(tmp,path.posix.dirname(file));
      const target=path.join(tmp,file);
      fs.copyFileSync(path.join(root,object(sha256)),target,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE);
      fs.chmodSync(target,0o600);
      check(digest(tmp,file)===sha256,'快照还原校验失败');
    }
    fs.copyFileSync(path.join(root,manifest(ref.sha256)),path.join(tmp,'.snapshot.json'),fs.constants.COPYFILE_EXCL);
    check(!stat(dest),'导出目录已存在');
    fs.renameSync(tmp,dest);
  }finally{if(stat(tmp))fs.rmSync(tmp,{recursive:true,force:true})}
  return {unit:row.id,out:dest,sha256:ref.sha256,files:data.files.length};
}
function verifiedSupplement(root,row){
  if(row.snapshot&&added(root,row.snapshot.sha256))return exportVersion(root,row).ref;
}
module.exports={capture,verify,restore,archive,backfill,supplement,verifiedSupplement};
