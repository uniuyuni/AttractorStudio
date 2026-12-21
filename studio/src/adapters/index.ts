import type { CliAdapter } from '../adapter.ts';
import { cliFor } from '../models.ts';
import type { AuthMode } from '../types.ts';
import { agyAdapter } from './agy.ts';
import { claudeAdapter } from './claude.ts';
import { codexAdapter } from './codex.ts';
import { geminiAdapter } from './gemini.ts';

export const ADAPTERS: Record<string, CliAdapter> = { claude: claudeAdapter, codex: codexAdapter, gemini: geminiAdapter, agy: agyAdapter };

/** The CLI that runs this model with this billing. */
export const adapterFor = (model: string, auth: AuthMode): CliAdapter => getAdapter(cliFor(model, auth));

export function getAdapter(id: string): CliAdapter {
  const a = ADAPTERS[id];
  if (!a) throw new Error(`unknown CLI adapter "${id}" (have: ${Object.keys(ADAPTERS).join(', ')})`);
  return a;
}
