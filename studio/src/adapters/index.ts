import type { CliAdapter } from '../adapter.ts';
import { cliFor } from '../models.ts';
import { agyAdapter } from './agy.ts';
import { claudeAdapter } from './claude.ts';
import { codexAdapter } from './codex.ts';

export const ADAPTERS: Record<string, CliAdapter> = { claude: claudeAdapter, codex: codexAdapter, agy: agyAdapter };

/** The CLI that runs this model. */
export const adapterFor = (model: string): CliAdapter => getAdapter(cliFor(model));

export function getAdapter(id: string): CliAdapter {
  const a = ADAPTERS[id];
  if (!a) throw new Error(`unknown CLI adapter "${id}" (have: ${Object.keys(ADAPTERS).join(', ')})`);
  return a;
}
