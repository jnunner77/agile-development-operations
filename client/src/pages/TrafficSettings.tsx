import { useCallback, useEffect, useState } from 'react';
import type { TrafficView } from '#application/contracts/traffic.ts';
import { MAX_LIMIT_GIB, MIN_LIMIT_GIB } from '#domain/traffic/limit.ts';
import { trafficApi } from '../api';
import { confirmDialog } from '../components/common';
import { timeAgo } from '../lib/format';
import { toast } from '../store';

const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong');
const gib = (bytes: number) => Number((bytes / 1024 ** 3).toFixed(1));

/** The counter decides every 10 seconds and the server reads that every 5. */
const REFRESH_MS = 5_000;

/** Project settings > Traffic: the monthly limit on what the server sends. */
export function TrafficSettings() {
  const [view, setView] = useState<TrafficView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** What's typed in the limit field, while it differs from the saved limit. */
  const [draft, setDraft] = useState<string | null>(null);

  const reload = useCallback(() => {
    trafficApi
      .get()
      .then((v) => {
        setView(v);
        setLoadError(null);
      })
      .catch((err) => setLoadError(errorText(err)));
  }, []);
  useEffect(() => {
    reload();
    const timer = setInterval(reload, REFRESH_MS);
    return () => clearInterval(timer);
  }, [reload]);

  if (!view) return <div className={`settings-card ${loadError ? 'form-error' : 'muted'}`}>{loadError ?? 'Loading…'}</div>;

  const { usage } = view;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setView(await trafficApi.setLimit(Number(draft)));
      setDraft(null);
      toast('Limit saved. It applies within about 15 seconds.', 'success');
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };

  const lift = async () => {
    const ok = await confirmDialog({
      title: 'Lift the cutoff?',
      message: `Opens the sites for another ${view.limitGib} GiB this month.`,
      confirmLabel: 'Lift the cutoff',
    });
    if (!ok) return;
    try {
      setView(await trafficApi.lift());
      toast('Cutoff lifted. The sites open within about 15 seconds.', 'success');
    } catch (err) {
      toast(errorText(err), 'error');
    }
  };

  return (
    <div className="settings-stack">
      <div className="settings-card">
        <h2>Traffic this month</h2>
        <p className="muted small">
          What this server sends from all its sites, counted together. Past the limit, only administrators are let in until the 1st (Pacific time) or until one of you lifts
          it. API tokens are refused too.
        </p>
        <p className="muted small">Past the limit, refusals still use a little billed traffic, so this isn't a maximum bill.</p>
        {loadError && <div className="form-error">{loadError}</div>}
        {!usage ? (
          <p>This server doesn't count traffic.</p>
        ) : (
          <>
            {view.stale && <div className="form-error">Counting seems to have stopped, so these figures are old.</div>}
            <div className="progress">
              <div className="progress-label">
                <strong>{gib(usage.usedBytes)}</strong> of {gib(usage.limitBytes)} GiB used in {usage.month}
              </div>
              <div
                className="progress-track"
                role="progressbar"
                aria-label="Traffic used this month"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.min(100, Math.round((usage.usedBytes / usage.limitBytes) * 100))}
              >
                <div className={`progress-fill ${usage.over ? 'over' : ''}`} style={{ width: `${Math.min(100, (usage.usedBytes / usage.limitBytes) * 100)}%` }} />
              </div>
            </div>
            <p className={usage.over ? 'warn' : ''}>{usage.over ? 'The limit is reached: only administrators are let in.' : 'Everyone is let in.'}</p>
            <p className="muted small" title={usage.checkedAt}>
              Last counted {timeAgo(usage.checkedAt)}.
            </p>
            {usage.over && (
              <button className="btn" type="button" onClick={() => void lift()}>
                Lift the cutoff
              </button>
            )}
          </>
        )}
      </div>

      {usage && (
        <form className="settings-card form" onSubmit={save}>
          <h2>Monthly limit</h2>
          <label>
            Limit in GiB ({MIN_LIMIT_GIB} to {MAX_LIMIT_GIB})
            <input type="number" min={MIN_LIMIT_GIB} max={MAX_LIMIT_GIB} step={1} required value={draft ?? view.limitGib} onChange={(e) => setDraft(e.target.value)} />
          </label>
          <div className="muted small">Changes apply within about 15 seconds.</div>
          <div>
            <button className="btn btn-primary" type="submit" disabled={draft === null || draft === String(view.limitGib)}>
              Save
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
