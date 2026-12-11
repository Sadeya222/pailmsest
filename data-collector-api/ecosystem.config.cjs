/**
 * PM2 process file for the virtual server.
 *   pm2 start ecosystem.config.cjs --env production
 *   pm2 save && pm2 startup
 */
module.exports = {
  apps: [
    {
      name: "data-collector-api",
      script: "src/server.js",
      cwd: __dirname,
      instances: Number(process.env.PM2_INSTANCES || 1),
      exec_mode: process.env.PM2_INSTANCES > 1 ? "cluster" : "fork",
      autorestart: true,
      watch: false,
      max_memory_restart: "300M",
      restart_delay: 2000,
      min_uptime: "10s",
      max_restarts: 20,
      kill_timeout: 15000,
      listen_timeout: 10000,
      merge_logs: true,
      time: true,
      error_file: "logs/error.log",
      out_file: "logs/out.log",
      env: {
        NODE_ENV: "development",
        PORT: 8787,
        LOG_PRETTY: "true",
      },
      env_production: {
        NODE_ENV: "production",
        PORT: 8787,
        LOG_LEVEL: "info",
        LOG_PRETTY: "false",
        // Secrets are read from .env in the service cwd; PM2 never sees them
        // in this file, so `pm2 save` output stays safe to commit.
      },
    },
  ],
};
