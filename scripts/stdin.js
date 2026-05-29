'use strict';

// Read hook/status-line stdin JSON without ever hanging or throwing.
function readStdin(timeoutMs) {
  timeoutMs = timeoutMs || 1500;
  return new Promise((resolve) => {
    let input = '';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      let j = {};
      try {
        j = JSON.parse(input || '{}');
      } catch (e) {
        j = {};
      }
      resolve(j);
    };
    try {
      if (process.stdin.isTTY) return finish();
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (d) => (input += d));
      process.stdin.on('end', finish);
      process.stdin.on('error', finish);
      setTimeout(finish, timeoutMs);
    } catch (e) {
      finish();
    }
  });
}

module.exports = { readStdin };
