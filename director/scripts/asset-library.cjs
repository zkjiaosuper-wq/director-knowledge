// A local archive is append-only. A project uses independent copies and relative paths.
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {withLock}=require('./feedback.cjs');
const motion=require('./motions.js');
const music=require('./music.js');
const maxBytes=8_000_000;
const stat=file=>fs.lstatSync(file,{throwIfNoEntry:false});
const join=path.join;

function check(ok,message,reason='invalid_asset') {
  if(!ok)throw Object.assign(Error(message),{reason});
}

function field(value,label) {
  check(typeof value==='string' && value.trim() && value.length<=500 && !/[\x00-\x1f]/.test(value),'请写明'+label);
  return value.trim();
}

function license(value) {
  const s=field(value,'已核准的复用许可');
  check(!/待核|待定|未知|未授权|未确认|待确认|未核|不可复用|禁止复用|仅供?参考|^(?:none|pending|unknown|private|n\/a|tbd)$/i.test(s),'许可尚未确认');
  return s;
}

function key(value) {
  check(typeof value==='string' && /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,79}$/u.test(value) && !value.endsWith('.'),
    'ID 和版本只接受文字、数字、短横线、下划线和内部点号');
  return value;
}

function projectRoot(project) {
  const root=path.resolve(project);
  check(stat(root)?.isDirectory(),'需要常规项目目录');
  const dir=fs.realpathSync(root);
  check(!isReference(dir),'不能将 refs 目录当成项目');
  return dir;
}

const isReference=file=>file.split(path.sep).some(s=>/^refs$/i.test(s));

