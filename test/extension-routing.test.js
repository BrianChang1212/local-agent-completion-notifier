'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const test = require('node:test');

async function waitFor(predicate) {
  const deadline = Date.now() + 1000;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return predicate();
}

for (const provider of ['Codex', 'Kiro']) {
  test(`${provider} creation-time lookup failure respects grace, expiry and reminder deduplication`, async (t) => {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lookup-failure-'));
    const pendingRoot = path.join(dataRoot, 'pending');
    const eventPath = path.join(pendingRoot, 'turn.json');
    const markerPath = `${eventPath}.reminded`;
    fs.mkdirSync(pendingRoot);
    const previousRoot = process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT;
    const extensionPath = require.resolve('../source/extension');
    t.after(() => {
      delete require.cache[extensionPath];
      if (previousRoot === undefined) delete process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT;
      else process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT = previousRoot;
      for (const file of [eventPath, markerPath]) if (fs.existsSync(file)) fs.unlinkSync(file);
      fs.rmdirSync(pendingRoot);
      fs.rmdirSync(dataRoot);
    });
    process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT = dataRoot;
    const messages = [];
    const logs = [];
    const vscode = {
      window: {
        terminals: [{ processId: Promise.resolve(42) }],
        createOutputChannel: () => ({ appendLine: line => logs.push(line), dispose() {} }),
        showInformationMessage: async (...args) => { messages.push(args); },
      },
      workspace: { workspaceFolders: [{ uri: { scheme: 'file', fsPath: dataRoot } }] },
    };
    const load = Module._load;
    t.mock.method(Module, '_load', function (id, ...args) {
      return id === 'vscode' ? vscode : load.call(this, id, ...args);
    });
    t.mock.method(fs, 'watch', () => ({ close() {} }));
    const matcher = require('../source/terminal-matcher');
    const match = matcher.findMatchingTerminal;
    let now = Date.now();
    const start = now;
    let delay = 0;
    const realNow = Date.now;
    t.mock.method(Date, 'now', () => now ?? realNow());
    t.mock.method(matcher, 'findMatchingTerminal', (terminals, processes) =>
      match(terminals, processes, async () => {
        now += delay;
        throw new Error('private lookup details');
      }));
    delete require.cache[extensionPath];
    const { activate } = require('../source/extension');
    async function scan() {
      const subscriptions = [];
      try { await activate({ subscriptions }); }
      finally { for (const item of subscriptions) item.dispose(); }
    }
    const event = {
      ...(provider === 'Kiro'
        ? { schemaVersion: 3, provider: 'kiro', id: 'kiro:session:turn', sessionId: 'session' }
        : { schemaVersion: 2, id: 'thread:turn', threadId: 'thread' }),
      turnId: 'turn', cwd: dataRoot, completedAt: new Date(start).toISOString(),
      sourceProcesses: [{ pid: 42, parentPid: 1, createdAt: new Date(start - 1000).toISOString() }],
      title: `${provider} 回合已結束`,
      message: `${provider} 回合已結束，請查看對話結果。`,
    };
    fs.writeFileSync(eventPath, JSON.stringify(event));
    now = start + 1999;
    await scan();
    assert.equal(messages.length, 0);
    assert.equal(fs.existsSync(markerPath), false);
    now = start + 2000;
    await scan();
    assert.deepEqual(messages, [[`${event.message}（通知 1）`]]);
    if (provider === 'Codex') {
      now = undefined;
      assert.equal(await waitFor(() => !fs.existsSync(eventPath) && !fs.existsSync(markerPath)), true);
      now = start + 2000;
    }
    await scan();
    assert.equal(messages.length, 1);
    assert.equal(fs.existsSync(markerPath), provider === 'Kiro');
    assert.equal(logs.some(line => line.includes('private lookup details')), false);

    fs.writeFileSync(eventPath, JSON.stringify(event));
    now = start + 599999;
    delay = 1;
    await scan();
    assert.equal(messages.length, 1);
    assert.equal(fs.existsSync(eventPath), false);
    assert.equal(fs.existsSync(markerPath), false);
  });
}

