#!/usr/bin/env node

const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  computeNetLines,
  extractToolEvent,
  isAppFile,
  isFileEditToolName,
  readFileLineCount,
} = require('../lib/edits');
const {
  PLUGIN_NAME,
  buildPluginUserAgent,
  detectSurface,
  ensureWakatimeCli,
  getCommandCodeVersion,
  getHomeDirectory,
  getPluginTempDir,
  getSetting,
  log,
  logException,
  randomString,
  sendHeartbeat,
} = require('../lib/wakatime');

const READ_RATE_LIMIT_MS = 120000;
const FAILED_RESPONSE_RE = /^(?:error|failed|permission denied|refused)\b/i;

main().catch((error) => {
  logException('ERROR', error);
  process.exit(0);
});

async function main() {
  if (process.argv.includes('--background')) {
    launchBackground();
    return;
  }

  const receivedAt = getReceivedAt();
  const input = readInput();
  if (!input) return;

  if (getSetting('settings', 'debug') === 'true') {
    log('DEBUG', JSON.stringify(input, null, 2));
  }

  const eventName = normalizeEventName(getEventName(input));

  if (eventName === 'preToolUse') {
    saveLineCount(input);
    return;
  }

  if (eventName === 'sessionStart') {
    await ensureWakatimeCli({ checkLatest: true });
    return;
  }

  if (eventName === 'postToolUse') {
    await handlePostToolUse(input, receivedAt);
  }
}

function getEventName(input) {
  return input.hook_event_name || input.hookEventName || input.eventName || input.event || '';
}

function normalizeEventName(eventName) {
  const names = {
    PreToolUse: 'preToolUse',
    PostToolUse: 'postToolUse',
    SessionStart: 'sessionStart',
    session_started: 'sessionStart',
    Stop: 'stop',
    UserPromptSubmit: 'userPromptSubmitted',
    userPromptSubmit: 'userPromptSubmitted',
  };
  return names[eventName] || eventName;
}

function toolFailed(response) {
  if (response === undefined || response === null) return false;
  if (typeof response === 'object') {
    return response.isError === true || Boolean(response.error);
  }
  if (typeof response === 'string') {
    const trimmed = response.trim();
    if (!trimmed) return false;
    return FAILED_RESPONSE_RE.test(trimmed);
  }
  return false;
}

async function handlePostToolUse(input, receivedAt) {
  const home = getHomeDirectory();
  const event = extractToolEvent(input, home);
  if (!event) return;

  const before = event.isWrite ? takeLineCount(input, event.file) : undefined;

  if (toolFailed(input.tool_response)) {
    log('DEBUG', `Skipping failed tool call: ${event.toolName} ${event.file}`);
    return;
  }

  const files = event.files.filter((file) => !isAppFile(file, home));
  if (!files.length) return;

  const cliPath = await ensureWakatimeCli({ checkLatest: false });
  const surface = detectSurface(input);
  const commandCodeVersion = await getCommandCodeVersion({ surface });
  const { model, effort } = readModelInfo(input);
  const plugin = buildPluginUserAgent({
    model,
    effort,
    surface,
    commandCodeVersion,
  });

  if (event.isWrite) {
    const file = files[0];
    const after = readFileLineCount(file);
    const lines = computeNetLines(event.toolName, event.toolInput, {
      beforeLines: before,
      afterLines: after,
    });
    log('DEBUG', `Edit lines: ${lines} (${file})`);
    await sendHeartbeat({ cliPath, file, timeMs: receivedAt, cwd: event.cwd, isWrite: true, lines, plugin });
    return;
  }

  for (const file of files) {
    if (!shouldSendRead(file, receivedAt)) continue;
    await sendHeartbeat({ cliPath, file, timeMs: receivedAt, cwd: event.cwd, isWrite: false, lines: 0, plugin });
    break;
  }
}

