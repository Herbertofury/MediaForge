import {searchCatalog} from './greasy-fork-catalog.mjs';
self.addEventListener('message',async ({data})=>{
  try {self.postMessage({ok:true,rows:await searchCatalog(data)});}
  catch(error){self.postMessage({ok:false,message:String(error?.message||'Search failed.').slice(0,150)});}
},{once:true});
