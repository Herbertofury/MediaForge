const test=require('node:test');
const assert=require('node:assert/strict');
const core=import('../src/workshop/greasy-fork-catalog.mjs');

test('five-provider search validates before sending and keeps fast results during a provider outage',{timeout:3000},async()=>{
  const {searchCatalogGroup}=await core;
  const calls=[],groups=[];
  const slow=Promise.withResolvers();
  const fetchFn=async (url,options)=>{
    calls.push(url.hostname);
    assert.equal(options.credentials,'omit');
    assert.equal(options.referrerPolicy,'no-referrer');
    assert.equal(options.redirect,'error');
    if(url.hostname==='codeberg.org')return slow.promise;
    const json={
      'api.greasyfork.org':[], 'scriptcat.org':{code:0,data:{list:[]}},
      'api.github.com':{items:[]}, 'gitlab.com':[],
    }[url.hostname];
    assert.ok(json);
    return new Response(JSON.stringify(json),{headers:{'Content-Type':'application/json'}});
  };
  await assert.rejects(searchCatalogGroup('all','bad:qualifier',fetchFn),/plain search/);
  await assert.rejects(searchCatalogGroup('constructor','media tools',fetchFn),/Unknown catalog group/);
  assert.deepEqual(calls,[]);
  const settled=Promise.withResolvers();
  const result=searchCatalogGroup('all','media tools',fetchFn,group=>{
    groups.push(group);
    if(groups.length===4)settled.resolve();
  });
  try{
    await settled.promise;
    assert.deepEqual(groups.map(group=>group.source).sort(),['github','gitlab','greasyfork','scriptcat']);
    assert.deepEqual(groups.map(group=>group.rows),[[],[],[],[]]);
    assert.deepEqual(calls,['api.greasyfork.org','scriptcat.org','api.github.com','gitlab.com','codeberg.org']);
  }finally{slow.resolve(new Response('',{status:429}));}
  const rows=await result;
  assert.deepEqual(rows.map(group=>group.source),['greasyfork','scriptcat','github','gitlab','codeberg']);
  assert.match(rows.at(-1).error,/Codeberg is limiting searches/);
});

test('Greasy Fork search only encodes one explicit query and constructs safe listing URLs',async()=>{
  const {catalogRows,catalogUrl}=await core;
  const url=catalogUrl('  images + & #2  ');
  assert.equal(url.origin,'https://api.greasyfork.org');
  assert.equal(url.pathname,'/en/scripts.json');
  assert.deepEqual([...url.searchParams],[['q','images + & #2']]);
  assert.throws(()=>catalogUrl('x'),/2 to 80/);
  const seed={id:42,name:'<script> café \u202e',description:'Visible',version:'2',users:[{name:'Author'}],url:'javascript:bad',code_url:'https://example.invalid/code'};
  assert.deepEqual(catalogRows([seed,{...seed,name:'duplicate'},{...seed,id:'42'}]),[{
    id:42,name:'<script> café',description:'Visible',version:'2',authors:['Author'],url:'https://greasyfork.org/en/scripts/42'
  }]);
  assert.equal(catalogRows(Array.from({length:20},(_,i)=>({...seed,id:i+1}))).length,12);
});

