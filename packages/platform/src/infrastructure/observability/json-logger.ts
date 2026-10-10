import type { LogFields, Logger } from '../../domain/logger.port.js';

type Level = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_WEIGHT: Readonly<Record<Level, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

/** Logger estructurado JSON: una línea por entrada, legible por CloudWatch Logs Insights. */
export class JsonLogger implements Logger {
  private readonly threshold: number;

  public constructor(
    private readonly base: LogFields,
    level: Level = 'info',
    private readonly sink: (line: string) => void = (line) => {
      // eslint-disable-next-line no-console -- el transporte de logs de Lambda es stdout
      console.log(line);
    },
  ) {
    this.threshold = LEVEL_WEIGHT[level];
  }

  public debug(message: string, fields?: LogFields): void {
    this.write('debug', message, fields);
  }

  public info(message: string, fields?: LogFields): void {
    this.write('info', message, fields);
  }

  public warn(message: string, fields?: LogFields): void {
    this.write('warn', message, fields);
  }

  public error(message: string, fields?: LogFields): void {
    this.write('error', message, fields);
  }

  public child(fields: LogFields): Logger {
    const level = (Object.keys(LEVEL_WEIGHT) as Level[]).find(
      (key) => LEVEL_WEIGHT[key] === this.threshold,
    );
    return new JsonLogger({ ...this.base, ...fields }, level ?? 'info', this.sink);
  }

  private write(level: Level, message: string, fields?: LogFields): void {
    if (LEVEL_WEIGHT[level] < this.threshold) return;
    this.sink(
      JSON.stringify({
        level,
        message,
        timestamp: new Date().toISOString(),
        ...this.base,
        ...fields,
      }),
    );
  }
}

export const createLogger = (service: string, level: Level = 'info'): Logger =>
  new JsonLogger({ service }, level);
