#!/usr/bin/env node
// Searches never write. Archiving and using a version are explicit local commands.
const fs = require('node:fs');
const path = require('node:path');
const {parseArgs} = require('node:util');
const motionNames={walk:'走路 行走',run:'跑步',sit:'坐下',stand:'起身 站起'};
const motionInfo = require('./motions.js');
const music = require('./music.js');
const rigModule = path.resolve(__dirname,'../../rig-motion/scripts/humanoid.js');
const profile = fs.existsSync(rigModule) ? require(rigModule) : undefined;

const clean = value => typeof value === 'string' && value.trim() || null;
const defaultCatalog = path.resolve(__dirname,'../../../var/library/catalog.json');
const usage = `node assets.cjs [music|audio|model|image] [搜索词] [--catalog <catalog.json>]
图片原件归档时需加 --kind image --category <用途>
node assets.cjs archive <项目目录> --file <相对路径> --id <名称> --version <版本> --source <出处> --license <许可> [--category <用途>] [--name <标题>] [--cover <模型封面>] [--embedded-materials] [--performance <专属表演.glb>] [--attribution <署名>] [--catalog <catalog.json>]
node assets.cjs pin <项目目录> <ID>@<版本> [--upgrade] [--catalog <catalog.json>]
node assets.cjs verify <项目目录> [--unit <已交付单元编号>]
默认读写 var/library/catalog.json，可设置 DIRECTOR_ASSETS。`;
const models = /\.(?:glb|gltf|vrm|obj|fbx|blend|stl|usdz?)$/i;
const audio = /\.(?:opus|aiff?|flac|wav|ogg|mp3|m4a|aac)$/i;
const images = /\.(?:png|jpe?g|webp|avif|gif)$/i;
const scenes = /(?:^|\/)(?:scene|场景|[^/]+\.scene)\.html?$/i;

// An explicit unsupported file must never turn into a missing model.
function resolveAsset(item,format,base,classic) {
  const declared=[item.kind,item.type,item.category].map(clean);
  const isAudio=music.isAudioRow(item,format);
  const paths=[item.music,item.audio,item.file,item.glb,item.path,item.scene].map(clean).filter(Boolean);
  if(declared.some(k=>/^(?:image|video|picture|photo|图片|视频|图像)$/i.test(k)))return null;
  for(const source of paths){
    if(audio.test(source))return {kind:'audio',source};
    if(!isAudio && models.test(source))return {kind:'model',source};
    if(!isAudio && scenes.test(source))return {kind:'model',source,scene:true};
  }
  if(paths.length || item.video || item.image || item.html || item.url ||
     declared.some(k=>/^(?:html?|interactive|texture|交互页|贴图)$/i.test(k)))return null;
  if(isAudio)return {kind:'audio',source:null};
  const animation=item.animation || declared.some(k=>/^(?:animation|motion|动效|动画)$/i.test(k));
  if(item.has_glb===false || (animation && item.has_glb!==true))return null;
  return {kind:'model',source:classic?base+'model.glb':null};
}
function fail(code, message) {
  throw Object.assign(new Error(message),{reason:code});
}

