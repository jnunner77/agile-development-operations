import { ok, type Result } from '#shared/result.ts';
import { requireSignedInAdmin, type AccessError } from '../access.ts';
import type { TrafficView } from '../contracts/traffic.ts';
import type { Identity } from '../sign-in/identity.ts';
import { trafficView, type TrafficDeps } from './deps.ts';

export class GetTraffic {
  readonly #deps: TrafficDeps;

  constructor(deps: TrafficDeps) {
    this.#deps = deps;
  }

  execute(input: { readonly identity: Identity }): Result<TrafficView, AccessError> {
    const access = requireSignedInAdmin(input.identity);
    if (!access.ok) return access;
    return ok(trafficView(this.#deps));
  }
}
