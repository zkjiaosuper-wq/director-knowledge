// Read receipts belong to an exact submission in a particular project unit.
// Neither the presence of script.md nor a generic "fixed" response proves a read.
'use strict';
const feedback=require('./feedback.cjs');
const fs=require('node:fs'),path=require('node:path');

function stateOf(item,file){
  if(item.status==='superseded')return 'superseded';
  if(item.status==='open')return 'pending';
  if(item.status==='clarify')return 'clarify';
  const prefix='已通读 '+file;
  const reply=item.reply||'';
  if(reply.startsWith(prefix)&&/^(?:$|[。；，\s])/.test(reply.slice(prefix.length)))return 'read';
  return 'unconfirmed';
}

function lookup(root,{unit}={}){
  const entries=new Map();
  let latest;
  for(const item of feedback.list(root)){
    const file=feedback.scriptRef(item);
    if(!file)continue;
    if(item.unit!==unit){
      if(!entries.has(file))entries.set(file,{hidden:true});
      continue;
    }
    // Registration order is stable on retries, including a re-upload of an old draft.
    if(latest){
      latest.current=false;
      if(latest.status==='pending')latest.status='superseded';
    }
    latest={status:stateOf(item,file),current:true};
    if(item.status!=='open'&&item.reply)latest.reply=item.reply;
    entries.set(file,latest);
  }
  return entries;
}
// Only an upload for this exact scope is mandatory. Suggestions stay non-blocking.
function required(root,unit){
  if(!fs.lstatSync(path.join(root,'review','feedback.json'),{throwIfNoEntry:false}))return;
  for(const [file,info] of lookup(root,{unit})){
    if(!info.current)continue;
    const sha=file.slice('refs/script-'.length).split('.')[0];
    if(require('./units.cjs').deliveryDigest(root,file)!==sha)throw Error('必读原稿已变化，请核对原文');
    if(info.status!=='read')throw Error('请先通读当前必读剧本并按原稿路径回复，再交付或验收');
    return sha;
  }
}
function verify(root,project,row){
  const current=required(root,row===project||row.legacy?undefined:row.id);
  if(current!==row.delivery_script_sha256)throw Error('交付后必读剧本已换版，请确认作品符合新稿并重新 finish');
}
module.exports={lookup,required,verify};
