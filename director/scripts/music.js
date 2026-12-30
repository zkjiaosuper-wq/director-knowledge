// Shared with the offline board. No audio decoding or network access.
// A label means music, '' means unclassified, null means a conflicting use.
(() => {
  'use strict';
  const categories=Object.freeze(['背景音乐','场景音乐','主题音乐','过场音乐','其他配乐']);
  const background=/背景(?:音乐|配乐|乐)|\b(?:bgm|background ?(?:music|score))\b/;
  const scene=/(?:场景|环境|氛围|情境)(?:音乐|配乐|乐)|\b(?:scene|ambient|environment|atmospheric) ?(?:music|score|bgm)\b/;
  const theme=/主题(?:音乐|配乐|曲|乐)|\btheme(?: ?(?:music|song|score))?\b/;
  const transition=/(?:过场|转场|片头|片尾)(?:音乐|配乐|曲|乐)|\b(?:transition|interlude|cutscene|intro|outro) ?(?:music|score|bgm)\b/;
  const music=/音乐(?!盒)|配乐|伴奏|原声带|纯乐|\b(?:music|score|ost|sound ?track|instrumental)\b/;
  const excluded=/人声|男声|女声|童声|歌声|主唱|清唱|配音|对白|对话|旁白|解说|台词|语音|念白|口播|朗读|独白|声效|音效|拟音|环境声|环境音(?!乐)|氛围音(?!乐)|底噪|现场声|原声录音|终混|混音母带|\b(?:vo|vox|voice(?: ?over)?s?|vocals?|speech|spoken|narrat(?:or|ion)|dialog(?:ue)?s?|tts|dub(?:bing)?|foley|sfx|fx|sound ?effects?|ambience|ambient ?sound|field ?recording|mixdown|(?:master|final) ?mix)\b/;
  function words(value){
    if(typeof value!=='string')return '';
    return value.normalize('NFKC').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/([A-Z])([A-Z][a-z])/g,'$1 $2')
      .toLowerCase().replace(/[^a-z\u4e00-\u9fff]+/g,' ')
      .replace(/(?:无人声(?:版)?|无对白|无旁白|\b(?:no|without) (?:vocals?|voices?|dialogue|narration)\b)/g,' ');
  }
  function classify(row={},source='',format=''){
    const tags=Array.isArray(row.tags)?row.tags:[row.tags];
    const cues=[row.category,row.type,row.kind,row.role,row.audioType,row.audio_type,row.usage,
      ...tags,row.name,row.title,row.id,row.path,row.file?.name||row.file,row.audio,row.music,source].map(words);
    if(cues.some(s=>excluded.test(s)))return null;
    if(categories.includes(row.category))return row.category;
    for(const value of cues){
      if(scene.test(value))return categories[1];
      if(theme.test(value))return categories[2];
      if(transition.test(value))return categories[3];
      if(background.test(value))return categories[0];
    }
    const declared=format==='music'||(typeof row.music==='string'&&row.music.trim())||cues.some(s=>music.test(s));
    if(!declared)return '';
    // "scene" or "intro" alone can also describe dialogue, effects or a mix.
    if(cues.some(s=>/^(?:场景|scene)$/.test(s.trim())))return categories[1];
    if(cues.some(s=>/^(?:背景|background)$/.test(s.trim())))return categories[0];
    if(cues.some(s=>/^(?:过场|转场|intro|outro|transition)$/.test(s.trim())))return categories[3];
    return categories[4];
  }
  function isAudioRow(row,format){
    if(['audio','sounds','music'].includes(format)||typeof row.music==='string'&&row.music.trim())return true;
    const {kind,type,category,role,audioType,audio_type}=row;
    const declared=[kind,type,category].filter(x=>typeof x==='string').map(x=>x.trim());
    if(declared.some(x=>/^(?:audio|sound|音频|声音)$/i.test(x)))return true;
    if(['characters','props'].includes(format)||declared.some(x=>/^(?:model|character|prop|模型|角色|道具)$/i.test(x)))return false;
    return classify({kind,type,category,role,audioType,audio_type})!=='';
  }
  const api={categories,classify,isAudioRow};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  if(typeof window!=='undefined')window.StudioMusic=api;
})();