test('OpenUserJS fetches only exact canonical metadata and never returns source URLs',async()=>{
  const {checkOpenUserJsMetadata}=await core;
  const canonical='https://openuserjs.org/scripts/Example/Media_Helper';
  let calls=0;
  const fixture={UserScript:{name:[{value:'Media <helper>'}],version:[{value:'2.1'}],
    description:[{value:'Readable'}],license:[{value:'MIT; https://private.invalid/LICENSE'}],
    downloadURL:[{value:'https://private.invalid/code'}]},OpenUserJS:{rating:[{value:57}]}};
  const response=(data,options={})=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'},...options});
  const read=async(url,options)=>{
    calls++;
    assert.equal(url.href,'https://openuserjs.org/meta/Example/Media_Helper.meta.json');
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.equal(options.referrerPolicy,'no-referrer');
    return response(fixture);
  };
  assert.deepEqual(await checkOpenUserJsMetadata(canonical,read),
    {name:'Media <helper>',description:'Readable',version:'2.1',license:'MIT'});
  for(const invalid of [canonical+'?secret=yes',canonical+'#hash',canonical.replace('/scripts/','/install/'),
     canonical.replace('Example','%45xample'),canonical.replace('openuserjs.org','openuserjs.org.private.invalid'),
     'https://gist.github.com/example/0123456789abcdef0123456789abcdef']){
    await assert.rejects(checkOpenUserJsMetadata(invalid,read),/listing page|OpenUserJS listing/);
  }
  assert.equal(calls,1);
  await assert.rejects(checkOpenUserJsMetadata(canonical,async()=>response({UserScript:{name:[{value:'A'},{value:'B'}]}})),/unique script name/);
  await assert.rejects(checkOpenUserJsMetadata(canonical,async()=>response(fixture,{status:429})),/limiting metadata requests/);
});

test('Greasy Fork reads bounded JSON without cookies, referrals, redirects or automatic retry',async()=>{
  const {searchCatalog}=await core;
  const call=body=>async (url,options)=>{
    assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');
    assert.equal(options.referrerPolicy,'no-referrer');assert.equal(options.cache,'no-store');
    assert.equal(url.hostname,'api.greasyfork.org');
    return body;
  };
  const json=(body)=>new Response(body,{headers:{'Content-Type':'application/json'}});
  assert.deepEqual(await searchCatalog('test',call(json('[]'))),[]);
  await assert.rejects(searchCatalog('test',call(new Response('<h1>Challenge</h1>'))),/did not return JSON/);
  await assert.rejects(searchCatalog('test',call(new Response('',{status:429}))),/limiting searches/);
  await assert.rejects(searchCatalog('test',call(json(new Uint8Array(256*1024+1)))),/too large/);
  await assert.rejects(searchCatalog('test',call(json('{"fake":1}'))),/listing array/);
  await assert.rejects(searchCatalog('test',call(json('[{"id":"test","name":"Fake"}]'))),/usable listing/);
});

test('Greasy Fork history verifies script and revision identity, not the display label',async()=>{
  const {catalogRows,revisionHistoryUrl,revisionRows}=await core;
  const listing={id:24204,name:'Picviewer CE+',url:'https://greasyfork.org/scripts/24204-picviewer-ce'};
  const slug=catalogRows([listing])[0].slug;
  assert.equal(slug,'24204-picviewer-ce');
  assert.equal(catalogRows([{...listing,url:'https://greasyfork.org/scripts/123-someone-else'}])[0].slug,undefined);
  assert.equal(catalogRows([{...listing,url:'https://evil.invalid/scripts/'+slug}])[0].slug,undefined);
  assert.throws(()=>revisionHistoryUrl(123,slug),/verified/);
  assert.throws(()=>revisionHistoryUrl(24204,slug+'/../bad'),/verified/);
  const metadata=(revision,time)=>({version:'2026.1.31.1',created_at:'2026-01-31T'+time+'Z',
    url:'https://api.greasyfork.org/en/scripts/'+slug+'?version='+revision,code_url:'https://evil.invalid/not-fetched.user.js'});
  const a=metadata('1745758','09:37:26'),b=metadata('1745794','10:58:50.000');
  const forged={...b,url:b.url.replace('24204','24205')};
  const extraQuery={...b,url:b.url+'&untrusted=2'};
  const got=revisionRows([a,b,a,forged,extraQuery],24204,slug);
  assert.deepEqual(got.rows.map(row=>[row.revision,row.reusedLabel]),[['1745794',true],['1745758',true]]);
  assert.equal(got.rows[0].url,'https://greasyfork.org/en/scripts/'+slug+'?version=1745794');
  assert.equal(got.total,2);
  assert.throws(()=>revisionRows([forged,extraQuery],24204,slug),/usable revision/);
});