function safe(relative) {
  check(typeof relative==='string' && !/[\\:\x00-\x1f?#]/.test(relative) &&
    relative.split('/').every(s=>s && s===s.trim() && !s.startsWith('.') && !/^refs$/i.test(s)),
    '请指定项目内的相对文件路径，不接收 refs、隐藏文件或上级目录');
  return relative;
}

function fileInfo(file) {
  const info=stat(file);
  check(info?.isFile() && info.size && info.nlink===1 && fs.realpathSync(file)===file,
    '资产必须是非空常规文件，不能使用链接');
  return info;
}

function directory(root,relative) {
  let dir=root;
  for(const segment of safe(relative).split('/')) {
    dir=join(dir,segment);
    try { fs.mkdirSync(dir,{mode:0o700}); }
    catch(e) { if(e.code!=='EEXIST')throw e; }
    check(stat(dir).isDirectory(),'目标目录不能是链接或文件');
  }
  return dir;
}

// Resolve an existing ancestor first. Never create subdirectories through an
// untrusted link inside the archive, a reference folder or the source project.
function archiveRoot(catalog,project) {
  const target=path.resolve(catalog);
  check(path.basename(target)==='catalog.json','新库请指定独立目录下的 catalog.json');
  const parent=path.dirname(target);
  let base=parent;
  while(!stat(base))base=path.dirname(base);
  check(stat(base).isDirectory(),'资产库不能使用软链接');
  const root=fs.realpathSync(base),suffix=path.relative(base,parent);
  const resolved=join(root,suffix);
  check(!isReference(parent) && !isReference(resolved) &&
    resolved!==project && !resolved.startsWith(project+path.sep),
    '资产库请放在独立目录，不能位于项目或 refs 内');
  return suffix ? directory(root,suffix) : root;
}

function read(file,expected) {
  check(fileInfo(file).size<=maxBytes,'清单或元数据超过 8 MB');
  const bytes=fs.readFileSync(file);
  if(expected)check(createHash('sha256').update(bytes).digest('hex')===expected,'单元资产锁快照校验失败','checksum');
  return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
}

function save(file,data) {
  const json=JSON.stringify(data,null,2)+'\n';
  check(Buffer.byteLength(json)<=maxBytes,'清单超过 8 MB，请拆分资产库');
  const tmp=join(path.dirname(file),'.asset-'+randomUUID());
  fs.writeFileSync(tmp,json,{flag:'wx',mode:0o600});
  try { fs.renameSync(tmp,file); }
  finally { fs.rmSync(tmp,{force:true}); }
}

function digest(file) {
  fileInfo(file);
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try {
    const hash=createHash('sha256'), chunk=Buffer.allocUnsafe(1024*1024);
    let n;
    while((n=fs.readSync(fd,chunk,0,chunk.length,null)))hash.update(chunk.subarray(0,n));
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}

// A retry after an interrupted index update may find the same immutable copy.
function copy(source,root,entry) {
  const dir=directory(root,path.dirname(entry.file));
  const dest=join(root,entry.file);
  if(stat(dest)) {
    check(digest(dest)===entry.sha256,'目标版本已存在且内容不同，拒绝覆盖','conflict');
    return;
  }
  const tmp=join(dir,'.asset-'+randomUUID());
  fs.copyFileSync(source,tmp,fs.constants.COPYFILE_EXCL);
  try {
    fs.chmodSync(tmp,0o600);
    check(digest(tmp)===entry.sha256,'复制时原件发生变化，请重试','checksum');
    fs.linkSync(tmp,dest); // no overwrite even if an independent writer wins
  } finally { fs.unlinkSync(tmp); }
}

function clips(file) {
  if(/\.gltf$/i.test(file)) {
    const data=read(file);
    check(data?.asset?.version==='2.0' && [...(data.images||[]),...(data.buffers||[])]
      .every(part=>!part.uri || /^data:/i.test(part.uri)), '请将外部依赖打包成自包含 GLB');
  }
  if(!/\.(?:glb|vrm)$/i.test(file))return [];
  const info=motion.inspectPath(file);
  check(info,'无法验证 GLB/VRM 元数据，请检查原件');
  return info.clips.map(c=>c.name);
}

// Extra meshes and accessory nodes are permitted. Every joint and its rest transform
// must still match the clean character on the same joint path.
function jointLayout(file){
  const b=fs.readFileSync(file),d=JSON.parse(b.toString('utf8',20,20+b.readUInt32LE(12)));
  const toParent=new Map();
  d.nodes.forEach((n,i)=>n.children?.forEach(j=>toParent.set(j,i)));
  const jointSet=new Set(d.skins.flatMap(s=>s.joints));
  const joint=i=>jointSet.has(i)?d.nodes[i].name:null;
  return JSON.stringify(d.skins.map(s=>s.joints.map(i=>{
    const n=d.nodes[i];
    return [joint(i),joint(toParent.get(i)),n.matrix,n.translation,n.rotation,n.scale]
  })));
}

// Only an explicitly archived image is a reusable original. A cover is never promoted.
const maxImageBytes=16*1024*1024;
function imageType(bytes,file) {
  if(!bytes || bytes.length<24 || bytes.length>maxImageBytes)return;
  const ext=path.extname(file).toLowerCase();
  const header=bytes.subarray(0,12).toString('hex');
  if(ext==='.png' && header==='89504e470d0a1a0a0000000d' &&
     bytes.toString('latin1',12,16)==='IHDR' && bytes.readUInt32BE(16) && bytes.readUInt32BE(20))return 'png';
  if(/^\.jpe?g$/.test(ext) && header.startsWith('ffd8ff'))return 'jpg';
  if(ext==='.webp' && /^52494646.{8}57454250$/.test(header) &&
     ['VP8 ','VP8L','VP8X'].includes(bytes.toString('latin1',12,16)))return 'webp';
}
function registeredImage(row) {
  const valid=x=>typeof x==='string' && /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,79}$/u.test(x) && !x.endsWith('.');
  const ext=typeof row?.file==='string' && row.file.match(/\.(png|jpe?g|webp)$/)?.[1];
  return !!ext && row.kind==='image' && valid(row.id) && valid(row.version) &&
    row.file==='images/'+row.id+'/'+row.version+'/image.'+ext &&
    row.status==='可复用' && !row.private && !row.candidate && row.approved!==false && row.reusable!==false &&
    [row.source,row.license,row.category].every(v=>typeof v==='string'&&v.trim()) && /^[a-f0-9]{64}$/.test(row.sha256);
}

// Only a versioned scene archived by this CLI can opt into the hosted HTML player.
function registeredScene(row){
  try{
    if(row?.kind!=='model'||row.category!=='场景模型'||row.status!=='可复用'||
      row.private||row.candidate||row.approved===false||row.reusable===false)return false;
    const start='scenes/'+key(row.id)+'/'+key(row.version)+'/scene.';
    return [start+'html',start+'htm'].includes(row.file)&&/^[a-f0-9]{64}$/.test(row.sha256)&&
      !!field(row.name,'名称')&&!!field(row.source,'出处')&&!!license(row.license);
  }catch{return false}
}

function archive(project,catalog,values,resolveAsset) {
  const root=projectRoot(project);
  const id=key(values.id),version=key(values.version),ref=id+'@'+version;
  const rel=safe(values.file),input=join(root,rel);
  check(!/^assets\/pinned\//i.test(rel),'锁定副本已有来源，请用独立制作的原件归档');
  const row={id,version,name:field(values.name??id,'名称'),source_project:path.basename(root),
    source:field(values.source,'作者或出处'),license:license(values.license),status:'可复用'};
  if(values.attribution)row.attribution=field(values.attribution,'署名');
  const category=values.category && field(values.category,'分类');
  const explicit=values.kind==='image';
  check(values.kind===undefined||explicit,'仅图片需要 --kind image');
  if(explicit){
    check(category,'用 --category 注明图片用途，例如头像');
    check(fileInfo(input).size<=maxImageBytes && imageType(fs.readFileSync(input),rel),
      '图片须为不超过 16 MiB 的 PNG、JPEG 或 WebP 原件');
  }
  const result=explicit?{kind:'image',source:rel}:resolveAsset({...row,category,file:rel},'assets');
  check(result?.source===rel,'仅归档独立模型、场景模型和配乐，图片须显式指定 --kind image 与用途');
  const {kind,scene}=result;
  row.kind=kind;
  row.category=kind==='audio'?music.classify({...row,category},rel):scene?'场景模型':category||'模型';
  check(row.category,'请明确配乐用途。人声、拟音、环境声与终混留在项目内');
  const base=explicit?'images':scene?'scenes':kind==='audio'?'music':'models';
  const stem=explicit?'image':scene?'scene':kind==='audio'?'music':'model';
  row.file=[base,id,version,stem+path.extname(rel).toLowerCase()].join('/');
  row.sha256=digest(input);
  row.clips=clips(input);
  const standalone=kind==='model'&&!scene&&/\.glb$/i.test(rel);
  if(values['embedded-materials']){
    check(standalone,'内嵌材质预览只支持独立 GLB 原件');
    row.materials='embedded-v1';
  }
  // Keep role-specific props, speech, face keys and object animation out of the shared rig.
  let performance;
  if(values.performance!==undefined){
    const rel=safe(values.performance);
    check(standalone&&row.category==='角色'&&!row.clips.length&&!/^assets\/pinned\//i.test(rel)&&/\.glb$/i.test(rel),
      '专属表演需要无动画的角色原件与另存的 GLB 表演文件');
    performance=join(root,rel);
    check([input,performance].every(p=>fileInfo(p).size<=32*1024*1024),'角色和表演文件各限 32 MiB');
    const baseInfo=motion.inspectPath(input),take=motion.inspectPath(performance);
    check(baseInfo?.rig&&take?.rig&&take.clips.length&&take.joints===baseInfo.joints&&
      jointLayout(input)===jointLayout(performance),
      '请核对角色骨骼以及专属表演的关节和片段');
    row.performance={file:join(base,id,version,'performance.glb'),sha256:digest(performance),clips:take.clips.map(c=>c.name)};
  }
  let poster;
  if(values.cover!==undefined){
    check(scene||standalone,'--cover 仅用于独立场景模型或 GLB 的封面');
    poster=join(root,safe(values.cover));
    check(fileInfo(poster).size<=4*1024*1024,'模型封面限 4 MiB');
    const ext=imageType(fs.readFileSync(poster),poster);
    check(ext,'请用有效的 PNG、JPEG 或 WebP 作为场景封面');
    row.cover={file:join(base,id,version,'cover.'+ext),sha256:digest(poster)};
  }

  const lib=archiveRoot(catalog,root),file=join(lib,'catalog.json');
  return withLock(file+'.lock',()=>{
    const data=stat(file)?read(file):{directorLibrary:1,assets:[]};
    check(data?.directorLibrary===1 && Array.isArray(data.assets),'保留外部清单只读，请另选空目录创建工作室资产库');
    const existing=data.assets.find(a=>a.id===id && a.version===version);
    if(existing) {
      check(JSON.stringify(existing)===JSON.stringify(row),'同一版本已有不同内容或来源，请另起版本','conflict');
    }
    copy(input,lib,row);
    if(poster)copy(poster,lib,row.cover);
    if(performance)copy(performance,lib,row.performance);
    if(!existing) {
      data.assets.push(row);
      save(file,data);
    }
    return {ok:true,created:!existing,ref,asset:row};
  });
}

// A finished unit pins its own lock bytes, even when later units change the project lock.
function unitLock(root,unit,restoring) {
  check(typeof unit==='string' && /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,63}$/u.test(unit) && !isReference(unit),'请指定单元编号');
  const {units}=read(join(root,'project.json'))??{};
  const matches=Array.isArray(units)?units.filter(row=>row?.id===unit):[];
  check(matches.length===1 && (matches[0].stage==='done'||(restoring&&matches[0].previous_delivery)),'请指定唯一且已交付的单元');
  const {assets_lock}=matches[0];
  check(typeof assets_lock==='string','该单元交付时没有资产锁快照');
  const hash=/^\.assets-([a-f0-9]{64})\.json$/.exec(path.basename(assets_lock))?.[1];
  check(hash && assets_lock==='units/'+unit+'/.assets-'+hash+'.json','单元资产锁快照路径不匹配');
  return {assets_lock,hash};
}

function verify(project,unit,restoring=false) {
  const root=projectRoot(project);
  const snapshot=unit===undefined?null:unitLock(root,unit,restoring);
  const lock=read(join(root,snapshot?.assets_lock??'assets.lock.json'),snapshot?.hash);
  check(lock?.version===1 && Array.isArray(lock.assets) && lock.assets.length,'项目资产锁无效');
  const ids=new Set();
  for(const entry of lock.assets) {
    const id=key(entry?.id),version=key(entry.version);
    check(!ids.has(id) && entry.ref===id+'@'+version &&
      safe(entry.file).startsWith('assets/pinned/'+id+'/'+version+'/'),'锁内 ID、版本或路径不匹配');
    ids.add(id);
    license(entry.license);
    field(entry.source,'来源');
    check(digest(join(root,entry.file))===entry.sha256,'项目资产校验失败 '+entry.ref,'checksum');
    if(entry.performance){
      const part=entry.performance;
      check(part.file==='assets/pinned/'+id+'/'+version+'/performance.glb'&&
        digest(join(root,part.file))===part.sha256,'专属表演校验失败 '+entry.ref,'checksum');
    }
  }
  return {ok:true,...(snapshot&&{unit,assets_lock:snapshot.assets_lock}),count:lock.assets.length,assets:lock.assets};
}

function pin(project,ref,upgrade,lookup) {
  const root=projectRoot(project);
  const [id,version]=ref.split('@');
  check(key(id)+'@'+key(version)===ref,'锁定时须精确指定 ID@版本');
  const {catalog,candidates}=lookup();
  check(!isReference(catalog),'请从获准的资产清单锁定，不能使用 refs');
  const [item]=candidates;
  check(candidates.length===1 && item?.file,'需要唯一且有效的资产版本 '+ref);
  check(/^(?:已通过|可用|可复用|已批准|approved|available|ready|reusable)$/i.test(item.status),'仅可锁定已确认可用的素材');
  const relative=path.relative(path.dirname(catalog),item.file);
  safe(relative);
  const sha256=digest(item.file);
  check(!item.sha256 || item.sha256===sha256,'原件与清单摘要不一致','checksum');
  const asset={id,version,ref,name:item.name||id,kind:item.kind,category:item.category,
    file:['assets','pinned',id,version,path.basename(item.file)].join('/'),sha256,
    license:license(item.license),source:field(item.source||item.source_project||item.attribution||ref,'出处'),
    source_project:item.source_project,attribution:item.attribution,clips:clips(item.file)};
  if(item.performance){
    const {file,sha256}=item.performance;
    check(item.kind==='model'&&item.category==='角色'&&!asset.clips.length&&
      file===join(path.dirname(item.file),'performance.glb')&&digest(file)===sha256,'专属表演与清单不符','checksum');
    const tracks=clips(file);
    check(tracks.length,'角色表演缺少片段');
    asset.performance={file:'assets/pinned/'+id+'/'+version+'/performance.glb',sha256,clips:tracks};
  }
  const file=join(root,'assets.lock.json');
  return withLock(file+'.lock',()=>{
    const assets=stat(file)?verify(root).assets:[];
    const index=assets.findIndex(a=>a.id===id);
    if(index>=0) {
      const old=assets[index];
      if(old.version===version) {
        check(old.sha256===sha256&&old.performance?.sha256===asset.performance?.sha256,'同版资产内容已改变，请使用新版本','conflict');
        return {ok:true,changed:false,asset:old};
      }
      check(upgrade,'当前已锁定 '+old.ref+'，确认切换版本后再用 --upgrade','conflict');
      assets[index]=asset;
    } else assets.push(asset);
    // Same lock order as finish. Neither a new pin nor an upgrade can race a final lock.
    return withLock(join(root,'.project.lock'),()=>{
      const meta=join(root,'project.json');
      if(stat(meta)){
        const state=read(meta),unit=state.active_unit&&state.units?.find(u=>u.id===state.active_unit);
        check(![state,unit].some(x=>['published','locked'].includes(x?.lifecycle)),'作品已锁定，不能更换资产');
        check(!state.redraw&&!unit?.redraw,'试景已退回，请先重画并自审');
      }
      copy(item.file,root,asset);
      if(asset.performance)copy(item.performance.file,root,asset.performance);
      save(file,{version:1,assets});
      return {ok:true,changed:true,asset};
    });
  });
}

module.exports={archive,pin,verify,registeredImage,registeredScene,imageType,maxImageBytes};
