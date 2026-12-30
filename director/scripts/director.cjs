#!/usr/bin/env node
// A project is a folder. Codex chooses the next action; this CLI records it.
const fs = require('node:fs');
const path = require('node:path');
const {parseArgs} = require('node:util');
const {execFileSync} = require('node:child_process');
const {randomUUID,createHash} = require('node:crypto');

const usage = `node director.cjs init <dir> --name <title> --idea <text> [--type video|interactive|game] [--next <text>] [first unit options]
node director.cjs adopt <dir> [--name <title>] [--type video|interactive|game] [--next <text>] [first unit options]
Use init --legacy-single only to reconstruct a previous flat single-work layout.
First unit options: [--unit <id>] [--kind episode|version] [--title <title>] [--brief <text>] [--through ep06]
node director.cjs unit start <dir> --id <id> --kind episode|version --title <title> [--brief <text>] [--through ep06]
node director.cjs unit revise <dir> --id <cited feedback> [--base <reviewed current digest>]
node director.cjs unit impact <dir> --repair <ticket> --unit <id> --action revise|verify|keep --reason <finding>
node director.cjs unit next <dir> --unit <previous> [--title <title>] [--brief <text>]
node director.cjs unit stop <dir> --unit <current>
node director.cjs unit snapshot <dir> --unit <id> [--include <relative file>]...
node director.cjs unit verify <dir> --unit <id>
node director.cjs unit supplement <dir> --unit <id> --base <snapshot digest> --from <absolute directory>
node director.cjs unit export <dir> --unit <id> --out <new absolute directory> [--snapshot <digest>]
node director.cjs unit list <dir>
node director.cjs unit close <dir> [--unit <current>]
node director.cjs status <dir>
node director.cjs refs add <dir> --file <script.md|script.txt> [--unit <current>]
node director.cjs lifecycle <dir> archive|restore
node director.cjs lifecycle <dir> accept [--unit <id>] [--sha256 <master digest>]
node director.cjs release list <projects-dir> [--all]
node director.cjs release copy <dir> [--unit <id>] [--sha256 <master digest>]
node director.cjs release get <dir> [--unit <id>] [--sha256 <master digest>]
node director.cjs release sync <dir> [--unit <id>] < receipt.json
node director.cjs lifecycle <dir> lock --published [--unit <id>]
node director.cjs lifecycle <dir> lock --offline [--unit <id>]
node director.cjs sync <dir> [--unit <id>] [--repair <ticket>] [--stage idea|script|storyboard|build|review] [--next <text>] [--skill <name>]... [--using-targets <current-sha256>]
node director.cjs sync <dir> [--unit <id>] --stage storyboard --targets <sheet-or-frames-dir> [--skill shot-design] [--next <text>]
node director.cjs sync <dir> [--unit <id>] --targets .draft/frames --study .draft/notes.json
node director.cjs redraw <dir> [--unit <id>] --digest <current-sha256> [--frame number] --text <reason>
node director.cjs approve-targets <dir> [--unit <id>] --digest <new-sha256> --review <self-review>
node director.cjs finish <dir> [--unit <id>] [--repair <ticket>] --file <relative path> [--include <relative dependency>]... [--next <text>] [--using-targets <current-sha256>] [--reflect < review.json]
node director.cjs reflect <dir> [--unit <id>] --sha256 <master digest> < review.json
node director.cjs lessons [--skill <name>] [--placement skill|reference] [--all]
node director.cjs lessons --retire <id> --reason <observation>
node director.cjs feedback add <dir> --text <note> [--source <reviewer-id>] [--unit <current> [--cite <previous>]] [--kind suggestion|request] [--stage <stage>] [--file <relative path> [--at <seconds>] [--version <mtimeMs>]] [--request-id <uuid>]
node director.cjs feedback inbox <projects-dir>
node director.cjs feedback list <dir> [--open]
node director.cjs feedback resolve <dir> --id <id> --status fixed|kept|clarify --reply <reason> [--repair <ticket>]
node director.cjs feedback reopen <dir> --id <id> [--reply <reason>]
node director.cjs feedback serve [<dir> ...]
DIRECTOR_BOARD may point to a separate review-board directory.`;

function requireValue(value, message) {
  if (!value) throw Error(message);
  return value;
}

const readOnly = p => p.legacy===true && p.read_only===true;
const stopped = p => ['archived','discarded'].includes(p.lifecycle);
const paused = p => p.paused===true || p.lifecycle==='paused';
const deliveryStates = new Set(['delivered','accepted','ready_to_publish','pending_review','release_rejected','release_unknown']);
const inRelease=p=>p?.publication?.id&&p.publication.sha256&&['candidate','pending_review','unknown'].includes(p.publication.status);
function writable(p) {
  requireValue(!readOnly(p),'历史档案只读，请在新项目接续');
  requireValue(!['published','locked'].includes(p.lifecycle),'作品已锁定，不能修改，请另建项目');
  requireValue(!stopped(p)&&!paused(p),'作品已归档，请先用 lifecycle <dir> restore 恢复');
}
function resumeWork(p) {
  if (deliveryStates.has(p.lifecycle)) delete p.lifecycle;
}

