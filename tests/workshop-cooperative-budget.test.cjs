const test = require('node:test');
const assert = require('node:assert/strict');
const engine = import('../src/workshop/cooperative-budget.mjs');
const stableClock = () => 0;

test('operation budget yields between batches while preserving every result in order', async () => {
  const {mapCooperatively} = await engine;
  const trace = [];
  const result = await mapCooperatively([4, 1, 9, 2, 8], (value, index) => {
    trace.push(value);
    return value * 10 + index;
  }, {maxOperations: 2, now: stableClock, yieldTask: () => trace.push('yield')});
  assert.deepEqual(result, [40, 11, 92, 23, 84]);
  assert.deepEqual(trace, [4, 1, 'yield', 9, 2, 'yield', 8]);
});

test('elapsed time can end a slice before its operation limit', async () => {
  const {mapCooperatively} = await engine;
  let clock = 0, yields = 0;
  const result = await mapCooperatively([1, 2, 3, 4, 5], value => {
    clock += 3;
    return value;
  }, {maxOperations: 100, maxMilliseconds: 5, now: () => clock, yieldTask: () => {
    yields++;
    clock += 400;
  }});
  assert.deepEqual(result, [1, 2, 3, 4, 5]);
  assert.equal(yields, 2);
});

test('small or empty batches do not schedule a trailing task', async () => {
  const {mapCooperatively} = await engine;
  const options = {maxOperations: 2, now: stableClock, yieldTask: () => assert.fail('Unexpected yield')};
  assert.deepEqual(await mapCooperatively([], () => assert.fail('Unexpected map'), options), []);
  assert.deepEqual(await mapCooperatively([1, 2], item => item, options), [1, 2]);
});

function replaceGlobal(name, value, t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {configurable: true, value});
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else delete globalThis[name];
  });
}

test('timer fallback lets a queued host task run before later slices', async t => {
  const {mapCooperatively} = await engine;
  replaceGlobal('scheduler', undefined, t);
  replaceGlobal('MessageChannel', undefined, t);
  let taskRan = false;
  setTimeout(() => { taskRan = true; }, 0);
  assert.deepEqual(await mapCooperatively([1, 2], () => taskRan, {
    maxOperations: 1, now: stableClock,
  }), [false, true]);
});

test('message-task fallback closes both ports and schedules nothing at the end', async t => {
  const {mapCooperatively} = await engine;
  const HostChannel = globalThis.MessageChannel;
  let channels = 0, closed = 0;
  class TracedChannel {
    constructor() {
      channels++;
      const {port1, port2} = new HostChannel();
      for (const port of [port1, port2]) {
        const close = port.close.bind(port);
        port.close = () => { closed++; close(); };
      }
      this.port1 = port1;
      this.port2 = port2;
    }
  }
  replaceGlobal('scheduler', undefined, t);
  replaceGlobal('MessageChannel', TracedChannel, t);
  assert.deepEqual(await mapCooperatively([1, 2, 3], n => n, {
    maxOperations: 1, now: stableClock,
  }), [1, 2, 3]);
  assert.equal(channels, 2);
  assert.equal(closed, 4);
});

test('native scheduler yield keeps its receiver and is used only between slices', async () => {
  const {mapCooperatively} = await engine;
  const original = Object.getOwnPropertyDescriptor(globalThis, 'scheduler');
  let calls = 0;
  const scheduler = { yield() { assert.equal(this, scheduler); calls++; return Promise.resolve(); } };
  Object.defineProperty(globalThis, 'scheduler', {configurable: true, value: scheduler});
  try {
    assert.deepEqual(await mapCooperatively([1, 2, 3], n => n, {
      maxOperations: 1, now: stableClock,
    }), [1, 2, 3]);
    assert.equal(calls, 2);
  } finally {
    if (original) Object.defineProperty(globalThis, 'scheduler', original);
    else delete globalThis.scheduler;
  }
});

test('aborted jobs withhold results and stop mapping later items', async () => {
  const {mapCooperatively} = await engine;
  const controller = new AbortController(), seen = [];
  await assert.rejects(mapCooperatively([1, 2, 3], n => {
    seen.push(n);
    return n;
  }, {signal: controller.signal, maxOperations: 1, now: stableClock, yieldTask: () => controller.abort()}),
  {name: 'AbortError'});
  assert.deepEqual(seen, [1]);
  await assert.rejects(mapCooperatively([], n => n, {signal: controller.signal}), {name: 'AbortError'});
  const late = new AbortController();
  await assert.rejects(mapCooperatively([1], n => { late.abort(); return n; }, {signal: late.signal}),
    {name: 'AbortError'});
});

test('invalid budgets and async mappers fail rather than silently doing unsliced work', async () => {
  const {mapCooperatively} = await engine;
  for (const options of [{maxOperations: 0}, {maxOperations: 0.5}, {maxMilliseconds: NaN}, {maxMilliseconds: Infinity}]) {
    await assert.rejects(mapCooperatively([1], x => x, options), RangeError);
  }
  await assert.rejects(mapCooperatively(new Set([1]), x => x), TypeError);
  await assert.rejects(mapCooperatively([1], x => x, {yieldTask: null}), TypeError);
  await assert.rejects(mapCooperatively([1], x => x, {now: () => NaN}), RangeError);
  await assert.rejects(mapCooperatively([1], async () => { throw Error('async'); }), /synchronous mapper/);
  await assert.rejects(mapCooperatively([1], () => { throw Error('mapper'); }), /mapper/);
});
