import {inspectRuleCollection, MAX_RULE_FILE_BYTES} from './pagetual-rule-review.mjs';

self.addEventListener('message', async ({data:file}) => {
  const started=performance.now();
  const finish=report=>self.postMessage({report,elapsedMs:performance.now()-started});
  if (!(file instanceof File) || file.size > MAX_RULE_FILE_BYTES) {
    finish({status:'too-large'});
    return;
  }
  try {
    const bytes=await file.arrayBuffer();
    let input;
    try { input=new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
    catch { finish({status:'invalid-json'}); return; }
    finish(inspectRuleCollection(input));
  }
  catch { finish({status:'review-failed'}); }
}, {once:true});
