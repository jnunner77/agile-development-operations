import type { TrafficUsage } from '#application/contracts/traffic.ts';
import type { TrafficControl, TrafficMonitor } from '#application/traffic/ports.ts';
import { TrafficSettings } from '#domain/traffic/limit.ts';

/** A counter that holds what it's given; with nothing, the server counts no traffic. */
export class MemoryTrafficMonitor implements TrafficMonitor {
  #usage: TrafficUsage | null = null;
  readonly #listeners = new Set<() => void>();

  constructor(usage: TrafficUsage | null = null) {
    this.#usage = usage;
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

  set(usage: TrafficUsage | null): void {
    const was = this.closed();
    this.#usage = usage;
    if (!was && this.closed()) for (const listener of this.#listeners) listener();
  }
}

export class MemoryTrafficControl implements TrafficControl {
  #settings = TrafficSettings.of(undefined, null);

  read(): TrafficSettings {
    return this.#settings;
  }

  save(settings: TrafficSettings): void {
    this.#settings = settings;
  }
}
