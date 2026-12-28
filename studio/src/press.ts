/**
 * What came of the person's last press of "go on" (or of handing over answers) on a run. A press can be refused, can
 * take a moment to get going, or can end again within seconds; the run's page says which, and keeps saying it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { lastError } from './explain.ts';
import { chainAlive, chainLog, chainOf, readChain } from './fixChain.ts';
import { readState, tail, workingOn } from './projects.ts';
import { lockState } from './runLock.ts';

export interface Press { at: string; /** Why it was refused, and the run that was in the way. */ refused?: string; other?: string }
export interface PressView extends Press { phase: 'refused' | 'starting' | 'working' | 'ended' | 'never-started'; ranMs?: number; reason?: string }

const pressFile = (runRoot: string) => path.join(runRoot, 'press.json');
export const savePress = (runRoot: string, p: Press) => fs.writeFileSync(pressFile(runRoot), JSON.stringify(p) + '\n');

export function pressView(runRoot: string): PressView | null {
  let p: Press;
  try { p = JSON.parse(fs.readFileSync(pressFile(runRoot), 'utf8')) as Press; } catch { return null; }
  const s = readState(runRoot);
  if (workingOn(runRoot)) return p.refused ? null : { ...p, phase: 'working' };
  if (s?.final?.kind === 'done') return null;
  if (p.refused) return { ...p, phase: 'refused' };
  const lock = lockState(runRoot);
  if (lock && Date.parse(lock.startedAt) >= Date.parse(p.at)) {
    const end = lock.endedAt ? Date.parse(lock.endedAt) : lock.at;
    return { ...p, phase: 'ended', ranMs: Math.max(0, end - Date.parse(lock.startedAt)) };
  }
  const chain = chainOf(runRoot);
  if (chain && chainAlive(chain.reviewRoot)) return { ...p, phase: 'starting' };
  const stopped = chain ? readChain(chain.reviewRoot)?.stopped : null;
  const reason = stopped && Date.parse(stopped.at) >= Date.parse(p.at) ? stopped.text
    : lastError(tail(chain ? chainLog(chain.reviewRoot) : path.join(runRoot, 'console.log'), 20));
  return { ...p, phase: 'never-started', ...(reason ? { reason } : {}) };
}
