const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { spawnSync } = childProcess;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const {
  computeNetLines,
  countLines,
  extractFilePaths,
  extractToolEvent,
  isAppFile,
} = require('../lib/edits');
const { modelToken } = require('../lib/model');
const { describeRuntime, detectSurface, getCommandCodeVersion } = require('../lib/wakatime');

const ROOT = path.resolve(__dirname, '..');
const HOOK_BIN = path.join(ROOT, 'bin', 'command-code-wakatime.js');
const MOD_FILE = path.join(ROOT, 'mod', 'wakatime.ts');
const STUB = path.join(__dirname, 'stub.js');

const argValue = (args, name) => args[args.indexOf(name) + 1];

function makeTempHome(prefix) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const wakatime = path.join(home, '.wakatime');
  fs.mkdirSync(wakatime, { recursive: true });
  const system = { win32: 'windows' }[process.platform] || process.platform;
  const machine = { x64: 'amd64', ia32: '386' }[process.arch] || process.arch;
  const cliName = `wakatime-cli-${system}-${machine}${process.platform === 'win32' ? '.exe' : ''}`;
  fs.writeFileSync(path.join(wakatime, cliName), '');
  return home;
}

test('modelToken formats GPT, Gemini, Claude, and open models', () => {
  assert.equal(modelToken('gpt-6.3-astra', 'high'), 'astra/6.3-high');
  assert.equal(modelToken('gemini-4-helium'), 'helium/4');
  assert.equal(modelToken('Gemini 4 Neon (High)'), 'neon/4-high');
  assert.equal(modelToken('claude-sonnet-4-5', 'medium'), 'sonnet/4-5-medium');
  assert.equal(modelToken('Claude Sonnet 5.5 (High)'), 'sonnet/5.5-high');
  assert.equal(modelToken('deepseek/deepseek-v4.1-flash'), 'deepseek/4.1-flash');
  assert.equal(modelToken('qwen3-coder'), 'qwen/3-coder');
  assert.equal(modelToken('mimo-v2.6-pro', 'off'), 'mimo/2.6-pro');
  assert.equal(modelToken('ergo-1.0', 'none'), 'ergo/1.0');
  assert.equal(modelToken('glm-4.7'), 'glm/4.7');
  assert.equal(modelToken('moonshotai/Kimi-K3.1-Pro'), 'kimi/k3.1-pro');
  assert.equal(modelToken('MiniMaxAI/MiniMax-M2.7'), 'minimax/m2.7');
  assert.equal(modelToken('google/gemini-helium'), 'helium/latest');
  assert.equal(modelToken('meta/muse-ember-1.1'), 'ember/1.1');
  assert.equal(modelToken('meta/muse-ember'), 'ember/latest');
  assert.equal(modelToken('mistral/mistral-large-4'), 'mistral/large-4');
  assert.equal(modelToken('mistral/mistral-5-flash', 'low'), 'mistral/5-flash-low');
  assert.equal(modelToken('tencent/hy4-flash'), 'hy/4-flash');
  assert.equal(modelToken('recursive/flint-v1.1:free'), 'flint/1.1');
  assert.equal(modelToken('claude-sonnet-5-5-high', 'high'), 'sonnet/5-5-high');
  assert.equal(modelToken('x --key y'), '');
  assert.equal(modelToken(undefined), '');
});

test('detectSurface distinguishes cli, desktop, and acp', () => {
  assert.equal(detectSurface({}, { argv: ['node', 'cmdc'], env: {}, versions: {} }), 'cli');
  assert.equal(detectSurface({}, { argv: ['node', 'cmdc', '--rpc'], env: {}, versions: {} }), 'desktop');
  assert.equal(detectSurface({}, { argv: ['node', 'cmdc', 'acp'], env: {}, versions: {} }), 'acp');
  assert.equal(detectSurface({}, { argv: ['node', 'cmdc'], env: { ELECTRON_RUN_AS_NODE: '1' }, versions: {} }), 'desktop');
  assert.equal(detectSurface({}, { argv: ['node', 'cmdc'], env: { COMMAND_CODE_SURFACE: 'desktop' }, versions: {} }), 'desktop');
  assert.equal(detectSurface({}, { argv: ['node', 'cmdc'], env: { COMMANDCODE_DESKTOP_VERSION: '0.12.3' }, versions: {} }), 'desktop');
  assert.equal(detectSurface({}, { argv: ['node', 'cmdc'], env: { COMMANDCODE_DESKTOP_USER_DATA: 'C:\\data' }, versions: {} }), 'desktop');

  const desc = describeRuntime({
    argv: ['node', 'cmdc', '--rpc', 'secret prompt text'],
    env: { COMMAND_CODE_API_KEY: 'super-secret', TERM_PROGRAM: 'vscode' },
    isTTY: false,
  });
  assert.match(desc, /surface=desktop/);
  assert.match(desc, /--rpc/);
  assert.match(desc, /COMMAND_CODE_API_KEY/);
  assert.equal(desc.includes('super-secret'), false);
  assert.equal(desc.includes('secret prompt text'), false);
});

