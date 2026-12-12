/**
 * Passive inspection of a userscript's leading metadata comment, not JavaScript
 * validation, compatibility evaluation, or a safety verdict. Values are literal
 * disclosure text; consumers must not use them as HTML or actionable URLs.
 *
 * Grammar reference: https://violentmonkey.github.io/api/metadata-block/
 */
export const MAX_USERSCRIPT_LENGTH = 256 * 1024;
const MAX_PREAMBLE_LINES = 64;
const MAX_HEADER_LINES = 256;
const MAX_HEADER_LENGTH = 64 * 1024;
const MAX_LINE_LENGTH = 4096;

const OPEN = /^[ \t]*\/\/[ \t]*==UserScript==[ \t]*$/;
const CLOSE = /^[ \t]*\/\/[ \t]*==\/UserScript==[ \t]*$/;
const DIRECTIVE = /^@([a-z][a-z0-9_-]{0,63}(?::[a-z0-9][a-z0-9_-]{0,31})?)(?:[ \t]+(.*))?$/i;
const KNOWN = new Set([
  'name', 'namespace', 'description', 'version', 'author', 'copyright', 'license',
  'icon', 'icon64', 'homepage', 'homepageurl', 'website', 'source', 'supporturl',
  'downloadurl', 'updateurl', 'match', 'include', 'exclude', 'exclude-match',
  'grant', 'connect', 'require', 'resource', 'run-at', 'run-in', 'sandbox', 'world',
  'inject-into', 'noframes', 'unwrap', 'top-level-await', 'tag', 'antifeature',
]);
const FLAGS = new Set(['noframes', 'unwrap', 'top-level-await']);
const SINGLE = new Set([
  'name', 'namespace', 'description', 'version', 'run-at', 'inject-into', 'sandbox',
  'world', 'homepageurl', 'supporturl', 'downloadurl', 'updateurl', ...FLAGS,
]);
const LOCALIZED = new Set(['name', 'description', 'antifeature']);

function empty(status, warning) {
  return {status, fields: Object.create(null), warnings: [warning], unknown: []};
}

export function inspectUserscriptMetadata(source) {
  return scanMetadata(source, false);
}

export function extractUserscriptHeader(source) {
  const result = scanMetadata(source, true);
  return result.status === 'ok' ? result.header : '';
}

