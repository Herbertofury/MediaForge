import {parseStrictJSON} from './strict-json.mjs';

export const MAX_PROJECT_BYTES=2_500_000;
const chapterCap=12;
const format='mediaforge-chapter-project';
const exactKeys=(object,keys)=>object&&Object.getPrototypeOf(object)===Object.prototype&&
  Object.keys(object).length===keys.length&&keys.every(key=>Object.hasOwn(object,key));

function validHost(host){
  if(typeof host!=='string'||!host||host.length>255||/[/\\@?#\s]/u.test(host))return false;
  try{
    const url=new URL('https://'+host+'/');
    return url.hostname===host&&!url.port&&!url.username&&!url.password&&url.pathname==='/';
  }catch{return false;}
}

function checkedChapters(rows,allowEmpty=false){
  if(!Array.isArray(rows)||(!allowEmpty&&!rows.length)||rows.length>chapterCap)
    throw Error('A chapter project must contain one to 12 chapters.');
  return rows.map(row=>{
    if(!exactKeys(row,['name','host','text'])||typeof row.name!=='string'||!row.name.trim()||
       row.name.length>160||/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(row.name)||
       !validHost(row.host)||typeof row.text!=='string'||!row.text.trim()||row.text.length>32768)
      throw Error('A chapter has an invalid title, source host, or text. Nothing was added.');
    return {name:row.name,host:row.host,text:row.text};
  });
}

export function buildChapterProject(chapters){
  const project={format,version:1,chapters:checkedChapters(chapters)};
  const json=JSON.stringify(project)+'\n';
  if(new TextEncoder().encode(json).byteLength>MAX_PROJECT_BYTES)
    throw Error('The draft is too large to save as a chapter project.');
  return json;
}

export function previewChapterProject(bytes){
  if(!ArrayBuffer.isView(bytes)||!bytes.byteLength||bytes.byteLength>MAX_PROJECT_BYTES)
    throw Error('Use a local chapter project within the file size limit.');
  const project=parseStrictJSON(bytes,{
    invalid:'The chapter project is not valid UTF-8 JSON. Nothing was added.',
    tooDeep:'The chapter project has too many nested sections. Nothing was added.',
    duplicate:'The chapter project contains duplicate JSON fields. Nothing was added.',
  });
  if(!exactKeys(project,['format','version','chapters'])||project.format!==format||project.version!==1)
    throw Error('This is not a supported chapter project. Nothing was added.');
  return checkedChapters(project.chapters);
}

export function mergeChapterProject(draft,reviewed){
  const result=checkedChapters(draft,true);
  let skipped=0;
  for(const chapter of checkedChapters(reviewed)){
    if(result.some(row=>row.host===chapter.host&&row.text===chapter.text)){skipped++;continue;}
    if(result.length===chapterCap)throw Error('Adding this project would exceed 12 chapters. Remove chapters first; nothing was added.');
    result.push(chapter);
  }
  return {chapters:result,added:result.length-draft.length,skipped};
}
