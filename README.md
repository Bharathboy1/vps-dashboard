# VPS Dashboard

Real-time VPS monitoring dashboard with live metrics, process management, file manager, and a web terminal. Works on any Linux VPS — auto-detects hardware, provider, and running services.

## Screenshots

### Login
![Login](screenshots/15-login.png)

### Overview
![Overview](screenshots/01-overview.png)
![Overview — PM2 & Docker summary](screenshots/02-overview-bottom.png)

### PM2 Process Manager
![PM2](screenshots/03-pm2.png)
![PM2 — Inline Logs](screenshots/04-pm2-logs.png)

### Docker Containers
![Docker](screenshots/05-docker.png)

### Systemd Services
![Services](screenshots/06-services.png)

### Nginx & SSL Certificates
![Nginx / SSL](screenshots/07-nginx-ssl.png)

### Security Audit
![Security](screenshots/08-security.png)

### System Journal
![Journal](screenshots/09-journal.png)

### Network Bandwidth
![Network](screenshots/10-network.png)

### Quick Actions
![Actions](screenshots/11-actions.png)

### File Manager
![Files](screenshots/12-files.png)

### Web Terminal
![Shell](screenshots/13-shell.png)

### About / Specs
![About](screenshots/14-about.png)

## Features

| Tab | What it does |
|-----|-------------|
| **Overview** | CPU gauges (per-core), memory, storage, disk I/O, live network rates, top processes, PM2 + Docker summary |
| **PM2** | Process cards with CPU/memory/uptime, restart/stop/start buttons, inline log viewer with copy/refresh |
| **Docker** | Container stats (CPU, memory, net I/O, block I/O), actions, inline logs |
| **Services** | Systemd service list with status, filter by running/failed/all, restart/stop/start |
| **Nginx / SSL** | Site list with upstreams, SSL certificate expiry monitor (color-coded), inline access/error log viewer |
| **Security** | Failed SSH login attempts, unique attacker IPs, active sessions, login audit |
| **Journal** | Systemd journal with priority filters (error/warning/info) and time range |
| **Network** | vnstat bandwidth charts — hourly, daily, monthly with RX/TX bars |
| **Actions** | One-click quick actions (nginx reload, certbot renew, speedtest, apt update, docker prune, etc.) with inline output |
| **Files** | Full file manager — browse, upload, download, edit, rename, delete, copy/cut/paste, drag-and-drop |
| **Shell** | Full interactive terminal in the browser (xterm.js + node-pty) |
| **About** | VPS specs with copy-to-clipboard, downloadable share card with live gauges |

## Security

- Password-protected login page (dark themed)
- Session-based auth with httpOnly cookies (7-day expiry)
- WebSocket connections authenticated via session cookie
- All API endpoints require authentication
- Logout button in the topbar

## Requirements

- **Linux VPS** (Ubuntu/Debian recommended, works on most distros)
- **Node.js** 18+ and npm
- **PM2** (optional — for PM2 tab)
- **Docker** (optional — for Docker tab)
- **vnstat** (optional — for bandwidth charts)
- **nginx** (optional — for Nginx/SSL tab and reverse proxy)
- **sudo access** (optional — for security logs, certs, service management)

Features auto-detect what's installed and show "not installed" for missing tools.

## Quick Start

```bash
# 1. Clone
git clone https://github.com/YOUR_USER/vps-dashboard.git
cd vps-dashboard

# 2. Install dependencies
npm install

# 3. Create your config
cp .env.example .env
nano .env
```

Edit `.env` with your values:

```env
DASH_USER=admin
DASH_PASS=your-secure-password
SUDO_PASS=your-sudo-password
PORT=9077
```

```bash
# 4. Start
node server.js

# Or with PM2 (recommended)
pm2 start ecosystem.config.js
pm2 save
```

Dashboard is now running at `http://your-server-ip:9077`

## Environment Variables

| Variable | Default | Required | Description |
|----------|---------|----------|-------------|
| `DASH_USER` | `admin` | Yes | Login username |
| `DASH_PASS` | `changeme` | Yes | Login password — **change this** |
| `SUDO_PASS` | _(empty)_ | No | Sudo password for privileged commands (certs, nginx, services, auth logs). Leave empty if using passwordless sudo. |
| `DASH_SECRET` | auto-generated | No | Session secret. Auto-generated on each restart if not set. Set a fixed value to persist sessions across restarts. |
| `PORT` | `9077` | No | Server port |

## Setting Up with HTTPS (Recommended)

### 1. Add a DNS A record

Point a subdomain to your server's public IP:

```
Type: A
Name: dash
Value: YOUR_SERVER_IP
```

### 2. Create nginx config

```bash
sudo nano /etc/nginx/sites-available/dash.example.com
```

```nginx
server {
    listen 80;
    server_name dash.example.com;

    location / {
        proxy_pass http://127.0.0.1:9077;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 86400s;
        proxy_send_timeout 86400s;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/dash.example.com /etc/nginx/sites-enabled/
sudo nginx -t && sudo nginx -s reload
```

### 3. Get SSL certificate

```bash
sudo certbot --nginx -d dash.example.com
```

### 4. Open firewall (if needed)

Ports 80 and 443 must be open. If using Oracle Cloud, AWS, etc., also open them in the cloud firewall/security list.

## What Works Without sudo

| Feature | Needs sudo |
|---------|-----------|
| CPU, memory, disk, network rates | No |
| PM2 management | No |
| Docker management | No (needs docker group) |
| Top processes | No |
| vnstat bandwidth | No |
| File manager | No (limited to user-readable paths) |
| Terminal | No |
| SSL certificate monitor | Yes |
| Nginx config test | Yes |
| Security / auth logs | Yes |
| Service management | Yes |
| Quick actions (nginx, apt, certbot) | Yes |
| Journal | Depends on permissions |

## What Gets Auto-Detected

- Hostname, OS, kernel, architecture
- Cloud provider (Oracle, AWS, Azure, GCP, DigitalOcean, Hetzner, Vultr, Linode, OVH, Contabo, etc.)
- CPU model, core count
- All disk devices
- Network interfaces (filters out loopback, docker bridges, veth)
- Installed tools (PM2, Docker, vnstat, nginx, certbot, speedtest, systemctl, journalctl)
- PM2 processes, Docker containers, nginx sites, SSL certificates
- Systemd services

## Stack

- **Backend**: Node.js, Express, WebSocket (`ws`), node-pty, multer
- **Frontend**: Vanilla JS, xterm.js, Lucide icons, Canvas API
- **Metrics**: `/proc/stat`, `/proc/meminfo`, `/proc/diskstats`, `/proc/net/dev`
- **Bandwidth**: vnstat JSON API
- **Fonts**: Inter, JetBrains Mono

## License

MIT
