// Ephemeral and limited to our own named, explicitly started operations.
const operations=new Set(['metadata','compare','rules','backup','backup-export','source-diff']);
const outcomes=new Set(['complete','refused','canceled']);
export function createOperationTiming(now=()=>performance.now()) {
  const recent=[];
  let generation=0;
  return {
    begin(kind) {
      if(!operations.has(kind)) throw Error('Unknown Workshop operation');
      const started=now(), epoch=generation;
      let done=false;
      return (outcome,workerMs=null)=>{
        if(done || epoch!==generation) return;
        if(!outcomes.has(outcome)) throw Error('Unknown Workshop outcome');
        done=true;
        const elapsedMs=now()-started;
        if(!Number.isFinite(elapsedMs) || elapsedMs<0) return;
        workerMs=(kind==='rules' || kind==='backup' || kind==='backup-export' || kind==='source-diff') && Number.isFinite(workerMs) && workerMs>=0 ? workerMs : null;
        recent.unshift(Object.freeze({kind,outcome,elapsedMs,workerMs}));
        if(recent.length>8) recent.pop();
      };
    },
    recent:()=>recent.slice(),
    clear() { generation++; recent.length=0; }
  };
}
