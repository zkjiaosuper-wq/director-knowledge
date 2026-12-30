// Optional local write path for the file:// board. No file serving or job execution.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {randomBytes} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {write} = require('./feedback.cjs');

function start(args=[]) {
  const board=fs.realpathSync(process.env.DIRECTOR_BOARD || path.join(__dirname,'../../review-board'));
  const roots=args.map(p=>fs.realpathSync(p));
  const target=path.join(board,'feedback.local.js');
  const secret=randomBytes(32).toString('hex');
  const host='127.0.0.1';
  // Never accept a filesystem root from the request. Only directly indexed,
  // manifest-backed projects are writable. Multi-folder imports stay read-only.
  function project(id) {
    const prefix='window.personal = ';
    const source=fs.readFileSync(path.join(board,'workspace.local.js'),'utf8').trim();
    if(!source.startsWith(prefix)||!source.endsWith(';'))throw Error('请先同步项目');
    const row=JSON.parse(source.slice(prefix.length,-1)).find(p=>p.id===id);
    if(!row?.root || (roots.length && !roots.includes(row.root)) || fs.realpathSync(row.root)!==row.root)
      throw Error('该项目尚未开放批注，请先单独同步项目');
    const file=path.join(row.root,'project.json');
    if(!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile())throw Error('需用导演 CLI 单独登记该项目');
    const meta=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    if(!meta.id || 'disk:'+JSON.stringify([row.root,meta.id])!==id)throw Error('项目已变化，请重新同步');
    return row;
  }
  let config;
  const server=http.createServer(async (req,res)=>{
    function send(code,data){
      res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify(data));
    }
    if(req.headers.host!==host+':'+server.address().port || req.url!=='/feedback' ||
        req.headers.origin!=='null')return send(403,{});
    res.setHeader('Access-Control-Allow-Origin','null');
    if(req.method==='OPTIONS'){
      res.writeHead(204,{'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'Content-Type, X-Studio-Key',
        'Access-Control-Allow-Private-Network':'true'});res.end();return;
    }
    if(req.method!=='POST'||req.headers['x-studio-key']!==secret ||
        req.headers['content-type']!=='application/json')return send(403,{});
    try {
      const chunks=[];
      let size=0;
      for await(const chunk of req){
        size+=chunk.length;
        if(size>32768)return send(413,{error:'批注过长'});
        chunks.push(chunk);
      }
      const {projectId,action,id,kind,text,stage,file,at,version,requestId,unit,cite,digest,frame}=JSON.parse(Buffer.concat(chunks).toString());
      const row=project(projectId);
      if(action==='ping')return send(200,{ok:true});
      if(!['add','reopen','redraw'].includes(action))return send(400,{error:'不支持的操作'});
      if(cite!==undefined && (action!=='add'||!file||!row.artifacts.some(a=>a.path===file&&a.unit===cite&&a.unitDelivery)))
        throw Error('请重新选择单元交付');
      if(action==='add' && file!==undefined && (!version || !row.artifacts.some(a=>a.path===file && a.path!=='review/feedback.json')))
        throw Error('产物已变化，请重新选择');
      const item=action==='redraw'
        ? require('./study.cjs').submit(row.root,{digest,unit,frame,text})
        : write(row.root, action, action==='add' ?
        {source:'owner',kind,text,stage,file,at,version,requestId,unit,cite} : {id,reply:text,unit});
      // A failed index rebuild never turns a durable write into a retry.
      try {
        execFileSync(process.execPath,[path.join(board,'scripts/index.cjs'),row.root],{stdio:'ignore',timeout:15000});
        send(200,{item});
      } catch {send(200,{item,warning:'已写入项目，索引需重新同步'});}
    } catch(e){send(400,{error:e.code?'本机索引或项目不可用，请先同步':e.message});}
  });
  server.requestTimeout=10000;
  server.listen(0,host,()=>{
    const port=server.address().port;
    config='window.studioFeedbackHost = '+JSON.stringify({port,key:secret})+';\n';
    const tmp=target+'.'+process.pid+'.tmp';
    fs.writeFileSync(tmp,config,{flag:'wx',mode:0o600});
    fs.renameSync(tmp,target);
    console.log('批注写入已开启 · 127.0.0.1:'+port+' · 关闭请按 Ctrl+C');
  });
  process.once('exit',()=>{
    if(config && fs.existsSync(target) && fs.readFileSync(target,'utf8')===config)fs.unlinkSync(target);
  });
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close());
  return server;
}
module.exports={start};
