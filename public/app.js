// ── State ──
let ws = null;
let term = null;
let fitAddon = null;
let termStarted = false;
let currentSnapshot = null;
let vnstatData = null;
let dockerStats = {};
let dockerStatsLoaded = false;
let capabilities = {};

function notInstalled(name) {
  return `<div style="color:var(--text-2);padding:16px;text-align:center;font-size:0.82rem"><i data-lucide="alert-circle" style="width:16px;height:16px;vertical-align:middle;margin-right:6px"></i>${name} is not installed on this system</div>`;
}

// ── Helpers ──
function fmt(bytes) {
  if (bytes == null || isNaN(bytes)) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, n = Number(bytes);
  while (Math.abs(n) >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return n.toFixed(i > 1 ? 2 : 0) + ' ' + u[i];
}

function fmtRate(bytesPerSec) {
  if (!bytesPerSec || bytesPerSec < 0) return '0 B/s';
  const u = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  let i = 0, n = bytesPerSec;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return n.toFixed(2) + ' ' + u[i];
}

function fmtUptime(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const parts = [];
  if (d > 0) parts.push(d + 'd');
  if (h > 0) parts.push(h + 'h');
  parts.push(m + 'm');
  return parts.join(' ');
}

function fmtDuration(ms) {
  if (!ms) return '—';
  const s = Math.floor((Date.now() - ms) / 1000);
  return fmtUptime(s);
}

function $(id) { return document.getElementById(id); }
function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
}

function icons() {
  try { if (window.lucide) lucide.createIcons(); } catch {}
}

// ── Custom Modal System ──

let modalResolve = null;

function showModal({ title, body, input, inputValue, placeholder, confirmText, confirmClass, cancelText }) {
  return new Promise(resolve => {
    modalResolve = resolve;
    $('modal-title').textContent = title || '';
    $('modal-body').textContent = body || '';

    const inp = $('modal-input');
    if (input) {
      inp.classList.remove('hidden');
      inp.value = inputValue || '';
      inp.placeholder = placeholder || '';
      setTimeout(() => { inp.focus(); inp.select(); }, 50);
    } else {
      inp.classList.add('hidden');
    }

    const actions = $('modal-actions');
    actions.innerHTML = '';

    if (cancelText !== false) {
      const cancelBtn = el('button', 'modal-btn modal-btn-secondary', cancelText || 'Cancel');
      cancelBtn.onclick = () => modalCancel();
      actions.appendChild(cancelBtn);
    }

    const confirmBtn = el('button', 'modal-btn ' + (confirmClass || 'modal-btn-primary'), confirmText || 'OK');
    confirmBtn.onclick = () => {
      const val = input ? inp.value : true;
      $('modal-overlay').classList.add('hidden');
      modalResolve = null;
      resolve(val);
    };
    actions.appendChild(confirmBtn);

    $('modal-overlay').classList.remove('hidden');

    // Enter key submits
    inp.onkeydown = (e) => {
      if (e.key === 'Enter') confirmBtn.click();
      if (e.key === 'Escape') modalCancel();
    };
  });
}

window.modalCancel = function() {
  $('modal-overlay').classList.add('hidden');
  if (modalResolve) { modalResolve(null); modalResolve = null; }
};

// ESC key closes modal
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('modal-overlay').classList.contains('hidden')) {
    modalCancel();
  }
});

async function modalPrompt(title, body, defaultValue, placeholder) {
  return showModal({ title, body, input: true, inputValue: defaultValue, placeholder, confirmText: 'OK' });
}

async function modalConfirm(title, body, confirmText, danger) {
  return showModal({ title, body, confirmText: confirmText || 'Confirm', confirmClass: danger ? 'modal-btn-danger' : 'modal-btn-primary' });
}

async function modalAlert(title, body) {
  return showModal({ title, body, cancelText: false, confirmText: 'OK' });
}

// ── Tabs ──
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    const target = tab.dataset.tab;
    $('tab-' + target).classList.add('active');

    if (target === 'terminal' && !termStarted) startTerminal();
    if (target === 'network' && !vnstatData) loadVnstat();
    if (target === 'docker' && !dockerStatsLoaded) refreshDockerStats();
    if (target === 'services') loadServices();
    if (target === 'nginx') loadNginx();
    if (target === 'security') loadSecurity();
    if (target === 'logs') loadJournal();
    if (target === 'actions') renderActions();
    if (target === 'files') fmNavigate(fmCurrentPath);
    if (target === 'about') loadAbout();

    if (target === 'terminal' && fitAddon) {
      requestAnimationFrame(() => fitAddon.fit());
    }
  });
});

// ── WebSocket ──
function connect() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(proto + '//' + location.host);

  ws.onopen = () => {
    $('ws-indicator').classList.add('connected');
    ws.send(JSON.stringify({ type: 'subscribe' }));
  };

  ws.onclose = () => {
    $('ws-indicator').classList.remove('connected');
    setTimeout(connect, 2000);
  };

  ws.onerror = () => ws.close();

  ws.onmessage = (e) => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }

    if (msg.type === 'snapshot') {
      currentSnapshot = msg.data;
      if (msg.data.has) capabilities = msg.data.has;
      render(msg.data);
    }
    if (msg.type === 'terminal.output' && term) {
      term.write(msg.data);
    }
    if (msg.type === 'terminal.exit') {
      term.writeln('\r\n[session ended]');
    }
  };
}

// ── Render ──
function render(d) {
  renderTopbar(d);
  renderCPU(d);
  renderMemory(d);
  renderDisk(d);
  renderDiskIO(d);
  renderNetRates(d);
  renderProcesses(d);
  renderPm2Mini(d);
  renderPm2Cards(d);
  renderDocker(d);
  if ($('tab-docker').classList.contains('active')) {
    renderDockerCards(d);
  }
}

function renderTopbar(d) {
  $('hostname').textContent = d.sys.hostname;
  document.title = d.sys.hostname + ' — dashboard';
  $('kernel').textContent = d.sys.kernel;
  $('uptime-display').textContent = 'up ' + fmtUptime(d.sys.uptime);
  const load = d.sys.loadavg;
  $('load-display').textContent = 'load ' + load.map(l => l.toFixed(2)).join('  ');
}

function setGauge(id, pct) {
  const circ = $(id);
  const circumference = 326.73;
  const offset = circumference - (pct / 100) * circumference;
  circ.style.strokeDashoffset = offset;

  // color thresholds
  if (!id.includes('mem')) {
    if (pct > 90) circ.style.stroke = 'var(--red)';
    else if (pct > 70) circ.style.stroke = 'var(--amber)';
    else circ.style.stroke = 'var(--accent)';
  } else {
    if (pct > 90) circ.style.stroke = 'var(--red)';
    else if (pct > 75) circ.style.stroke = 'var(--amber)';
    else circ.style.stroke = 'var(--cyan)';
  }
}

function renderCPU(d) {
  const pct = parseFloat(d.cpu);
  $('cpu-value').textContent = pct;
  setGauge('cpu-gauge', pct);
  $('cpu-model').textContent = d.sys.cpuCount + ' cores';

  const grid = $('cores-grid');
  grid.innerHTML = '';
  d.cores.forEach((usage, i) => {
    const u = parseFloat(usage);
    const bar = el('div', 'core-bar');
    bar.innerHTML = `
      <span class="core-bar-label">C${i}</span>
      <div class="core-bar-track"><div class="core-bar-fill" style="width:${u}%;background:${u > 90 ? 'var(--red)' : u > 70 ? 'var(--amber)' : 'var(--accent)'}"></div></div>
      <span class="core-bar-val">${u}%</span>
    `;
    grid.appendChild(bar);
  });
}

function renderMemory(d) {
  const pct = parseFloat(d.mem.percent);
  $('mem-value').textContent = pct;
  setGauge('mem-gauge', pct);
  $('mem-total').textContent = fmt(d.mem.total);
  $('mem-used').textContent = fmt(d.mem.used);
  $('mem-cached').textContent = fmt(d.mem.cached);
  $('mem-free').textContent = fmt(d.mem.free);
  $('mem-swap').textContent = fmt(d.mem.swap.used) + ' / ' + fmt(d.mem.swap.total) + ' (' + d.mem.swap.percent + '%)';
}

function renderDisk(d) {
  const list = $('disk-list');
  list.innerHTML = '';
  d.disk.forEach(dk => {
    const pct = parseInt(dk.percent);
    let color = 'var(--accent)';
    if (pct > 90) color = 'var(--red)';
    else if (pct > 75) color = 'var(--amber)';

    const item = el('div', 'disk-item');
    item.innerHTML = `
      <div class="disk-info">
        <span class="disk-mount">${dk.mount}</span>
        <span class="disk-usage">${fmt(dk.used)} / ${fmt(dk.size)} (${dk.percent})</span>
      </div>
      <div class="disk-track"><div class="disk-fill" style="width:${pct}%;background:${color}"></div></div>
    `;
    list.appendChild(item);
  });
}

function renderNetRates(d) {
  const container = $('net-rates');
  container.innerHTML = '';
  const ifaces = Object.entries(d.net);
  if (ifaces.length === 0) {
    container.innerHTML = '<span style="color:var(--text-2)">Waiting for data...</span>';
    return;
  }
  ifaces.forEach(([name, info]) => {
    const div = el('div', 'net-iface');
    div.innerHTML = `
      <span class="net-iface-name">${name}</span>
      <div class="net-iface-rates">
        <span class="net-rate net-rx"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg> ${fmtRate(info.rxRate)}</span>
        <span class="net-rate net-tx"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="m5 12 7 7 7-7"/></svg> ${fmtRate(info.txRate)}</span>
      </div>
    `;
    container.appendChild(div);
  });
}

function renderDiskIO(d) {
  const container = $('diskio-rates');
  if (!container) return;
  const io = d.diskio || {};
  const entries = Object.entries(io);
  if (entries.length === 0) {
    container.innerHTML = '<span style="color:var(--text-2)">Waiting for data...</span>';
    return;
  }
  container.innerHTML = '';
  entries.forEach(([dev, info]) => {
    const div = el('div', 'net-iface');
    div.innerHTML = `
      <span class="net-iface-name">/dev/${dev}</span>
      <div class="net-iface-rates">
        <span class="net-rate net-rx"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg> R ${fmtRate(info.readBytesPerSec)}</span>
        <span class="net-rate net-tx"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="m5 12 7 7 7-7"/></svg> W ${fmtRate(info.writeBytesPerSec)}</span>
        <span class="net-rate" style="color:var(--text-2)">IO: ${info.ioInProgress}</span>
      </div>
    `;
    container.appendChild(div);
  });
}

function renderProcesses(d) {
  const tbody = $('proc-tbody');
  tbody.innerHTML = '';
  (d.top || []).forEach(p => {
    const tr = el('tr');
    tr.innerHTML = `<td>${p.pid}</td><td>${p.user}</td><td>${p.cpu}</td><td>${p.mem}</td><td>${p.command}</td>`;
    tbody.appendChild(tr);
  });
}

