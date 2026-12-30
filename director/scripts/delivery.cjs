// Expensive decoding is performed only on a new master or at acceptance, outside writer locks.
'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {deliveryDigest}=require('./units.cjs');
const check=(ok,msg)=>{if(!ok)throw Error(msg)};
const online=(p,row)=>p.type==='video'&&p.release_target!=='offline'&&row.release_target!=='offline';
function run(tool,args,problem){
  const r=spawnSync(tool,['-v','error',...args],{encoding:'utf8',timeout:30000,maxBuffer:256*1024});
  check(!r.error?.code||r.error.code!=='ENOENT','交付检查需要 '+tool+'，请先安装 FFmpeg');
  check(r.status===0&&!r.stderr.trim(),problem);
  return r.stdout;
}
function frame(file,at,label){
  const data=run('ffmpeg',['-nostdin','-xerror','-err_detect','explode','-threads','1',
    '-protocol_whitelist','file','-format_whitelist','mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,image2,png_pipe,jpeg_pipe',
    ...(at===null?[]:['-ss',String(at)]),'-i',file,'-map','0:V:0','-an','-frames:v','1',
    '-threads','1','-f','framehash','-'],label+'无法解码');
  check(/^0,\s/m.test(data),label+'没有可解码画面');
}
function inspect(root,p,row,rel){
  const sha=deliveryDigest(root,rel),file=path.join(root,rel);
  if(p.type==='interactive'||p.type==='game'){
    check(/\.html?$/i.test(rel),'游戏和交互场景请交付可独立打开的 HTML 主文件');
    require('./scene.cjs').inspect(fs.readFileSync(file,'utf8'));
    return sha;
  }
  check(online(p,row)?/\.mp4$/i.test(rel):/\.(mp4|m4v|mov|webm)$/i.test(rel),
    '视频项目请交付 MP4 原片，场景页作为附带预览');
  const raw=run('ffprobe',['-protocol_whitelist','file','-format_whitelist','mov,mp4,m4a,3gp,3g2,mj2,matroska,webm',
    '-select_streams','V:0','-show_entries','format=format_name,duration:stream=width,height,duration',
    '-of','json',file],'原片无法解析，请重新导出');
  const {format,streams}=JSON.parse(raw),video=streams?.[0];
  const seconds=Number(video?.duration)||Number(format?.duration);
  check(video?.width>0&&video.height>0&&Number.isFinite(seconds)&&seconds>0,'原片没有有效视频轨或时长');
  if(/\.mp4$/i.test(rel)){
    const header=Buffer.alloc(12),fd=fs.openSync(file,'r');
    try{fs.readSync(fd,header)}finally{fs.closeSync(fd)}
    check(format.format_name.split(',').includes('mp4')&&header.toString('ascii',4,8)==='ftyp'&&header.toString('ascii',8,12)!=='qt  ',
      '请将原片导出为可预览的 MP4 容器');
  }
  for(const pos of new Set([0,seconds*.5,Math.max(0,seconds-.4)]))
    frame(file,pos,'原片 '+pos.toFixed(2)+' 秒处');
  return sha;
}
function materials(root,p,row,files){
  if(!online(p,row))return;
  check(files.cover&&files.proof,'验收前请补齐本集可用封面和 review.md 审片记录');
  const review=fs.readFileSync(path.join(root,files.proof.file),'utf8');
  check(review.trim()&&!/[\0\uFFFD]/.test(review),'review.md 需要非空 UTF-8 审片记录');
  const file=path.join(root,files.cover.file),buf=Buffer.alloc(8),fd=fs.openSync(file,'r');
  try{fs.readSync(fd,buf)}finally{fs.closeSync(fd)}
  const expected=file.endsWith('.png')?'89504e470d0a1a0a':'ffd8ff';
  check(buf.toString('hex').startsWith(expected),'封面格式与扩展名不符');
  frame(file,null,'封面');
}
module.exports={inspect,materials,online};