function lookup(input,query='',exact) {
  if(!input?.trim() || (input===defaultCatalog && !fs.existsSync(input)))return fail('not_configured','未配置资产库。'+usage);
  const catalog = fs.realpathSync(input);
  const root = path.dirname(catalog);
  const stat = fs.statSync(catalog);
  if(!stat.isFile() || stat.size > 8_000_000)return fail('invalid_catalog','请选择不超过 8 MB 的资产清单文件。');
  const data = JSON.parse(fs.readFileSync(catalog,'utf8').replace(/^\uFEFF/,''));
  const formats = ['assets','characters','props','audio','sounds','music'].filter(key=>Array.isArray(data?.[key]));
  if(!formats.length)return fail('invalid_catalog','清单缺少 assets、characters、props、music、audio 或 sounds 数组。');

  // Only expose existing, nonempty local files within the selected library.
  function local(relative,suffix) {
    if(!clean(relative) || !suffix.test(relative) || path.isAbsolute(relative) ||
       /[\\:\0?#]|\/\//.test(relative) || relative.split('/').some(part=>part!=='.'&&part.startsWith('.')))return null;
    const full = path.resolve(root,relative);
    try {
      if(fs.realpathSync(full)!==full)return null;
      const info=fs.statSync(full);
      return info.isFile() && info.size>0 ? full : null;
    } catch {return null}
  }
  const terms=query.toLowerCase().split(/\s+/);
  const candidates=[],inspected=new Map();
  for(const format of formats)for(const item of data[format]){
    const id=clean(item?.id);
    if(!id)continue;
    const version=typeof item.version==='number'?String(item.version):clean(item.version);
    const ref=version?id+'@'+version:null;
    if(exact && ref!==exact)continue;
    const base='assets/'+id+'/';
    const classic=format==='assets' && /^[a-zA-Z0-9_-]+$/.test(id);
    const asset=item.kind==='image'
      ? data.directorLibrary===1 && format==='assets' && require('./asset-library.cjs').registeredImage(item)
        && {kind:'image',source:item.file}
      : resolveAsset(item,format,base,classic);
    if(!asset)continue;
    const {kind,source,scene}=asset;
    const category=kind==='audio'?music.classify(item,source,format):scene?'场景模型':clean(item.category);
    if(kind==='audio'&&!category)continue;
    const file=local(source,kind==='image'?images:scene?scenes:kind==='audio'?audio:models);
    if(file && /\.(glb|vrm)$/i.test(file) && !inspected.has(file))inspected.set(file,motionInfo.inspectPath(file,profile));
    const motion=inspected.get(file)??null;
    const text=[ref,id,item.name,category,item.category,item.era,item.style,item.source_project,item.status,motion?.profile?.schema,motion?.profile?.status,
      ...(motion?.clips.flatMap(c=>[c.name,motionNames[c.template?.kind]])??[])].join(' ').toLowerCase();
    if(!terms.every(term=>{
      if(['music','audio','音乐','配乐'].includes(term))return kind==='audio';
      if(term==='bgm')return kind==='audio'&&category==='背景音乐';
      if(term==='image'||term==='图片')return kind==='image';
      return term==='model'?kind==='model':text.includes(term);
    }))continue;
    const preview=kind==='audio'?null:kind==='image'?file:local(item.preview,images) ||
      (classic && !item.preview && (local(base+'preview.jpg',images)||local(base+'preview.png',images))) || null;
    let performance;
    if(data.directorLibrary===1 && kind==='model' && category==='角色' && format==='assets' &&
      source==='models/'+id+'/'+version+'/model.glb' && item.performance!=null){
      const part=item.performance;
      const take=part.file==='models/'+id+'/'+version+'/performance.glb' && local(part.file,/\.glb$/i);
      if(!take||!/^[a-f0-9]{64}$/.test(part.sha256)){
        if(exact)fail('checksum','专属表演原件缺失或未登记摘要');
        continue;
      }
      performance={file:take,sha256:part.sha256,clips:Array.isArray(part.clips)?part.clips:[]};
    }
    candidates.push({
      ...(performance?{performance}:{}),
      id,ref,name:clean(item.name),version,status:clean(item.status),
      source_project:clean(item.source_project),license:clean(item.license),
      source:clean(item.source),sha256:clean(item.sha256),
      attribution:clean(item.attribution),category,era:clean(item.era),
      style:clean(item.style),closeup_ok:typeof item.closeup_ok==='boolean'?item.closeup_ok:null,
      ...(kind==='model'?{motion,...motionInfo.declarations(item)}:{}),
      kind,file,glb:file && /\.(glb|gltf|vrm)$/i.test(file)?file:null,preview,
      meta:classic?local(base+'meta.json',/\.json$/):null,
      viewer:classic && kind==='model'?local(base+'viewer/index.html',/\.html$/):null
    });
  }
  const format=formats.length===1?formats[0]:'mixed';
  return {ok:true,catalog,format,formats,query,count:candidates.length,candidates};
}

function main(args) {
  const operations={archive:['file','id','version','source','license','name','category','attribution','kind','cover','embedded-materials','performance'],pin:['upgrade'],verify:['unit']};
  const action=Object.hasOwn(operations,args[0]) ? args.shift() : null;
  const options={help:{type:'boolean',short:'h'}};
  if(action!=='verify')options.catalog={type:'string'};
  for(const key of operations[action]??[])options[key]={type:(key==='upgrade'||key==='embedded-materials')?'boolean':'string'};
  const {values,positionals}=parseArgs({args,allowPositionals:true,options});
  if(values.help)return console.log(usage);
  const catalog=values.catalog ?? process.env.DIRECTOR_ASSETS ?? defaultCatalog;
  if(!action)return lookup(catalog,positionals.join(' ').trim());
  if(positionals.length!==(action==='pin'?2:1))fail('usage',usage);
  const library=require('./asset-library.cjs');
  const [project,ref]=positionals;
  if(action==='verify')return library.verify(project,values.unit);
  if(!catalog.trim())fail('not_configured','请选择资产清单。');
  if(action==='archive')return library.archive(project,catalog,values,resolveAsset);
  return library.pin(project,ref,values.upgrade,()=>lookup(catalog,'',ref));
}

try {
  const result=main(process.argv.slice(2));
  if(result)console.log(JSON.stringify(result,null,2));
} catch (err) {
  let code=err.reason||'unavailable',message=err.message;
  if(err instanceof SyntaxError){code='invalid_catalog';message='清单不是有效 JSON。'}
  else if(err.code?.startsWith('ERR_PARSE_ARGS')){code='usage';message=usage}
  else if(err.code)message='本地文件操作失败 ('+err.code+')，请检查路径和权限。';
  console.log(JSON.stringify({ok:false,code,message,candidates:[]}));
  process.exitCode=1;
}