// ── PM2 Mini (overview tab) ──
function renderPm2Mini(d) {
  const grid = $('pm2-mini');
  if (!d.has?.pm2) {
    $('pm2-count').textContent = '';
    grid.innerHTML = notInstalled('PM2');
    return;
  }
  $('pm2-count').textContent = d.pm2.length + ' processes';
  grid.innerHTML = '';
  d.pm2.forEach(p => {
    const st = p.status || 'stopped';
    const cls = st === 'online' ? '' : st === 'errored' ? ' mi-errored' : ' mi-stopped';
    const item = el('div', 'pm2-mini-item' + cls);
    item.innerHTML = `
      <span class="pm2-mini-name">${p.name}</span>
      <span class="pm2-mini-mem">${fmt(p.memory)}</span>
    `;
    grid.appendChild(item);
  });
}

// ── Docker (overview) ──
function renderDocker(d) {
  const grid = $('docker-mini');
  if (!d.has?.docker) {
    $('docker-count').textContent = '';
    grid.innerHTML = notInstalled('Docker');
    return;
  }
  const containers = d.docker || [];
  const running = containers.filter(c => c.state === 'running').length;
  $('docker-count').textContent = running + ' / ' + containers.length;
  grid.innerHTML = '';
  containers.forEach(c => {
    const isRunning = c.state === 'running';
    const item = el('div', 'pm2-mini-item' + (isRunning ? '' : ' mi-stopped'));
    item.innerHTML = `
      <span class="pm2-mini-name">${c.name}</span>
      <span class="pm2-mini-mem">${c.state}</span>
    `;
    grid.appendChild(item);
  });
}

// ── PM2 Cards (pm2 tab) ──
function renderPm2Cards(d) {
  const grid = $('pm2-cards');
  if (!d.has?.pm2) {
    if (!grid.dataset.shown) { grid.innerHTML = notInstalled('PM2'); grid.dataset.shown = '1'; icons(); }
    return;
  }
  // skip full re-render if logs panel is open (would destroy it)
  if (grid.querySelector('.logs-panel-inline')) return;

  const processes = d.pm2;
  const cards = grid.querySelectorAll('.pm2-card');

  if (cards.length !== processes.length) {
    grid.innerHTML = '';
    processes.forEach(p => grid.appendChild(createPm2Card(p)));
  } else {
    processes.forEach((p, i) => {
      updatePm2Card(cards[i], p);
    });
  }
  icons();
}

function createPm2Card(p) {
  const st = p.status || 'stopped';
  const cls = st === 'online' ? 'pm2-card' : st === 'errored' ? 'pm2-card pm2-errored' : 'pm2-card pm2-stopped';
  const card = el('div', cls);
  card.dataset.pmId = p.pm_id;
  card.innerHTML = buildPm2CardHtml(p);
  return card;
}

function updatePm2Card(card, p) {
  if (!card) return;
  const st = p.status || 'stopped';
  card.className = st === 'online' ? 'pm2-card' : st === 'errored' ? 'pm2-card pm2-errored' : 'pm2-card pm2-stopped';
  card.innerHTML = buildPm2CardHtml(p);
}

function buildPm2CardHtml(p) {
  const interpreterShort = (p.interpreter || '').split('/').pop() || '—';
  const scriptShort = (p.script || '').split('/').pop() || '—';
  return `
    <div class="pm2-card-head">
      <span class="pm2-card-name">${p.name}</span>
      <span class="card-badge">${p.status || '?'}</span>
      <span class="pm2-card-id">#${p.pm_id}</span>
    </div>
    <div class="pm2-card-body">
      <div class="pm2-card-stats">
        <div class="pm2-stat"><span class="pm2-stat-label">PID</span><span class="pm2-stat-value">${p.pid || '—'}</span></div>
        <div class="pm2-stat"><span class="pm2-stat-label">CPU</span><span class="pm2-stat-value">${p.cpu != null ? p.cpu + '%' : '—'}</span></div>
        <div class="pm2-stat"><span class="pm2-stat-label">Memory</span><span class="pm2-stat-value">${fmt(p.memory)}</span></div>
        <div class="pm2-stat"><span class="pm2-stat-label">Uptime</span><span class="pm2-stat-value">${fmtDuration(p.uptime)}</span></div>
        <div class="pm2-stat"><span class="pm2-stat-label">Restarts</span><span class="pm2-stat-value">${p.restarts ?? '—'}</span></div>
        <div class="pm2-stat"><span class="pm2-stat-label">Runtime</span><span class="pm2-stat-value">${interpreterShort}</span></div>
        <div class="pm2-stat" style="grid-column:1/-1"><span class="pm2-stat-label">Script</span><span class="pm2-stat-value">${scriptShort}</span></div>
      </div>
    </div>
    <div class="pm2-card-actions">
      ${p.status === 'online' ? `
        <button class="btn btn-sm btn-green" onclick="pm2Action('restart',${p.pm_id})"><i data-lucide="refresh-cw"></i> Restart</button>
        <button class="btn btn-sm btn-danger" onclick="pm2Action('stop',${p.pm_id})"><i data-lucide="square"></i> Stop</button>
      ` : `
        <button class="btn btn-sm btn-green" onclick="pm2Action('start',${p.pm_id})"><i data-lucide="play"></i> Start</button>
        <button class="btn btn-sm btn-danger" onclick="pm2Action('delete',${p.pm_id})"><i data-lucide="trash-2"></i> Delete</button>
      `}
      <button class="btn btn-sm btn-amber" onclick="showLogs(${p.pm_id},'${p.name}',this)"><i data-lucide="file-text"></i> Logs</button>
    </div>
  `;
}

// ── Docker Tab ──

window.refreshDockerStats = async function() {
  try {
    const res = await fetch('/api/docker/stats');
    dockerStats = await res.json();
    dockerStatsLoaded = true;
    if (currentSnapshot) renderDockerCards(currentSnapshot);
  } catch (e) { console.error('docker stats failed', e); }
};

function renderDockerCards(d) {
  const grid = $('docker-cards');
  if (!d.has?.docker) {
    $('docker-tab-count').textContent = '';
    if (!grid.dataset.shown) { grid.innerHTML = notInstalled('Docker'); grid.dataset.shown = '1'; icons(); }
    return;
  }
  // skip full re-render if logs panel is open
  if (grid.querySelector('.logs-panel-inline')) return;

  const containers = d.docker || [];
  const running = containers.filter(c => c.state === 'running').length;
  const total = containers.length;
  $('docker-tab-count').textContent = running + ' running / ' + total + ' total';

  grid.innerHTML = '';
  containers.forEach(c => {
    grid.appendChild(buildDockerCard(c));
  });
  icons();
}

