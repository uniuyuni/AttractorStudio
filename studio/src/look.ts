/**
 * How a project looks in the screen: its colour, its icon, whether it is pinned to the top, and the last ended run
 * the person has seen. Kept in the records folder (project/look.json), so projects run from the command line have one
 * too. Nothing in a run reads it.
 */
import fs from 'node:fs';
import path from 'node:path';

export const COLORS = ['blue', 'teal', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'gray'] as const;
export type Color = (typeof COLORS)[number];

export interface Look {
  /** Absent = chosen from the name, so that projects differ without any setting. */
  color?: Color;
  /** One character (an emoji, a letter). Absent = the first letter of the name shown. */
  icon?: string;
  pinned?: boolean;
  /** The ended run the person has already seen: it no longer asks for attention. */
  seen?: string;
}

const lookFile = (runsRoot: string) => path.join(runsRoot, 'project', 'look.json');

export function readLook(runsRoot: string): Look {
  try {
    const o = JSON.parse(fs.readFileSync(lookFile(runsRoot), 'utf8'));
    return typeof o === 'object' && o !== null ? o : {};
  } catch { return {}; }
}

/** One character as a person counts them: an emoji made of several code points is one. */
const isOneCharacter = (t: string) => t.trim() === t && t.length <= 32 && [...new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(t)].length === 1 && !/[\p{Cc}\p{Zs}]/u.test(t);

/** Changes only what is given; null (or false for the pin) takes a setting away. */
export function saveLook(runsRoot: string, change: { color?: unknown; icon?: unknown; pinned?: unknown; seen?: unknown }): Look {
  const next: Look = { ...readLook(runsRoot) };
  if (change.color === null) delete next.color;
  else if (change.color !== undefined) {
    if (!COLORS.includes(change.color as Color)) throw new Error('その色はありません');
    next.color = change.color as Color;
  }
  if (change.icon === null || change.icon === '') delete next.icon;
  else if (change.icon !== undefined) {
    if (typeof change.icon !== 'string' || !isOneCharacter(change.icon)) throw new Error('アイコンは絵文字か文字を1つだけ入れてください');
    next.icon = change.icon;
  }
  if (change.pinned === true) next.pinned = true;
  else if (change.pinned !== undefined) delete next.pinned;
  if (typeof change.seen === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(change.seen)) next.seen = change.seen;
  fs.mkdirSync(path.dirname(lookFile(runsRoot)), { recursive: true });
  fs.writeFileSync(lookFile(runsRoot), JSON.stringify(next, null, 2) + '\n');
  return next;
}
