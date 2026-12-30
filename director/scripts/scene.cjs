#!/usr/bin/env node
// Browser previews are single sandboxed files. Never mirror a draft directory.
'use strict';
const fs=require('node:fs'),path=require('node:path'),{parseArgs}=require('node:util');
const {deliveryDigest}=require('./units.cjs');
const check=(ok,msg)=>{if(!ok)throw Error(msg)};
// Treat script bodies as opaque. A string literal containing HTML is not another tag.
const scripts=/<script\b([^>]*)>[\s\S]*?<\/script\s*>/gi;
const src=attr=>attr.match(/(?:^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)?.slice(1).find(x=>x!==undefined);
function inspect(html){
  check(/^\s*(?:<!doctype\s+html\b|<html\b|<!--)/i.test(html)&&!html.includes('\0'),'请交付完整 HTML 页面');
  const document=html.replace(scripts,(tag,attr)=>{
    const ref=src(attr);
    check(ref===undefined||/^data:/i.test(ref),'场景引用外部脚本，请先内嵌依赖并在沙箱试开');
    return '';
  }).replace(/<!--[\s\S]*?-->/g,'').replace(/<(style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'');
  check(/<(canvas|svg|img|video|button|input)\b/i.test(document)||
    !!document.replace(/<[^>]+>/g,'').trim()||/<script\b/i.test(html),'场景页没有可显示的内容');
}
function pack(root,{file,script,out}){
  check(/\.html?$/i.test(file)&&/\.html?$/i.test(out)&&script?.length,'请指定 --file、--script 和新的 --out 网页');
  root=fs.realpathSync(root);
  const read=rel=>{deliveryDigest(root,rel);return fs.readFileSync(path.join(root,rel),'utf8')};
  const html=read(file),remaining=new Set(script);
  for(const rel of remaining)check(/\.js$/i.test(rel)&&!/[\\:?#]/.test(rel),'仅能指定项目内的经典 JS 脚本');
  const bundled=html.replace(scripts,(tag,attr)=>{
    const ref=src(attr);
    if(ref===undefined||/^data:/i.test(ref))return tag;
    const rel=path.posix.normalize(path.posix.join(path.posix.dirname(file),ref));
    check(!/^(?:\/|\w+:)/.test(ref)&&script.includes(rel),'只允许内嵌明确列出的本地脚本');
    check(!/\b(?:async|defer|integrity|nomodule|type\s*=\s*["']?module)\b/i.test(attr),'模块或延迟脚本请用项目构建工具打包');
    const code=read(rel);
    check(!/<\/script\b/i.test(code),'脚本包含结束标签，请先用项目构建工具转义');
    remaining.delete(rel);
    return '<script>\n'+code+'\n</script>';
  });
  check(!remaining.size,'指定脚本不在页面中');
  inspect(bundled);
  writeNew(root,out,bundled);
  return {file:out,sha256:deliveryDigest(root,out)};
}
// Run only on explicit export/check, never while listing projects or refreshing the board.
function policy(){
  const config=path.resolve(__dirname,'../../../scripts/watch.nginx');
  if(fs.existsSync(config)){
    const match=fs.readFileSync(config,'utf8').match(/Content-Security-Policy "([^"]+)"/);
    check(match,'无法读取看板沙箱策略');
    return match[1];
  }
  return "sandbox allow-scripts allow-pointer-lock; default-src 'none'; script-src 'unsafe-inline' blob: data:; connect-src data: blob:; img-src data: blob:; media-src data: blob:; style-src 'unsafe-inline'; font-src data: blob:; worker-src blob:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";
}
function visible(png){
  const r=require('node:child_process').spawnSync('ffmpeg',['-nostdin','-v','error','-threads','1','-f','image2pipe','-i','pipe:0',
    '-vf','scale=160:112','-threads','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{input:png,timeout:10000});
  check(r.status===0&&r.stdout.length===160*112*3,'首帧采样失败，请检查 FFmpeg');
  const pixels=r.stdout;
  for(let i=3;i<pixels.length;i++)if(Math.abs(pixels[i]-pixels[i%3])>8)return true;
  return false;
}
async function checkPage(root,{file,out}){
  root=fs.realpathSync(root);
  check(/\.html?$/i.test(file)&&(!out||/\.png$/i.test(out)),'请用 --file 指定网页，--out 可选新建的 PNG 首帧');
  const sha256=deliveryDigest(root,file),html=fs.readFileSync(path.join(root,file),'utf8');
  inspect(html);
  const cache=path.resolve(__dirname,'../../../var/browsers');
  if(!process.env.PLAYWRIGHT_BROWSERS_PATH&&fs.existsSync(cache))process.env.PLAYWRIGHT_BROWSERS_PATH=cache;
  let chromium;
  try{({chromium}=require('playwright'))}
  catch{throw Error('试开场景需要 Playwright 和 Chromium，可通过 NODE_PATH 指向已有模块目录')}
  const software=process.platform!=='darwin'||process.env.DIRECTOR_SCENE_CPU==='1';
  const viewport=software?{width:480,height:324}:{width:836,height:584};
  const csp=policy(),origin='https://scene.invalid/',url=origin+'data/watch/'+sha256+'.html';
  const browser=await chromium.launch({headless:true,timeout:20000,executablePath:process.env.DIRECTOR_CHROMIUM||undefined,
    args:['--mute-audio',...(software?['--use-angle=swiftshader','--enable-unsafe-swiftshader']:['--use-angle=metal','--enable-gpu'])]});
  // Advancing a virtual clock may wait on broken scene code outside page timeouts.
  let expired=false;
  const deadline=setTimeout(()=>{expired=true;browser.close().catch(()=>{})},software?60000:30000);
  try{
    // The sandbox has an opaque origin. Playwright's service-worker shim itself
    // throws in this iframe on older versions. Use a clean, non-persistent context.
    const context=await browser.newContext({viewport,acceptDownloads:false});
    let issues=0,blockedFocus=false,loading=false;
    await context.route('**/*',route=>{
      const req=route.request();
      if(req.isNavigationRequest()&&req.url()===origin)return route.fulfill({contentType:'text/html',body:
        '<!doctype html><body style="margin:0;overflow:hidden"><iframe style="border:0;width:100%;height:100vh" sandbox="allow-scripts allow-pointer-lock" src="'+url+'"></iframe>'});
      if(req.isNavigationRequest()&&req.url()===url)return route.fulfill({headers:{'Content-Security-Policy':csp},contentType:'text/html; charset=utf-8',body:html});
      issues++;
      return route.abort();
    });
    const page=await context.newPage();
    // Software shader compilation and the first draw can take tens of seconds.
    page.setDefaultTimeout(software?45000:12000);
    if(software){
      // Advance animation on demand. Continuous SwiftShader frames can starve
      // screenshots on shared CPUs. Install before loading any work.
      const now=Date.now();
      await page.clock.install({time:now});
      await page.clock.pauseAt(now+60000);
    }
    page.on('pageerror',()=>issues++);
    page.on('console',m=>{
      if(m.type()!=='error')return;
      // A sandbox can refuse focus before the first click. Keep the policy intact.
      if(m.text()==='Permissions policy violation: focus-without-user-activation is not allowed in this document.')blockedFocus=true;
      else issues++;
    });
    await page.goto(origin,{waitUntil:'load'});
    for(const wait of [1000,2000]){
      if(software)try{await page.clock.fastForward(wait)}catch{throw Error('场景启动报错，请检查动画首帧代码')}
      await page.waitForTimeout(software?180:wait);
      const frame=page.frames()[1];
      const valid=()=>{
        const frames=page.frames();
        check(!issues&&frames.length===2&&frames[1]===frame&&frame.url()===url,
          '场景启动报错或依赖被沙箱拦截，请检查浏览器控制台');
      };
      valid();
      // Wait for the frame's JS thread, then the compositor. A loading message
      // and a toolbar alone are enough to pass a simple nonblank pixel test.
      loading=await frame.locator('html').evaluate(root=>
        [...root.querySelectorAll('#loader,#loading,[aria-busy="true"]')].some(el=>
          el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})));
      if(loading)continue;
      if(software)await page.waitForTimeout(140);
      const png=await page.screenshot();
      valid();
      if(!visible(png))continue;
      check(deliveryDigest(root,file)===sha256,'试开期间文件已变化');
      if(out)writeNew(root,out,png);
      return {file,sha256,viewport,nonblank:true,errors:0,
        ...(blockedFocus?{notice:'浏览器已阻止自动聚焦，使用键盘前请先点击场景'}:{}),...(out?{frame:out}:{})};
    }
    throw Error(loading?'场景仍停在加载页，请检查资源或启动逻辑':'场景首帧为空白或单色，请检查启动逻辑');
  }catch(e){
    if(expired||e.name==='TimeoutError')throw Error('场景试开超时，请检查启动逻辑或降低预览负载后再试');
    throw e;
  }finally{clearTimeout(deadline);await browser.close()}
}
// Inspect the current unit only. A film can carry a separate scene or game.
async function exported(root,unit,main){
  const files=new Set(/\.html?$/i.test(main)?[main]:[]);
  const base=unit?'units/'+unit+'/':'';
  for(const name of ['scene.html','game.html','interactive.html','play.html']){
    if(fs.lstatSync(path.join(root,base+name),{throwIfNoEntry:false}))files.add(base+name);
  }
  const receipts=[];
  for(const file of files){
    const sha256=deliveryDigest(root,file);
    const html=fs.readFileSync(path.join(root,file),'utf8');
    inspect(html);
    if(/<(?:script|canvas|video|img|svg|iframe|style)\b/i.test(html)){
      const checked=await checkPage(root,{file});
      check(checked.sha256===sha256,'场景在检查期间已变化');
    }
    receipts.push({file,sha256});
  }
  return receipts;
}
function writeNew(root,out,body){
  const dest=path.resolve(root,out);
  check(!path.isAbsolute(out)&&dest.startsWith(root+path.sep)&&fs.realpathSync(path.dirname(dest))===path.dirname(dest),'输出必须在项目内');
  fs.writeFileSync(dest,body,{flag:'wx',mode:0o600});
}
if(require.main===module)(async()=>{
  const [action,root,...args]=process.argv.slice(2);
  const {values}=parseArgs({args,options:{file:{type:'string'},script:{type:'string',multiple:true},out:{type:'string'}}});
  check(['pack','check'].includes(action)&&root,'scene.cjs pack <项目> --file scene.html --script .draft/three.min.js --out bundled.html\nscene.cjs check <项目> --file bundled.html [--out first-frame.png]');
  console.log(JSON.stringify(await (action==='pack'?pack:checkPage)(root,values)));
})().catch(e=>{console.error(e.message);process.exitCode=1});
module.exports={inspect,pack,checkPage,exported};