test('unmatched Codex turn shows one reminder without a terminal action and consumes the event', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-unmatched-turn-'));
  const pendingRoot = path.join(dataRoot, 'pending');
  const eventPath = path.join(pendingRoot, 'thread_turn.json');
  fs.mkdirSync(pendingRoot);
  fs.writeFileSync(eventPath, JSON.stringify({
    schemaVersion: 2,
    id: 'thread:turn',
    threadId: 'thread',
    turnId: 'turn',
    cwd: dataRoot,
    completedAt: new Date(Date.now() - 3000).toISOString(),
    sourceProcesses: [],
    title: 'Codex 回合已結束',
    message: 'Codex 回合已結束，請查看對話結果。',
  }));

  const messages = [];
  const subscriptions = [];
  const vscode = {
    window: {
      terminals: [],
      createOutputChannel: () => ({ appendLine() {}, dispose() {} }),
      showInformationMessage: async (...args) => { messages.push(args); return undefined; },
    },
    workspace: { workspaceFolders: [{ uri: { scheme: 'file', fsPath: dataRoot } }] },
  };
  const previousRoot = process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT;
  const originalLoad = Module._load;
  const extensionPath = require.resolve('../source/extension');
  process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT = dataRoot;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscode;
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    delete require.cache[extensionPath];
    const { activate } = require('../source/extension');
    await activate({ subscriptions });
    assert.deepEqual(messages, [['Codex 回合已結束，請查看對話結果。（通知 1）']]);
    assert.equal(await waitFor(() => !fs.existsSync(eventPath)), true);
  } finally {
    for (const subscription of subscriptions) subscription.dispose();
    delete require.cache[extensionPath];
    Module._load = originalLoad;
    if (previousRoot === undefined) delete process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT;
    else process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT = previousRoot;
    if (fs.existsSync(eventPath)) fs.unlinkSync(eventPath);
    const markerPath = `${eventPath}.reminded`;
    if (fs.existsSync(markerPath)) fs.unlinkSync(markerPath);
    fs.rmdirSync(pendingRoot);
    fs.rmdirSync(dataRoot);
  }
});

test('matched Codex turn offers a terminal action and switches only after selection', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-matched-turn-'));
  const pendingRoot = path.join(dataRoot, 'pending');
  const eventPath = path.join(pendingRoot, 'thread_turn.json');
  fs.mkdirSync(pendingRoot);
  fs.writeFileSync(eventPath, JSON.stringify({
    schemaVersion: 2,
    id: 'thread:turn',
    threadId: 'thread',
    turnId: 'turn',
    cwd: dataRoot,
    completedAt: new Date().toISOString(),
    sourceProcesses: [{ pid: 10, parentPid: 0, createdAt: new Date().toISOString() }],
    title: 'Codex 回合已結束',
    message: 'Codex 回合已結束，請查看對話結果。',
  }));

  const calls = [];
  const terminal = { name: 'Codex source', processId: Promise.resolve(10), show: () => calls.push('show terminal') };
  const vscode = {
    window: {
      terminals: [terminal],
      activeTerminal: terminal,
      createOutputChannel: () => ({ appendLine() {}, dispose() {} }),
      showInformationMessage: async (_message, action) => {
        calls.push(action);
        assert.equal(calls.includes('show terminal'), false);
        return action;
      },
    },
    workspace: { workspaceFolders: [{ uri: { scheme: 'file', fsPath: dataRoot } }] },
    commands: { executeCommand: async () => calls.push('focus window') },
  };
  const subscriptions = [];
  const previousRoot = process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT;
  const originalLoad = Module._load;
  const matcher = require('../source/terminal-matcher');
  const originalMatcher = matcher.findMatchingTerminal;
  const extensionPath = require.resolve('../source/extension');
  process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT = dataRoot;
  matcher.findMatchingTerminal = async () => terminal;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscode;
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    delete require.cache[extensionPath];
    const { activate } = require('../source/extension');
    await activate({ subscriptions });
    assert.equal(await waitFor(() => calls.length === 3), true);
    assert.deepEqual(calls, ['切換至此 session terminal', 'focus window', 'show terminal']);
    assert.equal(await waitFor(() => !fs.existsSync(eventPath)), true);
  } finally {
    for (const subscription of subscriptions) subscription.dispose();
    delete require.cache[extensionPath];
    matcher.findMatchingTerminal = originalMatcher;
    Module._load = originalLoad;
    if (previousRoot === undefined) delete process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT;
    else process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT = previousRoot;
    if (fs.existsSync(eventPath)) fs.unlinkSync(eventPath);
    const markerPath = `${eventPath}.reminded`;
    if (fs.existsSync(markerPath)) fs.unlinkSync(markerPath);
    fs.rmdirSync(pendingRoot);
    fs.rmdirSync(dataRoot);
  }
});

