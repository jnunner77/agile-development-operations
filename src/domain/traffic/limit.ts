import { err, ok, type Result } from '#shared/result.ts';

// The monthly limit on the web traffic the server sends. Past it, only administrators are let in.
// deploy/ops/traffic.sh counts the traffic and decides; these are the settings administrators change.

export const DEFAULT_LIMIT_GIB = 20;
export const MIN_LIMIT_GIB = 1;
export const MAX_LIMIT_GIB = 500;

export type TrafficLimitError =
  | { readonly code: 'NOT_AN_INTEGER'; readonly field: 'limitGib' }
  | { readonly code: 'NUMBER_OUT_OF_RANGE'; readonly field: 'limitGib'; readonly min: number; readonly max: number };

export function parseLimitGib(value: number): Result<number, TrafficLimitError> {
  if (!Number.isInteger(value)) return err({ code: 'NOT_AN_INTEGER', field: 'limitGib' });
  if (value < MIN_LIMIT_GIB || value > MAX_LIMIT_GIB) return err({ code: 'NUMBER_OUT_OF_RANGE', field: 'limitGib', min: MIN_LIMIT_GIB, max: MAX_LIMIT_GIB });
  return ok(value);
}

/** A lift of the cutoff: the month it was for, and what had been used in it by then. */
export interface LiftedCutoff {
  readonly month: string;
  readonly atBytes: number;
}

export class TrafficSettings {
  readonly limitGib: number;
  readonly lift: LiftedCutoff | null;

  private constructor(limitGib: number, lift: LiftedCutoff | null) {
    this.limitGib = limitGib;
    this.lift = lift;
    Object.freeze(this);
  }

  /** Stored settings; a limit outside the range counts as the default. */
  static of(limitGib: number | undefined, lift: LiftedCutoff | null): TrafficSettings {
    const limit = limitGib === undefined ? undefined : parseLimitGib(limitGib);
    return new TrafficSettings(limit?.ok ? limit.value : DEFAULT_LIMIT_GIB, lift);
  }

  withLimit(limitGib: number): Result<TrafficSettings, TrafficLimitError> {
    const limit = parseLimitGib(limitGib);
    return limit.ok ? ok(new TrafficSettings(limit.value, this.lift)) : limit;
  }

  /** Lets everyone back in until one more limit's worth has been sent past `usedBytes` this month. */
  lifted(month: string, usedBytes: number): TrafficSettings {
    return new TrafficSettings(this.limitGib, { month, atBytes: usedBytes });
  }
}
