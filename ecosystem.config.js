module.exports = {
  apps: [{
    name: 'vps-dashboard',
    script: 'server.js',
    env: {
      NODE_ENV: 'production'
    },
    max_memory_restart: '256M',
    autorestart: true
  }]
};