test('a completed turn is consumed when terminal PID lookup fails after focus', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-terminal-exit-'));
  const pendingRoot = path.join(dataRoot, 'pending');
  const eventPath = path.join(pendingRoot, 'thread_turn.json');
  fs.mkdirSync(pendingRoot);
  fs.writeFileSync(eventPath, JSON.stringify({
    schemaVersion: 2,
    id: 'thread:turn',
    threadId: 'thread',
    turnId: 'turn',
    cwd: dataRoot,
    completedAt: new Date().toISOString(),
    sourceProcesses: [{ pid: 10, parentPid: 0, createdAt: new Date().toISOString() }],
    title: 'Codex 回合已結束',
    message: 'Codex 回合已結束，請查看對話結果。',
  }));

  const calls = [];
  const terminal = {
    name: 'Codex source',
    get processId() { return Promise.reject(new Error('terminal exited')); },
    show: () => calls.push('show terminal'),
  };
  const subscriptions = [];
  const vscode = {
    window: {
      terminals: [terminal],
      activeTerminal: terminal,
      createOutputChannel: () => ({ appendLine() {}, dispose() {} }),
      showInformationMessage: async (_message, action) => {
        calls.push('show notification');
        return action;
      },
    },
    workspace: { workspaceFolders: [{ uri: { scheme: 'file', fsPath: dataRoot } }] },
    commands: { executeCommand: async () => calls.push('focus window') },
  };
  const previousRoot = process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT;
  const originalLoad = Module._load;
  const matcher = require('../source/terminal-matcher');
  const originalMatcher = matcher.findMatchingTerminal;
  const extensionPath = require.resolve('../source/extension');
  process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT = dataRoot;
  matcher.findMatchingTerminal = async () => terminal;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscode;
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    delete require.cache[extensionPath];
    await require('../source/extension').activate({ subscriptions });
    assert.equal(await waitFor(() => calls.includes('show terminal')), true);
    assert.equal(await waitFor(() => !fs.existsSync(eventPath)), true,
      'the completion event must be consumed even when the diagnostic PID is unavailable');
    await new Promise((resolve) => setTimeout(resolve, 2200));
    assert.deepEqual(calls, ['show notification', 'focus window', 'show terminal']);
  } finally {
    for (const subscription of subscriptions) subscription.dispose();
    delete require.cache[extensionPath];
    matcher.findMatchingTerminal = originalMatcher;
    Module._load = originalLoad;
    if (previousRoot === undefined) delete process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT;
    else process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT = previousRoot;
    if (fs.existsSync(eventPath)) fs.unlinkSync(eventPath);
    const markerPath = `${eventPath}.reminded`;
    if (fs.existsSync(markerPath)) fs.unlinkSync(markerPath);
    fs.rmdirSync(pendingRoot);
    fs.rmdirSync(dataRoot);
  }
});

