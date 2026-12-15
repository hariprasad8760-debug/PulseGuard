const { execSync } = require('child_process');

const PORTS = [3000, 3001, 8000];

if (process.platform === 'win32') {
  let out = '';
  try {
    out = execSync('netstat -ano', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    process.exit(0);
  }

  const pidsToKill = new Set();
  for (const line of out.split(/\r?\n/)) {
    if (!/\bLISTENING\b/i.test(line)) continue;
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5) continue;
    const localAddr = cols[1] || '';
    const pid = cols[cols.length - 1];
    if (!/^\d+$/.test(pid) || Number(pid) <= 0 || Number(pid) === process.pid) continue;

    for (const port of PORTS) {
      if (localAddr.endsWith(`:${port}`)) {
        pidsToKill.add(pid);
      }
    }
  }

  for (const pid of pidsToKill) {
    try {
      execSync(`taskkill /F /T /PID ${pid}`, { stdio: 'ignore' });
      console.log(`[predev] Freed occupied dev port (stopped stale PID ${pid})`);
    } catch {
      // Ignore if already exited
    }
  }
}
