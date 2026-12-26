const fs = require('fs');
const os = require('os');
const path = require('path');
const { fileURLToPath } = require('url');

const MAX_COUNT_BYTES = 10 * 1024 * 1024;
const EDIT_NEEDLES = ['write', 'edit', 'create', 'insert', 'multi_edit', 'notebookedit', 'patch', 'replace', 'str_replace', 'update'];
const GLOB_CHARS = /[*?[\]{}]/;

const newlines = (text) => (typeof text === 'string' ? text.replace(/\r\n/g, '\n').split('\n').length - 1 : 0);

function countLines(text) {
  if (typeof text !== 'string' || text.length === 0) return 0;
  const normalized = text.replace(/\r\n/g, '\n');
  return newlines(normalized) + (normalized.endsWith('\n') ? 0 : 1);
}

function readFileLineCount(file) {
  try {
    if (!file || typeof file !== 'string') return 0;
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_COUNT_BYTES) return 0;
    return countLines(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error && error.code === 'ENOENT') return 0;
    return 0;
  }
}

function resolveFile(cwd, file, home = os.homedir()) {
  let name = String(file || '').trim();
  if (!name) return '';
  if (name.startsWith('file://')) {
    try {
      name = fileURLToPath(name);
    } catch (_) {
      return '';
    }
  }
  if (name.startsWith('~/') || name.startsWith('~\\')) {
    name = path.join(home, name.slice(2));
  }
  if (path.isAbsolute(name) || !cwd) return path.normalize(name);
  return path.resolve(cwd, name);
}

function isInsideDir(file, dir) {
  if (!file || !dir) return false;
  const normalFile = path.resolve(file);
  const normalDir = path.resolve(dir);
  const rel = path.relative(normalDir, normalFile);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// Command Code stores plans, sessions, config, mods, and file backups under
// ~/.commandcode/, and per-session temp files in scratchpads.
function isAppFile(file, home = os.homedir(), env = process.env) {
  if (!file || typeof file !== 'string') return false;
  if (isInsideDir(file, path.join(home, '.commandcode'))) return true;
  if (env && env.COMMANDCODE_SCRATCHPAD && isInsideDir(file, env.COMMANDCODE_SCRATCHPAD)) return true;
  if (env && env.COMMANDCODE_SCRATCHPAD_BASE && isInsideDir(file, env.COMMANDCODE_SCRATCHPAD_BASE)) return true;
  const normalized = path.normalize(file);
  return /[\\/]commandcode-[^\\/]+[\\/].*[\\/]scratchpad([\\/]|$)/i.test(normalized);
}

function isFileEditToolName(toolName) {
  const name = String(toolName || '').toLowerCase();
  if (!name) return false;
  return EDIT_NEEDLES.some((needle) => name.includes(needle));
}

function isFileReadToolName(toolName) {
  const name = String(toolName || '').toLowerCase();
  if (!name) return false;
  return name === 'read' || name === 'read_file' || name === 'read_multiple_files' || name.includes('read_file') || name.includes('view_file');
}

function extractFilePaths(toolName, toolInput, cwd, home = os.homedir()) {
  if (!toolInput || typeof toolInput !== 'object') return [];
  const raw = [];
  const single =
    toolInput.file_path ||
    toolInput.absolute_path ||
    toolInput.filePath ||
    toolInput.path ||
    toolInput.target_file ||
    toolInput.filename;
  if (typeof single === 'string' && single.trim()) raw.push(single);

  if (isFileReadToolName(toolName) && Array.isArray(toolInput.paths)) {
    for (const entry of toolInput.paths) {
      if (typeof entry === 'string' && entry.trim()) raw.push(entry);
    }
  }

  const seen = new Set();
  const resolved = [];
  for (const candidate of raw) {
    if (GLOB_CHARS.test(candidate)) continue;
    const full = resolveFile(cwd, candidate, home);
    if (!full) continue;
    const key = process.platform === 'win32' ? full.toLowerCase() : full;
    if (seen.has(key)) continue;
    seen.add(key);
    resolved.push(full);
  }
  return resolved;
}

function getEditPair(obj) {
  if (!obj || typeof obj !== 'object') return undefined;
  if (typeof obj.old_value === 'string' || typeof obj.new_value === 'string') {
    return { oldText: obj.old_value || '', newText: obj.new_value || '' };
  }
  if (typeof obj.old_string === 'string' || typeof obj.new_string === 'string') {
    return { oldText: obj.old_string || '', newText: obj.new_string || '' };
  }
  if (typeof obj.oldString === 'string' || typeof obj.newString === 'string') {
    return { oldText: obj.oldString || '', newText: obj.newString || '' };
  }
  if (typeof obj.old_str === 'string' || typeof obj.new_str === 'string') {
    return { oldText: obj.old_str || '', newText: obj.new_str || '' };
  }
  return undefined;
}

function computeNetLines(toolName, toolInput, options = {}) {
  const { beforeLines, afterLines } = options;
  if (typeof beforeLines === 'number' && typeof afterLines === 'number') {
    return afterLines - beforeLines;
  }

  if (!toolInput || typeof toolInput !== 'object') return 0;
  const name = String(toolName || '').toLowerCase();

  const pair = getEditPair(toolInput);
  if (pair) {
    if (pair.oldText === '') return countLines(pair.newText);
    const delta = newlines(pair.newText) - newlines(pair.oldText);
    const count = Number.isInteger(toolInput.replacement_count) && toolInput.replacement_count > 0 ? toolInput.replacement_count : 1;
    return delta * count;
  }

  if (Array.isArray(toolInput.edits)) {
    return toolInput.edits.reduce((sum, edit) => sum + computeNetLines(name, edit), 0);
  }

  if (name.includes('write') || name.includes('create')) {
    const content = toolInput.content ?? toolInput.file_text ?? toolInput.text;
    if (typeof content === 'string') {
      return countLines(content) - (typeof beforeLines === 'number' ? beforeLines : 0);
    }
  }
  return 0;
}

function extractToolEvent(input, home = os.homedir()) {
  if (!input || typeof input !== 'object') return undefined;
  const toolName = String(
    input.toolName ||
      input.tool_name ||
      input.name ||
      (input.tool && input.tool.name) ||
      (input.tool_call && input.tool_call.name) ||
      '',
  );
  const toolInput =
    (input.tool_input && typeof input.tool_input === 'object' && input.tool_input) ||
    (input.toolInput && typeof input.toolInput === 'object' && input.toolInput) ||
    (input.input && typeof input.input === 'object' && input.input) ||
    {};

  const isWrite = isFileEditToolName(toolName);
  const isRead = !isWrite && isFileReadToolName(toolName);
  if (!isWrite && !isRead) return undefined;

  const cwd = input.cwd || input.projectFolder || '';
  const files = extractFilePaths(toolName, toolInput, cwd, home);
  if (!files.length) return undefined;

  return {
    toolName,
    toolInput,
    cwd,
    isWrite,
    isRead,
    files,
    file: files[0],
  };
}

module.exports = {
  computeNetLines,
  countLines,
  extractFilePaths,
  extractToolEvent,
  isAppFile,
  isFileEditToolName,
  isFileReadToolName,
  readFileLineCount,
  resolveFile,
};