test('a second matched turn is presented while the first notification stays open', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-concurrent-turns-'));
  const pendingRoot = path.join(dataRoot, 'pending');
  fs.mkdirSync(pendingRoot);
  const paths = ['first_turn-a.json', 'second_turn-b.json'].map((name) => path.join(pendingRoot, name));
  for (const [index, eventPath] of paths.entries()) {
    fs.writeFileSync(eventPath, JSON.stringify({
      schemaVersion: 2,
      id: `thread:turn-${index + 1}`,
      threadId: 'thread',
      turnId: `turn-${index + 1}`,
      cwd: dataRoot,
      completedAt: new Date().toISOString(),
      sourceProcesses: [{ pid: 10, parentPid: 0, createdAt: new Date().toISOString() }],
      title: 'Codex 回合已結束',
      message: 'Codex 回合已結束，請查看對話結果。',
    }));
  }

  let resolveFirst;
  const firstSelection = new Promise((resolve) => { resolveFirst = resolve; });
  const messages = [];
  const focusCalls = [];
  const terminal = { name: 'Codex source', processId: Promise.resolve(10), show: () => focusCalls.push('terminal') };
  const subscriptions = [];
  const vscode = {
    window: {
      terminals: [terminal],
      activeTerminal: terminal,
      createOutputChannel: () => ({ appendLine() {}, dispose() {} }),
      showInformationMessage: (message) => {
        messages.push(message);
        return messages.length === 1 ? firstSelection : Promise.resolve(undefined);
      },
    },
    workspace: { workspaceFolders: [{ uri: { scheme: 'file', fsPath: dataRoot } }] },
    commands: { executeCommand: async () => focusCalls.push('window') },
  };
  const previousRoot = process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT;
  const originalLoad = Module._load;
  const matcher = require('../source/terminal-matcher');
  const originalMatcher = matcher.findMatchingTerminal;
  const extensionPath = require.resolve('../source/extension');
  process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT = dataRoot;
  matcher.findMatchingTerminal = async () => terminal;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscode;
    return originalLoad.call(this, request, parent, isMain);
  };

  let activation;
  try {
    delete require.cache[extensionPath];
    activation = require('../source/extension').activate({ subscriptions });
    assert.equal(await waitFor(() => messages.length >= 1), true);
    assert.equal(await waitFor(() => messages.length >= 2), true,
      'the second turn should be presented before the first notification is selected');
    assert.deepEqual(messages, ['Codex 回合已結束，請查看對話結果。（通知 1）', 'Codex 回合已結束，請查看對話結果。（通知 2）']);
    await new Promise((resolve) => setTimeout(resolve, 2200));
    assert.equal(messages.length, 2, 'the next poll must not show either turn twice');
    assert.deepEqual(focusCalls, []);
    resolveFirst('切換至此 session terminal');
    await activation;
    assert.equal(await waitFor(() => focusCalls.length === 2), true);
    assert.deepEqual(focusCalls, ['window', 'terminal']);
    assert.equal(await waitFor(() => paths.every((eventPath) => !fs.existsSync(eventPath))), true);
  } finally {
    resolveFirst(undefined);
    if (activation) await activation.catch(() => {});
    for (const subscription of subscriptions) subscription.dispose();
    delete require.cache[extensionPath];
    matcher.findMatchingTerminal = originalMatcher;
    Module._load = originalLoad;
    if (previousRoot === undefined) delete process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT;
    else process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT = previousRoot;
    for (const eventPath of paths) {
      if (fs.existsSync(eventPath)) fs.unlinkSync(eventPath);
      if (fs.existsSync(`${eventPath}.reminded`)) fs.unlinkSync(`${eventPath}.reminded`);
    }
    fs.rmdirSync(pendingRoot);
    fs.rmdirSync(dataRoot);
  }
});