function buildDockerCard(c) {
  const card = el('div', 'docker-card' + (c.state !== 'running' ? ' stopped' : ''));
  const stats = dockerStats[c.name] || {};
  const isRunning = c.state === 'running';
  const isHealthy = (c.status || '').includes('healthy');

  const stateClass = c.state || 'exited';
  const shortImage = (c.image || '').replace(/^ghcr\.io\//, '').replace(/^docker\.io\//, '');

  const cpuVal = stats.cpu || '—';
  const memVal = stats.memUsage || '—';
  const memPct = stats.memPercent || '—';
  const netIO = stats.netIO || '—';
  const blockIO = stats.blockIO || '—';
  const memPctNum = parseFloat((stats.memPercent || '0').replace('%', ''));

  let portsDisplay = c.ports || '';
  if (portsDisplay.length > 60) portsDisplay = portsDisplay.substring(0, 60) + '...';

  let statusDetail = c.status || '';
  if (isHealthy) statusDetail = statusDetail.replace('(healthy)', '').trim();

  const actionsHtml = isRunning ? `
    <button class="btn btn-sm" onclick="dockerAction('restart','${c.id}')"><i data-lucide="refresh-cw"></i> Restart</button>
    <button class="btn btn-sm btn-danger" onclick="dockerAction('stop','${c.id}')"><i data-lucide="square"></i> Stop</button>
    <button class="btn btn-sm btn-amber" onclick="showDockerLogs('${c.id}','${c.name}',this)"><i data-lucide="file-text"></i> Logs</button>
  ` : `
    <button class="btn btn-sm btn-green" onclick="dockerAction('start','${c.id}')"><i data-lucide="play"></i> Start</button>
    <button class="btn btn-sm btn-danger" onclick="dockerAction('kill','${c.id}')"><i data-lucide="trash-2"></i> Remove</button>
    <button class="btn btn-sm btn-amber" onclick="showDockerLogs('${c.id}','${c.name}',this)"><i data-lucide="file-text"></i> Logs</button>
  `;

  card.innerHTML = `
    <div class="docker-card-head">
      <span class="docker-card-name">${c.name}</span>
      ${isHealthy ? '<span class="docker-card-state running">healthy</span>' : ''}
      <span class="docker-card-state ${stateClass}">${c.state}</span>
    </div>
    <div class="docker-card-body">
      <div class="docker-card-image" title="${c.image}">${shortImage}</div>
      <div class="docker-card-stats has-io">
        <div class="docker-stat">
          <span class="docker-stat-label">CPU</span>
          <span class="docker-stat-value">${cpuVal}</span>
        </div>
        <div class="docker-stat">
          <span class="docker-stat-label">Memory</span>
          <span class="docker-stat-value">${memVal}</span>
          <div class="docker-res-bar"><div class="docker-res-fill" style="width:${memPctNum}%;background:${memPctNum > 80 ? 'var(--red)' : memPctNum > 50 ? 'var(--amber)' : 'var(--cyan)'}"></div></div>
        </div>
        <div class="docker-stat">
          <span class="docker-stat-label">Net I/O</span>
          <span class="docker-stat-value">${netIO}</span>
        </div>
        <div class="docker-stat">
          <span class="docker-stat-label">Block I/O</span>
          <span class="docker-stat-value">${blockIO}</span>
        </div>
        <div class="docker-stat" style="grid-column:1/-1">
          <span class="docker-stat-label">Status</span>
          <span class="docker-stat-value">${statusDetail}</span>
        </div>
      </div>
      ${portsDisplay ? '<div class="docker-card-ports">' + portsDisplay + '</div>' : ''}
    </div>
    <div class="docker-card-actions">
      ${actionsHtml}
    </div>
  `;
  return card;
}

window.dockerAction = async function(action, id) {
  const btn = event?.target?.closest('.btn');
  if (btn) { btn.style.opacity = '0.5'; btn.style.pointerEvents = 'none'; }
  try {
    const res = await fetch(`/api/docker/${action}/${id}`, { method: 'POST' });
    const data = await res.json();
    if (!data.ok) console.warn('Docker action failed:', data.stderr);
    setTimeout(() => refreshDockerStats(), 1500);
  } catch (e) { console.error(e); }
  finally {
    if (btn) { setTimeout(() => { btn.style.opacity = '1'; btn.style.pointerEvents = ''; }, 2000); }
  }
};

window.showDockerLogs = async function(id, name, btnEl) {
  const card = btnEl?.closest('.docker-card');
  let panel = card?.nextElementSibling;
  if (panel?.classList.contains('logs-panel-inline')) {
    panel.remove(); return;
  }
  document.querySelectorAll('#tab-docker .logs-panel-inline').forEach(p => p.remove());

  panel = el('div', 'logs-panel-inline');
  panel.innerHTML = `
    <div class="logs-header">
      <span>Logs — ${name}</span>
      <div style="display:flex;gap:6px">
        <button class="btn btn-sm" onclick="refreshDockerInlineLogs('${id}','${name}',this)"><i data-lucide="refresh-cw"></i> Refresh</button>
        <button class="btn btn-sm" onclick="copyInlineLogs(this)"><i data-lucide="copy"></i> Copy</button>
        <button class="btn btn-sm" onclick="this.closest('.logs-panel-inline').remove()"><i data-lucide="x"></i></button>
      </div>
    </div>
    <pre class="logs-content">Loading...</pre>
  `;

  if (card) card.after(panel);
  else $('docker-cards').appendChild(panel);
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  try {
    const res = await fetch(`/api/docker/logs/${id}?lines=100`);
    const data = await res.json();
    panel.querySelector('.logs-content').textContent = data.logs || '(no output)';
    panel.querySelector('.logs-content').scrollTop = panel.querySelector('.logs-content').scrollHeight;
  } catch { panel.querySelector('.logs-content').textContent = '(failed to load logs)'; }
  icons();
};

window.refreshDockerInlineLogs = async function(id, name, btnEl) {
  const panel = btnEl.closest('.logs-panel-inline');
  const content = panel?.querySelector('.logs-content');
  if (!content) return;
  content.textContent = 'Loading...';
  try {
    const res = await fetch(`/api/docker/logs/${id}?lines=100`);
    const data = await res.json();
    content.textContent = data.logs || '(no output)';
    content.scrollTop = content.scrollHeight;
  } catch { content.textContent = '(failed to load logs)'; }
};

window.closeDockerLogs = function() {
  document.querySelectorAll('#tab-docker .logs-panel-inline').forEach(p => p.remove());
};

// ── PM2 Actions ──
window.pm2Action = async function(action, id) {
  const btn = event?.target?.closest('.btn');
  if (btn) { btn.style.opacity = '0.5'; btn.style.pointerEvents = 'none'; }
  try {
    const res = await fetch(`/api/pm2/${action}/${id}`, { method: 'POST' });
    const data = await res.json();
    if (!data.ok) console.warn('PM2 action failed:', data.stderr);
  } catch (e) { console.error(e); }
  finally {
    if (btn) { setTimeout(() => { btn.style.opacity = '1'; btn.style.pointerEvents = ''; }, 1000); }
  }
};

window.showLogs = async function(id, name, btnEl) {
  // find the parent card and insert logs panel right after it
  const card = btnEl?.closest('.pm2-card');
  let panel = card?.nextElementSibling;
  if (panel?.classList.contains('logs-panel-inline')) {
    panel.remove(); return; // toggle off
  }
  // remove any existing inline log panels
  document.querySelectorAll('.logs-panel-inline').forEach(p => p.remove());

  panel = el('div', 'logs-panel-inline');
  panel.innerHTML = `
    <div class="logs-header">
      <span>Logs — ${name}</span>
      <div style="display:flex;gap:6px">
        <button class="btn btn-sm" onclick="refreshInlineLogs(${id},'${name}',this)"><i data-lucide="refresh-cw"></i> Refresh</button>
        <button class="btn btn-sm" onclick="copyInlineLogs(this)"><i data-lucide="copy"></i> Copy</button>
        <button class="btn btn-sm" onclick="this.closest('.logs-panel-inline').remove()"><i data-lucide="x"></i></button>
      </div>
    </div>
    <pre class="logs-content">Loading...</pre>
  `;

  if (card) card.after(panel);
  else $('pm2-cards').appendChild(panel);
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  try {
    const res = await fetch(`/api/pm2/logs/${id}?lines=80`);
    const data = await res.json();
    panel.querySelector('.logs-content').textContent = data.logs || '(no output)';
    panel.querySelector('.logs-content').scrollTop = panel.querySelector('.logs-content').scrollHeight;
  } catch { panel.querySelector('.logs-content').textContent = '(failed to load logs)'; }
  icons();
};

window.refreshInlineLogs = async function(id, name, btnEl) {
  const panel = btnEl.closest('.logs-panel-inline');
  const content = panel?.querySelector('.logs-content');
  if (!content) return;
  content.textContent = 'Loading...';
  try {
    const res = await fetch(`/api/pm2/logs/${id}?lines=80`);
    const data = await res.json();
    content.textContent = data.logs || '(no output)';
    content.scrollTop = content.scrollHeight;
  } catch { content.textContent = '(failed to load logs)'; }
};

window.copyInlineLogs = function(btnEl) {
  const panel = btnEl.closest('.logs-panel-inline') || btnEl.closest('.logs-panel');
  const content = panel?.querySelector('.logs-content');
  if (content) {
    navigator.clipboard.writeText(content.textContent).then(() => showToast('Logs copied'));
  }
};

window.closeLogs = function() {
  document.querySelectorAll('.logs-panel-inline').forEach(p => p.remove());
  $('pm2-logs-panel')?.classList.add('hidden');
};

// ── Network / Bandwidth Tab ──
async function loadVnstat() {
  if (capabilities.vnstat === false) {
    $('net-overview').innerHTML = notInstalled('vnstat');
    $('daily-chart').innerHTML = '';
    $('monthly-chart').innerHTML = '';
    $('hourly-chart').innerHTML = '';
    icons(); return;
  }
  try {
    const res = await fetch('/api/vnstat');
    vnstatData = await res.json();
    if (vnstatData) renderBandwidth(vnstatData);
    else {
      $('net-overview').innerHTML = '<span style="color:var(--text-2);padding:16px;">No bandwidth data available</span>';
    }
  } catch (e) { console.error('vnstat load failed', e); }
}

function renderBandwidth(v) {
  renderNetOverview(v);
  renderBarChart('daily-chart', (v.daily || []).slice(-14), d => {
    return d.date.month + '/' + d.date.day;
  });
  renderBarChart('monthly-chart', v.monthly || [], d => {
    const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    return months[(d.date.month || 1) - 1] + ' ' + String(d.date.year).slice(-2);
  });
  renderBarChart('hourly-chart', (v.hourly || []).slice(-24), d => {
    return String(d.time.hour).padStart(2, '0') + ':00';
  });
}

function renderNetOverview(v) {
  const container = $('net-overview');
  container.innerHTML = '';

  const daily = v.daily || [];
  const today = daily[daily.length - 1];
  const monthly = v.monthly || [];
  const thisMonth = monthly[monthly.length - 1];

  const cards = [
    { label: 'Today RX', value: fmt(today?.rx), color: 'var(--green)' },
    { label: 'Today TX', value: fmt(today?.tx), color: 'var(--amber)' },
    { label: 'Today Total', value: fmt((today?.rx || 0) + (today?.tx || 0)), color: 'var(--accent)' },
    { label: 'Month RX', value: fmt(thisMonth?.rx), color: 'var(--green)' },
    { label: 'Month TX', value: fmt(thisMonth?.tx), color: 'var(--amber)' },
    { label: 'Month Total', value: fmt((thisMonth?.rx || 0) + (thisMonth?.tx || 0)), color: 'var(--accent)' },
  ];

  cards.forEach(c => {
    const card = el('div', 'net-stat-card');
    card.innerHTML = `
      <div class="net-stat-label">${c.label}</div>
      <div class="net-stat-value" style="color:${c.color}">${c.value}</div>
    `;
    container.appendChild(card);
  });
}

function renderBarChart(containerId, data, labelFn) {
  const container = $(containerId);
  if (!data || data.length === 0) {
    container.innerHTML = '<span style="color:var(--text-2);padding:20px;">No data available</span>';
    return;
  }

  let maxVal = 0;
  data.forEach(d => {
    maxVal = Math.max(maxVal, d.rx || 0, d.tx || 0);
  });
  if (maxVal === 0) maxVal = 1;

  let html = '';
  data.forEach(d => {
    const rxH = Math.max(2, ((d.rx || 0) / maxVal) * 100);
    const txH = Math.max(2, ((d.tx || 0) / maxVal) * 100);
    const label = labelFn(d);
    html += `
      <div class="chart-bar-group">
        <div class="chart-bars">
          <div class="chart-bar chart-bar-rx" style="height:${rxH}%">
            <div class="chart-tooltip">${label} RX: ${fmt(d.rx)}</div>
          </div>
          <div class="chart-bar chart-bar-tx" style="height:${txH}%">
            <div class="chart-tooltip">${label} TX: ${fmt(d.tx)}</div>
          </div>
        </div>
        <div class="chart-bar-label">${label}</div>
      </div>
    `;
  });

  html += `
    <div style="position:absolute;bottom:-28px;left:0;right:0;" class="chart-legend">
      <span class="chart-legend-item"><span class="chart-legend-dot" style="background:var(--green)"></span> RX (download)</span>
      <span class="chart-legend-item"><span class="chart-legend-dot" style="background:var(--amber)"></span> TX (upload)</span>
    </div>
  `;

  container.style.position = 'relative';
  container.style.marginBottom = '32px';
  container.innerHTML = html;
}

// ── Services Tab ──

let servicesData = null;
let servicesFilter = 'running';

async function loadServices() {
  if (capabilities.systemctl === false) {
    $('services-list').innerHTML = notInstalled('systemd');
    $('services-count').textContent = '';
    icons(); return;
  }
  try {
    const res = await fetch('/api/services');
    servicesData = await res.json();
    renderServices();
  } catch (e) { console.error('services load failed', e); }
}

window.filterServices = function(filter) {
  servicesFilter = filter;
  document.querySelectorAll('#tab-services .filter-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.filter === filter);
  });
  renderServices();
};

function renderServices() {
  if (!servicesData) return;
  const grid = $('services-list');
  let filtered = servicesData;
  if (servicesFilter === 'running') filtered = servicesData.filter(s => s.sub === 'running');
  else if (servicesFilter === 'failed') filtered = servicesData.filter(s => s.active === 'failed' || s.sub === 'failed' || s.sub === 'dead');

  $('services-count').textContent = filtered.length + ' services';
  grid.innerHTML = '';
  filtered.forEach(s => {
    const svcCls = s.sub === 'running' ? 'svc-running' : s.sub === 'dead' ? 'svc-dead' : s.active === 'failed' ? 'svc-failed' : 'svc-waiting';
    const stateColor = s.sub === 'running' ? 'var(--green)' :
                       s.active === 'failed' ? 'var(--red)' :
                       s.sub === 'dead' ? 'var(--text-2)' : 'var(--amber)';
    const item = el('div', 'service-item ' + svcCls);
    item.innerHTML = `
      <div class="service-info">
        <div class="service-name">${s.name}</div>
        <div class="service-desc">${s.description}</div>
      </div>
      <span class="service-state-badge" style="background:${stateColor}22;color:${stateColor}">${s.sub}</span>
      <div class="service-actions">
        <button class="btn btn-sm" onclick="serviceAction('restart','${s.name}')" title="Restart"><i data-lucide="refresh-cw"></i></button>
        ${s.sub === 'running' ?
          '<button class="btn btn-sm btn-danger" onclick="serviceAction(\'stop\',\'' + s.name + '\')" title="Stop"><i data-lucide="square"></i></button>' :
          '<button class="btn btn-sm btn-green" onclick="serviceAction(\'start\',\'' + s.name + '\')" title="Start"><i data-lucide="play"></i></button>'
        }
      </div>
    `;
    grid.appendChild(item);
  });
  icons();
}

