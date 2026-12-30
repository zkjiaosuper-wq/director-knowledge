#!/usr/bin/env node
// Local discovery and selective export. No extension code is loaded or run.
const fs = require('node:fs');
const path = require('node:path');
const {parseArgs} = require('node:util');

const usage = `node extensions.cjs mount <skill-directory-or-SKILL.md> [name]
node extensions.cjs unmount <name>
node extensions.cjs export <new-directory> <mount-name> [...]
node extensions.cjs use <role> <@name-or-skill-path> [--project <dir>]
node extensions.cjs list [--project <dir>]
node extensions.cjs unset <role> [--project <dir>]
导出所选挂载的 SKILL.md、许可、说明、依赖清单与 scripts、references、assets、agents、tests。
跳过内部链接、隐藏文件、常见私有配置、凭据、日志和缓存。按名称过滤，分享前检查内容。`;
const valid = name => typeof name==='string' && /^[\p{L}\d][\p{L}\d._-]*$/u.test(name);
const stat = file => fs.lstatSync(file,{throwIfNoEntry:false});

function describe(input) {
  const file = fs.statSync(input).isDirectory() ? path.join(fs.realpathSync(input),'SKILL.md') : path.resolve(input);
  const info=stat(file);
  if(path.basename(file)!=='SKILL.md' || !info?.isFile() || info.size>65536) throw Error('请选择常规 SKILL.md 或所在目录，最大 64 KiB');
  const text = fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
  const header = text.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/)?.[1] || '';
  function field(key) {
    const raw = header.match(new RegExp('^'+key+':([^\\n]*(?:\\n[ \\t]+[^\\n]*)*)','m'))?.[1] || '';
    return raw.trim().replace(/^[>|][+-]?\n/,'').replace(/\s+/g,' ').trim().replace(/^(['"])(.*)\1$/,'$2');
  }
  const name = field('name'), description = field('description');
  if(!name || !description) throw Error('SKILL.md 头部需要 name 和 description');
  return {name, path:fs.realpathSync(file), description};
}

function checkMount(root,alias,item) {
  const builtin = name => valid(name) && stat(path.join(root,'skills',name,'SKILL.md'))?.isFile();
  if(!valid(alias) || builtin(alias) || builtin(item.name)) throw Error('挂载名无效或与内置技能重名');
}

// Only inspect one level. Directory links are intentional, nested files and
// symlinked manifests are not followed. A broken mount never hides its peers.
function mounted(root) {
  const dir=path.join(root,'extensions'), rows=new Map();
  if(!stat(dir)?.isDirectory()) return rows;
  for(const role of fs.readdirSync(dir).sort()) {
    if(!valid(role)) continue;
    try {
      const folder=path.join(dir,role);
      if(!fs.statSync(folder).isDirectory()) continue;
      const item=describe(folder);
      checkMount(root,role,item);
      rows.set(role,item);
    } catch { /* Missing, malformed or unreadable skill. */ }
  }
  return rows;
}

function link(root,action,target,alias) {
  const dir=path.join(root,'extensions');
  const info=stat(dir);
  if(info && !info.isDirectory()) throw Error('extensions 必须是本机常规目录');
  if(action==='mount') {
    const item=describe(target);
    alias ??= item.name;
    checkMount(root,alias,item);
    fs.mkdirSync(dir,{recursive:true});
    fs.symlinkSync(path.dirname(item.path),path.join(dir,alias),'dir');
  } else {
    if(!valid(target)) throw Error(usage);
    const file=path.join(dir,target);
    if(!stat(file)?.isSymbolicLink() || (fs.existsSync(file) && !fs.statSync(file).isDirectory()))
      throw Error('仅可解除技能目录软链接，保留普通文件和目录');
    fs.unlinkSync(file);
  }
}

const packageDirs=new Set(['scripts','references','assets','agents','tests']);
const packageFiles=/^(SKILL\.md|README\.md|(?:LICENSE|NOTICE)(?:\.md|\.txt)?|requirements\.txt|pyproject\.toml|package(?:-lock)?\.json)$/i;
const privateName=/^\.|^(?:node_modules|__pycache__|venv|tmp|temp)$|(?:^|[-_.])(?:secrets?|tokens?|passwords?|passwd|credentials?|api[-_]?keys?|keys?|private|auth|cookies?|sessions?|local|configs?|profiles?|settings|cache|logs?|lessons|env|id_(?:rsa|ed25519|ecdsa|dsa))(?:$|[-_.])|\.(?:pem|p12|pfx|jks|crt|der|pyc|db|sqlite3?)$|密钥|密码|凭据/i;

function exportSkills(root,target,names) {
  const mounts=mounted(root);
  const dest=path.resolve(target);
  const destination=path.join(fs.realpathSync(path.dirname(dest)),path.basename(dest));
  const selected=new Map();
  for(const name of names) {
    const mount=name.replace(/^@/,'');
    const item=mounts.get(mount);
    if(!item || selected.has(mount)) throw Error('挂载无效或重复 '+name);
    if(fs.lstatSync(item.path).nlink!==1) throw Error('请使用独立的 SKILL.md 文件');
    const source=path.dirname(item.path);
    if(destination===source || destination.startsWith(source+path.sep)) throw Error('导出目录不能位于技能内部');
    selected.set(mount,{source,name:item.name});
  }
  // Exclusive mkdir and copy, never merge into a pre-existing tree.
  fs.mkdirSync(destination,{mode:0o700});
  const exported=[];
  for(const [mount,{source,name}] of selected) {
    const row={mount,name,files:0,skipped:[]};
    function copy(parent) {
      const dir=path.join(destination,mount,parent);
      fs.mkdirSync(dir,{mode:0o700});
      for(const leaf of fs.readdirSync(path.join(source,parent)).sort()) {
        const relative=path.join(parent,leaf), from=path.join(source,relative), to=path.join(dir,leaf);
        const info=fs.lstatSync(from);
        const allowed=parent || (info.isDirectory()?packageDirs.has(leaf):packageFiles.test(leaf));
        if(!allowed || privateName.test(leaf) || !(info.isDirectory() || (info.isFile() && info.nlink===1))) {
          row.skipped.push(relative);
        } else if(info.isDirectory()) copy(relative);
        else {
          fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL);
          fs.chmodSync(to,info.mode & 0o777);
          row.files++;
        }
      }
    }
    copy('');
    if(!stat(path.join(destination,mount,'SKILL.md'))?.isFile()) throw Error('未导出 SKILL.md，请检查源文件');
    exported.push(row);
  }
  return {destination,exported};
}

function read(file) {
  if(!fs.existsSync(file)) return new Map();
  if(!fs.lstatSync(file).isFile()) throw Error('扩展配置不是普通文件');
  const data = JSON.parse(fs.readFileSync(file,'utf8'));
  if(!data || Array.isArray(data) || typeof data!=='object') throw Error('扩展配置需为 JSON 对象');
  const rows = new Map(Object.entries(data));
  for(const [role,v] of rows) {
    if(!valid(role) || !v || typeof v.name!=='string' || typeof v.description!=='string' ||
       !(Object.hasOwn(v,'mount') ? valid(v.mount) : typeof v.path==='string' && path.isAbsolute(v.path)))
      throw Error('扩展记录需要合法的角色、名称、描述和挂载名或绝对路径');
  }
  return rows;
}

function run() {
  const {values,positionals} = parseArgs({allowPositionals:true,options:{project:{type:'string'},help:{type:'boolean',short:'h'}}});
  const [action,role,input] = positionals;
  if(values.help || !action) return console.log(usage);
  const src = path.dirname(fs.realpathSync(__filename));
  const root=path.resolve(src,'../../..');
  if(action==='export') {
    if(!role || !input || values.project!==undefined) throw Error(usage);
    return console.log(JSON.stringify(exportSkills(root,role,positionals.slice(2)),null,2));
  }
  const linking=action==='mount'||action==='unmount';
  const counts={list:[1],unset:[2],use:[3],mount:[2,3],unmount:[2]};
  if(!Object.hasOwn(counts,action) || !counts[action].includes(positionals.length) ||
     (linking && values.project!==undefined) || (!linking && action!=='list' && !valid(role))) throw Error(usage);
  const studio = path.join(root,'var/extensions.json');
  let local,stages;
  if(values.project!==undefined) {
    const project=fs.realpathSync(values.project), dir = path.join(project,'.director');
    if(fs.lstatSync(dir,{throwIfNoEntry:false})?.isSymbolicLink()) throw Error('.director 不可为软链接');
    local = path.join(dir,'extensions.json');
    const manifest=path.join(project,'project.json');
    if(action==='list' && stat(manifest)?.isFile()) {
      const data=JSON.parse(fs.readFileSync(manifest,'utf8').replace(/^\uFEFF/,''));
      const rows=Object.entries(data?.stage_skills||{}).filter(([,names])=>Array.isArray(names)&&names.length);
      if(rows.length) stages=rows;
    }
  }
  const defaults = read(studio), overrides = local ? read(local) : new Map();
  if(linking) link(root,action,role,input);
  const mounts=mounted(root);
  let changed=linking;
  if(action==='use' || action==='unset') {
    const file = local || studio, rows = local ? overrides : defaults;
    if(action==='use') {
      if(input.startsWith('@')) {
        const mount=input.slice(1), item=mounts.get(mount);
        if(!item) throw Error('未找到有效挂载 '+input);
        rows.set(role,{mount,name:item.name,description:item.description});
      } else rows.set(role,describe(input));
    }
    changed = action==='use' || rows.delete(role);
    if(changed) {
      fs.mkdirSync(path.dirname(file),{recursive:true});
      const tmp = file+'.'+process.pid+'.tmp';
      fs.writeFileSync(tmp,JSON.stringify(Object.fromEntries(rows),null,2)+'\n',{flag:'wx',mode:0o600});
      fs.renameSync(tmp,file);
    }
  }
  const docs=path.resolve(src,'../../review-board/scripts/docs.cjs');
  if(changed && !local && fs.existsSync(docs)) {
    try {require(docs).refreshLocal()}
    catch {console.warn('扩展已保存。能力文档请单独执行 docs.cjs --local 刷新。')}
  }
  const merged = new Map([...mounts,...defaults,...overrides]);
  console.log(JSON.stringify(Array.from(merged,([role,item])=>{
    const scope=overrides.has(role)?'project':defaults.has(role)?'studio':'mount';
    const current=item.mount ? mounts.get(item.mount) : item;
    const name=current?.name??item.name;
    const usedIn=stages?.filter(([,names])=>names.includes(name)).map(([stage])=>stage);
    return {role,scope,mount:item.mount,name,usedIn,description:current?.description??item.description,
      path:current?.path??null,available:!!current && !!stat(current.path)?.isFile()};
  }),null,2));
}

module.exports={mounted};
if(require.main===module) {
  try {run()} catch(err){console.error(err.message);process.exitCode=1}
}
