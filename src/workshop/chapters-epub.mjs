import '../zip-core.js';

const mimetype='application/epub+zip';
const encoding='<?xml version="1.0" encoding="utf-8"?>';
const xhtml='http://www.w3.org/1999/xhtml';
const epubNS='http://www.idpf.org/2007/ops';
const title='MediaForge chapter collection';
const utf8=new TextEncoder();

function xmlText(value){
  // Invalid characters can neither be written nor faithfully represented in
  // XML 1.0. Keep the draft and leave the text/HTML exporters available.
  if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u.test(value))
    throw Error('This draft contains a character EPUB cannot preserve. Use text or HTML instead.');
  return value.replace(/[&<>\r]/gu,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\r':'&#13;'}[c]));
}

export function buildChaptersEpub(draft,{date=new Date(),uuid=globalThis.crypto.randomUUID()}={}){
  if(!Array.isArray(draft)||draft.length<1||draft.length>12)
    throw Error('Select between one and 12 reviewed chapters.');
  if(typeof uuid!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(uuid)||
     !(date instanceof Date)||!Number.isFinite(date.getTime()))throw Error('Could not create the publication metadata.');
  const modified=date.toISOString().replace(/\.\d{3}Z$/u,'Z');
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u.test(modified))throw Error('This date cannot be represented in EPUB metadata.');
  const files=[],manifest=[],spine=[],toc=[];
  const put=(name,text)=>files.push({name,data:utf8.encode(text)});
  // EPUB's first local file must be stored, exact ASCII MIME, without extras.
  put('mimetype',mimetype);
  put('META-INF/container.xml',encoding+'<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'+
    '<rootfiles><rootfile full-path="EPUB/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  for(const [i,chapter] of draft.entries()){
    if(typeof chapter?.name!=='string'||chapter.name.length<1||chapter.name.length>160||
       typeof chapter.host!=='string'||chapter.host.length>255||
       typeof chapter.text!=='string'||chapter.text.length>32768||!chapter.text.trim())
      throw Error('A chapter exceeds the EPUB export limits.');
    const id='chapter-'+(i+1),name=xmlText(chapter.name),href=id+'.xhtml';
    manifest.push('<item id="'+id+'" href="'+href+'" media-type="application/xhtml+xml"/>');
    spine.push('<itemref idref="'+id+'"/>');
    toc.push('<li><a href="'+href+'" dir="auto">'+name+'</a></li>');
    put('EPUB/'+href,encoding+'<html xmlns="'+xhtml+'" xml:lang="und" lang="und">'+
      '<head><title>'+name+'</title><style>pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}</style></head>'+
      '<body><article><h1 dir="auto">'+name+'</h1><p>Source: '+xmlText(chapter.host)+
      '</p><pre dir="auto">'+xmlText(chapter.text)+'</pre></article></body></html>');
  }
  put('EPUB/nav.xhtml',encoding+'<html xmlns="'+xhtml+'" xmlns:epub="'+epubNS+'" xml:lang="en" lang="en">'+
    '<head><title>Contents</title></head><body><nav epub:type="toc" id="toc"><h1>Contents</h1><ol>'+
    toc.join('')+'</ol></nav></body></html>');
  put('EPUB/book.opf',encoding+'<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id">'+
    '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="pub-id">urn:uuid:'+uuid+
    '</dc:identifier><dc:title>'+title+'</dc:title><dc:language>und</dc:language>'+
    '<meta property="dcterms:modified">'+modified+'</meta></metadata><manifest>'+
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'+
    manifest.join('')+'</manifest><spine>'+spine.join('')+'</spine></package>');
  const archive=globalThis.MediaForgeZipCore.buildStoredZip(files,{date});
  return archive.slice(0,archive.size,mimetype);
}
