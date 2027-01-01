import type { TrafficSettings } from '#domain/traffic/limit.ts';
import type { TrafficUsage } from '../contracts/traffic.ts';

/** What the server's traffic counter has decided. */
export interface TrafficMonitor {
  /** The latest figures, or null when nothing is counted. */
  usage(): TrafficUsage | null;
  /** Past the limit: only administrators are let in. */
  closed(): boolean;
  /** Call `listener` each time the server goes from open to closed; returns a function that stops it. */
  onClosed(listener: () => void): () => void;
}

/** The settings the counter reads, which administrators change. */
export interface TrafficControl {
  read(): TrafficSettings;
  save(settings: TrafficSettings): void;
}