test('Greasy Fork history uses one exact anonymous bounded metadata request',async()=>{
  const {checkRevisionHistory}=await core;
  const call=async (url,options)=>{
    assert.equal(url.href,'https://api.greasyfork.org/en/scripts/24204-picviewer-ce/versions.json');
    assert.equal(options.method,'GET');assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');assert.equal(options.referrerPolicy,'no-referrer');
    return new Response('[]',{headers:{'content-type':'application/json'}});
  };
  assert.deepEqual(await checkRevisionHistory(24204,'24204-picviewer-ce',call),{total:0,rows:[]});
  await assert.rejects(checkRevisionHistory(24204,'24204-picviewer-ce',
    () => new Response('[]',{status:429})),/limiting history/);
});

test('a followed revision compares identity without trusting its version label',async()=>{
  const {compareFollow}=await import('../src/workshop/catalog-follows.mjs');
  const old={revision:'1745758',label:'2026.1.31.1',date:'2026-01-31T09:37:26.000Z'};
  const latest={revision:'1745794',label:old.label,date:'2026-01-31T10:58:50.000Z'};
  assert.equal(compareFollow(old,null),'unknown');
  assert.equal(compareFollow(old,{...old,label:'renamed'}),'unchanged');
  assert.equal(compareFollow(old,latest),'same-label');
  assert.equal(compareFollow(old,{...latest,label:'2026.2.1.1'}),'new-revision');
  assert.equal(compareFollow(latest,old),'different');
  assert.equal(compareFollow(latest,{...old,date:latest.date}),'different');
});

test('ScriptCat search only accepts separately sourced catalog metadata',async()=>{
  const {scriptCatUrl,scriptCatRows,searchScriptCat}=await core;
  const q='YouTube & # search';
  const url=scriptCatUrl(q);
  assert.equal(url.origin,'https://scriptcat.org');
  assert.equal(url.pathname,'/api/v2/scripts');
  assert.equal(url.searchParams.get('keyword'),q);
  assert.deepEqual([...url.searchParams.keys()],['page','size','script_type','sort','keyword']);
  const row={id:6345,name:'Fixture',description:'Description',username:'Creator',script:{version:'1.1',code:'ignore'},url:'https://never-load.invalid/file.user.js'};
  const payload={code:0,data:{list:[row,{...row,name:'Duplicate'},{...row,id:'6345'}]}};
  const expected=[{id:6345,name:'Fixture',description:'Description',authors:['Creator'],version:'1.1',
    url:'https://scriptcat.org/en/script-show-page/6345'}];
  assert.deepEqual(scriptCatRows(payload),expected);
  assert.throws(()=>scriptCatRows({...payload,code:401}),/ScriptCat did not return/);
  assert.deepEqual(await searchScriptCat(q,async (to,options)=>{
    assert.equal(to.href,url.href);assert.equal(options.credentials,'omit');
    assert.equal(options.method,'GET');assert.equal(options.redirect,'error');assert.equal(options.referrerPolicy,'no-referrer');
    return new Response(JSON.stringify(payload),{headers:{'content-type':'application/json'}});
  }),expected);
});