// Declaration evidence only: no fetching, normalization of signed URLs,
// manager-specific integrity evaluation, or claim of duplicate runtime work.
function reviewDependency(key, value, line, seen, warnings) {
  let name, target = value;
  if (key === 'resource') {
    const declaration = /^([^\s]+)\s+([^\s]+)$/.exec(value);
    if (!declaration) {
      warnings.push(`Line ${line}: @resource needs a name and a target to compare.`);
      return;
    }
    [, name, target] = declaration;
  } else if (!target || /\s/.test(target)) {
    return;
  }
  const fragment = target.indexOf('#');
  const request = fragment < 0 ? target : target.slice(0, fragment);
  const absoluteWeb = /^https?:\/\/[^/?#\s]+(?:[/?]|$)/i.test(request);
  const identity = key === 'resource' ? name : absoluteWeb ? request : target;
  const entries = seen[key];
  const previous = entries.get(identity);
  if (!previous) {
    entries.set(identity, {line, targets: new Map([[target, line]])});
    return;
  }
  const same = previous.targets.get(target);
  if (same !== undefined) {
    warnings.push(`Line ${line}: identical @${key} declaration already appears on line ${same}.`);
  } else if (key === 'resource') {
    warnings.push(`Line ${line}: this @resource name has a different target on line ${previous.line}; review which target your manager uses.`);
    previous.targets.set(target, line);
  } else {
    warnings.push(`Line ${line}: same literal @require URL as line ${previous.line}, but the URL fragments differ; review integrity declarations.`);
    previous.targets.set(target, line);
  }
}

function scanMetadata(source, captureHeader) {
  if (typeof source !== 'string') return empty('malformed', 'Paste userscript text to inspect it.');
  if (source.length > MAX_USERSCRIPT_LENGTH) {
    return empty('too-large', 'Source exceeds the 256 Ki-code-unit inspection limit.');
  }

  let position = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  let lineNumber = 0;
  let opening = -1;
  let headerStart = 0, openerStart = 0;
  let leadingBlockComment = false;
  let malformed = false;
  const fields = Object.create(null);
  const unknown = new Set();
  const warnings = [];
  const dependencies = captureHeader ? null : {require: new Map(), resource: new Map()};

  // Inspect only the prefix and metadata block. Do not split, tokenize or
  // inspect the executable body. CRLF, LF, and CR are accepted line endings.
  while (position < source.length) {
    if (opening < 0 && lineNumber >= MAX_PREAMBLE_LINES) {
      return empty('too-large', 'No metadata opener within the first 64 lines.');
    }
    if (opening >= 0 && (lineNumber - opening >= MAX_HEADER_LINES || position - headerStart > MAX_HEADER_LENGTH)) {
      return empty('too-large', 'Metadata exceeds the 256-line or 64 Ki-code-unit inspection limit.');
    }

    const start = position;
    while (position < source.length && source[position] !== '\n' && source[position] !== '\r') {
      position += 1;
      if (position - start > MAX_LINE_LENGTH) {
        return empty('too-large', 'A metadata or preamble line exceeds 4,096 code units.');
      }
      if (opening >= 0 && position - headerStart > MAX_HEADER_LENGTH) {
        return empty('too-large', 'Metadata exceeds the 64 Ki-code-unit inspection limit.');
      }
    }
    const line = source.slice(start, position);
    if (source[position] === '\r' && source[position + 1] === '\n') position += 1;
    position += 1;
    lineNumber += 1;

    if (opening < 0) {
      if (!leadingBlockComment && OPEN.test(line)) {
        opening = lineNumber;
        openerStart = start;
        headerStart = position;
        continue;
      }
      // Allow ordinary leading comments/licenses, but never find a block
      // in body text, HTML/markup, templates, or inside a block comment.
      const text = line.trim();
      if (leadingBlockComment) {
        const end = text.indexOf('*/');
        if (end < 0) continue;
        leadingBlockComment = false;
        const rest = text.slice(end + 2).trim();
        if (!rest || rest.startsWith('//')) continue;
      } else {
        if (!text || text.startsWith('//')) continue;
        if (text.startsWith('/*')) {
          const end = text.indexOf('*/', 2);
          if (end < 0) {
            leadingBlockComment = true;
            continue;
          }
          const rest = text.slice(end + 2).trim();
          if (!rest || rest.startsWith('//')) continue;
        }
      }
      return empty('missing', 'No leading userscript metadata block before source content.');
    }

    if (CLOSE.test(line)) {
      if (!Object.keys(fields).some(key => key === 'name' || key.startsWith('name:'))) {
        warnings.push('No script name was declared.');
      }
      if ((fields.grant || []).some(grant => grant === 'none') &&
          fields.grant.some(grant => grant !== 'none')) {
        malformed = true;
        warnings.push('The header declares both @grant none and other grants.');
      }
      return {status: malformed ? 'malformed' : 'ok', fields, warnings, unknown: [...unknown],
        ...(captureHeader && !malformed ? {header: source.slice(openerStart, position)} : {})};
    }

    const text = line.trim();
    if (!text.startsWith('//') || OPEN.test(line)) {
      // Once non-comment content appears, stop: any later markers may be
      // inside code or strings. Already-disclosed values are not a verdict.
      warnings.push(`Line ${lineNumber}: expected a metadata comment or closing marker.`);
      return {status: 'malformed', fields, warnings, unknown: [...unknown]};
    }
    const comment = text.slice(2).trim();
    if (!comment.startsWith('@')) continue; // free-form comment, not a continuation
    const item = DIRECTIVE.exec(comment);
    if (!item) {
      malformed = true;
      warnings.push(`Line ${lineNumber}: malformed metadata directive.`);
      continue;
    }
    const key = item[1].toLowerCase();
    const base = key.split(':', 1)[0];
    const value = (item[2] || '').trim();
    const recognized = KNOWN.has(key) || (key.includes(':') && LOCALIZED.has(base));
    if (!recognized) unknown.add(key);

    if ((FLAGS.has(key) && value) || (!FLAGS.has(key) && !value && recognized)) {
      malformed = true;
      warnings.push(`Line ${lineNumber}: unexpected value form for @${key}.`);
    }
    const values = fields[key] || (fields[key] = []);
    if (values.length && SINGLE.has(base)) {
      warnings.push(`Line ${lineNumber}: @${key} is declared more than once.`);
      if (values[0] !== value) malformed = true;
    }
    values.push(value); // preserve order and even conflicting declarations
    if (dependencies && (key === 'require' || key === 'resource')) {
      reviewDependency(key, value, lineNumber, dependencies, warnings);
    }
  }

  if (opening < 0) return empty('missing', 'No leading userscript metadata block was found.');
  warnings.push('The metadata block is missing its closing marker.');
  return {status: 'malformed', fields, warnings, unknown: [...unknown]};
}// A literal header comparison, not a matcher, permission decision, or approval.
const reviewFirst = new Set([
  'match','include','exclude','exclude-match','grant','connect','require','resource',
  'run-at','run-in','sandbox','world','inject-into','noframes','unwrap','top-level-await',
  'downloadurl','updateurl'
]);

const reviewHost=/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
function exactReviewPage(raw){
  if(typeof raw!=='string'||raw.length>512||!/^(?:https?):\/\/[a-z0-9.-]+(?:\/[A-Za-z0-9_~!$&'()+,;=@.\/-]*)?$/u.test(raw))return null;
  try {
    const url=new URL(raw);
    return reviewHost.test(url.hostname)&&(url.href===raw||url.href===raw+'/')?url:null;
  }catch{return null;}
}
function matchesReviewPattern(raw,page){
  if(typeof raw!=='string'||raw.length>512)return null;
  const match=/^(\*|https?):\/\/([^/]+)(\/[A-Za-z0-9_~!$&'()+,;=@.\/-]*)(\*)?$/u.exec(raw);
  if(!match)return null;
  const [,scheme,host,path,tail]=match;
  const suffix=host.startsWith('*.')?host.slice(2):null;
  if(host!=='*'&&!reviewHost.test(suffix||host))return null;
  const hostMatches=host==='*'||(suffix?(page.hostname===suffix||page.hostname.endsWith('.'+suffix)):page.hostname===host);
  return (scheme==='*'||page.protocol===scheme+':')&&hostMatches&&(tail?page.pathname.startsWith(path):page.pathname===path);
}
function explainReviewScope(report,page){
  const {fields,unknown}=report;
  const included=fields.match??[],excluded=fields['exclude-match']??[];
  // Other metadata semantics vary by manager. Do not infer scope from
  // a declaration that this deliberately narrow offline check cannot model.
  if(unknown.length||fields.include||fields.exclude||!included.length||
     included.length>32||excluded.length>32)return 'unsupported';
  const checks=included.map(pattern=>matchesReviewPattern(pattern,page));
  const vetoes=excluded.map(pattern=>matchesReviewPattern(pattern,page));
  if(checks.includes(null)||vetoes.includes(null))return 'unsupported';
  if(!checks.includes(true))return 'no-match';
  return vetoes.includes(true)?'excluded':'matches';
}
function singleSha256(fragments){
  if(fragments.size!==1)return null;
  const value=fragments.values().next().value;
  if(value===null)return null;
  const match=/^sha256[=-](.+)$/iu.exec(value);
  if(!match)return null;
  const pin=match[1];
  if(/^[0-9a-f]{64}$/iu.test(pin))return pin.toLowerCase();
  if(!/^[a-zA-Z0-9+/]{43}=$/u.test(pin))return null;
  try{
    const bytes=atob(pin);
    if(bytes.length!==32||btoa(bytes)!==pin)return null;
    return Array.from(bytes,char=>char.charCodeAt(0).toString(16).padStart(2,'0')).join('');
  }catch{return null;}
}
function sha256Comparison(current,proposed){
  const before=singleSha256(current),after=singleSha256(proposed);
  if(before&&after)return before===after?'same-sha256':'different-sha256';
  if(before&&proposed.size===1&&proposed.has(null))return 'proposed-no-fragment';
  if(after&&current.size===1&&current.has(null))return 'current-no-fragment';
  return null;
}
function compareRequireFragments(before,after,includeOpaque){
  const index=values=>{
    const entries=new Map();
    for(const [offset,value] of values.entries()){
      if(!/^https?:\/\/[^\s#]+(?:#[^\s]*)?$/iu.test(value))continue;
      const at=value.indexOf('#'),literal=at<0?value:value.slice(0,at);
      try {
        const url=new URL(literal);
        if(!url.hostname||url.username||url.password)continue;
      }catch {continue;}
      let group=entries.get(literal);
      if(!group){group={ordinal:offset+1,fragments:new Set()};entries.set(literal,group);}
      group.fragments.add(at<0?null:value.slice(at+1));
    }
    return entries;
  };
  const earlier=index(before),later=index(after),rows=[];
  let count=0;
  for(const [literal,current] of earlier){
    const proposed=later.get(literal);
    if(!proposed||current.fragments.size===proposed.fragments.size&&
       [...current.fragments].every(item=>proposed.fragments.has(item)))continue;
    const checksum=(!includeOpaque||rows.length<12)?sha256Comparison(current.fragments,proposed.fragments):null;
    if(!includeOpaque&&!checksum)continue;
    count++;
    if(rows.length<12){
      rows.push({current:current.ordinal,proposed:proposed.ordinal,...(checksum?{checksum}:{})});
    }
  }
  return count?{count,rows}:null;
}
export function compareUserscriptMetadata(current, proposed, reviewUrl=null) {
  const old = inspectUserscriptMetadata(current);
  if (old.status !== 'ok') return {status:'unavailable',side:'current',reason:old.status};
  const next = inspectUserscriptMetadata(proposed);
  if (next.status !== 'ok') return {status:'unavailable',side:'proposed',reason:next.status};
  const unknown = [...new Set([...old.unknown, ...next.unknown])].sort();
  const keys = [...new Set([...Object.keys(old.fields), ...Object.keys(next.fields)])].sort();
  const changes = [];
  for (const key of keys) {
    const before = old.fields[key] ?? [];
    const after = next.fields[key] ?? [];
    if (before.length === after.length && before.every((value,index)=>value===after[index])) continue;
    changes.push({key,before,after,review:reviewFirst.has(key)||unknown.includes(key)});
  }
  changes.sort((a,b)=>Number(b.review)-Number(a.review));
  const identityChanged=changes.some(change=>change.key==='namespace'||change.key==='name');
  // Counts of distinct, exact declarations, not glob intersection, URL
  // equivalence, permission, compatibility, or duplicate runtime requests.
  const sharedDeclarations=identityChanged?Object.fromEntries(['match','include','require'].map(key=>{
    const proposedValues=new Set(next.fields[key]??[]);
    const count=[...new Set(old.fields[key]??[])].filter(value=>value&&proposedValues.has(value)).length;
    return [key,count];
  })):null;
  const report={status:'compared',changes,unknown,identityChanged,sharedDeclarations};
  // Ordinary updates show only supported SHA-256 changes. Opaque fragments stay in the literal diff.
  if(changes.some(change=>change.key==='require')){
    const audit=compareRequireFragments(old.fields.require??[],next.fields.require??[],identityChanged);
    if(audit)report.requireFragmentReview=audit;
  }
  if(reviewUrl!==null){
    const page=exactReviewPage(reviewUrl);
    report.pageReview=page?{current:explainReviewScope(old,page),proposed:explainReviewScope(next,page)}:{invalid:true};
  }
  return report;
}