// Archive applies to the whole project. A released episode stays sealed.
function archiveBlock(p) {
  if (p.legacy||p.read_only) return '历史档案只读，请在新项目接续';
  if (p.locked||p.completeSeries||['published','locked'].includes(p.lifecycle)||p.publication?.status==='published')
    return '作品已锁定，不能修改';
  if ([p,...(p.units||[])].some(row=>['pending_review','release_unknown'].includes(row.lifecycle)||
      ['candidate','pending_review','unknown'].includes(row.publication?.status)))
    return '请先核对发布结果再归档或恢复';
}
function archiveControl(p) {
  if (archiveBlock(p)) return;
  return {action:stopped(p)||paused(p)?'restore':'archive',
    revision:createHash('sha256').update(JSON.stringify(p)).digest('hex')};
}
// The authenticated board calls this with a fresh manifest under the same project lock as the CLI.
function applyArchive(root,p,action,revision) {
  const control=archiveControl(p);
  requireValue(control&&control.action===action&&control.revision===revision,'作品进度已变化，请刷新后重试');
  if (transition(p,action)) save(path.join(root,'project.json'),p);
}

// Keep stage, files and original migration records intact during administrative changes.
function transition(p,action,offline=false) {
  requireValue(!readOnly(p),'历史档案只读，请在新项目接续');
  if (action==='lock' && ['published','locked'].includes(p.lifecycle)) {
    requireValue(offline===(p.lifecycle==='locked'&&p.release_target==='offline'),'作品已锁定，不能更改锁定方式');
    return false;
  }
  requireValue(!['published','locked'].includes(p.lifecycle),'作品已锁定，不能修改，请另建项目');
  if (action==='archive'||action==='restore') {
    const reason=archiveBlock(p);
    requireValue(!reason,reason);
  }
  if (action==='restore') {
    requireValue(stopped(p)||paused(p),'仅已归档的作品可恢复');
    if (stopped(p)||p.lifecycle==='paused') {
      if (deliveryStates.has(p.before_archive)) p.lifecycle=p.before_archive;
      else delete p.lifecycle;
    }
    delete p.before_archive;
    if (p.paused===true) delete p.paused;
  } else if (action==='archive') {
    if (stopped(p)) return false;
    if (deliveryStates.has(p.lifecycle)) p.before_archive=p.lifecycle;
    p.lifecycle='archived';
    // Retain across restore so even a restore between worker polls cancels the old assignment.
    p.archive_id=randomUUID();
    delete p.paused;
  } else {
    writable(p);
    if (action==='accept' && ['accepted','ready_to_publish','pending_review'].includes(p.lifecycle)) return false;
    if(offline){
      p.lifecycle='locked';
      p.release_target='offline';
    }else{
      if(action==='lock'){
        requireValue(p.release_target!=='offline','仅离线作品请用 lock --offline 定稿');
        requireValue(['accepted','ready_to_publish','pending_review'].includes(p.lifecycle),'请先验收再确认发布');
      }
      p.lifecycle=action==='accept'?'accepted':'published';
    }
  }
  p.updated=Date.now();
  return true;
}

function save(target, project, adopt=false) {
  const tmp = path.join(path.dirname(target),'.project.'+randomUUID()+'.tmp');
  fs.writeFileSync(tmp, JSON.stringify(project, null, 2) + '\n', {flag:'wx'});
  if (!adopt) return fs.renameSync(tmp, target);
  // Publish a complete file only if absent. Concurrent callers read the winner.
  try { fs.linkSync(tmp,target); }
  catch (e) { if(e.code!=='EEXIST') throw e; }
  finally { fs.unlinkSync(tmp); }
}