window.serviceAction = async function(action, name) {
  const btn = event?.target?.closest('.btn');
  if (btn) { btn.style.opacity = '0.5'; btn.style.pointerEvents = 'none'; }
  try {
    const res = await fetch(`/api/services/${action}/${name}`, { method: 'POST' });
    await res.json();
    setTimeout(() => loadServices(), 1500);
  } catch (e) { console.error(e); }
  finally {
    if (btn) { setTimeout(() => { btn.style.opacity = '1'; btn.style.pointerEvents = ''; }, 2000); }
  }
};

// ── Nginx / SSL Tab ──

async function loadNginx() {
  try {
    const [nginxRes, certsRes] = await Promise.all([
      fetch('/api/nginx'),
      fetch('/api/certs')
    ]);
    const nginx = await nginxRes.json();
    const certs = await certsRes.json();

    if (!capabilities.nginx) {
      $('nginx-status').innerHTML = notInstalled('Nginx');
      $('nginx-sites').innerHTML = '';
    } else {
      renderNginxStatus(nginx.status);
      renderNginxSites(nginx.sites);
    }

    if (!capabilities.certbot || certs.length === 0) {
      $('certs-list').innerHTML = capabilities.certbot === false ? notInstalled('Certbot') : '<span style="color:var(--text-2);padding:8px;">No certificates found</span>';
    } else {
      renderCerts(certs);
    }

    icons();
  } catch (e) { console.error('nginx load failed', e); }
}

function renderNginxStatus(st) {
  const container = $('nginx-status');
  container.innerHTML = `
    <div class="nginx-status-item" style="color:${st.active ? 'var(--green)' : 'var(--red)'}">
      <i data-lucide="${st.active ? 'check-circle' : 'x-circle'}"></i>
      <span>${st.active ? 'Active' : 'Inactive'}</span>
    </div>
    <div class="nginx-status-item" style="color:${st.configOk ? 'var(--green)' : 'var(--red)'}">
      <i data-lucide="${st.configOk ? 'check-circle' : 'alert-circle'}"></i>
      <span>Config ${st.configOk ? 'OK' : 'Error'}</span>
    </div>
    <div class="nginx-status-item">
      <i data-lucide="users"></i>
      <span>${st.workers} worker${st.workers !== 1 ? 's' : ''}</span>
    </div>
  `;
}

function renderCerts(certs) {
  const grid = $('certs-list');
  grid.innerHTML = '';
  if (!certs || certs.length === 0) {
    grid.innerHTML = '<span style="color:var(--text-2)">No certificates found</span>';
    return;
  }
  certs.forEach(c => {
    const critical = c.daysLeft != null && c.daysLeft < 14;
    const warning = c.daysLeft != null && c.daysLeft < 30;
    const color = critical ? 'var(--red)' : warning ? 'var(--amber)' : 'var(--green)';
    const card = el('div', 'cert-card' + (critical ? ' expiring-critical' : warning ? ' expiring-soon' : ''));
    card.innerHTML = `
      <div class="cert-domain">${c.domains}</div>
      <div class="cert-expiry" style="color:var(--text-2)">${c.expiry}</div>
      <div class="cert-days" style="color:${color}">${c.daysLeft != null ? c.daysLeft + ' days remaining' : 'Unknown'}</div>
    `;
    grid.appendChild(card);
  });
}

function renderNginxSites(sites) {
  const grid = $('nginx-sites');
  grid.innerHTML = '';
  sites.forEach(s => {
    const card = el('div', 'site-card');
    const domains = s.serverNames.length ? s.serverNames.join(', ') : s.name;
    const upstream = s.upstreams.length ? s.upstreams[0] : '—';
    card.innerHTML = `
      <div class="site-card-head">
        <span class="site-name">${domains}</span>
        ${s.hasSSL ? '<span class="site-ssl-badge">SSL</span>' : ''}
      </div>
      <div class="site-detail">Upstream: ${upstream}</div>
      <div class="site-detail">Listen: ${s.listenPorts.join(', ')}</div>
      <div class="site-actions">
        <button class="btn btn-sm btn-amber" onclick="showNginxLogs('${s.name}','access',this)"><i data-lucide="file-text"></i> Access Log</button>
        <button class="btn btn-sm btn-danger" onclick="showNginxLogs('${s.name}','error',this)"><i data-lucide="alert-circle"></i> Error Log</button>
      </div>
    `;
    grid.appendChild(card);
  });
}

let currentNginxLogSite = '';
let currentNginxLogType = 'access';

window.showNginxLogs = async function(site, type, btnEl) {
  currentNginxLogSite = site;
  currentNginxLogType = type || 'access';

  const card = btnEl?.closest('.site-card');
  let panel = card?.nextElementSibling;
  if (panel?.classList.contains('logs-panel-inline') && panel.dataset.site === site) {
    panel.remove(); return;
  }
  document.querySelectorAll('#tab-nginx .logs-panel-inline').forEach(p => p.remove());

  panel = el('div', 'logs-panel-inline');
  panel.dataset.site = site;
  panel.innerHTML = `
    <div class="logs-header">
      <span>Logs — ${site}</span>
      <div style="display:flex;gap:6px">
        <button class="btn btn-sm" onclick="showNginxLogs('${site}','access',null)">Access</button>
        <button class="btn btn-sm" onclick="showNginxLogs('${site}','error',null)">Error</button>
        <button class="btn btn-sm" onclick="showNginxLogs('${site}','${currentNginxLogType}',null)"><i data-lucide="refresh-cw"></i></button>
        <button class="btn btn-sm" onclick="copyInlineLogs(this)"><i data-lucide="copy"></i></button>
        <button class="btn btn-sm" onclick="this.closest('.logs-panel-inline').remove()"><i data-lucide="x"></i></button>
      </div>
    </div>
    <pre class="logs-content">Loading...</pre>
  `;

  if (card) card.after(panel);
  else $('nginx-sites').appendChild(panel);
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  try {
    const res = await fetch(`/api/nginx/logs/${site}?type=${currentNginxLogType}&lines=60`);
    const data = await res.json();
    panel.querySelector('.logs-content').textContent = data.logs || '(no log data)';
    panel.querySelector('.logs-content').scrollTop = panel.querySelector('.logs-content').scrollHeight;
  } catch { panel.querySelector('.logs-content').textContent = '(failed to load)'; }
  icons();
};

window.toggleNginxLogType = function(type) {
  currentNginxLogType = type;
  if (currentNginxLogSite) showNginxLogs(currentNginxLogSite, type, null);
};

window.closeNginxLogs = function() {
  document.querySelectorAll('#tab-nginx .logs-panel-inline').forEach(p => p.remove());
};

// ── Security Tab ──

async function loadSecurity() {
  try {
    const res = await fetch('/api/security');
    const data = await res.json();
    renderSecurity(data);
    icons();
  } catch (e) { console.error('security load failed', e); }
}

function renderSecurity(data) {
  const overview = $('security-overview');
  overview.innerHTML = '';
  const stats = [
    { label: 'Failed Logins (total)', value: data.totalFailed, color: data.totalFailed > 100 ? 'var(--red)' : 'var(--amber)' },
    { label: 'Unique Attacker IPs', value: data.uniqueAttackerIPs, color: 'var(--amber)' },
    { label: 'Active Sessions', value: data.activeSessions.length, color: 'var(--green)' },
  ];
  stats.forEach(s => {
    const card = el('div', 'security-stat');
    card.innerHTML = `
      <div class="security-stat-label">${s.label}</div>
      <div class="security-stat-value" style="color:${s.color}">${s.value}</div>
    `;
    overview.appendChild(card);
  });

  // Active sessions
  const sessionsDiv = $('active-sessions');
  sessionsDiv.innerHTML = '';
  if (data.activeSessions.length === 0) {
    sessionsDiv.innerHTML = '<span style="color:var(--text-2);padding:8px;">No active sessions</span>';
  } else {
    data.activeSessions.forEach(s => {
      const item = el('div', 'session-item');
      item.innerHTML = `
        <i data-lucide="monitor"></i>
        <span class="mono">${s.user}</span>
        <span class="mono" style="color:var(--text-2)">${s.terminal}</span>
        <span style="color:var(--text-2);font-size:0.78rem;margin-left:auto">${s.time}</span>
      `;
      sessionsDiv.appendChild(item);
    });
  }

  // Recent logins
  const loginsTbody = $('logins-tbody');
  loginsTbody.innerHTML = '';
  (data.lastLogins || []).forEach(l => {
    const tr = el('tr');
    tr.innerHTML = `
      <td>${l.user}</td>
      <td>${l.terminal}</td>
      <td><span class="ip-badge">${l.ip}</span></td>
      <td>${l.time}</td>
    `;
    loginsTbody.appendChild(tr);
  });

  // Failed attempts
  const failedTbody = $('failed-tbody');
  failedTbody.innerHTML = '';
  (data.failedAttempts || []).slice(-20).reverse().forEach(f => {
    const tr = el('tr');
    tr.innerHTML = `
      <td>${f.timestamp}</td>
      <td>${f.user}</td>
      <td><span class="ip-badge">${f.ip}</span></td>
      <td>${f.invalid ? '<span class="invalid-badge">invalid user</span>' : 'valid user'}</td>
    `;
    failedTbody.appendChild(tr);
  });
}

// ── Journal Tab ──

let journalPriority = 3;
let journalSince = '1 hour ago';

async function loadJournal(priority) {
  if (capabilities.journalctl === false) {
    $('journal-entries').innerHTML = notInstalled('journalctl');
    icons(); return;
  }
  if (priority != null) {
    journalPriority = priority;
    document.querySelectorAll('[data-jp]').forEach(b => {
      b.classList.toggle('active', b.dataset.jp === String(priority));
    });
  }
  try {
    const res = await fetch(`/api/journal?priority=${journalPriority}&since=${encodeURIComponent(journalSince)}&lines=100`);
    const entries = await res.json();
    renderJournal(entries);
  } catch (e) { console.error('journal load failed', e); }
}
window.loadJournal = loadJournal;

window.loadJournalSince = function(since, label) {
  journalSince = since;
  document.querySelectorAll('[data-jt]').forEach(b => {
    b.classList.toggle('active', b.dataset.jt === label);
  });
  loadJournal();
};

