/**
 * Process entry point: boot, listen, graceful shutdown.
 */
import { loadConfig, ConfigError } from "./config.js";
import { createLogger } from "./logger.js";
import { buildApp } from "./app.js";

async function main() {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`\n${err.message}\n\nCopy data-collector-api/.env.example to .env and fill it in.\n\n`);
      process.exit(78); // EX_CONFIG
    }
    throw err;
  }

  const logger = createLogger(config);
  const app = await buildApp({ config, logger });

  let shuttingDown = false;
  const shutdown = async (signal, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal, timeout_ms: config.shutdownTimeoutMs }, "shutting down");

    const forceExit = setTimeout(() => {
      logger.fatal({ signal }, "graceful shutdown timed out, forcing exit");
      process.exit(exitCode === 0 ? 1 : exitCode);
    }, config.shutdownTimeoutMs);
    forceExit.unref();

    try {
      await app.close();
      logger.info({ signal }, "shutdown complete");
      clearTimeout(forceExit);
      process.exit(exitCode);
    } catch (err) {
      logger.error({ err, signal }, "error during shutdown");
      clearTimeout(forceExit);
      process.exit(1);
    }
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGHUP", () => void shutdown("SIGHUP"));
  process.on("unhandledRejection", (reason) => {
    logger.error({ err: reason }, "unhandled rejection");
  });
  process.on("uncaughtException", (err) => {
    logger.fatal({ err }, "uncaught exception");
    void shutdown("uncaughtException", 1);
  });

  try {
    await app.listen({ host: config.host, port: config.port });
    logger.info(
      {
        host: config.host,
        port: config.port,
        auth_mode: config.authMode,
        cors_origins: config.corsOrigins,
        window_days: config.windowDays,
        body_limit_bytes: config.bodyLimitBytes,
        rate_limit: `${config.rateLimitMax}/${config.rateLimitWindow}`,
      },
      "data-collector-api listening",
    );
  } catch (err) {
    logger.fatal({ err }, "failed to listen");
    process.exit(1);
  }
}

main().catch((err) => {
  process.stderr.write(`fatal: ${err?.stack ?? err}\n`);
  process.exit(1);
});
