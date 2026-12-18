const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };

const current = LEVELS[process.env.LOG_LEVEL] ?? LEVELS.info;

function format(level, scope, message, meta) {
  const time = new Date().toISOString();
  const base = `[${time}] [${level.toUpperCase()}] [${scope}] ${message}`;
  if (meta === undefined) return base;
  const extra = meta instanceof Error ? meta.stack || meta.message : JSON.stringify(meta);
  return `${base} ${extra}`;
}

function createLogger(scope = 'app') {
  const write = (level, message, meta) => {
    if (LEVELS[level] > current) return;
    const line = format(level, scope, message, meta);
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
  };

  return {
    error: (msg, meta) => write('error', msg, meta),
    warn: (msg, meta) => write('warn', msg, meta),
    info: (msg, meta) => write('info', msg, meta),
    debug: (msg, meta) => write('debug', msg, meta),
  };
}

module.exports = { createLogger };
