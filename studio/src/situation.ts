/**
 * What a run is doing at this moment, and what the person does next, in one place. The list, the sidebar and the run's
 * page all show these words, so they cannot disagree with each other or with the process that is really at work.
 */
import fs from 'node:fs';
import path from 'node:path';
import { explainRun, type ActionKind } from './explain.ts';
import { cloudView } from './cloud.ts';
import { chainAlive, chainOf } from './fixChain.ts';
import { pressView } from './press.ts';
import { guiFile, readGui, readState, runBrief, tail, workingOn, type ActiveRole, type RunBrief } from './projects.ts';
import { parseQuestions } from './questions.ts';
import { leftToCheck } from './report.ts';
import { lockState } from './runLock.ts';

export type Tone = 'work' | 'you' | 'stop' | 'ok' | 'idle';
export interface Situation {
  tone: Tone;
  /** Two to five characters: the word beside the dot. */
  word: string;
  /** One sentence: what is going on. */
  title: string;
  /** One sentence: what the person does, or that there is nothing to do. */
  next: string;
  /** Since when (ms), where that is known. */
  since: number | null;
}

const DOING: Record<string, string> = {
  build: '作っています', plan: '作り方を設計しています', code: 'コードを書いています', fix: 'レビューの指摘を直しています', audit: '出来を確かめています',
  'lens-code-review': 'コードをレビューしています', 'lens-spec-review': '仕様をレビューしています', scenarios: '作る役に見せない利用場面を書いています', council: '進め方を相談しています', dissent: '進め方を相談しています', chair: '進め方を相談しています',
  research: '外の情報を調べています', inspect: '不具合を探しています', verify: '見つかった指摘を確かめています', learn: '学びをまとめています',
};
const doing = (a: ActiveRole[]): string => (!a.length ? '次の役を準備しています' : a[0]!.role.startsWith('review-') ? 'プロジェクト全体をレビューしています' : DOING[a[0]!.role] ?? '作業しています');

const STOP_WORD: Record<string, string> = { limit: '上限で停止', safety: '安全停止', regression: '後退で停止', stalled: '行き詰まり', 'preflight-failed': '確認で停止', 'plan-window': '枠切れで停止' };
/** What the first button of a stopped run's page does. */
const NEXT: Partial<Record<ActionKind, string>> = {
  resume: '「続きから再開」で、止まった所から続けられます。', raise: '上限を上げると、止まった所から続けられます。', recheck: '「安全判定を調べ直す」で、誤りだったかを確かめられます（費用なし）。',
  preflight: '設定を直してから「事前確認だけ行う」で確かめ、再開します。', next: '続け方を選んで、新しい実行を始められます。', 'audit-again': 'アプリを自分で触って確かめるか、「確認だけやり直す」を押してください。',
};
const NOTHING = 'いま、あなたがすることはありません。';

const stopFile = (runRoot: string) => path.join(runRoot, 'stop.json');
/** The person has told this process to stop; it ends the role at work first. */
export const saveStop = (runRoot: string, pid: number) => fs.writeFileSync(stopFile(runRoot), JSON.stringify({ pid }) + '\n');
export const stopping = (runRoot: string, pid: number): boolean => { try { return (JSON.parse(fs.readFileSync(stopFile(runRoot), 'utf8')) as { pid: number }).pid === pid; } catch { return false; } };

/** A process that stands in for several runs (a chain of fixes in the cloud) is told to stop on the page of any of them. */
export function stopWanted(lockDir: string, pid: number): boolean {
  const runs = lockDir.slice(0, lockDir.lastIndexOf(`${path.sep}runs${path.sep}`) + 5);
  return fs.readdirSync(runs).some((id) => stopping(path.join(runs, id), pid));
}

