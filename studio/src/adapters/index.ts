import type { CliAdapter } from '../adapter.ts';
import { claudeAdapter } from './claude.ts';

const ADAPTERS: Record<string, CliAdapter> = { claude: claudeAdapter };

export function getAdapter(id: string): CliAdapter {
  const a = ADAPTERS[id];
  if (!a) throw new Error(`unknown CLI adapter "${id}" (have: ${Object.keys(ADAPTERS).join(', ')})`);
  return a;
}
