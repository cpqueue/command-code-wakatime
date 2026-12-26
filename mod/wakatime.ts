import { createRequire } from 'node:module';
import * as path from 'node:path';

const require = createRequire(import.meta.url);

const {
  computeNetLines,
  extractToolEvent,
  isAppFile,
  isFileEditToolName,
  readFileLineCount,
} = require('../lib/edits.js');
const { modelToken } = require('../lib/model.js');
const {
  PLUGIN_NAME,
  VERSION,
  buildPluginUserAgent,
  createRateLimiter,
  describeRuntime,
  detectSurface,
  ensureWakatimeCli,
  getCommandCodeVersion,
  getHomeDirectory,
  getWakatimeDir,
  log,
  logException,
  sendHeartbeat,
} = require('../lib/wakatime.js');

interface ModHooks {
  onSessionStart?: (params: { source: string }) => void | Promise<void>;
  onSessionEnd?: (params: { reason: string }) => void | Promise<void>;
  beforeToolCall?: (params: {
    toolCallId: string;
    toolName: string;
    input: Record<string, unknown>;
  }) => undefined | Promise<undefined>;
  afterToolCall?: (params: {
    toolCallId: string;
    toolName: string;
    input: Record<string, unknown>;
    result?: unknown;
    isError?: boolean;
  }) => undefined | Promise<undefined>;
}

interface ModApi {
  name?: string;
  cwd?: string;
  hooks: (hooks: ModHooks) => unknown;
  on: (event: string, handler: (event: Record<string, unknown>) => void) => unknown;
  addCommand: (command: {
    name: string;
    description?: string;
    handler: () => { message?: string; prompt?: string } | void;
  }) => unknown;
  getModel?: () => string | undefined;
  getEffort?: () => string | undefined;
}

const READ_RATE_LIMIT_MS = 120_000;

export default function (cmd: ModApi): void {
  const beforeLines = new Map<string, number>();
  const readLimiter = createRateLimiter(READ_RATE_LIMIT_MS);
  const pending = new Set<Promise<void>>();
  let queue: Promise<void> = Promise.resolve();
  const stats = { heartbeats: 0, netLines: 0, lastFile: '' };

  let activeModel: string | undefined;
  let cliPromise: Promise<string> | undefined;

  const getCli = (checkLatest: boolean): Promise<string> => {
    if (checkLatest || !cliPromise) {
      cliPromise = ensureWakatimeCli({ checkLatest }).catch((error: unknown) => {
        cliPromise = undefined;
        throw error;
      });
    }
    return cliPromise;
  };

  const track = (promise: Promise<void>): void => {
    pending.add(promise);
    promise
      .catch((error: unknown) => logException('WARN', error))
      .finally(() => {
        pending.delete(promise);
      });
  };

  const dispatchHeartbeat = (params: {
    file: string;
    timeMs: number;
    cwd: string;
    isWrite: boolean;
    lines: number;
    model: string;
    effort: string;
  }): void => {
    stats.heartbeats += 1;
    stats.lastFile = params.file;
    if (params.isWrite) stats.netLines += params.lines;

    const job = queue.then(async () => {
      const cliPath = await getCli(false);
      const surface = detectSurface();
      const commandCodeVersion = await getCommandCodeVersion({ surface });
      const plugin = buildPluginUserAgent({
        model: params.model,
        effort: params.effort,
        surface,
        commandCodeVersion,
      });
      await sendHeartbeat({
        cliPath,
        file: params.file,
        timeMs: params.timeMs,
        cwd: params.cwd,
        isWrite: params.isWrite,
        lines: params.lines,
        plugin,
      });
    });
    queue = job.catch(() => undefined);
    track(job);
  };

  cmd.on('model_request_end', (event) => {
    if (event && typeof event.model === 'string' && event.model) {
      activeModel = event.model;
    }
  });

  cmd.hooks({
    onSessionStart({ source }) {
      log('DEBUG', `Session start (${source}): ${describeRuntime()}`);
      if (source !== 'reload') {
        track(getCli(true).then(() => undefined));
      }
    },

    onSessionEnd() {
      beforeLines.clear();
    },

    beforeToolCall({ toolCallId, toolName, input }) {
      if (!isFileEditToolName(toolName)) return undefined;
      const cwd = cmd.cwd || process.cwd();
      const event = extractToolEvent({ toolName, input, cwd }, getHomeDirectory());
      if (!event || isAppFile(event.file, getHomeDirectory())) return undefined;
      beforeLines.set(toolCallId, readFileLineCount(event.file));
      return undefined;
    },

    afterToolCall({ toolCallId, toolName, input, isError }) {
      const before = beforeLines.get(toolCallId);
      beforeLines.delete(toolCallId);

      if (isError) {
        log('DEBUG', `Skipping failed tool call: ${toolName}`);
        return undefined;
      }

      const cwd = cmd.cwd || process.cwd();
      const home = getHomeDirectory();
      const event = extractToolEvent({ toolName, input, cwd }, home);
      if (!event) return undefined;

      const files = event.files.filter((file: string) => !isAppFile(file, home));
      if (!files.length) return undefined;

      const receivedAt = Date.now();
      const model = activeModel || (cmd.getModel ? cmd.getModel() : '') || '';
      const effort = (cmd.getEffort ? cmd.getEffort() : '') || '';

      if (event.isWrite) {
        const file = files[0];
        const after = readFileLineCount(file);
        const lines = computeNetLines(toolName, input, {
          beforeLines: before,
          afterLines: after,
        });
        log('DEBUG', `Edit lines: ${lines} (${file})`);
        dispatchHeartbeat({ file, timeMs: receivedAt, cwd, isWrite: true, lines, model, effort });
        return undefined;
      }

      for (const file of files) {
        if (!readLimiter.shouldSend(file, receivedAt)) continue;
        dispatchHeartbeat({ file, timeMs: receivedAt, cwd, isWrite: false, lines: 0, model, effort });
        break;
      }
      return undefined;
    },
  });

  cmd.addCommand({
    name: 'wakatime',
    description: 'Show WakaTime tracking status for this session',
    handler: () => {
      const model = activeModel || (cmd.getModel ? cmd.getModel() : '') || '';
      const effort = (cmd.getEffort ? cmd.getEffort() : '') || '';
      const token = modelToken(model, effort) || 'unknown';
      const logPath = path.join(getWakatimeDir(), 'command-code.log');
      const lines = [
        `${PLUGIN_NAME} v${VERSION}`,
        `model: ${token}`,
        `heartbeats: ${stats.heartbeats}`,
        `net AI lines: ${stats.netLines}`,
        `last file: ${stats.lastFile || 'none'}`,
        `log: ${logPath}`,
      ];
      return { message: lines.join('\n') };
    },
  });

  // Expose an internal settle hook for deterministic tests.
  cmd.on('__wakatime_flush', (event) => {
    if (event && typeof event.resolve === 'function') {
      Promise.allSettled([...pending]).then(() => (event.resolve as () => void)());
    }
  });
}