test('GitHub discovery limits query syntax and links to exact public userscript repositories',async()=>{
  const {githubCatalogUrl,githubCatalogRows}=await core;
  const url=githubCatalogUrl('  Media   tools  ');
  assert.equal(url.origin,'https://api.github.com');
  assert.equal(url.pathname,'/search/repositories');
  assert.deepEqual([...url.searchParams],[['q','"Media tools" topic:userscript in:name,description is:public'],['per_page','12']]);
  assert.throws(()=>githubCatalogUrl('repo:sample/developer'),/without search qualifiers/);
  assert.throws(()=>githubCatalogUrl('x" OR "all'),/without search qualifiers/);
  const good={id:42,owner:{login:'example'},full_name:'example/Tools',html_url:'https://github.com/example/Tools',
    private:false,visibility:'public',topics:['userscript'],license:{spdx_id:'MIT'},description:'Catalog '+String.fromCodePoint(0x202e),archived:true};
  assert.deepEqual(githubCatalogRows({items:[
    {...good,private:true,id:1},{...good,visibility:'internal',id:2},{...good,html_url:'https://example.invalid/tools',id:3},
    {...good,topics:[],id:4},good,{...good,id:50},{...good,owner:{login:'elsewhere'},id:75},
  ]}),[{id:42,name:'example/Tools',url:good.html_url,description:'Catalog',version:'',authors:[],license:'MIT',archived:true}]);
  assert.throws(()=>githubCatalogRows({items:[],incomplete_results:true}),/could not finish/);
  assert.equal(githubCatalogRows({items:[{...good,license:{spdx_id:'NOASSERTION'}}]})[0].license,undefined);
});
test('GitHub catalog sends one anonymous request and reports rate limits without retrying',async()=>{
  const {searchGithubCatalog}=await core;
  let count=0;
  await assert.rejects(searchGithubCatalog('userscripts',async (url,options)=>{
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.equal(options.referrerPolicy,'no-referrer');
    assert.equal(options.headers.Accept,'application/vnd.github+json');
    count++;
    return new Response('',{status:403,headers:{'x-ratelimit-remaining':'0'}});
  }),/limiting searches/);
  assert.equal(count,1);
});

test('explicit two-catalog search keeps sources separate and retains a successful partial result',async()=>{
  const {searchTwoScriptCatalogs}=await core;
  const requests=[];
  const reply=body=>new Response(JSON.stringify(body),{headers:{'Content-Type':'application/json'}});
  const load=async(url,options)=>{
    requests.push([url.origin,url.searchParams.get('q')??url.searchParams.get('keyword')]);
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    return url.origin==='https://api.greasyfork.org'?reply([{id:42,name:'Same display name'}]):
      reply({code:0,data:{list:[{id:42,name:'Same display name'}]}});
  };
  await assert.rejects(searchTwoScriptCatalogs('x',load),/2 to 80/);
  assert.deepEqual(requests,[]);
  const [greasy,cat]=await searchTwoScriptCatalogs('  two catalogs  ',load);
  assert.deepEqual(requests,[['https://api.greasyfork.org','two catalogs'],['https://scriptcat.org','two catalogs']]);
  assert.equal(greasy.source,'greasyfork');
  assert.equal(cat.source,'scriptcat');
  assert.notEqual(greasy.rows[0].url,cat.rows[0].url);
  const partial=await searchTwoScriptCatalogs('test',async(url,opts)=>url.hostname==='scriptcat.org'?
    new Response('',{status:429}):load(url,opts));
  assert.equal(partial[0].rows.length,1);
  assert.match(partial[1].error,/ScriptCat is limiting/);
});