// The board needs a short label. Creative decisions use the original document.
function brief(file) {
  requireValue(fs.lstatSync(file,{throwIfNoEntry:false})?.isFile(), '项目需要常规 idea.md，不能使用软链接');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  let content;
  try {
    requireValue(fs.fstatSync(fd).isFile(), '请提供常规 idea.md');
    const raw=fs.readFileSync(fd);
    try { content=new TextDecoder('utf-8',{fatal:true}).decode(raw).trim(); }
    catch { throw Error('idea.md 需要 UTF-8 文本'); }
  } finally { fs.closeSync(fd); }
  requireValue(content && !content.includes('\0'), 'idea.md 需要非空文本');
  const types = new Map([
    ['video','video'],['视频','video'],['短片','video'],
    ['interactive','interactive'],['交互场景','interactive'],['互动场景','interactive'],['3d场景','interactive'],['三维场景','interactive'],
    ['game','game'],['游戏','game'],['小游戏','game']
  ]);
  const lines=content.split(/\r\n?|\n/).map(s=>s.trim());
  const title=lines[0].match(/^#\s+(.+)/)?.[1];
  let type, header=true;
  const paragraph=[];
  for (const line of lines.slice(title ? 1 : 0)) {
    if (!line || /^#{1,6}(\s|$)/.test(line)) {
      if (paragraph.length) break;
      if (line) header=false;
      continue;
    }
    const label=header && line.match(/^(?:作品)?类型\s*[:：]\s*(.+)$/);
    const declared=label&&types.get(label[1].replace(/\s+/g,'').toLowerCase());
    if (declared) {
      type=declared;
      header=false;
      continue;
    }
    header=false;
    paragraph.push(line);
  }
  const summary=requireValue(paragraph.join(' ') || title, '请在 idea.md 写下作品点子');
  return {title,type,summary:Array.from(summary).slice(0,160).join('')};
}

function refresh(index, root) {
  try {
    execFileSync(process.execPath, [index, root], {stdio:['ignore','ignore','pipe']});
  } catch (err) {
    throw Error('项目记录已保存，看板同步失败。排除原因后用 sync 重试。\n' + (err.stderr || err.message));
  }
}

function feedback(index, action, dir, ...args) {
  const flags = {add:['source','kind','unit','cite','stage','file','at','version','text','request-id'],
    inbox:[], list:['open'], resolve:['id','status','reply','repair'], reopen:['id','reply']};
  requireValue(Object.hasOwn(flags, action) && dir && !dir.startsWith('--'), usage);
  const {values} = parseArgs({args, options:Object.fromEntries(flags[action].map(key=>[key,{type:key==='open'?'boolean':'string'}]))});
  const store = require('./feedback.cjs');
  if (action === 'inbox') return console.log(JSON.stringify(store.inbox(dir),null,2));
  if (action === 'list') return console.log(JSON.stringify(store.list(dir,values.open),null,2));
  if (values['request-id'] !== undefined) {
    values.requestId = values['request-id'];
    delete values['request-id'];
  }
  const item = store.write(dir,action,values);
  console.log(JSON.stringify(item,null,2));
  if (fs.existsSync(index)) refresh(index,fs.realpathSync(dir));
}

async function run() {
  let [command, dir, ...args] = process.argv.slice(2);
  if (!command || ['--help','-h'].includes(command) ||
      (['refs','feedback','unit','lifecycle'].includes(command) && (!dir || ['--help','-h'].includes(dir)))) return console.log(usage);
  if (command==='feedback' && dir==='serve') return require('./feedback-server.cjs').start(args);
  const board = process.env.DIRECTOR_BOARD || path.resolve(__dirname, '../../review-board');
  const index = path.resolve(board, 'scripts/index.cjs');
  const learning=()=>require('./learning.cjs');
  const pages=()=>require('./skill-writeback.cjs');
  const supervised=process.env.DIRECTOR_SKILL_WRITEBACK==='supervised';
  if(command==='lessons'){
    const {values}=parseArgs({args:dir?[dir,...args]:[],options:{
      all:{type:'boolean'},skill:{type:'string'},placement:{type:'string'},retire:{type:'string'},reason:{type:'string'}}});
    if(values.retire!==undefined)requireValue(!supervised,'制作回合只能提交本次复盘，不能停用工作室经验。');
    const rows=learning().list(board,values);
    if(values.retire!==undefined){
      const bundled=path.resolve(__dirname,'../../review-board');
      if(pages().canonical(board))pages().apply();
      if(fs.realpathSync(board)===bundled&&fs.existsSync(path.join(bundled,'scripts/docs.cjs')))
        require('../../review-board/scripts/docs.cjs').refreshLocal();
      // Notify the existing board monitor without writing a project or task.
      const workspace=path.join(board,'workspace.local.js');
      const st=fs.lstatSync(workspace,{throwIfNoEntry:false});
      if(st?.isFile()&&st.nlink===1)fs.utimesSync(workspace,st.atime,new Date());
    }
    return console.log(JSON.stringify(rows,null,2));
  }
  if (command==='feedback') return feedback(index,dir,...args);
  if (command==='refs') {
    requireValue(dir==='add' && args[0] && !args[0].startsWith('--'), usage);
    const project = args.shift();
    const {values} = parseArgs({args,options:{file:{type:'string'},unit:{type:'string'}}});
    const result = require('./refs.cjs').addFile(project,values);
    if (fs.existsSync(index)) {
      try { refresh(index,fs.realpathSync(project)); }
      catch { result.warning='剧本已登记，看板索引待同步'; }
    }
    return console.log(JSON.stringify(result));
  }
  let action;
  if (command==='release'){
    action=dir;
    requireValue(['list','copy','get','sync'].includes(action),usage);
    dir=args.shift();
  }
  if (command==='unit') {
    action=dir;
    requireValue(['start','next','stop','list','close','snapshot','verify','supplement','export','revise','impact'].includes(action),usage);
    dir=args.shift();
  }
  if (command==='lifecycle') {
    action=args.shift();
    requireValue(['archive','restore','accept','lock'].includes(action),usage);
  }
  const firstUnit=['unit','kind','title','brief','through'];
  const flags = {release:action==='list'?['all']:['copy','get'].includes(action)?['unit','sha256']:['unit'],
    lifecycle:action==='lock'?['published','offline','unit']:action==='accept'?['unit','sha256']:[],unit:({
      start:['kind','id','title','brief','through'], next:['unit','title','brief'], stop:['unit'], close:['unit'],
      revise:['id','base'],impact:['repair','unit','action','reason'],snapshot:['unit','include'],supplement:['unit','base','from'],verify:['unit'],export:['unit','out','snapshot']})[action]||[], init:['name','idea','type','next','legacy-single',...firstUnit], adopt:['name','type','next',...firstUnit], status:[],
    redraw:['unit','digest','text','frame'],'approve-targets':['unit','digest','review'],
    reflect:['unit','sha256'],sync:['stage','next','skill','repair','unit','targets','study','using-targets'], finish:['file','next','repair','unit','using-targets','include','reflect']};
  requireValue(Object.hasOwn(flags, command) && dir && !dir.startsWith('--'), usage);
  const {values} = parseArgs({args, options:Object.fromEntries(flags[command].map(key=>[key,{type:['all','published','offline','legacy-single','reflect'].includes(key)?'boolean':'string',multiple:['skill','include'].includes(key)}]))});
  const releases=()=>require('./release.cjs');
  const repairs=()=>require('./repairs.cjs');
  if(command==='release'){
    requireValue(fs.lstatSync(path.resolve(dir)).isDirectory(),'请选择常规项目目录');
    if(action==='list')return console.log(JSON.stringify(releases().list(dir,values.all)));
  }
  if (action==='lock') requireValue(!!values.published!==!!values.offline,'已发布用 --published，离线定稿用 --offline，二选一。本命令不执行发布。');
  const {scan} = require(index);
  const manifest = path.resolve(dir, 'project.json');
  const idea = path.resolve(dir, 'idea.md');

  if (command==='init') fs.mkdirSync(dir,{recursive:true});
  if (command==='init'||command==='adopt') {
    requireValue(fs.lstatSync(path.resolve(dir),{throwIfNoEntry:false})?.isDirectory(),'请选择常规项目目录，不支持软链接');
    requireValue(!fs.lstatSync(path.resolve(dir,'projects.json'),{throwIfNoEntry:false}),'请选择单个作品目录');
  }
  const root = fs.realpathSync(dir);
  const locked = (name,fn) => {
    // Keep the single-project CLI usable on its own. Never hold a lock while scanning or indexing.
    if (!fs.existsSync(path.join(__dirname,'feedback.cjs'))) return fn();
    return require('./feedback.cjs').withLock(path.join(root,name),fn);
  };
  if (command==='init'||command==='adopt') {
    const adopt=command==='adopt';
    const source=adopt?brief(idea):{};
    const id=path.basename(root);
    locked('.project.lock',()=>{
      if(adopt&&fs.lstatSync(manifest,{throwIfNoEntry:false}))return;
      for(const file of adopt?[manifest]:[manifest,idea])
        requireValue(!fs.lstatSync(file,{throwIfNoEntry:false}), '检测到已有项目文件，未覆盖：'+file);
      const name=requireValue(values.name?.trim()||(adopt&&(source.title||id)),'请提供项目名称 --name');
      const note=adopt?source.summary:requireValue(values.idea?.trim(),'请提供点子 --idea');
      const type=values.type??source.type??'video';
      requireValue(['game','video','interactive'].includes(type),'类型必须为 video、interactive 或 game');
      const project={id,name,type,stage:'idea',note,next:values.next?.trim()||'',updated:Date.now()};
      if(values['legacy-single']){
        requireValue(!firstUnit.some(k=>values[k]!==undefined),'旧格式单篇不能指定首个单元');
      }else{
        const kind=values.kind??(type==='game'?'version':'episode');
        const episode=kind==='episode';
        const first=values.unit??(episode?'ep01':'v1');
        const title=values.title??(first==='ep01'?'第 1 集':first==='v1'?'初版':first);
        require('./units.cjs').start(root,project,{id:first,kind,title,brief:values.brief,through:values.through});
        if(values.next?.trim())project.units[0].next=project.next=values.next.trim();
      }
      if(!adopt)fs.writeFileSync(idea,'# '+name+'\n\n'+note+'\n',{flag:'wx'});
      save(manifest,project,true);
    });
  }

  const load = () => {
    requireValue(fs.lstatSync(manifest,{throwIfNoEntry:false})?.isFile(), '需要项目目录下的常规 project.json');
    const data = JSON.parse(fs.readFileSync(manifest,'utf8').replace(/^\uFEFF/,''));
    requireValue(data && typeof data === 'object' && !Array.isArray(data), '项目记录格式错误');
    return data;
  };
  let project = load();
  let reflection,reflectionWarning,writebackWarning;
  if(command==='finish'&&(supervised||process.env.DIRECTOR_REQUIRE_REFLECTION==='1'))
    requireValue(values.reflect,'本次导演委托需要制作复盘。请给 finish 加 --reflect 并从标准输入传入复盘 JSON，详见 references/retrospective.md');
  if(command==='reflect'){
    const owner=releases().select(project,values.unit);
    requireValue(learning().key(project,owner)&&owner.delivery_sha256===values.sha256,'请指定本次已交付主件的正确 --sha256');
    requireValue(releases().verify(root,project,owner)===values.sha256,'成片已变化，不能跨版本补录复盘');
    reflection=learning().prepare(root,project,values.unit,learning().input());
    locked('.project.lock',()=>{
      requireValue(JSON.stringify(load())===JSON.stringify(project),'交付状态已变化，请重读 status');
      learning().record(board,project,owner,reflection);
    });
  }
  if(command==='release'){
    const api=releases();
    if(action==='copy')return console.log(JSON.stringify(api.preview(root,project,api.select(project,values.unit),values.sha256)));
    if(action==='get')return console.log(JSON.stringify(api.get(root,project,api.select(project,values.unit),values.sha256)));
    const input=fs.readFileSync(0,'utf8');
    requireValue(input.length<=8192,'请仅传入必要的回执字段');
    const receipt=JSON.parse(input);
    const before=JSON.stringify(project);
    const owner=api.select(project,values.unit);
    const changed=api.record(root,project,owner,receipt);
    if(changed)locked('.project.lock',()=>{
      const prior=load();
      requireValue(JSON.stringify(prior)===before,'项目状态已变化，请重读发布记录');
      // Keep real provider receipts admissible, including uncertain outcomes.
      // Check the pre-submit reservation against the still-bound candidate.
      if(receipt.starting===true||receipt.status==='candidate'&&!api.select(prior,values.unit).publication)
        repairs().releaseGuard(root,prior,api.select(prior,values.unit));
      if(receipt.starting===true&&prior.type==='video')api.preview(root,prior,api.select(prior,values.unit),receipt.sha256);
      save(manifest,project);
    });
    if(changed)refresh(index,root);
    return console.log(JSON.stringify({changed,project:path.basename(root),unit:values.unit||null,lifecycle:owner.lifecycle,publication:owner.publication}));
  }
  const study=()=>require('./study.cjs');
  if(command==='redraw'){
    writable(project);
    requireValue(!inRelease(project.active_unit?project.units?.at(-1):project),'发布结果待核实，暂不能重画');
    study().submit(root,values);
    project=load();
  }
  if(command==='approve-targets'){
    locked('.project.lock',()=>{
      project=load();
      writable(project);
      study().approve(root,project,values);
      save(manifest,project);
    });
  }
  if (command==='lifecycle') {
    requireValue(fs.lstatSync(path.resolve(dir)).isDirectory(),'请选择常规项目目录');
    const before=JSON.stringify(project);
    const offline=action==='lock'&&!!values.offline;
    const release=action==='lock'||action==='accept';
    let unit;
    if(release&&project.active_unit){
      writable(project);
      requireValue(values.unit,'剧集或多版本项目请用 --unit 指定要验收或锁定的单元');
      unit=project.units.find(u=>u.id===values.unit);
      requireValue(unit,'单元编号不存在');
    } else requireValue(!values.unit,'请核对要验收或锁定的单元编号');
    const target=unit||project;
    if(release)requireValue(!inRelease(target)&&target.lifecycle!=='release_rejected','已有发布记录，请先用 release sync 核对结果或返修后重新验收');
    if(release&&target.redraw)study().checkGate(project);
    const frozen=['locked','published'].includes(target.lifecycle);
    if(release&&!frozen)repairs().releaseGuard(root,project,target);
    const checkDelivery=action==='accept'||(action==='lock'&&!frozen&&(unit||offline||target.delivery_sha256));
    let checked;
    if (checkDelivery) {
      writable(target);
      if(offline)requireValue(['accepted','ready_to_publish'].includes(target.lifecycle) && target.publication?.status!=='published','仅可锁定已验收、未发布的离线定稿');
      const file=target.delivery_file;
      requireValue(target.stage==='done' && typeof file==='string' && /\.(?:html?|mp4|m4v|mov|webm)$/i.test(file),
        '请先用 finish 登记正式交付文件');
      const [current]=await scan(root);
      requireValue(current?.artifacts.some(a=>a.stage==='done'&&a.path===file&&(!unit||a.unit===unit.id&&a.unitDelivery)),'交付文件缺失或无效，无法验收');
      if(action==='accept'){
        require('./ref-status.cjs').verify(root,project,target);
        const media=require('./delivery.cjs'),api=releases();
        const digest=api.verify(root,project,target);
        requireValue(values.sha256===undefined||values.sha256===digest,'验收摘要与原片不符');
        requireValue(media.inspect(root,project,target,file)===digest,'交付内容已变化，请重新检查');
        checked={digest,files:api.materials(root,project,target)};
        media.materials(root,project,target,checked.files);
        if(media.online(project,target))api.wording(root,project,target,checked.files);
      }
    }
    let sealed=false;
    locked('.project.lock',()=>{
      requireValue(JSON.stringify(load())===before,'项目状态已变化，请先重读 status');
      if(release&&!frozen)repairs().releaseGuard(root,project,target);
      if (checkDelivery) {
        const file=path.join(root,target.delivery_file);
        const stat=fs.lstatSync(file,{throwIfNoEntry:false});
        requireValue(stat?.isFile()&&stat.size&&fs.realpathSync(file)===file,'交付文件缺失或无效，无法验收');
        const digest=releases().verify(root,project,target);
        require('./ref-status.cjs').verify(root,project,target);
        if(action==='lock'&&target.accepted_files)releases().checkedFiles(root,project,target);
        requireValue(values.sha256===undefined||values.sha256===digest,'验收摘要与原片不符');
        if(unit?.kind==='episode'&&!unit.legacy&&!unit.snapshot)
          sealed=require('./snapshots.cjs').backfill(root,unit);
        if(action==='accept'){
          const materials=releases().materials(root,project,target);
          requireValue(checked.digest===digest&&JSON.stringify(checked.files)===JSON.stringify(materials),'验收期间交付材料已变化，请重试');
          sealed=sealed||target.accepted_check!==1||target.delivery_sha256!==digest||JSON.stringify(target.accepted_files)!==JSON.stringify(materials);
          target.accepted_check=1;
          target.delivery_sha256=digest;
          target.accepted_files=materials;
          if(target.snapshot)target.accepted_snapshot=target.snapshot.sha256;
        }
      }
      if(transition(target,action,offline)||sealed){
        if(sealed)target.updated=Date.now();
        if(unit)project.updated=unit.updated;
        save(manifest,project);
      }
    });
  }
  if (command==='unit') {
    requireValue(fs.lstatSync(path.resolve(dir)).isDirectory(),'单元必须在常规项目目录内');
    const units = require('./units.cjs');
    if (action==='list') return console.log(JSON.stringify(units.records(project),null,2));
    if(action==='revise'||action==='impact'){
      writable(project);
      requireValue(action==='revise'?values.id:values.repair,'请指定批注或返修编号');
      require('./feedback.cjs').write(root,action,values);
      refresh(index,root);
      project=load();
      return console.log(JSON.stringify({active_unit:project.active_unit,repair:repairs().current(root,project)}));
    }
    if(['snapshot','verify','supplement','export'].includes(action)){
      const api=require('./snapshots.cjs');
      requireValue(values.unit&&project.active_unit,'请用 --unit 指定某一集');
      const row=releases().select(project,values.unit);
      if(action==='export')return console.log(JSON.stringify(api.restore(root,row,values.out,values.snapshot)));
      const before=JSON.stringify(project);
      units.verifyDelivery(root,row);
      if(action==='supplement'){
        requireValue(!project.legacy&&!project.read_only&&!project.locked&&!project.completeSeries&&
          !['locked','published'].includes(project.lifecycle),'已锁定的作品不可补件');
        const commit=api.supplement(root,row,values.base,values.from);
        return locked('.project.lock',()=>{
          requireValue(JSON.stringify(load())===before,'项目已变化，请重读状态');
          const supplement=commit();
          console.log(JSON.stringify({unit:row.id,supplement}));
        });
      }
      if(action==='verify'||row.snapshot){
        requireValue(row.snapshot,'缺少快照，请先用 unit snapshot 补录');
        const supplement=api.verifiedSupplement(root,row);
        return console.log(JSON.stringify({unit:row.id,verified:true,snapshot:row.snapshot,supplement}));
      }
      writable(project);
      requireValue(!inRelease(row),'发布进行中，不可补录');
      requireValue(api.backfill(root,row,values.include),'仅支持已交付的独立分集');
      locked('.project.lock',()=>{
        requireValue(JSON.stringify(load())===before,'项目已变化，请重读状态');
        save(manifest,project);
      });
      refresh(index,root);
      return console.log(JSON.stringify({unit:row.id,snapshot:row.snapshot}));
    }
    locked('.project.lock',()=>{
      project=load();
      if(action==='close'){
        requireValue(values.unit===undefined||values.unit===project.active_unit,'当前单元已变化，请核对后再完结');
        if(project.completeSeries)return;
      }
      writable(project);
      if(action!=='stop'&&(project.redraw||project.units?.at(-1)?.redraw))study().checkGate(project);
      if(action==='close'){
        if(units.close(project)){
          for(const row of project.units)units.verifyDelivery(root,row);
          save(manifest,project);
        }
        return;
      }
      requireValue(!inRelease(project),'单篇发布结果待核实，暂不能转换为连载');
      if (action==='stop'){
        requireValue(values.unit&&project.active_unit===values.unit&&project.commission,'请指定本次委托的当前单元');
        if(project.commission.next){
          project.commission.stopped=true;
          project.commission.next=null;
          project.updated=Date.now();
          save(manifest,project);
        }
        return;
      }
      if (action==='next'?units.advance(root,project,values):units.start(root,project,values)) {
        resumeWork(project);
        save(manifest,project);
      }
    });
  }
  const reindex = command==='sync' && readOnly(project) && !args.length;
  if (!reindex && (command === 'sync' || command === 'finish')) {
    writable(project);
    const before = JSON.stringify(project);
    const series=project;
    const repair=project.active_unit&&project.units.at(-1)?.kind==='episode'?
      repairs().editing(root,project,values,command==='finish'):null;
    requireValue(!values.repair||repair,'请先登记跨集返修');
    if(repair)project=repair.view;
    const retainAssets=!!repair?.step.before;
    const previous = project.stage;
    const owner=project.active_unit?require('./units.cjs').active(project):project;
    if(values.include)requireValue(owner.kind==='episode','--include 仅用于分集快照');
    if(command==='finish'||values.stage!==undefined||values.targets!==undefined){
      requireValue(!inRelease(owner),'发布结果待核实，不得覆盖此版交付');
      if(owner.publication?.status==='rejected'){
        owner.release_history=[...(owner.release_history||[]),owner.publication];
        delete owner.publication;
      }
      delete owner.accepted_files;
      delete owner.accepted_check;
      delete owner.delivery_script_sha256;
      delete owner.delivery_copy;
      if(owner===project)delete project.delivery_sha256;
    }
    if(project.active_unit){
      requireValue(values.unit===owner.id,'当前单元不匹配，请指定 --unit '+owner.id);
      writable(owner);
    }
    let publishTargets;
    if(values.study!==undefined)requireValue(values.targets,'--study 需要和 --targets 一起提交');
    if(owner?.redraw&&values.targets===undefined)study().checkGate(project);
    if(values['using-targets']!==undefined||(!owner?.redraw&&owner?.redraw_history?.length&&
      (command==='finish'||Object.keys(values).some(k=>k!=='unit'))))
      requireValue(values['using-targets']&&values['using-targets']===owner?.targets?.sha256,
        '试景已经换版。重读 status，按新版制作，并用 --using-targets 指定当前摘要');
    if(values.targets!==undefined){
      const backfill=values.stage===undefined&&values.study&&['script','storyboard','build','review'].includes(previous);
      requireValue(values.stage==='storyboard'||backfill,'请先单独同步分镜目标图，确认看板更新后再进入建模');
      publishTargets=require('./model-plan.cjs').prepare(root,project,values.unit,values.targets,values.study);
    }
    let inspected,scenes;
    if (command === 'finish') {
      const file = requireValue(values.file?.trim(), '请用 --file 指定交付文件');
      if(values.reflect)reflection=learning().prepare(root,project,values.unit,learning().input());
      requireValue(!path.isAbsolute(file) && !file.split(/[\\/]/).includes('..'), '交付文件必须在项目目录内');
      const relative = path.normalize(file).split(path.sep).join('/');
      requireValue(/\.(?:html?|mp4|m4v|mov|webm)$/i.test(relative),'请交付视频或交互主文件，文档和截图只作过程记录');
      const [current] = await scan(root);
      // Reuse the board's path, nonempty-file and symlink checks.
      requireValue(current?.artifacts.some(a=>a.path===relative), '未找到可索引的非空交付文件：' + relative);
      owner.delivery_script_sha256=require('./ref-status.cjs').required(root,values.unit);
      inspected=require('./delivery.cjs').inspect(root,project,owner,relative);
      if(repair)requireValue(relative!==repair.step.file&&inspected!==repair.step.before,'请用新文件名交付实际返修后的新版，保留原片');
      scenes=await require('./scene.cjs').exported(root,values.unit,relative);
      project.stage = 'done';
      project.delivery_file = relative;
      if(!project.active_unit)project.delivery_sha256=inspected;
      if (!project.active_unit&&(project.migrated===true || deliveryStates.has(project.lifecycle))) project.lifecycle='delivered';
    } else if (values.stage !== undefined) {
      requireValue(['idea','script','storyboard','build','review'].includes(values.stage),
        '未知阶段。交付请使用 finish --file');
      project.stage = values.stage;
      resumeWork(project);
      delete project.delivery_file;
      if (project.complete === true) project.complete = false;
    }
    // Record only what the caller explicitly reports using at this stage.
    if (values.skill) {
      const names=[...new Set(values.skill.map(name=>name.trim()))];
      requireValue(names.every(name=>/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(name)), '技能名称只能包含字母、数字、下划线或短横线');
      project.stage_skills={...project.stage_skills,[project.stage]:names};
    }
    if (values.next !== undefined || previous !== project.stage) project.next = values.next?.trim() || '';
    const modeling=values.skill?.some(x=>x.trim()==='model-studio') ||
      (values.stage==='build' && (project.stage_skills?.build?.includes('model-studio') ||
        (project.active_unit?project.units?.at(-1):project)?.targets));
    if(modeling)requireValue(!publishTargets,'目标图须先独立同步，再开始建模');
    project.updated = Date.now();
    const commit = ()=>locked('.project.lock',()=>{
      requireValue(JSON.stringify(load())===before,'项目状态已变化，请先重读 status');
      if(command==='finish'){
        require('./ref-status.cjs').verify(root,project,owner);
        releases().sealCopy(root,project,owner);
        const {deliveryDigest}=require('./units.cjs');
        if(!project.active_unit)requireValue(deliveryDigest(root,project.delivery_file)===inspected,'交付检查期间文件已变化');
        for(const scene of scenes)requireValue(deliveryDigest(root,scene.file)===scene.sha256,'场景试开后文件已变化');
      }
      // Decisions and incoming feedback use the same short commit lock. Re-read
      // after the media tests; never hold either lock across browser/codec work.
      if(repair){
        const current=repairs().current(root,series);
        requireValue(!current?.waiting&&current?.id===values.repair&&current.cursor===values.unit,'返修状态已变化，请重新读 status');
      }else if(owner.kind==='episode')requireValue(!repairs().current(root,series)?.id,'已开始跨集返修，请重读 status');
      if (command==='finish' && !retainAssets && fs.lstatSync(path.join(root,'assets.lock.json'),{throwIfNoEntry:false})) {
        require('./asset-library.cjs').verify(root);
      }
      if (project.units || project.active_unit || values.unit!==undefined)
        require('./units.cjs').record(root,project,values.unit,command==='finish',values.include,retainAssets);
      if(command==='finish')requireValue(owner.delivery_sha256===inspected,'交付检查期间文件已变化');
      if(modeling||(command==='finish'||values.stage==='review')&&owner?.targets)
        require('./model-plan.cjs').requireTargets(root,project,values.unit);
      if(publishTargets)publishTargets();
      if(repair&&command==='finish')repairs().finish(root,series,values,repair.step);
      series.updated=project.updated;
      save(manifest,series);
      project=series;
      if(reflection){
        try{learning().record(board,series,owner,reflection)}
        catch {
          reflectionWarning='主件已交付，经验库更新失败。请用 reflect 和本次主件摘要补录，不要重新交付。';
          console.error(reflectionWarning);
        }
      }
    });
    // Pinning uses the same lock. A unit records exactly the verified revision.
    if (command==='finish') locked('assets.lock.json.lock',commit);
    else commit();
  }

  if(reflection&&!reflectionWarning){
    try{
      const writer=pages(),owner=releases().select(project,values.unit);
      if(writer.canonical(board)&&writer.submit(root,project,owner,reflection)){
        if(!supervised)writer.apply(root);
        else{
          // The parent already watches this assignment. Do not hold the asset,
          // project or board locks while it rechecks the files independently.
          const report=learning().context(board,project,owner).delivery;
          for(let i=0;i<30&&writer.describe(board,report).state==='submitted';i++)
            await new Promise(resolve=>setTimeout(resolve,100));
        }
      }
    }catch(err){
      writebackWarning='复盘已登记，技能文件未确认写回。请核对原件和对照材料，不要重复交付。';
      console.error(writebackWarning,err.message);
    }
  }
  if (command !== 'status') refresh(index,root);
  const [current] = await scan(root);
  const artifacts = current.artifacts.map(({stage,name,path})=>({stage,name,path}));
  let pendingFeedback = [],carriedFeedback=[],nextBlocked=false;
  try {
    if (fs.existsSync(path.join(root,'review/feedback.json'))) {
      const feedback=require('./feedback.cjs');
      const queue=feedback.triage(project,feedback.list(root,true));
      carriedFeedback=queue.carry;
      nextBlocked=queue.blocked;
      pendingFeedback=queue.active
        .map(n=>feedback.scriptRef(n)?{...n,reference:true}:n);
    }
  } catch (err) {
    pendingFeedback = null;nextBlocked=true;
    console.error('批注读取失败，请核对 review/feedback.json。' + err.message);
  }
  const repair=project.active_unit&&pendingFeedback?.some(n=>n.cite)?repairs().progress(project,pendingFeedback):undefined;
  let experience;
  if(['status','sync','init','adopt','unit','finish','reflect'].includes(command)&&
     fs.existsSync(path.join(__dirname,'learning.cjs'))){
    try{
      const id=(values.repair||command==='reflect')?values.unit:project.active_unit;
      const owner=id?project.units?.find(u=>u.id===id):project;
      experience=learning().context(board,project,owner,values.skill);
    }catch{experience={recommendations:[],warning:'经验库暂不可用，请保留原记录并核查。'}}
    if(reflectionWarning){delete experience.delivery;experience.warning=reflectionWarning}
    try{experience.knowledge=pages().knowledge(board)}catch{/* standalone installations */}
    if(experience.delivery){
      try{experience.writeback=pages().describe(board,experience.delivery)}
      catch{experience.writeback={state:'conflict',files:[]}}
      if(writebackWarning||experience.writeback.state==='conflict'){
        experience.writeback={state:'conflict',files:[],warning:writebackWarning||'技能写回文件与登记内容不一致，请保留手工修改并核对。'};
      }
    }
  }
  console.log(JSON.stringify({...project, root, artifacts, pendingFeedback,carriedFeedback,nextBlocked,repair, learning:experience,
    form:current.form,progress:current.progress}, null, 2));
}

module.exports={archiveControl,applyArchive};
if(require.main===module)run().catch(err=>{ console.error(err.message); process.exitCode=1; });
