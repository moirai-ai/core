import { Adapter } from '../agents/model.js';
import { type CliAdapter } from './adapter.js';
import { claudeAdapter } from './adapters/claude.js';

/** Every available adapter, keyed by id. Adding a CLI means adding an entry here. */
const ADAPTERS: Record<Adapter, CliAdapter> = {
  [Adapter.ClaudeCli]: claudeAdapter,
};

/** Look up the adapter that drives the given CLI. */
export function getAdapter(id: Adapter): CliAdapter {
  return ADAPTERS[id];
}