test('GitLab search keeps queries, public scopes and nested canonical paths exact',async()=>{
 const {gitlabCatalogUrl,gitlabCatalogRows,searchGitlabCatalog}=await core;
 const url=gitlabCatalogUrl('a&visibility=private');
 assert.equal(url.origin,'https://gitlab.com');
 assert.equal(url.pathname,'/api/v4/projects');
 assert.deepEqual([...url.searchParams],[['search','a&visibility=private'],['visibility','public'],['simple','true'],['per_page','12']]);
 const listed={id:12,path:'repo',path_with_namespace:'upper/tools/repo',namespace:{full_path:'upper/tools'},
   web_url:'https://gitlab.com/upper/tools/repo',visibility:'public',archived:true,description:'\u202eTest'};
 const expected={id:12,name:'upper/tools/repo',url:listed.web_url,description:'Test',version:'',authors:[],archived:true};
 const rows=[listed,{...listed,id:20},{...listed,id:21,visibility:'internal'},
   {...listed,id:22,namespace:{full_path:'another-owner'}},{...listed,id:23,web_url:listed.web_url+'?redirect=true'},
   {...listed,id:24,web_url:'https://gitlab.com.invalid/upper/tools/repo'},
   {...listed,id:25,path_with_namespace:'upper/../repo',web_url:'https://gitlab.com/upper/../repo',namespace:{full_path:'upper/..'}},
   {...listed,id:26,path_with_namespace:'upper/tools%2frepo/repo',web_url:'https://gitlab.com/upper/tools%2frepo/repo',namespace:{full_path:'upper/tools%2frepo'}}];
 assert.deepEqual(gitlabCatalogRows(rows),[expected]);
 assert.deepEqual(gitlabCatalogRows([]),[]);
 assert.throws(()=>gitlabCatalogRows(rows.slice(2)),/usable public/);
 let requests=0;
 const found=await searchGitlabCatalog('a&visibility=private',async (target,options)=>{
   requests++;
   assert.equal(String(target),String(url));assert.equal(options.credentials,'omit');assert.equal(options.referrerPolicy,'no-referrer');
   assert.equal(options.redirect,'error');assert.equal(options.cache,'no-store');
   return new Response(JSON.stringify(rows),{headers:{'content-type':'application/json'}});
 });
 assert.deepEqual(found,[expected]);assert.equal(requests,1);
 await assert.rejects(searchGitlabCatalog('stop\nnow',async()=>assert.fail('Invalid query reached network')),/search characters/);
});

test('ScriptCat version metadata preserves stable and prerelease revisions without exposing source',async()=>{
  const {scriptCatHistoryUrl,scriptCatHistoryRows,checkScriptCatHistory}=await import('../src/workshop/greasy-fork-catalog.mjs');
  const common={script_id:3045,status:1,version:'0.6.9',createtime:1743246216};
  const fixture={code:0,data:{total:3,list:[
    {...common,id:13782,is_pre_release:2,meta_json:{resource:'https://never-load.invalid/secret'}},
    {...common,id:13783,is_pre_release:1,createtime:1743246217},
    {...common,id:2,script_id:3000,is_pre_release:1}
  ]}};
  assert.equal(scriptCatHistoryUrl(3045).href,'https://scriptcat.org/api/v2/scripts/3045/versions?page=1&size=20');
  const result=await checkScriptCatHistory(3045,async (url,options)=>{
    assert.equal(url.href,scriptCatHistoryUrl(3045).href);
    assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');assert.equal(options.referrerPolicy,'no-referrer');
    return new Response(JSON.stringify(fixture),{headers:{'Content-Type':'application/json'}});
  });
  assert.deepEqual(result.rows.map(({revision,label,channel,reusedLabel})=>[revision,label,channel,reusedLabel]),[
    ['13783','0.6.9','Prerelease',true],['13782','0.6.9','Stable',true]]);
  assert.equal(result.historyUrl,'https://scriptcat.org/en/script-show-page/3045/version');
  assert.doesNotMatch(JSON.stringify(result),/never-load|resource/);
  assert.throws(()=>scriptCatHistoryRows({code:0,data:{total:1,list:[{...common,id:3,is_pre_release:2,code:'not metadata'}]}},3045),/returned source/);
  assert.throws(()=>scriptCatHistoryRows({code:0,data:{total:0,list:[common]}},3045),/bounded/);
  assert.throws(()=>scriptCatHistoryUrl('3045/versions/evil'),/verified/);
});


