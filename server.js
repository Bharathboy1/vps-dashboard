require('dotenv').config();
const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const { execSync, exec } = require('child_process');
const path = require('path');
const pty = require('node-pty');
const cookieParser = require('cookie-parser');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// ── Auth Config ──

const AUTH_USER = process.env.DASH_USER || 'admin';
const AUTH_PASS = process.env.DASH_PASS || 'changeme';
const SESSION_SECRET = process.env.DASH_SECRET || crypto.randomBytes(48).toString('hex');
const SESSION_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 7 days
const SUDO_PASS = process.env.SUDO_PASS || '';

const sessions = new Map();

function createSession() {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { created: Date.now(), expires: Date.now() + SESSION_MAX_AGE });
  return token;
}

function isValidSession(token) {
  if (!token) return false;
  const s = sessions.get(token);
  if (!s) return false;
  if (Date.now() > s.expires) { sessions.delete(token); return false; }
  return true;
}

// cleanup expired sessions every hour
setInterval(() => {
  for (const [token, s] of sessions) {
    if (Date.now() > s.expires) sessions.delete(token);
  }
}, 3600000);

app.set('trust proxy', 1);
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());

// public endpoints (no auth)
app.get('/api/hostname', (req, res) => res.json({ hostname: os.hostname() }));
app.get('/api/capabilities', (req, res) => res.json(HAS));

// serve login page without auth
app.get('/login', (req, res) => {
  if (isValidSession(req.cookies?.dash_session)) return res.redirect('/');
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.post('/login', (req, res) => {
  const { username, password } = req.body;
  if (username === AUTH_USER && password === AUTH_PASS) {
    const token = createSession();
    res.cookie('dash_session', token, {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      maxAge: SESSION_MAX_AGE,
      path: '/'
    });
    return res.json({ ok: true });
  }
  res.status(401).json({ error: 'Invalid credentials' });
});

app.post('/logout', (req, res) => {
  const token = req.cookies?.dash_session;
  if (token) sessions.delete(token);
  res.clearCookie('dash_session');
  res.json({ ok: true });
});

// auth middleware — protect everything except login page and its static assets
function requireAuth(req, res, next) {
  // allow login page resources
  if (req.path === '/login' || req.path === '/login.html') return next();
  if (req.path === '/style.css' || req.path === '/favicon.ico') return next();

  if (isValidSession(req.cookies?.dash_session)) return next();
  
  // for API calls return 401
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Unauthorized' });
  
  // for page loads redirect to login
  res.redirect('/login');
}

app.use(requireAuth);
app.use(express.static(path.join(__dirname, 'public')));

// ── Helpers ──

function run(cmd) {
  try {
    return execSync(cmd, { timeout: 8000, encoding: 'utf8' }).trim();
  } catch { return ''; }
}

function sudo(cmd) {
  if (!SUDO_PASS) return run(`sudo -n ${cmd} 2>/dev/null`);
  return run(`echo "${SUDO_PASS}" | sudo -S ${cmd} 2>/dev/null`);
}

// ── Tool Detection ──

const HAS = {
  pm2: !!run('which pm2 2>/dev/null'),
  docker: !!run('which docker 2>/dev/null'),
  vnstat: !!run('which vnstat 2>/dev/null'),
  nginx: !!run('which nginx 2>/dev/null'),
  certbot: !!run('which certbot 2>/dev/null'),
  speedtest: !!run('which speedtest-cli 2>/dev/null || which speedtest 2>/dev/null'),
  journalctl: !!run('which journalctl 2>/dev/null'),
  systemctl: !!run('which systemctl 2>/dev/null'),
};

function parseBytes(b) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let n = Number(b);
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return n.toFixed(2) + ' ' + u[i];
}

// ── CPU usage (reading /proc/stat delta) ──

let prevCpuIdle = 0, prevCpuTotal = 0;
function getCpuUsage() {
  const lines = fs.readFileSync('/proc/stat', 'utf8').split('\n');
  const cpu = lines[0].split(/\s+/).slice(1).map(Number);
  const idle = cpu[3] + (cpu[4] || 0);
  const total = cpu.reduce((a, b) => a + b, 0);
  const dIdle = idle - prevCpuIdle;
  const dTotal = total - prevCpuTotal;
  prevCpuIdle = idle;
  prevCpuTotal = total;
  if (dTotal === 0) return 0;
  return ((1 - dIdle / dTotal) * 100).toFixed(1);
}
getCpuUsage(); // prime

// per-core
function getCpuCores() {
  const lines = fs.readFileSync('/proc/stat', 'utf8').split('\n');
  const cores = [];
  for (const line of lines) {
    if (/^cpu\d/.test(line)) {
      const parts = line.split(/\s+/).slice(1).map(Number);
      const idle = parts[3] + (parts[4] || 0);
      const total = parts.reduce((a, b) => a + b, 0);
      cores.push({ idle, total });
    }
  }
  return cores;
}
let prevCores = getCpuCores();

function getCoreUsages() {
  const now = getCpuCores();
  const usages = now.map((c, i) => {
    const dIdle = c.idle - (prevCores[i]?.idle || 0);
    const dTotal = c.total - (prevCores[i]?.total || 0);
    return dTotal === 0 ? 0 : ((1 - dIdle / dTotal) * 100).toFixed(1);
  });
  prevCores = now;
  return usages;
}

// ── Memory ──

function getMemory() {
  const info = fs.readFileSync('/proc/meminfo', 'utf8');
  const val = (key) => {
    const m = info.match(new RegExp(key + ':\\s+(\\d+)'));
    return m ? parseInt(m[1]) * 1024 : 0;
  };
  const total = val('MemTotal');
  const free = val('MemFree');
  const buffers = val('Buffers');
  const cached = val('Cached');
  const sReclaimable = val('SReclaimable');
  const used = total - free - buffers - cached - sReclaimable;
  const swapTotal = val('SwapTotal');
  const swapFree = val('SwapFree');
  return {
    total, used, free,
    cached: buffers + cached + sReclaimable,
    percent: ((used / total) * 100).toFixed(1),
    swap: { total: swapTotal, used: swapTotal - swapFree, percent: swapTotal ? (((swapTotal - swapFree) / swapTotal) * 100).toFixed(1) : '0' }
  };
}

// ── Disk ──

function getDisk() {
  const lines = run('df -B1 --output=source,size,used,avail,pcent,target').split('\n').slice(1);
  return lines
    .filter(l => l.startsWith('/dev/'))
    .map(l => {
      const p = l.split(/\s+/);
      return { device: p[0], size: Number(p[1]), used: Number(p[2]), avail: Number(p[3]), percent: p[4], mount: p[5] };
    });
}

// ── Network (live from /proc/net/dev) ──

let prevNet = {};
function getNetworkRate() {
  const lines = fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2);
  const now = {};
  const rates = {};
  for (const line of lines) {
    const parts = line.trim().split(/[\s:]+/);
    if (parts.length < 10) continue;
    const iface = parts[0];
    if (iface === 'lo' || iface.startsWith('veth') || iface.startsWith('br-')) continue;
    now[iface] = { rx: Number(parts[1]), tx: Number(parts[9]), ts: Date.now() };
    if (prevNet[iface]) {
      const dt = (now[iface].ts - prevNet[iface].ts) / 1000;
      if (dt > 0) {
        rates[iface] = {
          rxRate: (now[iface].rx - prevNet[iface].rx) / dt,
          txRate: (now[iface].tx - prevNet[iface].tx) / dt,
          rxTotal: now[iface].rx,
          txTotal: now[iface].tx
        };
      }
    }
  }
  prevNet = now;
  return rates;
}
getNetworkRate(); // prime

