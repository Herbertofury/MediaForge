// Ephemeral and limited to our own named, explicitly started operations.
const operations=new Set(['metadata','compare','rules','backup','backup-export','source-diff','syntax']);
const outcomes=new Set(['complete','refused','canceled']);
const workerOperations=new Set(['rules','backup','backup-export','source-diff','syntax']);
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
        workerMs=workerOperations.has(kind) && Number.isFinite(workerMs) && workerMs>=0 ? workerMs : null;
        recent.unshift(Object.freeze({kind,outcome,elapsedMs,workerMs}));
        if(recent.length>8) recent.pop();
      };
    },
    recent:()=>recent.slice(),
    report:()=>({
      format:'mediaforge-workshop-operation-timings',version:1,scope:'this-tab-workshop-operations',
      samples:recent.map(({kind,outcome,elapsedMs,workerMs})=>({kind,outcome,elapsedMs,workerMs})),
    }),
    clear() { generation++; recent.length=0; }
  };
}
