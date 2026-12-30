// A model plan belongs to one work or one episode/version, never to the whole series.
const fs=require('node:fs'),path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const legacy='storyboard-16.jpg',sheet='storyboard-targets.jpg';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const stat=file=>fs.lstatSync(file,{throwIfNoEntry:false});
function check(ok,message){if(!ok)throw Error(message)}
function fileBytes(file,max){
  const st=stat(file);
  check(st?.isFile()&&st.size>0&&st.size<=max&&st.nlink===1&&fs.realpathSync(file)===file,'请核对项目内常规文件 '+path.basename(file));
  return fs.readFileSync(file);
}
function plan(root,project,id){
  const unit=project.active_unit?require('./units.cjs').records(project).units.at(-1):undefined;
  check(unit?unit.id===id:id===undefined,'目标图需要指定当前 --unit，不能借用其他集或版本');
  const dir=unit?path.join(root,'units',id):root;
  check(fs.realpathSync(dir)===dir&&stat(dir).isDirectory(),'目标图目录异常');
  const owner=unit||project;
  return {owner,dir,file:path.join(dir,owner.targets?.file===sheet?sheet:legacy)};
}
function briefHash(root,dir){
  const input=[path.join(root,'idea.md')];
  for(const rel of ['brief.md','script.md','rules.md','storyboard.md','level.md','levels.md']){
    const file=path.join(dir,rel);
    if(stat(file))input.push(file);
  }
  return hash(JSON.stringify(input.map(f=>[path.relative(root,f),hash(fileBytes(f,8000000))])));
}
function prepare(root,project,id,source,study){
  const {dir,file:previous,owner}=plan(root,project,id);
  check(source&&!path.isAbsolute(source)&&!/[\\:\x00-\x1f]/.test(source)&&
    source.split('/').every(x=>x&&x!=='.'&&x!=='..'),'--targets 请传入当前项目或单元内的相对路径');
  const input=path.join(dir,source);
  check(!/(?:^|\/)(?:refs|\.legacy|review|units)(?:\/|$)/i.test(source)&&source!==sheet&&source!==legacy&&stat(input)&&fs.realpathSync(input)===input,
    '请在当前目录的 .draft/ 提供原创目标图或从 01 连续编号的试景，勿使用参考、成片抽帧或软链接');
  const brief=briefHash(root,dir);
  const prior=owner.targets;
  let info;
  if(study!==undefined){
    check(/^\.draft\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.json$/.test(study),'试景说明请放在当前单元的 .draft/ 里');
    info=require('./study.cjs').notes(JSON.parse(fileBytes(path.join(dir,study),128000)));
  }
  const {bytes,width,height,sha256,grid}=require('./targets.cjs').build(input,{count:info?.frames.length,columns:info?.columns});
  // A revision keeps its existing filename and backup chain, even if the count changes.
  const file=prior||grid.count===16?previous:path.join(dir,sheet);
  if(owner.redraw||owner.redraw_history?.length){
    check(info,'退回后要附上新版浏览器试景说明');
    const previous=[owner.redraw,...(owner.redraw_history||[])];
    check(!previous.some(x=>x?.from===sha256)&&(!owner.redraw||sha256!==prior?.sha256),'退回后需要不同的新版试景');
  }
  const poster=info&&require('./targets.cjs').poster(bytes,info.cover,grid);
  // Decode before acquiring the project's existing short-lived commit lock.
  return ()=>{
    check(briefHash(root,dir)===brief,'分镜内容已变化，请重新核对目标图');
    if(stat(file)){
      const old=fileBytes(file,3*1024*1024);
      const digest=hash(old);
      check(digest===prior?.sha256||digest===sha256,'目标图有未登记改动，已保留原件。请先将原件移入 .draft/ 再重新提交');
      if(digest!==sha256){
        const archive=path.join(dir,'.targets-'+digest+'.jpg');
        if(!stat(archive))fs.writeFileSync(archive,old,{flag:'wx',mode:0o600});
        check(hash(fileBytes(archive,3*1024*1024))===digest,'旧目标图备份不一致');
      }
    }
    if(poster){
      const dest=path.join(dir,'cover.jpg');
      const generated=prior?.cover_sha256&&stat(dest)&&hash(fileBytes(dest,3*1024*1024))===prior.cover_sha256;
      if((!stat(dest)||generated)&&!stat(path.join(dir,'cover.png'))){
        const name=path.join(dir,'.cover-'+randomUUID()+'.tmp');
        fs.writeFileSync(name,poster,{flag:'wx',mode:0o600});
        try{fs.renameSync(name,dest)}finally{if(stat(name))fs.unlinkSync(name)}
        info.cover_sha256=hash(poster);
      }
    }
    const tmp=path.join(dir,'.targets-'+randomUUID()+'.tmp');
    fs.writeFileSync(tmp,bytes,{flag:'wx',mode:0o600});
    try{fs.renameSync(tmp,file)}finally{if(stat(tmp))fs.unlinkSync(tmp)}
    owner.targets={sha256,brief,width,height,grid,file:path.basename(file)};
    if(info){
      if(info.cover_sha256){owner.targets.cover_sha256=info.cover_sha256;delete info.cover_sha256}
      owner.targets.study=info;
    }
    if(owner.redraw)Object.assign(owner.redraw,{status:'review',replacement:sha256});
  };
}
function requireTargets(root,project,id){
  const {dir,owner,file}=plan(root,project,id);
  const t=owner.targets;
  check(t?.sha256&&stat(file),'建模前必须先在分镜阶段同步试景目标图。请先执行 sync --stage storyboard --targets .draft/frames');
  checkImage(file,t);
  check(briefHash(root,dir)===t.brief,'委托、剧本或分镜已变化，请核对并重新同步试景目标图');
}
function checkImage(file,t){
  check(hash(fileBytes(file,3*1024*1024))===t.sha256,'目标图已被替换，请重新核对并同步试景目标图');
}
module.exports={prepare,requireTargets,plan,checkImage,briefHash};