test('getCommandCodeVersion reads version from command-code package.json', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmd-ver-'));
  const origVersion = process.env.COMMAND_CODE_VERSION;
  const origVersion2 = process.env.COMMANDCODE_VERSION;
  try {
    delete process.env.COMMAND_CODE_VERSION;
    delete process.env.COMMANDCODE_VERSION;
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'command-code', version: '1.100.3' }));
    fs.mkdirSync(path.join(dir, 'dist'));
    const entry = path.join(dir, 'dist', 'index.mjs');
    fs.writeFileSync(entry, '');
    assert.equal(await getCommandCodeVersion({ entryPath: entry, env: {} }), '1.100.3');
    assert.equal(await getCommandCodeVersion({ env: { COMMANDCODE_DESKTOP_VERSION: 'v0.12.3' } }), '0.12.3');
    assert.equal(
      await getCommandCodeVersion({
        entryPath: entry,
        surface: 'desktop',
        env: { COMMANDCODE_DESKTOP_VERSION: 'bad version with spaces', COMMAND_CODE_VERSION: '1.100.3' },
      }),
      '1.100.3',
    );
  } finally {
    if (origVersion !== undefined) process.env.COMMAND_CODE_VERSION = origVersion;
    if (origVersion2 !== undefined) process.env.COMMANDCODE_VERSION = origVersion2;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('countLines and computeNetLines handle disk deltas, edit aliases, and writes', () => {
  assert.equal(countLines(''), 0);
  assert.equal(countLines('a'), 1);
  assert.equal(countLines('a\n'), 1);
  assert.equal(countLines('a\r\nb\r\nc'), 3);

  // Disk-measured exact delta overrides payload text.
  assert.equal(
    computeNetLines('edit_file', { old_string: 'a', new_string: 'b' }, { beforeLines: 10, afterLines: 14 }),
    4,
  );
  // Payload fallbacks.
  assert.equal(computeNetLines('edit_file', { old_value: 'a\nb\n', new_value: 'a\nb\nc\nd\n' }), 2);
  assert.equal(computeNetLines('edit_file', { old_string: 'a\n', new_string: 'a\nb\n', replacement_count: 3 }), 3);
  assert.equal(computeNetLines('edit_file', { old_string: '', new_string: 'one\ntwo\n' }), 2);
  assert.equal(computeNetLines('write_file', { content: 'a\nb\nc\n' }, { beforeLines: 5 }), -2);
  assert.equal(
    computeNetLines('multi_edit', {
      edits: [
        { old_string: 'a\n', new_string: 'a\nb\n' },
        { old_string: 'x\ny\nz\n', new_string: 'x\n' },
      ],
    }),
    -1,
  );
});

test('extractFilePaths and isAppFile handle read/edit payloads and internal paths', () => {
  const cwd = path.resolve('repo');
  const readPaths = extractFilePaths(
    'read_file',
    {
      absolute_path: 'README.md',
      paths: ['src/index.ts', 'src/**/*.test.ts', 'README.md'],
    },
    cwd,
  );
  assert.deepEqual(readPaths, [path.join(cwd, 'README.md'), path.join(cwd, 'src', 'index.ts')]);

  const home = path.resolve('home');
  assert.equal(isAppFile(path.join(home, '.commandcode', 'plans', 'plan.md'), home, {}), true);
  assert.equal(isAppFile(path.join('/tmp', 'commandcode-1000', 'repo', 'sid', 'scratchpad', 'note.md'), home, {}), true);
  assert.equal(isAppFile(path.join(home, 'projects', 'app.ts'), home, {}), false);

  assert.equal(extractToolEvent({ tool_name: 'shell_command', tool_input: { command: 'ls' } }), undefined);
});

test('mod tracks writes, overwrites, replace_all, reads (rate-limited), errors, and /wakatime', async () => {
  const home = makeTempHome('cmd-wakatime-mod-');
  const origExecFile = childProcess.execFile;
  const origEnv = { ...process.env };
  const recorded = [];
  let modFactory;

  try {
    childProcess.execFile = (_file, args, _options, callback) => {
      recorded.push(args);
      callback(null, 'v0.0.0', '');
    };
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    process.env.WAKATIME_HOME = home;
    process.env.COMMAND_CODE_VERSION = '1.100.3';

    modFactory = (await import(pathToFileURL(MOD_FILE).href)).default;

    const project = path.join(home, 'project');
    fs.mkdirSync(project, { recursive: true });
    const file = path.join(project, 'app.ts');
    const readme = path.join(project, 'README.md');
    const planFile = path.join(home, '.commandcode', 'plans', 'draft.md');
    fs.mkdirSync(path.dirname(planFile), { recursive: true });
    fs.writeFileSync(readme, 'hello\n');

    const listeners = new Map();
    const commands = new Map();
    let hooks = {};
    let currentModel = 'deepseek/deepseek-v4.1-flash';

    const api = {
      name: 'command-code-wakatime',
      cwd: project,
      hooks: (h) => {
        hooks = h;
      },
      on: (event, fn) => {
        listeners.set(event, fn);
      },
      addCommand: (cmd) => {
        commands.set(cmd.name, cmd);
      },
      getModel: () => currentModel,
      getEffort: () => 'high',
    };

    modFactory(api);
    listeners.get('model_request_end')({ model: 'deepseek/deepseek-v4.1-flash' });

    const flush = () =>
      new Promise((resolve) => {
        listeners.get('__wakatime_flush')({ resolve });
      });

    // 1. Create new file (3 lines).
    hooks.beforeToolCall({ toolCallId: '1', toolName: 'write_file', input: { file_path: file, content: 'a\nb\nc\n' } });
    fs.writeFileSync(file, 'a\nb\nc\n');
    hooks.afterToolCall({ toolCallId: '1', toolName: 'write_file', input: { file_path: file, content: 'a\nb\nc\n' }, isError: false });

    // 2. Overwrite with 5 lines -> net +2.
    hooks.beforeToolCall({ toolCallId: '2', toolName: 'write_file', input: { file_path: file, content: 'a\nb\nc\nd\ne\n' } });
    fs.writeFileSync(file, 'a\nb\nc\nd\ne\n');
    hooks.afterToolCall({ toolCallId: '2', toolName: 'write_file', input: { file_path: file, content: 'a\nb\nc\nd\ne\n' }, isError: false });

    // 3. Edit with replace_all (disk grows by 3 lines -> net +3).
    hooks.beforeToolCall({ toolCallId: '3', toolName: 'edit_file', input: { file_path: file, old_string: 'x', new_string: 'x\ny', replace_all: true } });
    fs.writeFileSync(file, 'a\nb\nc\nd\ne\nf\ng\nh\n');
    hooks.afterToolCall({ toolCallId: '3', toolName: 'edit_file', input: { file_path: file, old_string: 'x', new_string: 'x\ny', replace_all: true }, isError: false });

    // 4. Failed edit is skipped.
    hooks.beforeToolCall({ toolCallId: '4', toolName: 'edit_file', input: { file_path: file, old_string: 'a', new_string: 'a\nz\n' } });
    hooks.afterToolCall({ toolCallId: '4', toolName: 'edit_file', input: { file_path: file, old_string: 'a', new_string: 'a\nz\n' }, isError: true });

    // 5. Internal ~/.commandcode/plans file is skipped.
    hooks.beforeToolCall({ toolCallId: '5', toolName: 'write_file', input: { file_path: planFile, content: 'plan\n' } });
    fs.writeFileSync(planFile, 'plan\n');
    hooks.afterToolCall({ toolCallId: '5', toolName: 'write_file', input: { file_path: planFile, content: 'plan\n' }, isError: false });

    // 6. Read same file twice -> rate-limited to 1 heartbeat.
    hooks.afterToolCall({ toolCallId: '6', toolName: 'read_file', input: { file_path: readme }, isError: false });
    hooks.afterToolCall({ toolCallId: '7', toolName: 'read_file', input: { file_path: readme }, isError: false });

    await flush();

    const heartbeats = recorded.filter((args) => args.includes('--entity'));
    assert.equal(heartbeats.length, 4);

    assert.equal(argValue(heartbeats[0], '--entity'), file);
    assert.equal(argValue(heartbeats[0], '--ai-line-changes'), '3');
    assert.match(argValue(heartbeats[0], '--plugin'), /^deepseek\/4\.1-flash-high command-code-cli\/1\.100\.3 command-code-wakatime\/\d/);

    assert.equal(argValue(heartbeats[1], '--ai-line-changes'), '2');
    assert.equal(argValue(heartbeats[2], '--ai-line-changes'), '3');

    assert.equal(argValue(heartbeats[3], '--entity'), readme);
    assert.equal(heartbeats[3].includes('--write'), false);

    const status = commands.get('wakatime').handler();
    assert.match(status.message, /model: deepseek\/4\.1-flash-high/);
    assert.match(status.message, /heartbeats: 4/);
    assert.match(status.message, /net AI lines: 8/);
  } finally {
    childProcess.execFile = origExecFile;
    process.env = origEnv;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('mod serializes heartbeats and caps multi-file read batches to one heartbeat', async () => {
  const home = makeTempHome('cmd-wakatime-serial-');
  const origExecFile = childProcess.execFile;
  const origEnv = { ...process.env };
  const recorded = [];
  let inFlight = 0;
  let maxInFlight = 0;

  try {
    childProcess.execFile = (_file, args, _options, callback) => {
      recorded.push(args);
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      setTimeout(() => {
        inFlight -= 1;
        callback(null, 'v0.0.0', '');
      }, 15);
    };
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    process.env.WAKATIME_HOME = home;
    process.env.COMMAND_CODE_VERSION = '1.100.3';

    const modFactory = (await import(pathToFileURL(MOD_FILE).href)).default;
    const project = path.join(home, 'project');
    fs.mkdirSync(project, { recursive: true });
    const fileA = path.join(project, 'a.py');
    const fileB = path.join(project, 'b.py');
    const fileC = path.join(project, 'c.py');
    fs.writeFileSync(fileA, 'a\n');
    fs.writeFileSync(fileB, 'b\n');
    fs.writeFileSync(fileC, 'c\n');

    const listeners = new Map();
    let hooks = {};
    modFactory({
      name: 'command-code-wakatime',
      cwd: project,
      hooks: (h) => {
        hooks = h;
      },
      on: (event, fn) => {
        listeners.set(event, fn);
      },
      addCommand: () => {},
      getModel: () => 'meta/muse-ember-1.1',
      getEffort: () => 'medium',
    });

    const flush = () =>
      new Promise((resolve) => {
        listeners.get('__wakatime_flush')({ resolve });
      });

    // Back-to-back writes must serialize wakatime-cli invocations.
    hooks.beforeToolCall({ toolCallId: 'w1', toolName: 'write_file', input: { file_path: fileA, content: 'a\nb\n' } });
    fs.writeFileSync(fileA, 'a\nb\n');
    hooks.afterToolCall({ toolCallId: 'w1', toolName: 'write_file', input: { file_path: fileA, content: 'a\nb\n' }, isError: false });

    hooks.beforeToolCall({ toolCallId: 'w2', toolName: 'write_file', input: { file_path: fileB, content: 'b\nc\n' } });
    fs.writeFileSync(fileB, 'b\nc\n');
    hooks.afterToolCall({ toolCallId: 'w2', toolName: 'write_file', input: { file_path: fileB, content: 'b\nc\n' }, isError: false });

    // Multi-file read batch emits at most one heartbeat.
    hooks.afterToolCall({
      toolCallId: 'r1',
      toolName: 'read_multiple_files',
      input: { paths: [fileA, fileB, fileC] },
      isError: false,
    });

    await flush();

    const heartbeats = recorded.filter((args) => args.includes('--entity'));
    assert.equal(heartbeats.length, 3);
    assert.equal(maxInFlight, 1);
    assert.equal(argValue(heartbeats[2], '--entity'), fileA);
    assert.equal(heartbeats[2].includes('--write'), false);
  } finally {
    childProcess.execFile = origExecFile;
    process.env = origEnv;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

function runHookPair(home, prePayload, postPayload) {
  const calls = path.join(home, 'calls.txt');
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    WAKATIME_HOME: home,
    TMPDIR: home,
    TEMP: home,
    TMP: home,
    STUB_CALLS: calls,
    COMMAND_CODE_VERSION: '1.100.3',
  };

  if (prePayload) {
    const pre = spawnSync(process.execPath, ['--require', STUB, HOOK_BIN], {
      env,
      input: JSON.stringify(prePayload),
      encoding: 'utf8',
    });
    assert.equal(pre.status, 0, pre.stderr);
  }

  const post = spawnSync(process.execPath, ['--require', STUB, HOOK_BIN], {
    env,
    input: JSON.stringify(postPayload),
    encoding: 'utf8',
  });
  assert.equal(post.status, 0, post.stderr);

  if (!fs.existsSync(calls)) return [];
  return fs
    .readFileSync(calls, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((args) => args.includes('--entity'));
}

test('hooks track overwrite delta, old_value/new_value, meta model, reads, and skip failures', () => {
  const home = makeTempHome('cmd-wakatime-hook-');
  try {
    const project = path.join(home, 'project');
    fs.mkdirSync(project, { recursive: true });
    const file = path.join(project, 'main.js');
    const transcript = path.join(home, 'sess.jsonl');
    fs.writeFileSync(path.join(home, 'sess.meta.json'), JSON.stringify({ model: 'qwen3-coder', effort: 'medium' }));
    fs.writeFileSync(file, '1\n2\n3\n4\n');

    // Overwrite 4-line file with 6 lines -> net +2.
    const preWrite = {
      hook_event_name: 'PreToolUse',
      session_id: 's1',
      tool_use_id: 't1',
      tool_name: 'write_file',
      cwd: project,
      transcript_path: transcript,
      tool_input: { file_path: file, content: '1\n2\n3\n4\n5\n6\n' },
    };
    fs.writeFileSync(file, '1\n2\n3\n4\n');
    const preRun = spawnSync(process.execPath, ['--require', STUB, HOOK_BIN], {
      env: { ...process.env, HOME: home, USERPROFILE: home, WAKATIME_HOME: home, TMPDIR: home, TEMP: home, TMP: home, COMMAND_CODE_VERSION: '1.100.3' },
      input: JSON.stringify(preWrite),
      encoding: 'utf8',
    });
    assert.equal(preRun.status, 0, preRun.stderr);
    fs.writeFileSync(file, '1\n2\n3\n4\n5\n6\n');

    const writeCalls = runHookPair(home, null, {
      ...preWrite,
      hook_event_name: 'PostToolUse',
      tool_response: 'Wrote file successfully.',
    });
    assert.equal(writeCalls.length, 1);
    assert.equal(argValue(writeCalls[0], '--ai-line-changes'), '2');
    assert.match(argValue(writeCalls[0], '--plugin'), /^qwen\/3-coder-medium command-code-cli\/1\.100\.3/);

    // Edit with old_value/new_value (no PreToolUse) falls back to payload delta.
    const editCalls = runHookPair(home, null, {
      hook_event_name: 'PostToolUse',
      session_id: 's1',
      tool_use_id: 't2',
      tool_name: 'edit_file',
      cwd: project,
      transcript_path: transcript,
      tool_input: { file_path: file, old_value: 'a\nb\n', new_value: 'a\nb\nc\nd\ne\n' },
      tool_response: 'Edited file.',
    });
    assert.equal(editCalls.length, 2); // includes previous call in calls.txt
    assert.equal(argValue(editCalls[1], '--ai-line-changes'), '3');

    // Failed string tool_response is skipped.
    const failCalls = runHookPair(home, null, {
      hook_event_name: 'PostToolUse',
      session_id: 's1',
      tool_use_id: 't3',
      tool_name: 'edit_file',
      cwd: project,
      tool_input: { file_path: file, old_value: 'a\n', new_value: 'a\nb\n' },
      tool_response: 'Error: old_value not found in file',
    });
    assert.equal(failCalls.length, 2);

    // Read with absolute_path sends non-write heartbeat.
    const readCalls = runHookPair(home, null, {
      hook_event_name: 'PostToolUse',
      session_id: 's1',
      tool_use_id: 't4',
      tool_name: 'read_file',
      cwd: project,
      tool_input: { absolute_path: file },
      tool_response: '1: content',
    });
    assert.equal(readCalls.length, 3);
    assert.equal(readCalls[2].includes('--write'), false);
    assert.equal(argValue(readCalls[2], '--entity'), file);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
