/** Structured JSON logging (pino) with secret redaction. */
import pino from "pino";

const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers[\"x-api-key\"]",
  "res.headers[\"set-cookie\"]",
  "headers.authorization",
  "headers[\"x-api-key\"]",
  "serviceRoleKey",
  "collectorApiKey",
  "ip",
  "request.ip",
];

export function createLogger(config) {
  const options = {
    level: config.logLevel,
    base: { service: "data-collector-api", env: config.nodeEnv },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: REDACT_PATHS, censor: "[redacted]" },
    formatters: {
      level: (label) => ({ level: label }),
    },
  };

  if (config.logPretty) {
    return pino({
      ...options,
      transport: {
        target: "pino-pretty",
        options: { colorize: true, translateTime: "SYS:HH:MM:ss", ignore: "pid,hostname,service,env" },
      },
    });
  }

  return pino(options);
}