// ── vnstat bandwidth data ──

function getVnstatData() {
  if (!HAS.vnstat) return null;
  try {
    const data = JSON.parse(run('vnstat --json'));
    const iface = data.interfaces?.[0];
    if (!iface) return null;
    const traffic = iface.traffic;
    return {
      name: iface.name,
      hourly: (traffic.hour || []).slice(-24),
      daily: (traffic.day || []).slice(-30),
      monthly: traffic.month || [],
      top: (traffic.top || []).slice(0, 10)
    };
  } catch { return null; }
}

// ── PM2 ──

function getPm2() {
  if (!HAS.pm2) return [];
  try {
    const data = JSON.parse(run('pm2 jlist'));
    return data.map(p => ({
      pm_id: p.pm_id,
      name: p.name,
      pid: p.pid,
      status: p.pm2_env?.status,
      cpu: p.monit?.cpu,
      memory: p.monit?.memory,
      restarts: p.pm2_env?.restart_time,
      uptime: p.pm2_env?.pm_uptime,
      exec_mode: p.pm2_env?.exec_mode,
      interpreter: p.pm2_env?.exec_interpreter,
      script: p.pm2_env?.pm_exec_path,
      cwd: p.pm2_env?.pm_cwd,
      max_memory: p.pm2_env?.max_memory_restart
    }));
  } catch { return []; }
}

// ── System Info ──

function getSystemInfo() {
  return {
    hostname: os.hostname(),
    platform: os.platform(),
    kernel: os.release(),
    arch: os.arch(),
    uptime: os.uptime(),
    loadavg: os.loadavg(),
    cpuModel: os.cpus()[0]?.model || 'Unknown',
    cpuCount: os.cpus().length,
    bootTime: run('uptime -s')
  };
}

// ── Top processes ──

