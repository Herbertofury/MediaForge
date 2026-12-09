// One explicit first-party operation, one deadline, one terminal outcome.
// No idle timer or claim to interrupt scripts already running in a web page.
export function runOneShotWorker(worker,payload,deadlineMs,{
  setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),
  clearTimer=id=>globalThis.clearTimeout(id),
}={}){
  if(!Number.isSafeInteger(deadlineMs)||deadlineMs<1||deadlineMs>60_000)
    throw new RangeError('Choose one worker deadline between 1 ms and 60 seconds.');
  let resolve, timer, active=true;
  const result=new Promise(done=>{resolve=done;});
  const handlers={
    message:event=>finish('message',event.data),
    error:()=>finish('failed'),
    messageerror:()=>finish('failed'),
  };
  function finish(state,data){
    if(!active)return false;
    active=false;
    clearTimer(timer);
    for(const [type,handler] of Object.entries(handlers))worker.removeEventListener(type,handler);
    worker.terminate();
    resolve(state==='message'?{state,data}:{state});
    return true;
  }
  for(const [type,handler] of Object.entries(handlers))worker.addEventListener(type,handler);
  timer=setTimer(()=>finish('deadline'),deadlineMs);
  try {worker.postMessage(payload);}catch {finish('failed');}
  return {result,cancel:()=>finish('canceled')};
}
