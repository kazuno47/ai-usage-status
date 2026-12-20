const { test } = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { CodexBarClient } = require('../dist/codexBarClient');
test('CLI arguments, missing binary, bad JSON and partial nonzero results', async () => {
  const original = childProcess.execFile;
  let response;
  childProcess.execFile = (command, args, options, callback) => {
    assert.equal(command, 'codexbar');
    assert.deepEqual(args, ['dashboard', '--identity', 'redacted']);
    assert.equal(options.timeout, undefined);
    queueMicrotask(() => callback(...response));
    return { kill() {} };
  };
  try {
    const client = new CodexBarClient();
    response = [{code:'ENOENT'}, ''];
    await assert.rejects(client.fetch(), e => e.kind === 'missing');
    response = [null, 'invalid private data'];
    await assert.rejects(client.fetch(), e => e.kind === 'json' && !e.message.includes('private'));
    response = [{code:1}, '{"providers":[{"id":"claude","error":null,"windows":[]}]}'];
    assert.equal((await client.fetch())[0].id, 'claude');
    response = [{killed:true}, '{"providers":[]}'];
    await assert.rejects(client.fetch(), e => e.kind === 'execution');
  } finally { childProcess.execFile = original; }
});
test('a CLI that never exits fails at the deadline, is force-stopped, and does not block the next fetch', async () => {
  const original = childProcess.execFile;
  const signals = [];
  let lateCallback, respond = false;
  childProcess.execFile = (_command, _args, options, callback) => {
    assert.equal(options.timeout, undefined);
    if (respond) queueMicrotask(() => callback(null, '{"providers":[{"id":"codex","error":null,"windows":[]}]}'));
    else lateCallback = callback; // Never called before the deadline: the process ignores SIGTERM.
    return { kill(signal) { signals.push(signal); return true; } };
  };
  try {
    const client = new CodexBarClient(20, 10);
    await assert.rejects(client.fetch(), e => e.kind === 'execution');
    assert.deepEqual(signals, ['SIGTERM']);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
    respond = true;
    const next = client.fetch();
    lateCallback({killed:true}, ''); // The old process finally exits: its callback must not touch the new fetch.
    assert.equal((await next)[0].id, 'codex');
    client.dispose();
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL'], 'nothing is left to stop after a completed fetch');
  } finally { childProcess.execFile = original; }
});
test('dispose during a fetch force-stops a CLI that ignores SIGTERM and clears the deadline', async () => {
  const original = childProcess.execFile;
  const signals = [];
  let calls = 0, lateCallback;
  childProcess.execFile = (_command, _args, options, callback) => {
    calls++;
    assert.equal(options.timeout, undefined);
    lateCallback = callback; // Never called: the process ignores SIGTERM.
    return { kill(signal) { signals.push(signal); return true; } };
  };
  try {
    const client = new CodexBarClient(50, 10);
    const pending = client.fetch();
    client.dispose();
    await assert.rejects(pending, e => e.kind === 'execution');
    assert.deepEqual(signals, ['SIGTERM']);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
    client.dispose();
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
    lateCallback({killed:true}, '');
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
    await assert.rejects(client.fetch(), e => e.kind === 'execution');
    assert.equal(calls, 1);

    signals.length = 0;
    const timedOut = new CodexBarClient(20, 10);
    await assert.rejects(timedOut.fetch(), e => e.kind === 'execution');
    assert.deepEqual(signals, ['SIGTERM']);
    timedOut.dispose();
    assert.deepEqual(signals, ['SIGTERM']);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
  } finally { childProcess.execFile = original; }
});