function getTopProcesses() {
  const raw = run('ps aux --sort=-%mem | head -11');
  const lines = raw.split('\n').slice(1);
  return lines.map(l => {
    const p = l.split(/\s+/);
    return {
      user: p[0], pid: p[1], cpu: p[2], mem: p[3],
      vsz: p[4], rss: p[5], command: p.slice(10).join(' ').substring(0, 80)
    };
  });
}

// ── Docker ──

function getDocker() {
  if (!HAS.docker) return [];
  try {
    const raw = run('docker ps -a --format "{{.ID}}\\t{{.Names}}\\t{{.Image}}\\t{{.Status}}\\t{{.Ports}}\\t{{.State}}\\t{{.CreatedAt}}" 2>/dev/null');
    if (!raw) return [];
    return raw.split('\n').filter(Boolean).map(l => {
      const p = l.split('\t');
      return { id: p[0], name: p[1], image: p[2], status: p[3], ports: p[4], state: p[5], created: p[6] };
    });
  } catch { return []; }
}

function getDockerStats() {
  if (!HAS.docker) return {};
  try {
    const raw = run('docker stats --no-stream --format "{{.Name}}\\t{{.CPUPerc}}\\t{{.MemUsage}}\\t{{.MemPerc}}\\t{{.NetIO}}\\t{{.BlockIO}}" 2>/dev/null');
    if (!raw) return {};
    const stats = {};
    raw.split('\n').filter(Boolean).forEach(l => {
      const p = l.split('\t');
      stats[p[0]] = { cpu: p[1], memUsage: p[2], memPercent: p[3], netIO: p[4], blockIO: p[5] };
    });
    return stats;
  } catch { return {}; }
}

// ── Full snapshot ──

function getSnapshot() {
  const cpuPercent = getCpuUsage();
  const coreUsages = getCoreUsages();
  const mem = getMemory();
  const disk = getDisk();
  const net = getNetworkRate();
  const pm2 = getPm2();
  const docker = getDocker();
  const sys = getSystemInfo();
  const top = getTopProcesses();

  const diskio = getDiskIO();
  return { cpu: cpuPercent, cores: coreUsages, mem, disk, diskio, net, pm2, docker, sys, top, has: HAS, ts: Date.now() };
}

// ── API routes ──

app.get('/api/snapshot', (req, res) => res.json(getSnapshot()));
app.get('/api/vnstat', (req, res) => res.json(getVnstatData()));

app.post('/api/pm2/:action/:id', (req, res) => {
  const { action, id } = req.params;
  const allowed = ['restart', 'stop', 'start', 'delete', 'reload'];
  if (!allowed.includes(action)) return res.status(400).json({ error: 'Invalid action' });
  exec(`pm2 ${action} ${id}`, (err, stdout, stderr) => {
    res.json({ ok: !err, stdout, stderr: stderr || (err?.message || '') });
  });
});

app.get('/api/pm2/logs/:id', (req, res) => {
  const { id } = req.params;
  const lines = req.query.lines || 50;
  exec(`pm2 logs ${id} --nostream --lines ${lines} 2>&1`, { timeout: 5000 }, (err, stdout) => {
    res.json({ logs: stdout || '' });
  });
});

// ── Docker API ──

app.get('/api/docker/stats', (req, res) => res.json(getDockerStats()));

app.post('/api/docker/:action/:id', (req, res) => {
  const { action, id } = req.params;
  const allowed = ['start', 'stop', 'restart', 'pause', 'unpause', 'kill'];
  if (!allowed.includes(action)) return res.status(400).json({ error: 'Invalid action' });
  exec(`docker ${action} ${id}`, { timeout: 15000 }, (err, stdout, stderr) => {
    res.json({ ok: !err, stdout: stdout?.trim(), stderr: stderr?.trim() || (err?.message || '') });
  });
});

app.get('/api/docker/logs/:id', (req, res) => {
  const { id } = req.params;
  const lines = req.query.lines || 80;
  exec(`docker logs --tail ${lines} ${id} 2>&1`, { timeout: 5000 }, (err, stdout) => {
    res.json({ logs: stdout || '' });
  });
});

app.get('/api/docker/inspect/:id', (req, res) => {
  const { id } = req.params;
  exec(`docker inspect ${id} 2>/dev/null`, { timeout: 5000 }, (err, stdout) => {
    try { res.json(JSON.parse(stdout)[0]); }
    catch { res.json({ error: 'Failed to inspect' }); }
  });
});

// ── SSL Certificates ──

function getCertificates() {
  if (!HAS.certbot) return [];
  try {
    const raw = sudo('certbot certificates');
    if (!raw) return [];
    const certs = [];
    const blocks = raw.split('Certificate Name:').slice(1);
    for (const block of blocks) {
      const lines = block.split('\n');
      const name = lines[0].trim();
      const domainsMatch = block.match(/Domains:\s*(.+)/);
      const expiryMatch = block.match(/Expiry Date:\s*(\S+\s+\S+)/);
      const validMatch = block.match(/VALID:\s*(\d+)\s*days/i);
      const pathMatch = block.match(/Certificate Path:\s*(.+)/);
      const domains = domainsMatch ? domainsMatch[1].trim() : name;
      const expiry = expiryMatch ? expiryMatch[1].trim() : '—';
      const daysLeft = validMatch ? parseInt(validMatch[1]) : null;
      certs.push({ name, domains, expiry, daysLeft, path: pathMatch ? pathMatch[1].trim() : '' });
    }
    return certs;
  } catch { return []; }
}

