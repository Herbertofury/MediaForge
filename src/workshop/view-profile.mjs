import { parseBackupJSON } from './local-library.mjs';

export const VIEW_SETTINGS_KEY='mediaforge.workshop.view-profile.v1';
export const MAX_VIEW_PROFILE_BYTES=4096;
const format='mediaforge-workshop-view';
const ownKeys=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
export function viewSettings(settings){
  if(!ownKeys(settings,['layout','compact','catalogShortcut'])||
     !['gallery','list'].includes(settings.layout)||typeof settings.compact!=='boolean'||
     typeof settings.catalogShortcut!=='boolean')throw Error('Invalid Workshop view settings.');
  return {layout:settings.layout,compact:settings.compact,catalogShortcut:settings.catalogShortcut};
}
export function encodeViewProfile(view){
  return JSON.stringify({format,version:1,settings:viewSettings(view)},null,2)+'\n';
}
export function readViewProfile(bytes){
  if(!(bytes instanceof ArrayBuffer)||!bytes.byteLength||bytes.byteLength>MAX_VIEW_PROFILE_BYTES)
    throw Error('Choose a Workshop view profile no larger than 4 KiB.');
  const record=parseBackupJSON(bytes);
  if(!ownKeys(record,['format','version','settings'])||record.format!==format||record.version!==1)
    throw Error('Choose a Workshop view profile version 1.');
  return viewSettings(record.settings);
}
