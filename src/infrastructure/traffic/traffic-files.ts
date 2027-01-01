import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { TrafficUsage } from '#application/contracts/traffic.ts';
import type { TrafficControl, TrafficMonitor } from '#application/traffic/ports.ts';
import { TrafficSettings, type LiftedCutoff } from '#domain/traffic/limit.ts';

// The files deploy/ops/traffic.sh shares with the app, in TRAFFIC_DIR: state/usage.json (written by
// the script) and control/settings (written by either).

const READ_EVERY_MS = 5_000;

const missing = (error: unknown) => error instanceof Error && 'code' in error && error.code === 'ENOENT';

function parseUsage(text: string): TrafficUsage | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const { month, usedBytes, limitBytes, over, checkedAt } = value as Record<string, unknown>;
  if (typeof month !== 'string' || typeof usedBytes !== 'number' || typeof limitBytes !== 'number') return undefined;
  if (typeof over !== 'boolean' || typeof checkedAt !== 'string') return undefined;
  return { month, usedBytes, limitBytes, over, checkedAt };
}

/**
 * Reads the counter's figures now and then every few seconds. No file means nothing is counted, so
 * everyone is let in; a file that can't be read or understood leaves the last decision standing.
 */
export class FileTrafficMonitor implements TrafficMonitor {
  readonly #file: string;
  readonly #listeners = new Set<() => void>();
  #usage: TrafficUsage | null = null;
  #timer: NodeJS.Timeout | undefined;

  constructor(dir: string) {
    this.#file = path.join(dir, 'state', 'usage.json');
    this.refresh();
  }

  start(everyMs = READ_EVERY_MS): void {
    this.#timer = setInterval(() => this.refresh(), everyMs);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
  }

  refresh(): void {
    const was = this.closed();
    let text: string;
    try {
      text = fs.readFileSync(this.#file, 'utf8');
    } catch (error) {
      if (missing(error)) this.#usage = null;
      return;
    }
    this.#usage = parseUsage(text) ?? this.#usage;
    if (!was && this.closed()) for (const listener of this.#listeners) listener();
  }

  usage(): TrafficUsage | null {
    return this.#usage;
  }

  closed(): boolean {
    return this.#usage?.over === true;
  }

  onClosed(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}

/** control/settings: `limit_gib`, `lifted_month` and `lifted_at`, one `key=value` a line. */
export class FileTrafficControl implements TrafficControl {
  readonly #file: string;

  constructor(dir: string) {
    this.#file = path.join(dir, 'control', 'settings');
  }

  read(): TrafficSettings {
    let text = '';
    try {
      text = fs.readFileSync(this.#file, 'utf8');
    } catch (error) {
      if (!missing(error)) throw error;
    }
    const value = (key: string, pattern: string) => new RegExp(`^${key}=(${pattern})$`, 'm').exec(text)?.[1];
    const limit = value('limit_gib', '\\d{1,3}');
    const month = value('lifted_month', '\\d{4}-\\d{2}');
    const at = value('lifted_at', '\\d{1,18}');
    const lift: LiftedCutoff | null = month && at ? { month, atBytes: Number(at) } : null;
    return TrafficSettings.of(limit === undefined ? undefined : Number(limit), lift);
  }

  save(settings: TrafficSettings): void {
    const lines = [`limit_gib=${settings.limitGib}`];
    if (settings.lift) lines.push(`lifted_month=${settings.lift.month}`, `lifted_at=${settings.lift.atBytes}`);
    // Renamed into place, so the script never reads half a file.
    const temporary = `${this.#file}.${randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(temporary, `${lines.join('\n')}\n`, { mode: 0o644, flag: 'wx' });
    fs.renameSync(temporary, this.#file);
  }
}