// ── Nginx ──

function getNginxSites() {
  if (!HAS.nginx) return [];
  try {
    const enabled = run('ls /etc/nginx/sites-enabled/ 2>/dev/null').split('\n').filter(Boolean);
    const sites = enabled.map(name => {
      const confPath = `/etc/nginx/sites-enabled/${name}`;
      let conf = '';
      try { conf = fs.readFileSync(confPath, 'utf8'); } catch {}
      const serverNames = [];
      const upstreams = [];
      const listenPorts = [];
      for (const line of conf.split('\n')) {
        const snMatch = line.match(/server_name\s+(.+);/);
        if (snMatch) serverNames.push(...snMatch[1].trim().split(/\s+/).filter(n => n !== '_'));
        const ppMatch = line.match(/proxy_pass\s+(\S+);/);
        if (ppMatch) upstreams.push(ppMatch[1]);
        const lMatch = line.match(/listen\s+(\S+)/);
        if (lMatch) listenPorts.push(lMatch[1]);
      }
      const hasSSL = conf.includes('ssl') || conf.includes('443');
      return { name, serverNames, upstreams, listenPorts, hasSSL };
    });
    return sites;
  } catch { return []; }
}

function getNginxStatus() {
  if (!HAS.nginx) return { active: false, configOk: false, workers: 0 };
  const active = run('systemctl is-active nginx 2>/dev/null');
  const test = sudo('nginx -t 2>&1');
  const configOk = test.includes('successful') || test.includes('ok');
  const connections = sudo('cat /proc/$(pgrep -f "nginx: master" | head -1)/status 2>&1 | grep Threads');
  const workerPids = run('pgrep -f "nginx: worker" 2>/dev/null').split('\n').filter(Boolean);
  return { active: active === 'active', configOk, workers: workerPids.length };
}

// ── System Journal ──

function getJournal(priority, since, lines) {
  if (!HAS.journalctl) return [];
  const pArg = priority != null ? `-p ${priority}` : '';
  const sArg = since ? `--since "${since}"` : '';
  const nArg = lines ? `-n ${lines}` : '-n 50';
  const raw = run(`journalctl ${pArg} ${sArg} ${nArg} --no-pager -o json 2>/dev/null`);
  if (!raw) return [];
  return raw.split('\n').filter(Boolean).map(line => {
    try {
      const j = JSON.parse(line);
      return {
        timestamp: j.__REALTIME_TIMESTAMP ? Number(j.__REALTIME_TIMESTAMP) / 1000 : null,
        priority: j.PRIORITY,
        unit: j._SYSTEMD_UNIT || j.SYSLOG_IDENTIFIER || '',
        message: j.MESSAGE || ''
      };
    } catch { return null; }
  }).filter(Boolean);
}

// ── Security / Login Audit ──