export function situationOf(runRoot: string, b: RunBrief = runBrief(runRoot)): Situation {
  const s = readState(runRoot);
  const work = workingOn(runRoot);
  if (work && stopping(runRoot, work.pid)) return { tone: 'work', word: '停止中', title: '止めています', next: '動いている役を終わらせ、ここまでの結果を保存しています。1分半ほどかかることがあります。', since: null };
  const cloud = cloudView(runRoot);
  if (work && cloud) {
    if (cloud.step === 'sending') return { tone: 'work', word: '送信中', title: 'クラウドに送っています', next: `送り終わるまで、Mac を閉じないでください。${NOTHING}`, since: Date.parse(work.startedAt) };
    if (cloud.step === 'waiting') return { tone: 'work', word: '準備中', title: 'クラウドの機械を準備しています', next: `数分かかります。もう Mac を閉じても進みます。${NOTHING}`, since: Date.parse(work.startedAt) };
  }
  if (work && cloud?.step === 'fetching') return { tone: 'work', word: '取込中', title: 'クラウドの結果を取り込んでいます', next: NOTHING, since: null };
  if (!work && cloud?.problem) return { tone: 'stop', word: '停止', title: s ? 'クラウドでの実行に問題がありました' : 'クラウドで始められませんでした', next: cloud.problem, since: null };
  if (b.status === 'running') {
    if (b.wait) return { tone: 'work', word: '枠待ち', title: 'サブスクの枠が戻るのを待っています', next: `${b.wait.why}。戻ると自動で続けます。${NOTHING}`, since: null };
    return { tone: 'work', word: '実行中', title: `${doing(b.active)}${cloud ? '（クラウド）' : ''}`, next: cloud ? `Mac を閉じても進みます。${NOTHING}` : NOTHING, since: b.active.length ? Math.min(...b.active.map((a) => a.startedAt)) : Date.parse(work!.startedAt) };
  }
  if (work) return { tone: 'work', word: '仕上げ中', title: '結果は決まりました。いま、学びをまとめています', next: `1〜2分で終わり、次の操作がここに出ます。${NOTHING}`, since: null };
  if (pressView(runRoot)?.phase === 'starting') return { tone: 'work', word: '準備中', title: '再開を受け付けて、準備をしています', next: `役が動き始めると「実行中」に変わります。${NOTHING}`, since: null };
  if (s?.waiting) {
    const n = parseQuestions(s.waiting.questions).length;
    return { tone: 'you', word: '答え待ち', title: n ? `あなたに質問が ${n} 件あります` : 'あなたの答えを待っています', next: '答えると、続きから動きます。迷う質問は、おすすめのままで構いません。', since: Date.parse(s.waiting.at) };
  }
  const chain = chainOf(runRoot);
  if (chain && s?.final && chainAlive(chain.reviewRoot)) return { tone: 'work', word: '続行中', title: `${chain.total} 組のうち ${chain.n} 組目が終わりました。続きを自動で進めています`, next: NOTHING, since: null };
  if (s?.final && chainAlive(runRoot)) return { tone: 'work', word: '修正中', title: '選んだ指摘を、組ごとに順に直しています', next: NOTHING, since: null };
  if (b.status === 'done') return { tone: 'ok', word: '完了', title: '完了しました', next: '結果を見て、できた変更をどうするか決めてください。', since: Date.parse(s!.final!.at) };
  if (b.status === 'new') return { tone: 'idle', word: '未開始', title: 'まだ始めていません', next: '「実行する」から始められます。', since: null };
  const left = leftToCheck(runRoot, s);
  const g = readGui(guiFile(runRoot));
  const ex = explainRun(s, b.status, g ? tail(g.log, 60) : null, left);
  const lock = lockState(runRoot);
  return {
    tone: left ? 'you' : 'stop', word: left ? '確認待ち' : STOP_WORD[s?.final?.reason ?? ''] ?? '停止', title: ex?.title ?? '止まりました',
    next: ex?.actions[0] ? NEXT[ex.actions[0].kind] ?? '' : '「実行する」から、新しい実行を始められます。',
    since: s?.final ? Date.parse(s.final.at) : lock ? lock.endedAt ? Date.parse(lock.endedAt) : lock.at : null,
  };
}
