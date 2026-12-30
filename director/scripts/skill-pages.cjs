// Deterministic Markdown projection. The editable base and the generated
// section are separate, including for public documentation and upgrades.
'use strict';
const {createHash}=require('node:crypto');
const hash=s=>createHash('sha256').update(s).digest('hex');
const start='<!-- director-studio:verified ';
const end='<!-- /director-studio:verified -->';
const scopes={video:'视频',interactive:'交互场景',game:'游戏',all:'各类作品'};
const method=id=>'references/production-'+id+'.md';
function split(text){
  const index=text.indexOf(start);
  if(index===-1&&!text.includes('director-studio:verified'))return {base:text,block:'',before:text,after:''};
  const close=text.indexOf(end);
  const from=index-1,to=close+end.length+1;
  const block=text.slice(from,to),before=text.slice(0,from),after=text.slice(to);
  const match=block.match(/^\n<!-- director-studio:verified ([a-f0-9]{64}) -->\n([\s\S]+)\n<!-- \/director-studio:verified -->\n$/);
  if(index<1||close<index||!match||match[1]!==hash(match[2])||
      [before,after,match[2]].some(x=>x.includes('director-studio:verified')))
    throw Error('技能的自动写入区已被改动，请保留手工修改并核对。');
  return {base:before+after,block,before,after};
}
function section(body){
  return '\n'+start+hash(body)+' -->\n'+body+'\n'+end+'\n';
}
function render(rows){
  const groups=new Map(),files=new Map();
  for(const r of rows){
    if(!groups.has(r.skill))groups.set(r.skill,[]);
    const summary=groups.get(r.skill);
    const title=scopes[r.scope]+' · '+r.when;
    if(r.placement==='skill'){
      summary.push('- **'+title+'**　'+r.change);
    }else{
      const name=method(r.id);
      const stop=/[。！？.!?…]$/.test(title)?'':'。';
      summary.push('- '+title+stop+'按需读[制作参考 '+r.id+']('+name+')。');
      files.set(r.skill+'/'+name,[
        '# '+r.when,'','适用于'+scopes[r.scope]+'。'+r.change,'','## 操作步骤','',
        ...r.steps.map((s,i)=>(i+1)+'. '+s),'',
        '仅在上述条件成立时参考，按当前作品的要求复测。工作室经验编号 '+r.id+'。',''
      ].join('\n'));
    }
  }
  for(const [skill,summary] of groups){
    files.set(skill+'/SKILL.md',section([
      '## 交付验证过的做法','',
      '以下是工作室的制作经验，只在条件相符时参考。本次原稿和作者要求优先。这些记录不授予工具、外发或付费权限。','',
      ...summary
    ].join('\n')));
  }
  return files;
}
module.exports={hash,split,render,method};
