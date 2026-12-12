import {searchCatalog,checkOpenUserJsMetadata,checkRevisionHistory,checkScriptCatHistory,checkGithubReleases,searchScriptCat,searchGithubCatalog,searchGitlabCatalog,searchCodebergCatalog,searchCatalogGroup} from './greasy-fork-catalog.mjs';
import {catalogGroups} from './catalog-groups.mjs';
self.addEventListener('message',async ({data})=>{
  try {
    if(data?.type==='openuserjs-metadata'){
      self.postMessage({ok:true,metadata:await checkOpenUserJsMetadata(data.url)});
    } else if(data?.type==='history'){
      self.postMessage({ok:true,history:await checkRevisionHistory(data.id,data.slug)});
    } else if(data?.type==='scriptcat-history'){
      self.postMessage({ok:true,history:await checkScriptCatHistory(data.id)});
    } else if(data?.type==='github-releases'){
      self.postMessage({ok:true,history:await checkGithubReleases(data.repository)});
    } else if(Object.hasOwn(catalogGroups,data?.type)){
      const groups=await searchCatalogGroup(data.type,data.query,fetch,group=>self.postMessage({kind:'catalog-group',group}));
      self.postMessage({ok:true,groups});
    } else if(data?.type==='github'){
      self.postMessage({ok:true,rows:await searchGithubCatalog(data.query)});
    } else if(data?.type==='codeberg'){
      self.postMessage({ok:true,rows:await searchCodebergCatalog(data.query)});
    } else if(data?.type==='gitlab'){
      self.postMessage({ok:true,rows:await searchGitlabCatalog(data.query)});
    } else if(data?.type==='scriptcat'){
      self.postMessage({ok:true,rows:await searchScriptCat(data.query)});
    } else {
      self.postMessage({ok:true,rows:await searchCatalog(data)});
    }
  } catch(error){
    self.postMessage({ok:false,message:String(error?.message||'Request failed.').slice(0,150)});
  }
},{once:true});
