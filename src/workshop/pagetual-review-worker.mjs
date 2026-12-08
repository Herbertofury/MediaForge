import {inspectRuleCollection} from './pagetual-rule-review.mjs';

self.addEventListener('message', event => {
  const started=performance.now();
  try {
    const report=inspectRuleCollection(event.data);
    self.postMessage({report,elapsedMs:performance.now()-started});
  }
  catch { self.postMessage({report:{status:'review-failed'},elapsedMs:performance.now()-started}); }
}, {once:true});
