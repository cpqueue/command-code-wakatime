// Loaded before the plugin in tests. Records wakatime-cli calls instead of
// running them, so nothing is sent.
const childProcess = require('child_process');
const fs = require('fs');

childProcess.execFile = (_file, args, _options, callback) => {
  if (process.env.STUB_CALLS) {
    fs.appendFileSync(process.env.STUB_CALLS, `${JSON.stringify(args)}\n`);
  }
  callback(null, 'v0.0.0', '');
};
