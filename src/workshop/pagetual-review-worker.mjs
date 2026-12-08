import {inspectRuleCollection} from './pagetual-rule-review.mjs';

self.addEventListener('message', event => {
  try { self.postMessage(inspectRuleCollection(event.data)); }
  catch { self.postMessage({status:'review-failed'}); }
}, {once:true});
