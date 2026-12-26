// node test/cap.js <command> [args...]   Runs a command pinned to 4 of the machine's 16 logical cores (25% CPU).
// Every capped run shares the SAME 4 cores, so any number of them together still stays under the user's 30% limit.
// Children (Chrome included) inherit the pin. require('./cap.js') pins the calling script itself.
const { execFileSync, spawn } = require('child_process'), os = require('os');
const cores = Math.max(1, Math.floor(os.cpus().length * 0.28)), mask = 2 ** cores - 1;
if (!process.env.LOOPWISE_CAPPED) {
  // Fails loudly: never run uncapped by accident.
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `$p=Get-Process -Id ${process.pid}; $p.ProcessorAffinity=${mask}; $p.PriorityClass='BelowNormal'`], { stdio: 'inherit' });
  process.env.LOOPWISE_CAPPED = '1';
}
if (require.main === module) {
  const [cmd, ...a] = process.argv.slice(2);
  spawn(cmd === 'node' ? process.execPath : cmd, a, { stdio: 'inherit' }).on('exit', c => process.exit(c ?? 1)).on('error', e => { console.error(e.message); process.exit(1); });
}
