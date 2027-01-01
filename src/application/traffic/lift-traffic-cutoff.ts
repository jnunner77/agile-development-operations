import { err, ok, type Result } from '#shared/result.ts';
import { requireSignedInAdmin } from '../access.ts';
import type { TrafficView } from '../contracts/traffic.ts';
import type { Identity } from '../sign-in/identity.ts';
import { trafficView, type TrafficDeps, type TrafficError } from './deps.ts';

/** Let everyone back in for one more limit's worth of traffic this month. */
export class LiftTrafficCutoff {
  readonly #deps: TrafficDeps;

  constructor(deps: TrafficDeps) {
    this.#deps = deps;
  }

  execute(input: { readonly identity: Identity }): Result<TrafficView, TrafficError> {
    const access = requireSignedInAdmin(input.identity);
    if (!access.ok) return access;
    const usage = this.#deps.monitor.usage();
    if (!usage) return err({ code: 'TRAFFIC_NOT_COUNTED' });
    if (!usage.over) return err({ code: 'TRAFFIC_NOT_OVER' });
    this.#deps.control.save(this.#deps.control.read().lifted(usage.month, usage.usedBytes));
    return ok(trafficView(this.#deps));
  }
}
