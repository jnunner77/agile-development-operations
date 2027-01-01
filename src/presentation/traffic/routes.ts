import type { IncomingMessage, ServerResponse } from 'node:http';
import { requireSignedInAdmin } from '#application/access.ts';
import type { Identity } from '#application/sign-in/identity.ts';
import type { ChangeTrafficLimit } from '#application/traffic/change-traffic-limit.ts';
import type { GetTraffic } from '#application/traffic/get-traffic.ts';
import type { LiftTrafficCutoff } from '#application/traffic/lift-traffic-cutoff.ts';
import type { RequestContext } from '../http/context.ts';
import { fail, input, respond } from '../http/handlers.ts';
import { number, object, required, type Parsed } from '../http/parse.ts';
import { Router } from '../http/router.ts';
import { ok } from '#shared/result.ts';

export interface TrafficRouteDeps {
  readonly context: RequestContext;
  readonly getTraffic: Pick<GetTraffic, 'execute'>;
  readonly changeTrafficLimit: Pick<ChangeTrafficLimit, 'execute'>;
  readonly liftTrafficCutoff: Pick<LiftTrafficCutoff, 'execute'>;
}

export function parseTrafficLimit(value: unknown): Parsed<{ readonly limitGib: number }> {
  const body = object(value, ['limitGib']);
  if (!body.ok) return body;
  const limitGib = required(body.value, 'limitGib', number);
  return limitGib.ok ? ok({ limitGib: limitGib.value }) : limitGib;
}

/** The monthly traffic limit, relative to /api. Signed-in administrators only. */
export function trafficRoutes(deps: TrafficRouteDeps): Router {
  const admins =
    (handle: (req: IncomingMessage, res: ServerResponse, identity: Identity) => Promise<void>) =>
    async (req: IncomingMessage, res: ServerResponse) => {
      const { identity } = deps.context.identity(req, res);
      const access = requireSignedInAdmin(identity);
      if (!access.ok) return fail(res, access.error);
      return handle(req, res, identity);
    };

  return new Router()
    .add(
      'GET',
      '/traffic',
      admins(async (_req, res, identity) => respond(res, deps.getTraffic.execute({ identity }))),
    )
    .add(
      'PUT',
      '/traffic/limit',
      admins(async (req, res, identity) => {
        const body = await input(req, res, parseTrafficLimit);
        if (body.ok) respond(res, deps.changeTrafficLimit.execute({ identity, limitGib: body.value.limitGib }));
      }),
    )
    .add(
      'POST',
      '/traffic/lift',
      admins(async (_req, res, identity) => respond(res, deps.liftTrafficCutoff.execute({ identity }))),
    );
}