function renderJournal(entries) {
  const container = $('journal-entries');
  if (!entries || entries.length === 0) {
    container.innerHTML = '<div style="color:var(--text-2);padding:16px;">No entries found for this filter</div>';
    return;
  }
  container.innerHTML = '';
  entries.forEach(e => {
    const div = el('div', 'journal-entry priority-' + (e.priority || 6));
    const ts = e.timestamp ? new Date(e.timestamp).toLocaleString() : '—';
    const unit = (e.unit || '').replace('.service', '');
    const msg = (e.message || '').substring(0, 500);
    div.innerHTML = `
      <span class="journal-ts">${ts}</span>
      <span class="journal-unit">${unit}</span>
      <span class="journal-msg">${msg}</span>
    `;
    container.appendChild(div);
  });
}

// ── Quick Actions Tab ──

const ACTIONS_CONFIG = [
  { id: 'nginx-test', icon: 'check-circle', title: 'Test Nginx Config', desc: 'Run nginx -t to validate the configuration without restarting', color: 'var(--accent)' },
  { id: 'nginx-reload', icon: 'refresh-cw', title: 'Reload Nginx', desc: 'Graceful reload — picks up config changes without dropping connections', color: 'var(--accent)' },
  { id: 'nginx-restart', icon: 'rotate-ccw', title: 'Restart Nginx', desc: 'Full restart of the nginx service', color: 'var(--amber)' },
  { id: 'pm2-flush', icon: 'trash-2', title: 'Flush PM2 Logs', desc: 'Clear all PM2 log files to free disk space', color: 'var(--cyan)' },
  { id: 'pm2-save', icon: 'save', title: 'Save PM2 State', desc: 'Persist current process list so it survives reboots', color: 'var(--cyan)' },
  { id: 'certbot-renew', icon: 'shield-check', title: 'Certbot Renew (dry-run)', desc: 'Test certificate renewal without actually renewing', color: 'var(--green)' },
  { id: 'apt-update', icon: 'download', title: 'apt update', desc: 'Refresh package index — does not install anything', color: 'var(--purple)' },
  { id: 'speedtest', icon: 'gauge', title: 'Run Speedtest', desc: 'Measure download/upload speed using speedtest-cli', color: 'var(--green)' },
  { id: 'clear-cache', icon: 'eraser', title: 'Clear Page Cache', desc: 'Drop filesystem caches — frees memory but may slow next reads', color: 'var(--amber)' },
  { id: 'docker-prune', icon: 'scissors', title: 'Docker Prune', desc: 'Remove stopped containers, dangling images, unused networks', color: 'var(--red)' },
];

function renderActions() {
  const grid = $('actions-grid');
  grid.innerHTML = '';
  ACTIONS_CONFIG.forEach(a => {
    const card = el('div', 'action-card');
    card.dataset.actionId = a.id;
    card.innerHTML = `
      <div class="action-card-head">
        <i data-lucide="${a.icon}" style="color:${a.color}"></i>
        <span class="action-card-title">${a.title}</span>
      </div>
      <div class="action-card-desc">${a.desc}</div>
      <button class="btn btn-sm action-card-btn" onclick="event.stopPropagation();runQuickAction('${a.id}',this)">Run</button>
    `;
    grid.appendChild(card);
  });
  icons();
}

window.runQuickAction = async function(actionId, btnEl) {
  const card = btnEl?.closest('.action-card') || document.querySelector(`.action-card[data-action-id="${actionId}"]`);
  if (card) card.classList.add('running');

  // remove any existing output panels
  document.querySelectorAll('#tab-actions .logs-panel-inline').forEach(p => p.remove());

  const cfg = ACTIONS_CONFIG.find(a => a.id === actionId);
  const panel = el('div', 'logs-panel-inline');
  panel.innerHTML = `
    <div class="logs-header">
      <span>${cfg ? cfg.title : actionId}</span>
      <div style="display:flex;gap:6px">
        <button class="btn btn-sm" onclick="copyInlineLogs(this)"><i data-lucide="copy"></i></button>
        <button class="btn btn-sm" onclick="this.closest('.logs-panel-inline').remove()"><i data-lucide="x"></i></button>
      </div>
    </div>
    <pre class="logs-content">Running...</pre>
  `;

  if (card) card.after(panel);
  else $('actions-grid').appendChild(panel);
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  try {
    const res = await fetch(`/api/quickaction/${actionId}`, { method: 'POST' });
    const data = await res.json();
    panel.querySelector('.logs-content').textContent = data.output || '(no output)';
  } catch { panel.querySelector('.logs-content').textContent = '(failed to execute)'; }
  finally {
    if (card) card.classList.remove('running');
  }
  icons();
};

// ── Terminal ──
function startTerminal() {
  termStarted = true;
  term = new Terminal({
    fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Fira Code', monospace",
    fontSize: 13,
    lineHeight: 1.4,
    cursorBlink: true,
    cursorStyle: 'bar',
    theme: {
      background: '#0a0a0c',
      foreground: '#e8e8ec',
      cursor: '#6e8efb',
      selectionBackground: '#6e8efb44',
      black: '#0a0a0c',
      red: '#f87171',
      green: '#34d399',
      yellow: '#fbbf24',
      blue: '#6e8efb',
      magenta: '#a78bfa',
      cyan: '#22d3ee',
      white: '#e8e8ec',
      brightBlack: '#68687a',
      brightRed: '#fca5a5',
      brightGreen: '#6ee7b7',
      brightYellow: '#fde68a',
      brightBlue: '#93b4fd',
      brightMagenta: '#c4b5fd',
      brightCyan: '#67e8f9',
      brightWhite: '#f8f8fc',
    }
  });

  fitAddon = new FitAddon.FitAddon();
  const webLinksAddon = new WebLinksAddon.WebLinksAddon();
  term.loadAddon(fitAddon);
  term.loadAddon(webLinksAddon);

  const container = $('terminal-container');
  term.open(container);
  fitAddon.fit();

  // start pty on server
  ws.send(JSON.stringify({
    type: 'terminal.start',
    cols: term.cols,
    rows: term.rows
  }));

  term.onData(data => {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'terminal.input', data }));
    }
  });

  term.onResize(({ cols, rows }) => {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'terminal.resize', cols, rows }));
    }
  });

  window.addEventListener('resize', () => {
    if (fitAddon && $('tab-terminal').classList.contains('active')) {
      fitAddon.fit();
    }
  });
}

// ── Periodic refreshes ──
setInterval(() => {
  if ($('tab-network').classList.contains('active')) {
    loadVnstat();
  }
}, 30000);

setInterval(() => {
  if ($('tab-docker').classList.contains('active')) {
    refreshDockerStats();
  }
}, 10000);

// ── File Manager Tab ──

let fmCurrentPath = '/home';
let fmEditorPath = null;
let fmSelected = new Set();
let fmClipboard = [];
let fmClipboardMode = null;
let fmSelectMode = false;

async function fmNavigate(dir) {
  fmCurrentPath = dir;
  try {
    const res = await fetch('/api/files/list?path=' + encodeURIComponent(dir));
    if (!res.ok) { const e = await res.json(); showToast(e.error || 'Cannot open'); return; }
    const data = await res.json();
    fmCurrentPath = data.path;
    renderFileManager(data);
  } catch (e) { showToast('Failed to load directory'); }
}

function renderFileManager(data) {
  // breadcrumb
  const bc = $('fm-breadcrumb');
  const parts = data.path.split('/').filter(Boolean);
  let crumbHtml = '<button class="fm-crumb" onclick="fmNavigate(\'/\')">/</button>';
  let accumulated = '';
  parts.forEach((p, i) => {
    accumulated += '/' + p;
    const isLast = i === parts.length - 1;
    crumbHtml += `<span class="fm-crumb-sep">/</span><button class="fm-crumb" onclick="fmNavigate('${accumulated}')" ${isLast ? 'style="color:var(--text-0);font-weight:500"' : ''}>${p}</button>`;
  });
  bc.innerHTML = crumbHtml;

  // table
  const tbody = $('fm-tbody');
  tbody.innerHTML = '';
  fmSelected.clear();
  $('fm-select-all').checked = false;
  fmUpdateClipboardBar();

  // parent row
  if (data.path !== '/') {
    const tr = el('tr', 'fm-dir');
    tr.onclick = () => fmNavigate(data.parent);
    tr.innerHTML = `
      <td></td>
      <td><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--text-2)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg></td>
      <td><span class="fm-name fm-is-dir"><span class="fm-name-text">..</span></span></td>
      <td></td><td></td><td></td><td></td>
    `;
    tbody.appendChild(tr);
  }

  data.items.forEach(item => {
    const isCut = fmClipboardMode === 'cut' && fmClipboard.some(c => c.path === item.path);
    const tr = el('tr', (item.isDir ? 'fm-dir' : '') + (isCut ? ' fm-cut' : ''));
    tr.dataset.path = item.path;
    const icon = item.isDir ? 'folder' : item.isLink ? 'file-symlink' : getFileIcon(item.name);
    const cls = item.isDir ? 'fm-is-dir' : item.isLink ? 'fm-is-link' : 'fm-is-file';
    const size = item.isDir ? '—' : fmt(item.size);
    const modified = item.modified ? new Date(item.modified).toLocaleString('en-GB', { day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit' }) : '—';
    const esc = s => s.replace(/'/g, "\\'");

    let actions = '';
    if (item.isFile) {
      const isText = isTextFile(item.name);
      actions += `<button class="fm-row-btn" onclick="event.stopPropagation();fmDownload('${esc(item.path)}')">Download</button>`;
      if (isText && item.size < 2 * 1024 * 1024) {
        actions += `<button class="fm-row-btn" onclick="event.stopPropagation();fmEdit('${esc(item.path)}')">Edit</button>`;
      }
    }
    actions += `<button class="fm-row-btn" onclick="event.stopPropagation();fmRename('${esc(item.path)}','${esc(item.name)}')">Rename</button>`;
    actions += `<button class="fm-row-btn danger" onclick="event.stopPropagation();fmDelete('${esc(item.path)}','${esc(item.name)}')">Delete</button>`;

    tr.innerHTML = `
      <td class="fm-check"><input type="checkbox" onchange="fmToggleSelect('${esc(item.path)}','${esc(item.name)}',this.checked)" onclick="event.stopPropagation()"></td>
      <td><i data-lucide="${icon}" style="width:15px;height:15px"></i></td>
      <td><span class="fm-name ${cls}"><span class="fm-name-text">${item.name}</span></span></td>
      <td>${size}</td>
      <td>${modified}</td>
      <td>${item.mode}</td>
      <td><div class="fm-row-actions">${actions}</div></td>
    `;

    if (item.isDir) {
      tr.onclick = () => fmNavigate(item.path);
    }

    tbody.appendChild(tr);
  });

  // restore select mode if active
  if (fmSelectMode) document.querySelector('.fm-table')?.classList.add('select-mode');

  icons();
  setupDropZone();
}

function getFileIcon(name) {
  const ext = name.split('.').pop().toLowerCase();
  const map = {
    js: 'file-code', ts: 'file-code', py: 'file-code', rb: 'file-code', go: 'file-code', rs: 'file-code', java: 'file-code', c: 'file-code', cpp: 'file-code', h: 'file-code', php: 'file-code', sh: 'file-code', bash: 'file-code',
    html: 'file-code', css: 'file-code', scss: 'file-code', vue: 'file-code', jsx: 'file-code', tsx: 'file-code', svelte: 'file-code',
    json: 'file-json', yaml: 'file-text', yml: 'file-text', toml: 'file-text', xml: 'file-code', csv: 'file-spreadsheet',
    md: 'file-text', txt: 'file-text', log: 'file-text', conf: 'file-text', cfg: 'file-text', ini: 'file-text', env: 'file-text',
    png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', svg: 'image', webp: 'image', ico: 'image', bmp: 'image',
    mp4: 'film', mkv: 'film', avi: 'film', mov: 'film', webm: 'film',
    mp3: 'music', flac: 'music', wav: 'music', ogg: 'music', m4a: 'music',
    zip: 'file-archive', tar: 'file-archive', gz: 'file-archive', bz2: 'file-archive', xz: 'file-archive', '7z': 'file-archive', rar: 'file-archive',
    pdf: 'file-text', doc: 'file-text', docx: 'file-text',
    db: 'database', sqlite: 'database', sql: 'database',
  };
  return map[ext] || 'file';
}

function isTextFile(name) {
  const ext = name.split('.').pop().toLowerCase();
  const textExts = ['js','ts','py','rb','go','rs','java','c','cpp','h','php','sh','bash','html','css','scss','vue','jsx','tsx','svelte','json','yaml','yml','toml','xml','csv','md','txt','log','conf','cfg','ini','env','sql','gitignore','dockerignore','editorconfig','htaccess','service','timer','socket','Makefile','Dockerfile','LICENSE','README'];
  return textExts.includes(ext) || textExts.includes(name) || name.startsWith('.');
}

window.fmDownload = function(filePath) {
  window.open('/api/files/download?path=' + encodeURIComponent(filePath), '_blank');
};

window.fmEdit = async function(filePath) {
  try {
    const res = await fetch('/api/files/read?path=' + encodeURIComponent(filePath));
    if (!res.ok) { const e = await res.json(); showToast(e.error); return; }
    const data = await res.json();
    fmEditorPath = data.path;
    $('fm-editor-title').textContent = data.path;
    $('fm-editor-content').value = data.content;
    $('fm-editor-panel').classList.remove('hidden');
    icons();
  } catch { showToast('Failed to load file'); }
};

window.fmSaveFile = async function() {
  if (!fmEditorPath) return;
  try {
    const res = await fetch('/api/files/write', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath: fmEditorPath, content: $('fm-editor-content').value })
    });
    if (res.ok) { showToast('Saved'); fmNavigate(fmCurrentPath); }
    else { const e = await res.json(); showToast(e.error || 'Save failed'); }
  } catch { showToast('Save failed'); }
};