test('GitHub published releases keep the exact repository and only canonical public review links',async()=>{
  const {githubReleasesUrl,githubReleaseRows,checkGithubReleases}=await core;
  const name='Owner/tool',root='https://api.github.com/repos/'+name+'/releases';
  const base={id:42,draft:false,prerelease:false,tag_name:'build/a+1',published_at:'2026-01-01T01:23:45Z',
    url:root+'/42',html_url:'https://github.com/'+name+'/releases/tag/build%2Fa+1',
    assets:[{url:'https://no-assets.invalid'}],body:'Ignored content'};
  assert.equal(githubReleasesUrl(name).href,root+'?per_page=10');
  assert.throws(()=>githubReleasesUrl('Owner/..'),/No verified/);
  assert.throws(()=>githubReleasesUrl('Owner/repo?private'),/No verified/);
  assert.throws(()=>githubReleaseRows(Array(11).fill(base),name),/bounded/);
  assert.deepEqual(githubReleaseRows([],name).rows,[]);
  assert.throws(()=>githubReleaseRows([{...base,html_url:base.html_url+'?token=A'}],name),/verifiable/);
  const result=await checkGithubReleases(name,async(url,options)=>{
    assert.equal(String(url),root+'?per_page=10');
    assert.equal(options.credentials,'omit');assert.equal(options.referrerPolicy,'no-referrer');
    assert.equal(options.redirect,'error');
    return new Response(JSON.stringify([base,{...base,id:43,url:root+'/43',draft:true},
      {...base,id:44,url:root+'/44',prerelease:true,tag_name:'wrong'},
      {...base,id:45,url:'https://api.github.com/repos/Other/tool/releases/45'},
      {...base,id:46,url:root+'/46',html_url:'https://github.com/Other/tool/releases/tag/build%2Fa+1'}]),
      {headers:{'content-type':'application/json'}});
  });
  assert.deepEqual(result,{rows:[{revision:'42',label:'build/a+1',date:base.published_at,channel:'Stable',url:base.html_url}],total:1});
  assert.doesNotMatch(JSON.stringify(result),/no-assets|Ignored/);
});

test('Codeberg catalog only reads one public anonymous page and filters bad identities',async()=>{
  const {codebergCatalogUrl,codebergCatalogRows,searchCodebergCatalog}=await core;
  const wanted='https://codeberg.org/team/real-user-script';
  const repo={id:20,name:'real-user-script',full_name:'team/real-user-script',html_url:wanted,
    owner:{login:'team'},description:'Local fixture',private:false,internal:false,archived:true};
  const bad=[
    {...repo,id:22,full_name:'api/tools',name:'tools',owner:{login:'api'},html_url:'https://codeberg.org/api/tools'},
    {...repo,id:23,private:true},{...repo,id:24,internal:true},
    {...repo,id:25,html_url:wanted+'?token=discard'},
    {...repo,id:26,owner:{login:'different'}},
    {...repo,id:27,html_url:'https://outside.invalid/team/real-user-script'},
    {...repo,id:28,name:'real-user-script.git',full_name:'team/real-user-script.git',html_url:wanted+'.git'},
    {...repo,id:29} // Duplicate repository URL must not become another row.
  ];
  const request=codebergCatalogUrl('a&private=true');
  assert.equal(request.pathname,'/api/v1/repos/search');
  assert.deepEqual([...request.searchParams],[['q','a&private=true'],['limit','12'],['private','false']]);
  assert.throws(()=>codebergCatalogUrl('ab\u202e'),/plain search/);
  assert.throws(()=>codebergCatalogRows({ok:true,data:Array(13).fill(repo)}),/bounded/);
  assert.throws(()=>codebergCatalogRows({ok:true,data:bad.slice(0,-1)}),/verifiable/);
  const rows=await searchCodebergCatalog('a&private=true',async(url,options)=>{
    assert.equal(url.href,request.href);
    assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');
    assert.equal(options.referrerPolicy,'no-referrer');assert.equal(options.cache,'no-store');
    return new Response(JSON.stringify({ok:true,data:[repo,...bad]}),{headers:{'content-type':'application/json'}});
  });
  assert.deepEqual(rows,[{id:20,name:repo.full_name,description:repo.description,version:'',authors:[],url:wanted,archived:true}]);
  let denied=0;
  await assert.rejects(searchCodebergCatalog('too many',async()=>{
    denied++;
    return new Response('',{status:429});
  }),/Codeberg is limiting searches/);
  assert.equal(denied,1);
});
