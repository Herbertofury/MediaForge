export const codebergOrigin='https://codeberg.org';
const segment=/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/u;
const reserved=new Set(['api','admin','assets','attachments','avatar','avatars','explore','issues','login','notifications',
  'oauth','org','organizations','repo','repos','settings','user','users','-']);
export function isCodebergRepositoryPath(path){
  if(typeof path!=='string'||!path.startsWith('/'))return false;
  const parts=path.slice(1).split('/');
  return parts.length===2&&parts.every(part=>segment.test(part)&&!part.endsWith('.'))&&
    !reserved.has(parts[0].toLowerCase())&&!parts[1].toLowerCase().endsWith('.git');
}