function getSecurityInfo() {
  const failedRaw = sudo('grep "Failed password for" /var/log/auth.log 2>&1 | grep -v sudo | tail -30');
  const failed = failedRaw.split('\n').filter(Boolean).map(line => {
    const tsMatch = line.match(/^(\S+)/);
    const userMatch = line.match(/for\s+(?:invalid user\s+)?(\S+)/);
    const ipMatch = line.match(/from\s+(\S+)/);
    const ts = tsMatch ? tsMatch[1] : '';
    let shortTs = ts;
    if (ts.includes('T')) {
      const d = new Date(ts);
      if (!isNaN(d)) shortTs = d.toLocaleString('en-GB', { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit', second:'2-digit' });
    }
    return {
      timestamp: shortTs,
      user: userMatch ? userMatch[1] : '?',
      ip: ipMatch ? ipMatch[1] : '?',
      invalid: line.includes('invalid user')
    };
  });

  const lastLogins = run('last -10 --time-format iso 2>/dev/null');
  const logins = lastLogins.split('\n').filter(l => l && !l.startsWith('wtmp') && l.trim()).map(line => {
    const parts = line.split(/\s+/);
    return { user: parts[0], terminal: parts[1], ip: parts[2], time: parts.slice(3).join(' ') };
  });

  const activeSessions = run('who 2>/dev/null');
  const sessions = activeSessions.split('\n').filter(Boolean).map(line => {
    const parts = line.split(/\s+/);
    return { user: parts[0], terminal: parts[1], time: parts.slice(2).join(' ') };
  });

  const failedCount = sudo('grep "Failed password for" /var/log/auth.log 2>&1 | grep -v sudo | wc -l');
  const uniqueIps = sudo('grep "Failed password for" /var/log/auth.log 2>&1 | grep -v sudo | grep -oP "from \\K\\S+" | sort -u | wc -l');

  return {
    failedAttempts: failed,
    totalFailed: parseInt(failedCount) || 0,
    uniqueAttackerIPs: parseInt(uniqueIps) || 0,
    lastLogins: logins,
    activeSessions: sessions
  };
}

// ── Systemd Services ──

function getServices() {
  if (!HAS.systemctl) return [];
  const raw = run('systemctl list-units --type=service --all --no-pager --no-legend --plain 2>/dev/null');
  if (!raw) return [];
  return raw.split('\n').filter(Boolean).map(line => {
    const parts = line.trim().split(/\s+/);
    const unit = parts[0] || '';
    if (unit.startsWith('systemd-') || unit.startsWith('user@') || unit.startsWith('user-runtime')) return null;
    return {
      name: unit.replace('.service', ''),
      load: parts[1],
      active: parts[2],
      sub: parts[3],
      description: parts.slice(4).join(' ')
    };
  }).filter(Boolean);
}

// ── Disk I/O ──

let prevDiskIO = {};
function getDiskIO() {
  try {
    const raw = fs.readFileSync('/proc/diskstats', 'utf8');
    const now = {};
    const rates = {};
    const ts = Date.now();
    for (const line of raw.split('\n')) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 14) continue;
      const name = parts[2];
      if (!/^(sd|nvme|vd|xvd)/.test(name) || /\d+$/.test(name)) continue;
      const sectorsRead = Number(parts[5]);
      const sectorsWritten = Number(parts[9]);
      const readMs = Number(parts[6]);
      const writeMs = Number(parts[10]);
      const ioInProgress = Number(parts[11]);
      now[name] = { sectorsRead, sectorsWritten, readMs, writeMs, ioInProgress, ts };
      if (prevDiskIO[name]) {
        const dt = (ts - prevDiskIO[name].ts) / 1000;
        if (dt > 0) {
          rates[name] = {
            readBytesPerSec: ((sectorsRead - prevDiskIO[name].sectorsRead) * 512) / dt,
            writeBytesPerSec: ((sectorsWritten - prevDiskIO[name].sectorsWritten) * 512) / dt,
            readMs: readMs - prevDiskIO[name].readMs,
            writeMs: writeMs - prevDiskIO[name].writeMs,
            ioInProgress
          };
        }
      }
    }
    prevDiskIO = now;
    return rates;
  } catch { return {}; }
}
getDiskIO(); // prime

// ── Quick Actions ──

function sudoCmd(cmd) {
  if (!SUDO_PASS) return `sudo -n ${cmd} 2>&1`;
  return `echo "${SUDO_PASS}" | sudo -S ${cmd} 2>&1`;
}

const QUICK_ACTIONS = {
  'nginx-restart': { cmd: () => sudoCmd('systemctl restart nginx'), label: 'Restart nginx' },
  'nginx-reload': { cmd: () => sudoCmd('nginx -s reload'), label: 'Reload nginx' },
  'nginx-test': { cmd: () => sudoCmd('nginx -t'), label: 'Test nginx config' },
  'pm2-flush': { cmd: () => 'pm2 flush 2>&1', label: 'Flush PM2 logs' },
  'pm2-save': { cmd: () => 'pm2 save 2>&1', label: 'Save PM2 state' },
  'apt-update': { cmd: () => sudoCmd('apt update') + ' | tail -5', label: 'apt update' },
  'certbot-renew': { cmd: () => sudoCmd('certbot renew --dry-run') + ' | tail -10', label: 'Certbot renew (dry-run)' },
  'speedtest': { cmd: () => 'speedtest-cli --simple 2>&1', label: 'Speedtest' },
  'clear-cache': { cmd: () => sudoCmd('sh -c "sync; echo 3 > /proc/sys/vm/drop_caches"') + ' && echo "Cache cleared"', label: 'Clear page cache' },
  'docker-prune': { cmd: () => 'docker system prune -f 2>&1 | tail -5', label: 'Docker prune' },
};

// ── New API routes ──

app.get('/api/certs', (req, res) => res.json(getCertificates()));

app.get('/api/nginx', (req, res) => {
  res.json({ status: getNginxStatus(), sites: getNginxSites() });
});

app.get('/api/nginx/logs/:site', (req, res) => {
  const site = req.params.site.replace(/[^a-zA-Z0-9._-]/g, '');
  const logType = req.query.type === 'error' ? 'error' : 'access';
  const tryPaths = [
    `/var/log/nginx/${site}.${logType}.log`,
    `/var/log/nginx/${logType}.log`
  ];
  let logFile = tryPaths.find(p => { try { fs.accessSync(p); return true; } catch { return false; } });
  if (!logFile) logFile = `/var/log/nginx/${logType}.log`;
  const lines = req.query.lines || 50;
  exec(sudoCmd(`tail -n ${lines} ${logFile}`), { timeout: 5000 }, (err, stdout) => {
    res.json({ logs: stdout || '(no log data)' });
  });
});