window.fmCloseEditor = function() {
  $('fm-editor-panel').classList.add('hidden');
  fmEditorPath = null;
};

window.fmRename = async function(filePath, oldName) {
  const newName = await modalPrompt('Rename', 'Enter new name:', oldName);
  if (!newName || newName === oldName) return;
  const dir = filePath.substring(0, filePath.length - oldName.length);
  try {
    const res = await fetch('/api/files/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ src: filePath, dest: dir + newName })
    });
    if (res.ok) fmNavigate(fmCurrentPath);
    else { const e = await res.json(); showToast(e.error); }
  } catch { showToast('Rename failed'); }
};

window.fmDelete = async function(filePath, name) {
  const confirmed = await modalConfirm('Delete', 'Delete "' + name + '"? This cannot be undone.', 'Delete', true);
  if (!confirmed) return;
  try {
    const res = await fetch('/api/files/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: filePath })
    });
    if (res.ok) { showToast('Deleted'); fmNavigate(fmCurrentPath); }
    else { const e = await res.json(); showToast(e.error); }
  } catch { showToast('Delete failed'); }
};

window.fmNewFolder = async function() {
  const name = await modalPrompt('New Folder', 'Enter folder name:', '', 'my-folder');
  if (!name) return;
  try {
    const res = await fetch('/api/files/mkdir', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: fmCurrentPath + '/' + name })
    });
    if (res.ok) fmNavigate(fmCurrentPath);
    else { const e = await res.json(); showToast(e.error); }
  } catch { showToast('Failed to create folder'); }
};

window.fmNewFile = async function() {
  const name = await modalPrompt('New File', 'Enter file name:', '', 'file.txt');
  if (!name) return;
  const filePath = fmCurrentPath + '/' + name;
  try {
    const res = await fetch('/api/files/write', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath, content: '' })
    });
    if (res.ok) { fmNavigate(fmCurrentPath); fmEdit(filePath); }
    else { const e = await res.json(); showToast(e.error); }
  } catch { showToast('Failed to create file'); }
};

window.fmUploadDialog = function() {
  $('fm-upload-input').click();
};

window.fmDoUpload = async function(files) {
  if (!files || files.length === 0) return;
  const form = new FormData();
  form.append('dest', fmCurrentPath);
  for (const f of files) form.append('files', f);
  try {
    const res = await fetch('/api/files/upload', { method: 'POST', body: form });
    if (res.ok) { const d = await res.json(); showToast(d.files.length + ' file(s) uploaded'); fmNavigate(fmCurrentPath); }
    else { const e = await res.json(); showToast(e.error || 'Upload failed'); }
  } catch { showToast('Upload failed'); }
  $('fm-upload-input').value = '';
};

function setupDropZone() {
  const zone = $('fm-drop-zone');
  if (zone.dataset.bound) return;
  zone.dataset.bound = '1';
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('dragover'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
  zone.addEventListener('drop', e => {
    e.preventDefault();
    zone.classList.remove('dragover');
    if (e.dataTransfer.files.length) fmDoUpload(e.dataTransfer.files);
  });
}

// ── File Manager Select Mode ──

window.fmToggleSelectMode = function() {
  fmSelectMode = !fmSelectMode;
  const table = document.querySelector('.fm-table');
  const btn = $('fm-select-toggle');
  if (fmSelectMode) {
    table.classList.add('select-mode');
    btn.classList.add('fm-select-active');
  } else {
    table.classList.remove('select-mode');
    btn.classList.remove('fm-select-active');
    fmSelected.clear();
    document.querySelectorAll('#fm-tbody .fm-check input').forEach(cb => cb.checked = false);
    $('fm-select-all').checked = false;
    fmUpdateClipboardBar();
  }
};

// ── File Manager Selection & Clipboard ──

window.fmToggleSelect = function(filePath, name, checked) {
  if (checked) {
    fmSelected.add(JSON.stringify({ path: filePath, name }));
  } else {
    fmSelected.delete(JSON.stringify({ path: filePath, name }));
  }
  fmUpdateClipboardBar();
};

window.fmToggleAll = function(checked) {
  const checkboxes = document.querySelectorAll('#fm-tbody .fm-check input');
  checkboxes.forEach(cb => {
    cb.checked = checked;
    const tr = cb.closest('tr');
    if (tr?.dataset?.path) {
      const name = tr.querySelector('.fm-name-text')?.textContent || '';
      if (checked) fmSelected.add(JSON.stringify({ path: tr.dataset.path, name }));
      else fmSelected.delete(JSON.stringify({ path: tr.dataset.path, name }));
    }
  });
  fmUpdateClipboardBar();
};

function fmUpdateClipboardBar() {
  const bar = $('fm-clipboard-bar');
  const pasteDiv = $('fm-clipboard-paste');
  const count = fmSelected.size;

  if ((count > 0 && fmSelectMode) || fmClipboard.length > 0) {
    bar.classList.remove('hidden');
  } else {
    bar.classList.add('hidden');
  }

  $('fm-sel-count').textContent = count > 0 ? count + ' selected' : '';

  if (fmClipboard.length > 0) {
    pasteDiv.classList.remove('hidden');
    const modeLabel = fmClipboardMode === 'cut' ? 'Move' : 'Copy';
    $('fm-clipboard-status').textContent = `${modeLabel} ${fmClipboard.length} item${fmClipboard.length > 1 ? 's' : ''}`;
  } else {
    pasteDiv.classList.add('hidden');
  }

  icons();
}

window.fmCopy = function() {
  if (fmSelected.size === 0) return;
  fmClipboard = [...fmSelected].map(s => JSON.parse(s));
  fmClipboardMode = 'copy';
  fmSelected.clear();
  document.querySelectorAll('#fm-tbody .fm-check input').forEach(cb => cb.checked = false);
  $('fm-select-all').checked = false;
  showToast(fmClipboard.length + ' item(s) copied');
  fmUpdateClipboardBar();
};

window.fmCut = function() {
  if (fmSelected.size === 0) return;
  fmClipboard = [...fmSelected].map(s => JSON.parse(s));
  fmClipboardMode = 'cut';
  fmSelected.clear();
  document.querySelectorAll('#fm-tbody .fm-check input').forEach(cb => cb.checked = false);
  $('fm-select-all').checked = false;
  showToast(fmClipboard.length + ' item(s) cut');
  // dim cut items
  fmClipboard.forEach(c => {
    const row = document.querySelector(`tr[data-path="${CSS.escape(c.path)}"]`);
    if (row) row.classList.add('fm-cut');
  });
  fmUpdateClipboardBar();
};

window.fmPaste = async function() {
  if (fmClipboard.length === 0) return;
  const endpoint = fmClipboardMode === 'cut' ? '/api/files/move' : '/api/files/copy';
  let success = 0, errors = [];

  for (const item of fmClipboard) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ src: item.path, dest: fmCurrentPath })
      });
      if (res.ok) success++;
      else { const e = await res.json(); errors.push(item.name + ': ' + (e.error || 'failed')); }
    } catch { errors.push(item.name + ': network error'); }
  }

  if (errors.length) {
    showToast(success + ' done, ' + errors.length + ' failed');
  } else {
    const verb = fmClipboardMode === 'cut' ? 'Moved' : 'Copied';
    showToast(verb + ' ' + success + ' item(s)');
  }

  fmClipboard = [];
  fmClipboardMode = null;
  fmUpdateClipboardBar();
  fmNavigate(fmCurrentPath);
};

window.fmClearSelection = function() {
  fmSelected.clear();
  fmClipboard = [];
  fmClipboardMode = null;
  fmSelectMode = false;
  document.querySelectorAll('#fm-tbody .fm-check input').forEach(cb => cb.checked = false);
  $('fm-select-all').checked = false;
  document.querySelectorAll('.fm-cut').forEach(r => r.classList.remove('fm-cut'));
  document.querySelector('.fm-table')?.classList.remove('select-mode');
  $('fm-select-toggle')?.classList.remove('fm-select-active');
  fmUpdateClipboardBar();
};

// ── About Tab ──

let aboutData = null;

async function loadAbout() {
  try {
    const res = await fetch('/api/about');
    aboutData = await res.json();
    renderAbout(aboutData);
    icons();
  } catch (e) { console.error('about load failed', e); }
}

