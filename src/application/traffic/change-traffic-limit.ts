import { err, ok, type Result } from '#shared/result.ts';
import { requireSignedInAdmin } from '../access.ts';
import type { TrafficView } from '../contracts/traffic.ts';
import type { Identity } from '../sign-in/identity.ts';
import { trafficView, type TrafficDeps, type TrafficError } from './deps.ts';

export class ChangeTrafficLimit {
  readonly #deps: TrafficDeps;

  constructor(deps: TrafficDeps) {
    this.#deps = deps;
  }

  execute(input: { readonly identity: Identity; readonly limitGib: number }): Result<TrafficView, TrafficError> {
    const access = requireSignedInAdmin(input.identity);
    if (!access.ok) return access;
    if (!this.#deps.monitor.usage()) return err({ code: 'TRAFFIC_NOT_COUNTED' });
    const changed = this.#deps.control.read().withLimit(input.limitGib);
    if (!changed.ok) return changed;
    this.#deps.control.save(changed.value);
    return ok(trafficView(this.#deps));
  }
}