app.get('/api/journal', (req, res) => {
  const priority = req.query.priority != null ? req.query.priority : null;
  const since = req.query.since || '1 hour ago';
  const lines = parseInt(req.query.lines) || 60;
  res.json(getJournal(priority, since, lines));
});

app.get('/api/security', (req, res) => res.json(getSecurityInfo()));

app.get('/api/services', (req, res) => res.json(getServices()));

app.post('/api/services/:action/:name', (req, res) => {
  const { action, name } = req.params;
  const safeName = name.replace(/[^a-zA-Z0-9._@-]/g, '');
  const allowed = ['restart', 'stop', 'start'];
  if (!allowed.includes(action)) return res.status(400).json({ error: 'Invalid action' });
  exec(sudoCmd(`systemctl ${action} ${safeName}`), { timeout: 15000 }, (err, stdout, stderr) => {
    const clean = s => (s || '').replace(/\x1B\[[0-9;]*m/g, '').replace(/\[sudo\] password for \S+:\s*/g, '').trim();
    res.json({ ok: !err, stdout: clean(stdout), stderr: clean(stderr) || (err?.message || '') });
  });
});

app.get('/api/diskio', (req, res) => res.json(getDiskIO()));

app.post('/api/quickaction/:action', (req, res) => {
  const def = QUICK_ACTIONS[req.params.action];
  if (!def) return res.status(400).json({ error: 'Unknown action' });
  exec(def.cmd(), { timeout: 60000 }, (err, stdout, stderr) => {
    let output = ((stdout || '') + (stderr || ''))
      .replace(/\x1B\[[0-9;]*m/g, '')  // strip ANSI colors
      .replace(/\[sudo\] password for \S+:\s*/g, '')  // strip sudo prompt
      .trim();
    res.json({ ok: !err, label: def.label, output });
  });
});

// ── About / VPS Details ──

function getVpsDetails() {
  const cpuInfo = run('lscpu 2>/dev/null');
  const extract = (key) => {
    const m = cpuInfo.match(new RegExp(key + ':\\s*(.+)'));
    return m ? m[1].trim() : '—';
  };

  const osRelease = run('cat /etc/os-release 2>/dev/null');
  const prettyName = (osRelease.match(/PRETTY_NAME="(.+)"/) || [])[1] || '—';

  const publicIP4 = run('curl -4 -s --max-time 3 ifconfig.me 2>/dev/null');
  const publicIP6 = run('curl -6 -s --max-time 3 ifconfig.me 2>/dev/null');
  const privateIPs = run('hostname -I 2>/dev/null').split(/\s+/).filter(ip => ip && !ip.includes(':'));

  const ifaces = run('ip -br addr 2>/dev/null').split('\n').filter(l => l && !l.startsWith('lo') && !l.startsWith('veth') && !l.startsWith('br-') && !l.startsWith('docker')).map(l => {
    const parts = l.split(/\s+/);
    return { name: parts[0], state: parts[1], addrs: parts.slice(2).join(', ') };
  });

  const virt = run('systemd-detect-virt 2>/dev/null') || '—';

  const totalDisk = run("df -B1 --total 2>/dev/null | tail -1").split(/\s+/);
  const pm2Count = run('pm2 jlist 2>/dev/null');
  let pm2Num = 0;
  try { pm2Num = JSON.parse(pm2Count).length; } catch {}

  const dockerCount = run('docker ps -q 2>/dev/null').split('\n').filter(Boolean).length;

  const nginxSites = run('ls /etc/nginx/sites-enabled/ 2>/dev/null').split('\n').filter(Boolean).length;

  const nodeVer = run('node --version 2>/dev/null');
  const npmVer = run('npm --version 2>/dev/null');
  const pythonVer = run('python3 --version 2>/dev/null').replace('Python ', '');
  const dockerVer = run('docker --version 2>/dev/null').replace('Docker version ', '').split(',')[0];
  const nginxVer = run('nginx -v 2>&1').replace('nginx version: nginx/', '');
  const pm2Ver = run('pm2 --version 2>/dev/null');

  const dns = run('cat /etc/resolv.conf 2>/dev/null').split('\n').filter(l => l.startsWith('nameserver')).map(l => l.split(/\s+/)[1]);

  return {
    hostname: os.hostname(),
    os: prettyName,
    kernel: os.release(),
    arch: extract('Architecture'),
    virtualization: virt,
    provider: (() => {
      const vendor = run('cat /sys/devices/virtual/dmi/id/sys_vendor 2>/dev/null');
      const product = run('cat /sys/devices/virtual/dmi/id/product_name 2>/dev/null');
      const asset = run('cat /sys/devices/virtual/dmi/id/chassis_asset_tag 2>/dev/null');
      const board = run('cat /sys/devices/virtual/dmi/id/board_vendor 2>/dev/null');
      const all = [vendor, product, asset, board].join(' ').toLowerCase();
      if (all.includes('oracle')) return 'Oracle Cloud (OCI)';
      if (all.includes('amazon') || all.includes('aws') || all.includes('ec2')) return 'Amazon Web Services (AWS)';
      if (all.includes('google')) return 'Google Cloud (GCP)';
      if (all.includes('microsoft') || all.includes('azure')) return 'Microsoft Azure';
      if (all.includes('digitalocean')) return 'DigitalOcean';
      if (all.includes('hetzner')) return 'Hetzner';
      if (all.includes('vultr')) return 'Vultr';
      if (all.includes('linode') || all.includes('akamai')) return 'Linode (Akamai)';
      if (all.includes('ovh')) return 'OVH';
      if (all.includes('contabo')) return 'Contabo';
      if (all.includes('upcloud')) return 'UpCloud';
      if (vendor && vendor !== 'QEMU') return vendor;
      if (product && product !== 'KVM Virtual Machine') return product;
      if (virt === 'kvm') return 'KVM Virtual Machine';
      if (virt === 'vmware') return 'VMware';
      if (virt === 'microsoft') return 'Microsoft Hyper-V';
      if (virt === 'lxc') return 'LXC Container';
      if (virt === 'openvz') return 'OpenVZ';
      return virt !== '—' ? virt : 'Bare Metal';
    })(),

    cpu: {
      model: extract('Model name'),
      vendor: extract('Vendor ID'),
      cores: parseInt(extract('CPU(s)')) || os.cpus().length,
      threadsPerCore: extract('Thread(s) per core'),
      sockets: extract('Socket(s)'),
    },

    memory: {
      total: os.totalmem(),
      swap: (() => { try { const s = fs.readFileSync('/proc/meminfo','utf8'); const m = s.match(/SwapTotal:\s+(\d+)/); return m ? parseInt(m[1]) * 1024 : 0; } catch { return 0; } })(),
    },

    disk: {
      total: Number(totalDisk[1]) || 0,
      used: Number(totalDisk[2]) || 0,
      avail: Number(totalDisk[3]) || 0,
    },

    network: {
      publicIPv4: publicIP4,
      publicIPv6: publicIP6,
      privateIPs,
      interfaces: ifaces,
      dns,
    },

    uptime: {
      seconds: os.uptime(),
      bootTime: run('uptime -s 2>/dev/null'),
    },

    software: {
      node: nodeVer,
      npm: npmVer,
      python: pythonVer,
      docker: dockerVer,
      nginx: nginxVer,
      pm2: pm2Ver,
    },

    counts: {
      pm2Processes: pm2Num,
      dockerContainers: dockerCount,
      nginxSites,
    },

    load: os.loadavg(),
  };
}

app.get('/api/about', (req, res) => res.json(getVpsDetails()));

// ── File Manager ──

const multer = require('multer');
const upload = multer({ dest: os.tmpdir(), limits: { fileSize: 500 * 1024 * 1024 } }); // 500MB max

function safePath(p) {
  return path.resolve('/', p || '/');
}

app.get('/api/files/list', (req, res) => {
  const dir = safePath(req.query.path);
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const items = entries.map(e => {
      let stat = null;
      const full = path.join(dir, e.name);
      try { stat = fs.statSync(full); } catch {}
      return {
        name: e.name,
        path: full,
        isDir: e.isDirectory(),
        isFile: e.isFile(),
        isLink: e.isSymbolicLink(),
        size: stat?.size || 0,
        modified: stat?.mtime || null,
        mode: stat ? '0' + (stat.mode & 0o777).toString(8) : '—',
        owner: stat?.uid ?? null,
      };
    });
    items.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    res.json({ path: dir, parent: path.dirname(dir), items });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.get('/api/files/read', (req, res) => {
  const filePath = safePath(req.query.path);
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > 2 * 1024 * 1024) return res.status(400).json({ error: 'File too large to edit (>2MB)' });
    const content = fs.readFileSync(filePath, 'utf8');
    res.json({ path: filePath, content, size: stat.size });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/files/write', (req, res) => {
  const { filePath, content } = req.body;
  const resolved = safePath(filePath);
  try {
    fs.writeFileSync(resolved, content, 'utf8');
    res.json({ ok: true, path: resolved });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.get('/api/files/download', (req, res) => {
  const filePath = safePath(req.query.path);
  try {
    if (!fs.statSync(filePath).isFile()) return res.status(400).json({ error: 'Not a file' });
    res.download(filePath);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/files/upload', upload.array('files', 50), (req, res) => {
  const dest = safePath(req.body.dest || '/tmp');
  try {
    const results = [];
    for (const file of (req.files || [])) {
      const target = path.join(dest, file.originalname);
      fs.renameSync(file.path, target);
      results.push({ name: file.originalname, path: target, size: file.size });
    }
    res.json({ ok: true, files: results });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/files/mkdir', (req, res) => {
  const dir = safePath(req.body.path);
  try {
    fs.mkdirSync(dir, { recursive: true });
    res.json({ ok: true, path: dir });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/files/rename', (req, res) => {
  const src = safePath(req.body.src);
  const dest = safePath(req.body.dest);
  try {
    fs.renameSync(src, dest);
    res.json({ ok: true, src, dest });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/files/delete', (req, res) => {
  const target = safePath(req.body.path);
  try {
    const stat = fs.statSync(target);
    if (stat.isDirectory()) {
      fs.rmSync(target, { recursive: true, force: true });
    } else {
      fs.unlinkSync(target);
    }
    res.json({ ok: true, path: target });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/files/copy', (req, res) => {
  const { src, dest } = req.body;
  const srcPath = safePath(src);
  const destDir = safePath(dest);
  const name = path.basename(srcPath);
  let target = path.join(destDir, name);

  // avoid overwriting: add suffix if exists
  if (fs.existsSync(target) && srcPath !== target) {
    const ext = path.extname(name);
    const base = path.basename(name, ext);
    let i = 1;
    while (fs.existsSync(target)) { target = path.join(destDir, `${base} (${i})${ext}`); i++; }
  }

  try {
    const stat = fs.statSync(srcPath);
    if (stat.isDirectory()) {
      exec(`cp -r ${JSON.stringify(srcPath)} ${JSON.stringify(target)}`, { timeout: 30000 }, (err) => {
        if (err) return res.status(400).json({ error: err.message });
        res.json({ ok: true, src: srcPath, dest: target });
      });
    } else {
      fs.copyFileSync(srcPath, target);
      res.json({ ok: true, src: srcPath, dest: target });
    }
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/files/move', (req, res) => {
  const { src, dest } = req.body;
  const srcPath = safePath(src);
  const destDir = safePath(dest);
  const name = path.basename(srcPath);
  const target = path.join(destDir, name);
  try {
    fs.renameSync(srcPath, target);
    res.json({ ok: true, src: srcPath, dest: target });
  } catch (e) {
    // cross-device move: copy + delete
    try {
      execSync(`cp -r ${JSON.stringify(srcPath)} ${JSON.stringify(target)}`, { timeout: 30000 });
      fs.rmSync(srcPath, { recursive: true, force: true });
      res.json({ ok: true, src: srcPath, dest: target });
    } catch (e2) {
      res.status(400).json({ error: e2.message });
    }
  }
});

app.post('/api/files/chmod', (req, res) => {
  const { filePath, mode } = req.body;
  const resolved = safePath(filePath);
  try {
    fs.chmodSync(resolved, parseInt(mode, 8));
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ── WebSocket ──

const terminals = new Map();

wss.on('connection', (ws, req) => {
  // authenticate WebSocket via cookie
  const cookieHeader = req.headers.cookie || '';
  const match = cookieHeader.match(/dash_session=([a-f0-9]+)/);
  const token = match ? match[1] : null;
  if (!isValidSession(token)) {
    ws.close(4001, 'Unauthorized');
    return;
  }

  let mode = null;
  let term = null;

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'subscribe') {
      mode = 'metrics';
      // send initial snapshot
      ws.send(JSON.stringify({ type: 'snapshot', data: getSnapshot() }));
    }

    if (msg.type === 'terminal.start') {
      const shell = process.env.SHELL || '/bin/bash';
      term = pty.spawn(shell, [], {
        name: 'xterm-256color',
        cols: msg.cols || 120,
        rows: msg.rows || 30,
        cwd: process.env.HOME || '/tmp',
        env: { ...process.env, TERM: 'xterm-256color' }
      });
      terminals.set(ws, term);

      term.onData((data) => {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'terminal.output', data }));
        }
      });

      term.onExit(() => {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'terminal.exit' }));
        }
      });
    }

    if (msg.type === 'terminal.input' && term) {
      term.write(msg.data);
    }

    if (msg.type === 'terminal.resize' && term) {
      term.resize(msg.cols || 120, msg.rows || 30);
    }
  });

  ws.on('close', () => {
    if (term) {
      term.kill();
      terminals.delete(ws);
    }
  });
});

// broadcast metrics every 2s
setInterval(() => {
  const snapshot = getSnapshot();
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(JSON.stringify({ type: 'snapshot', data: snapshot }));
    }
  }
}, 2000);

const PORT = process.env.PORT || 9077;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Dashboard running on http://0.0.0.0:${PORT}`);
});