function readModelInfo(input) {
  let model = input.model || (input.meta && input.meta.model) || '';
  let effort = input.effort || (input.meta && input.meta.effort) || '';

  if ((!model || !effort) && typeof input.transcript_path === 'string' && input.transcript_path.endsWith('.jsonl')) {
    const metaPath = `${input.transcript_path.slice(0, -'.jsonl'.length)}.meta.json`;
    try {
      if (fs.existsSync(metaPath)) {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        if (!model && typeof meta.model === 'string') model = meta.model;
        if (!effort && typeof meta.effort === 'string') effort = meta.effort;
      }
    } catch (_) {}
  }

  return { model, effort };
}

function saveLineCount(input) {
  try {
    const home = getHomeDirectory();
    const event = extractToolEvent(input, home);
    if (!event || !isFileEditToolName(event.toolName) || isAppFile(event.file, home)) return;
    if (!fs.existsSync(event.file)) return;

    const countFile = getCountFile(input, event.file);
    fs.mkdirSync(path.dirname(countFile), { recursive: true });
    removeOldCounts(path.dirname(countFile));
    fs.writeFileSync(countFile, String(readFileLineCount(event.file)));
  } catch (error) {
    logException('WARN', error);
  }
}

function takeLineCount(input, file) {
  try {
    const countFile = getCountFile(input, file);
    if (!fs.existsSync(countFile)) return undefined;
    const count = Number(fs.readFileSync(countFile, 'utf8'));
    fs.unlinkSync(countFile);
    return Number.isFinite(count) ? count : undefined;
  } catch (_) {
    return undefined;
  }
}

function getCountFile(input, file) {
  const key = JSON.stringify([input.session_id || '', input.tool_use_id || file || '']);
  const name = crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
  return path.join(os.tmpdir(), PLUGIN_NAME, name);
}

function removeOldCounts(folder) {
  try {
    for (const name of fs.readdirSync(folder)) {
      const file = path.join(folder, name);
      if (Date.now() - fs.statSync(file).mtimeMs > 24 * 60 * 60 * 1000) fs.unlinkSync(file);
    }
  } catch (_) {}
}

function shouldSendRead(file, now) {
  try {
    const stateFile = path.join(getPluginTempDir(), '..', 'read-state.json');
    let state = {};
    try {
      if (fs.existsSync(stateFile)) state = JSON.parse(fs.readFileSync(stateFile, 'utf8')) || {};
    } catch (_) {}

    const key = process.platform === 'win32' ? path.normalize(file).toLowerCase() : path.normalize(file);
    const prev = state[key];
    if (typeof prev === 'number' && now - prev < READ_RATE_LIMIT_MS) return false;

    state[key] = now;
    // Prune stale entries older than 1 hour.
    for (const [k, ts] of Object.entries(state)) {
      if (typeof ts !== 'number' || now - ts > 3600000) delete state[k];
    }

    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(state));
    return true;
  } catch (_) {
    return true;
  }
}

function launchBackground() {
  try {
    const stdin = fs.readFileSync(0);
    if (!stdin.length || !stdin.toString('utf8').trim()) return;

    const tempDir = getPluginTempDir();
    fs.mkdirSync(tempDir, { recursive: true });

    const inputFile = path.join(tempDir, `hook-${Date.now()}-${process.pid}-${randomString()}.json`);
    fs.writeFileSync(inputFile, stdin);

    const child = childProcess.spawn(process.execPath, [__filename, inputFile], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: process.env,
    });
    child.unref();
  } catch (error) {
    logException('WARN', error);
  }
}

// The background file name holds the time the hook ran.
function getReceivedAt() {
  const match = path.basename(process.argv[2] || '').match(/^hook-(\d{13})-/);
  return match ? Number(match[1]) : Date.now();
}

function readInput() {
  const inputFile = process.argv.find((arg, index) => index > 1 && !arg.startsWith('--'));
  try {
    const raw = inputFile ? fs.readFileSync(inputFile, 'utf8') : fs.readFileSync(0, 'utf8');
    if (inputFile) {
      try {
        fs.unlinkSync(inputFile);
      } catch (_) {}
    }
    if (!raw.trim()) return undefined;
    return JSON.parse(raw);
  } catch (error) {
    logException('WARN', error);
    return undefined;
  }
}
