import type { TrafficLimitError } from '#domain/traffic/limit.ts';
import type { AccessError } from '../access.ts';
import type { TrafficView } from '../contracts/traffic.ts';
import type { Clock } from '../ports.ts';
import type { TrafficControl, TrafficMonitor } from './ports.ts';

export type TrafficError = AccessError | TrafficLimitError | { readonly code: 'TRAFFIC_NOT_COUNTED' } | { readonly code: 'TRAFFIC_NOT_OVER' };

export interface TrafficDeps {
  readonly monitor: TrafficMonitor;
  readonly control: TrafficControl;
  readonly clock: Clock;
}

/** The counter publishes every 10 seconds; after this long without, it seems to have stopped. */
const STALE_AFTER_MS = 5 * 60_000;

export function trafficView({ monitor, control, clock }: TrafficDeps): TrafficView {
  const usage = monitor.usage();
  return {
    counting: usage !== null,
    usage,
    limitGib: control.read().limitGib,
    stale: usage !== null && !(clock.now().getTime() - Date.parse(usage.checkedAt) <= STALE_AFTER_MS),
  };
}
