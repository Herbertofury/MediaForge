import assert from 'node:assert/strict';
import {setTimeout as pause} from 'node:timers/promises';
import {performance} from 'node:perf_hooks';
import {mapCooperatively} from '../src/workshop/cooperative-budget.mjs';

const records = Array.from({length: 18_000}, (_, i) => 'catalog-record-'+i);
function work(value) {
  let hash = 2166136261;
  for (let repeat = 0; repeat < 32; repeat++) {
    for (const ch of value) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619);
  }
  return hash >>> 0;
}
const direct = () => records.map(work);
const cooperative = () => mapCooperatively(records, work, {maxOperations: 2048, maxMilliseconds: 8});
const expected = direct();
const report = {direct: [], cooperative: []};
for (let trial = -2; trial < 12; trial++) {
  for (const mode of (trial % 2 ? ['cooperative','direct'] : ['direct','cooperative'])) {
    const start = performance.now();
    const timer = pause(0).then(() => performance.now() - start);
    const result = await (mode === 'direct' ? direct() : cooperative());
    const completion = performance.now() - start;
    const queuedTimer = await timer;
    assert.deepEqual(result, expected);
    if (trial >= 0) report[mode].push({completion,queuedTimer});
  }
}
const median = values => {
  const ordered = values.toSorted((a,b) => a-b);
  return +(0.5*(ordered[5]+ordered[6])).toFixed(2);
};
console.log(JSON.stringify({
  scope:'Synthetic Node fixture only; queued timer is not browser INP and this is not an end-to-end performance result.',
  records:records.length, trials:12, platform:process.platform, node:process.version,
  results:Object.fromEntries(Object.entries(report).map(([mode,rows]) =>
    [mode, {medianCompletionMs:median(rows.map(x=>x.completion)), medianQueuedTimerMs:median(rows.map(x=>x.queuedTimer))}]))
},null,2));