function renderAbout(d) {
  const grid = $('about-content');
  grid.innerHTML = '';

  const sections = [
    {
      title: 'System', icon: 'server',
      rows: [
        ['Hostname', d.hostname],
        ['OS', d.os],
        ['Kernel', d.kernel],
        ['Architecture', d.arch],
        ['Virtualization', d.virtualization],
        ['Provider', d.provider],
        ['Boot Time', d.uptime.bootTime],
        ['Uptime', fmtUptime(d.uptime.seconds)],
        ['Load Average', d.load.map(l => l.toFixed(2)).join(' / ')],
      ]
    },
    {
      title: 'CPU', icon: 'cpu',
      rows: [
        ['Model', d.cpu.model],
        ['Vendor', d.cpu.vendor],
        ['Cores', d.cpu.cores],
        ['Threads/Core', d.cpu.threadsPerCore],
        ['Sockets', d.cpu.sockets],
      ]
    },
    {
      title: 'Memory', icon: 'memory-stick',
      rows: [
        ['Total RAM', fmt(d.memory.total)],
        ['Total Swap', fmt(d.memory.swap)],
      ]
    },
    {
      title: 'Storage', icon: 'hard-drive',
      rows: [
        ['Total', fmt(d.disk.total)],
        ['Used', fmt(d.disk.used)],
        ['Available', fmt(d.disk.avail)],
        ['Usage', d.disk.total ? ((d.disk.used / d.disk.total) * 100).toFixed(1) + '%' : '—'],
      ]
    },
    {
      title: 'Network', icon: 'network',
      rows: [
        ['Public IPv4', d.network.publicIPv4 || '—'],
        ['Public IPv6', d.network.publicIPv6 || '—'],
        ['Private IPs', d.network.privateIPs.join(', ') || '—'],
        ['DNS', d.network.dns.join(', ') || '—'],
        ...d.network.interfaces.map(i => [i.name, `${i.state} — ${i.addrs}`]),
      ]
    },
    {
      title: 'Software', icon: 'package',
      rows: [
        ['Node.js', d.software.node],
        ['npm', d.software.npm],
        ['Python', d.software.python],
        ['Docker', d.software.docker],
        ['Nginx', d.software.nginx],
        ['PM2', d.software.pm2],
      ]
    },
    {
      title: 'Running Services', icon: 'activity',
      rows: [
        ['PM2 Processes', d.counts.pm2Processes],
        ['Docker Containers', d.counts.dockerContainers],
        ['Nginx Sites', d.counts.nginxSites],
      ]
    },
  ];

  sections.forEach(sec => {
    const card = el('div', 'about-section');
    let rowsHtml = '';
    sec.rows.forEach(([label, value]) => {
      rowsHtml += `<div class="about-row"><span class="about-label">${label}</span><span class="about-value selectable">${value}</span></div>`;
    });
    card.innerHTML = `
      <div class="about-section-head"><i data-lucide="${sec.icon}"></i> ${sec.title}</div>
      <div class="about-rows">${rowsHtml}</div>
    `;
    grid.appendChild(card);
  });
}

function showToast(msg) {
  const toast = $('copy-toast');
  toast.textContent = msg;
  toast.classList.add('visible');
  setTimeout(() => toast.classList.remove('visible'), 2000);
}

window.copyAboutText = function() {
  if (!aboutData) return;
  const d = aboutData;
  const lines = [
    `${d.hostname} — VPS Details`,
    `${'—'.repeat(40)}`,
    `OS:             ${d.os}`,
    `Kernel:         ${d.kernel}`,
    `Arch:           ${d.arch}`,
    `Provider:       ${d.provider}`,
    `Virtualization: ${d.virtualization}`,
    ``,
    `CPU:            ${d.cpu.model}`,
    `Cores:          ${d.cpu.cores}`,
    `RAM:            ${fmt(d.memory.total)}`,
    `Swap:           ${fmt(d.memory.swap)}`,
    ``,
    `Disk Total:     ${fmt(d.disk.total)}`,
    `Disk Used:      ${fmt(d.disk.used)}`,
    `Disk Free:      ${fmt(d.disk.avail)}`,
    ``,
    `Public IPv4:    ${d.network.publicIPv4 || '—'}`,
    `Public IPv6:    ${d.network.publicIPv6 || '—'}`,
    `Private IPs:    ${d.network.privateIPs.join(', ')}`,
    ``,
    `Node.js:        ${d.software.node}`,
    `Python:         ${d.software.python}`,
    `Docker:         ${d.software.docker}`,
    `Nginx:          ${d.software.nginx}`,
    `PM2:            ${d.software.pm2}`,
    ``,
    `PM2 Processes:  ${d.counts.pm2Processes}`,
    `Docker Contrs:  ${d.counts.dockerContainers}`,
    `Nginx Sites:    ${d.counts.nginxSites}`,
    ``,
    `Uptime:         ${fmtUptime(d.uptime.seconds)}`,
    `Boot:           ${d.uptime.bootTime}`,
    `Load:           ${d.load.map(l => l.toFixed(2)).join(' / ')}`,
  ];
  navigator.clipboard.writeText(lines.join('\n')).then(() => showToast('Copied to clipboard'));
};

function drawAboutCard() {
  if (!aboutData) return null;
  const d = aboutData;
  const canvas = $('about-canvas');
  const W = 800, H = 480;
  canvas.width = W * 2;
  canvas.height = H * 2;
  const ctx = canvas.getContext('2d');
  ctx.scale(2, 2);

  // background
  ctx.fillStyle = '#0a0a0c';
  ctx.fillRect(0, 0, W, H);

  // subtle border
  ctx.strokeStyle = '#2a2a32';
  ctx.lineWidth = 1;
  ctx.roundRect(1, 1, W - 2, H - 2, 16);
  ctx.stroke();

  // accent line at top
  const grad = ctx.createLinearGradient(0, 0, W, 0);
  grad.addColorStop(0, '#6e8efb');
  grad.addColorStop(1, '#22d3ee');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, 3);

  // hostname
  ctx.fillStyle = '#e8e8ec';
  ctx.font = '700 22px Inter, sans-serif';
  ctx.fillText(d.hostname, 32, 44);

  // provider badge
  ctx.fillStyle = '#6e8efb22';
  ctx.font = '500 11px "JetBrains Mono", monospace';
  const badgeText = d.provider || 'VPS';
  const badgeW = ctx.measureText(badgeText).width + 16;
  ctx.roundRect(W - 32 - badgeW, 28, badgeW, 24, 4);
  ctx.fill();
  ctx.fillStyle = '#6e8efb';
  ctx.fillText(badgeText, W - 32 - badgeW + 8, 44);

  // OS line
  ctx.fillStyle = '#68687a';
  ctx.font = '400 12px "JetBrains Mono", monospace';
  ctx.fillText(`${d.os}  |  ${d.kernel}  |  ${d.arch}`, 32, 68);

  // divider
  ctx.fillStyle = '#2a2a32';
  ctx.fillRect(32, 82, W - 64, 1);

  // two-column layout
  const col1X = 32, col2X = W / 2 + 16;
  let y1 = 108, y2 = 108;
  const lineH = 22;

  function drawLabel(x, y, label, value, color) {
    ctx.fillStyle = '#68687a';
    ctx.font = '400 11px Inter, sans-serif';
    ctx.fillText(label, x, y);
    ctx.fillStyle = color || '#e8e8ec';
    ctx.font = '500 12px "JetBrains Mono", monospace';
    ctx.fillText(value, x + 110, y);
  }

  // Col 1 — Hardware
  ctx.fillStyle = '#a0a0aa';
  ctx.font = '600 11px Inter, sans-serif';
  ctx.fillText('HARDWARE', col1X, y1);
  y1 += lineH + 2;

  drawLabel(col1X, y1, 'CPU', d.cpu.model); y1 += lineH;
  drawLabel(col1X, y1, 'Cores', `${d.cpu.cores} cores`); y1 += lineH;
  drawLabel(col1X, y1, 'RAM', fmt(d.memory.total)); y1 += lineH;
  drawLabel(col1X, y1, 'Swap', fmt(d.memory.swap)); y1 += lineH;
  drawLabel(col1X, y1, 'Disk', `${fmt(d.disk.used)} / ${fmt(d.disk.total)}`); y1 += lineH;

  y1 += 10;
  ctx.fillStyle = '#a0a0aa';
  ctx.font = '600 11px Inter, sans-serif';
  ctx.fillText('NETWORK', col1X, y1);
  y1 += lineH + 2;

  drawLabel(col1X, y1, 'Public IPv4', d.network.publicIPv4 || '—'); y1 += lineH;
  if (d.network.privateIPs[0]) {
    drawLabel(col1X, y1, 'Private IP', d.network.privateIPs[0]); y1 += lineH;
  }
  d.network.interfaces.slice(0, 3).forEach(i => {
    drawLabel(col1X, y1, i.name, i.state, i.state === 'UP' ? '#34d399' : '#a0a0aa');
    y1 += lineH;
  });

  // Col 2 — Software
  ctx.fillStyle = '#a0a0aa';
  ctx.font = '600 11px Inter, sans-serif';
  ctx.fillText('SOFTWARE', col2X, y2);
  y2 += lineH + 2;

  drawLabel(col2X, y2, 'Node.js', d.software.node); y2 += lineH;
  drawLabel(col2X, y2, 'Python', d.software.python); y2 += lineH;
  drawLabel(col2X, y2, 'Docker', d.software.docker); y2 += lineH;
  drawLabel(col2X, y2, 'Nginx', d.software.nginx); y2 += lineH;
  drawLabel(col2X, y2, 'PM2', d.software.pm2); y2 += lineH;

  y2 += 10;
  ctx.fillStyle = '#a0a0aa';
  ctx.font = '600 11px Inter, sans-serif';
  ctx.fillText('SERVICES', col2X, y2);
  y2 += lineH + 2;

  drawLabel(col2X, y2, 'PM2 Procs', String(d.counts.pm2Processes), '#34d399'); y2 += lineH;
  drawLabel(col2X, y2, 'Docker', String(d.counts.dockerContainers), '#22d3ee'); y2 += lineH;
  drawLabel(col2X, y2, 'Nginx Sites', String(d.counts.nginxSites), '#6e8efb'); y2 += lineH;

  y2 += 10;
  ctx.fillStyle = '#a0a0aa';
  ctx.font = '600 11px Inter, sans-serif';
  ctx.fillText('UPTIME', col2X, y2);
  y2 += lineH + 2;

  drawLabel(col2X, y2, 'Up', fmtUptime(d.uptime.seconds), '#34d399'); y2 += lineH;
  drawLabel(col2X, y2, 'Boot', d.uptime.bootTime); y2 += lineH;
  drawLabel(col2X, y2, 'Load', d.load.map(l => l.toFixed(2)).join('  ')); y2 += lineH;

  // bottom bar
  ctx.fillStyle = '#111115';
  ctx.fillRect(0, H - 32, W, 32);
  ctx.fillStyle = '#2a2a32';
  ctx.fillRect(0, H - 32, W, 1);
  ctx.fillStyle = '#68687a';
  ctx.font = '400 10px "JetBrains Mono", monospace';
  const ts = new Date().toISOString().split('T')[0];
  ctx.fillText(`Generated ${ts}`, 32, H - 12);
  ctx.fillStyle = '#3a3a44';
  ctx.fillText(`vps-dashboard`, W - 32 - ctx.measureText('vps-dashboard').width, H - 12);

  return canvas;
}

