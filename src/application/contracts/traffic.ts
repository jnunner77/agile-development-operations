/** What was counted this month, as deploy/ops/traffic.sh last published it. */
export interface TrafficUsage {
  /** The month in US Pacific time, as YYYY-MM. */
  readonly month: string;
  readonly usedBytes: number;
  /** The limit in force, which a lift raises for the rest of the month. */
  readonly limitBytes: number;
  /** Past the limit: only administrators are let in. */
  readonly over: boolean;
  /** When the traffic was last counted (ISO time). */
  readonly checkedAt: string;
}

/** Project settings → Traffic. */
export interface TrafficView {
  /** Whether this server counts traffic at all. */
  readonly counting: boolean;
  readonly usage: TrafficUsage | null;
  /** The limit administrators chose, in GiB. */
  readonly limitGib: number;
  /** Counting seems to have stopped: the figures are old. */
  readonly stale: boolean;
}