window.downloadAboutCard = function() {
  const canvas = drawAboutCard();
  if (!canvas) return;
  const link = document.createElement('a');
  link.download = `${aboutData.hostname}-specs.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
  showToast('Card downloaded');
};

window.shareAboutCard = async function() {
  const canvas = drawAboutCard();
  if (!canvas) return;

  try {
    const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
    const file = new File([blob], `${aboutData.hostname}-specs.png`, { type: 'image/png' });

    if (navigator.share && navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: aboutData.hostname + ' — VPS Specs' });
    } else {
      // fallback: copy image to clipboard
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        showToast('Card image copied to clipboard');
      } catch {
        // second fallback: download
        downloadAboutCard();
      }
    }
  } catch (e) {
    if (e.name !== 'AbortError') downloadAboutCard();
  }
};

// ── Specs Only (no IPs, no services, no sensitive info) ──

window.copySpecsText = function() {
  if (!aboutData) return;
  const d = aboutData;
  const diskPct = d.disk.total ? ((d.disk.used / d.disk.total) * 100).toFixed(0) : '—';
  const lines = [
    d.hostname,
    '—'.repeat(30),
    `Provider:  ${d.provider}`,
    `OS:        ${d.os}`,
    `Arch:      ${d.arch}`,
    `CPU:       ${d.cpu.model} (${d.cpu.cores} cores)`,
    `RAM:       ${fmt(d.memory.total)}`,
    `Disk:      ${fmt(d.disk.total)} (${diskPct}% used)`,
    `Uptime:    ${fmtUptime(d.uptime.seconds)}`,
  ];
  navigator.clipboard.writeText(lines.join('\n')).then(() => showToast('Specs copied'));
};

function drawSpecsCard() {
  if (!aboutData || !currentSnapshot) return null;
  const d = aboutData;
  const snap = currentSnapshot;
  const canvas = $('about-canvas');
  const W = 620, H = 380;
  canvas.width = W * 2;
  canvas.height = H * 2;
  const ctx = canvas.getContext('2d');
  ctx.scale(2, 2);

  function rr(x, y, w, h, r) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
  }

  // bg
  ctx.fillStyle = '#0c0c10';
  ctx.fillRect(0, 0, W, H);

  // subtle glow
  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 300);
  glow.addColorStop(0, '#6e8efb08');
  glow.addColorStop(1, 'transparent');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // border
  ctx.strokeStyle = '#1e1e28';
  ctx.lineWidth = 1;
  rr(0.5, 0.5, W - 1, H - 1, 16);
  ctx.stroke();

  // top accent
  const topGrad = ctx.createLinearGradient(0, 0, W, 0);
  topGrad.addColorStop(0, '#6e8efb');
  topGrad.addColorStop(0.5, '#22d3ee');
  topGrad.addColorStop(1, '#34d399');
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, W, 3);

  // hostname
  ctx.fillStyle = '#f0f0f4';
  ctx.font = '700 24px Inter, sans-serif';
  ctx.fillText(d.hostname, 30, 42);

  // provider badge
  const provShort = (d.provider || 'VPS').length > 20 ? (d.provider || 'VPS').substring(0, 20) : (d.provider || 'VPS');
  ctx.font = '500 10px "JetBrains Mono", monospace';
  const bw = ctx.measureText(provShort).width + 16;
  ctx.fillStyle = '#6e8efb18';
  rr(W - 30 - bw, 26, bw, 24, 6);
  ctx.fill();
  ctx.strokeStyle = '#6e8efb44';
  ctx.lineWidth = 1;
  rr(W - 30 - bw, 26, bw, 24, 6);
  ctx.stroke();
  ctx.fillStyle = '#6e8efb';
  ctx.fillText(provShort, W - 30 - bw + 8, 42);

  // OS subtitle
  ctx.fillStyle = '#585868';
  ctx.font = '400 11px "JetBrains Mono", monospace';
  ctx.fillText(`${d.os}  //  ${d.arch}`, 30, 62);

  // ── CPU row ──
  const secY = 82;
  ctx.fillStyle = '#14141c';
  rr(30, secY, W - 60, 52, 10);
  ctx.fill();

  ctx.fillStyle = '#585868';
  ctx.font = '500 9px Inter, sans-serif';
  ctx.fillText('CPU', 46, secY + 18);
  ctx.fillStyle = '#e8e8ec';
  ctx.font = '600 13px "JetBrains Mono", monospace';
  ctx.fillText(d.cpu.model, 46, secY + 36);

  // core mini-gauges
  const dotsX = W - 70;
  for (let i = 0; i < d.cpu.cores; i++) {
    const dx = dotsX - i * 20;
    const cpuPct = snap.cores?.[i] ? parseFloat(snap.cores[i]) / 100 : 0;
    // bg ring
    ctx.strokeStyle = '#2a2a34';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(dx, secY + 26, 7, 0, Math.PI * 2);
    ctx.stroke();
    // value ring
    const cc = cpuPct > 0.8 ? '#f87171' : cpuPct > 0.5 ? '#fbbf24' : '#6e8efb';
    ctx.strokeStyle = cc;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(dx, secY + 26, 7, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * cpuPct);
    ctx.stroke();
  }
  ctx.fillStyle = '#585868';
  ctx.font = '400 9px "JetBrains Mono", monospace';
  ctx.fillText(d.cpu.cores + ' cores', dotsX - (d.cpu.cores - 1) * 20, secY + 46);

  // ── Three metric blocks ──
  const blockY = secY + 66;
  const blockW = (W - 60 - 20) / 3;

  const memPct = parseFloat(snap.mem?.percent || 0);
  const diskPct = d.disk.total ? (d.disk.used / d.disk.total) * 100 : 0;

  const blocks = [
    { label: 'MEMORY', value: fmt(d.memory.total), pct: memPct, sub: fmt(snap.mem?.used || 0) + ' used', color: '#22d3ee' },
    { label: 'STORAGE', value: fmt(d.disk.total), pct: diskPct, sub: fmt(d.disk.used) + ' used', color: diskPct > 85 ? '#f87171' : '#fbbf24' },
    { label: 'UPTIME', value: fmtUptime(d.uptime.seconds), pct: null, sub: d.uptime.bootTime, color: '#34d399' }
  ];

  blocks.forEach((b, i) => {
    const bx = 30 + i * (blockW + 10);

    ctx.fillStyle = '#14141c';
    rr(bx, blockY, blockW, 108, 10);
    ctx.fill();

    ctx.fillStyle = '#484858';
    ctx.font = '600 8px Inter, sans-serif';
    ctx.fillText(b.label, bx + 14, blockY + 18);

    ctx.fillStyle = '#e8e8ec';
    ctx.font = '700 16px "JetBrains Mono", monospace';
    ctx.fillText(b.value, bx + 14, blockY + 40);

    ctx.fillStyle = '#484858';
    ctx.font = '400 9px "JetBrains Mono", monospace';
    ctx.fillText(b.sub, bx + 14, blockY + 56);

    if (b.pct != null) {
      const barX = bx + 14, barY = blockY + 70, barW = blockW - 28, barH = 6;
      ctx.fillStyle = '#252530';
      rr(barX, barY, barW, barH, 3);
      ctx.fill();

      const fillW = Math.max(2, (b.pct / 100) * barW);
      const bg = ctx.createLinearGradient(barX, 0, barX + fillW, 0);
      bg.addColorStop(0, b.color + '66');
      bg.addColorStop(1, b.color);
      ctx.fillStyle = bg;
      rr(barX, barY, fillW, barH, 3);
      ctx.fill();

      ctx.fillStyle = b.color;
      ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.fillText(b.pct.toFixed(1) + '%', barX, blockY + 94);
    } else {
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.arc(bx + 20, blockY + 80, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = b.color + '33';
      ctx.beginPath();
      ctx.arc(bx + 20, blockY + 80, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#585868';
      ctx.font = '400 9px "JetBrains Mono", monospace';
      ctx.fillText('running', bx + 32, blockY + 84);
    }
  });

  // ── Load average ──
  const loadY = blockY + 122;
  ctx.fillStyle = '#14141c';
  rr(30, loadY, W - 60, 42, 10);
  ctx.fill();

  ctx.fillStyle = '#484858';
  ctx.font = '600 8px Inter, sans-serif';
  ctx.fillText('LOAD AVERAGE', 46, loadY + 15);

  const loadLabels = ['1m', '5m', '15m'];
  const maxLoad = d.cpu.cores;
  d.load.forEach((l, i) => {
    const lx = 46 + i * 170;
    const pct = Math.min(l / maxLoad, 1);
    const barW = 100;

    ctx.fillStyle = '#585868';
    ctx.font = '400 9px "JetBrains Mono", monospace';
    ctx.fillText(loadLabels[i], lx, loadY + 30);

    ctx.fillStyle = '#252530';
    rr(lx + 24, loadY + 23, barW, 5, 2.5);
    ctx.fill();

    const lc = pct > 0.8 ? '#f87171' : pct > 0.5 ? '#fbbf24' : '#6e8efb';
    ctx.fillStyle = lc;
    rr(lx + 24, loadY + 23, Math.max(2, pct * barW), 5, 2.5);
    ctx.fill();

    ctx.fillStyle = '#a0a0aa';
    ctx.font = '500 9px "JetBrains Mono", monospace';
    ctx.fillText(l.toFixed(2), lx + 28 + barW, loadY + 30);
  });

  // ── Bottom ──
  ctx.fillStyle = '#0a0a0e';
  ctx.fillRect(1, H - 28, W - 2, 27);
  ctx.fillStyle = '#1e1e28';
  ctx.fillRect(1, H - 28, W - 2, 1);

  ctx.fillStyle = '#3a3a48';
  ctx.font = '400 9px "JetBrains Mono", monospace';
  ctx.fillText(new Date().toISOString().replace('T', ' ').substring(0, 19), 30, H - 10);
  const kt = d.kernel;
  ctx.fillText(kt, W - 30 - ctx.measureText(kt).width, H - 10);

  return canvas;
}

window.downloadSpecsCard = function() {
  const canvas = drawSpecsCard();
  if (!canvas) return;
  const link = document.createElement('a');
  link.download = `${aboutData.hostname}-specs.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
  showToast('Specs card downloaded');
};

window.shareSpecsCard = async function() {
  const canvas = drawSpecsCard();
  if (!canvas) return;
  try {
    const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
    const file = new File([blob], `${aboutData.hostname}-specs.png`, { type: 'image/png' });
    if (navigator.share && navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: aboutData.hostname + ' specs' });
    } else {
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        showToast('Specs card copied to clipboard');
      } catch { downloadSpecsCard(); }
    }
  } catch (e) {
    if (e.name !== 'AbortError') downloadSpecsCard();
  }
};

// ── Auth ──
window.doLogout = async function() {
  try { await fetch('/logout', { method: 'POST' }); } catch {}
  window.location.href = '/login';
};

// ── Init ──
fetch('/api/capabilities').then(r => r.json()).then(c => { capabilities = c; }).catch(() => {});
connect();
icons();
