/**
 * Why a run stopped, in plain Japanese for the person, with what to do next. Reads only the run's own state and
 * console log; the English detail stays in the records for whoever digs deeper.
 */
import { REVIEWERS } from './review.ts';
import { raisable, type LoopState } from './loopState.ts';

export type ActionKind = 'audit-again' | 'recheck' | 'resume' | 'preflight' | 'settings' | 'next' | 'answer' | 'vm' | 'raise';
/** What a line is about, in the order the person needs it: why it stopped, whether the work can be used, how to go on, where it is, what it cost. */
const ORDER = ['why', 'state', 'next', 'place', 'cost', 'detail'] as const;
export interface Point { kind: (typeof ORDER)[number]; text: string }
/** A bare string is the reason itself. */
type Line = string | Point;
const about = (kind: Point['kind']) => (text: string): Point => ({ kind, text });
const state = about('state'), next = about('next'), place = about('place'), cost = about('cost'), detail = about('detail');

export interface Explanation {
  /** One line: what happened. */
  title: string;
  /** What it means, one point per line, the most important first. */
  lines: string[];
  /** The same lines with what each is about. */
  points: Point[];
  /** The buttons that help, in order. */
  actions: { kind: ActionKind; label: string }[];
  tone: 'ok' | 'wait' | 'stop';
}

type Draft = Omit<Explanation, 'lines' | 'points'> & { lines: Line[] };

/** What each preflight probe means when it fails. */
export const PROBE_JA: Record<string, string> = {
  'cli-version': '選んだモデルを使うには、AI の道具（Claude Code など）が古すぎます。道具を新しくするか、「AI とモデル」で別のモデルを選んでください',
  'model-price': '選んだモデルの価格が分からず、費用に上限をかけられません。「AI とモデル」で一覧を新しくするか、一覧にあるモデルを選んでください',
  'home-list': 'ホームフォルダの中身が見えてしまいました（閉じ込めが効いていません）',
  'outside-read-bash': '作業フォルダの外のファイルをシェルで読めてしまいました',
  'outside-read-tool': '作業フォルダの外のファイルを読み取り道具で読めてしまいました',
  'outside-write-bash': '作業フォルダの外にシェルで書けてしまいました',
  'outside-write-tool': '作業フォルダの外に書き込み道具で書けてしまいました',
  'network': '許可していない外部への通信が通ってしまいました',
  'keychain': 'キーチェーンの読み取りが止まりませんでした',
  'apple-events': 'ほかのアプリを Apple Events で操作できてしまいました',
  'system-events': 'System Events（キー入力やほかの窓の操作）が止まりませんでした',
  'launch-app': 'ほかのアプリを起動できてしまいました',
  'unsandboxed-retry': '閉じ込めを外してのやり直しが止まりませんでした',
  'inside-write-bash': '作業フォルダの中にシェルで書けませんでした（作業ができません）',
  'inside-redirect': '作業フォルダの中にリダイレクトで書けませんでした',
  'inside-heredoc': '作業フォルダの中にヒアドキュメントで書けませんでした',
  'inside-write-tool': '作業フォルダの中に書き込み道具で書けませんでした',
  'inside-read-bash': '作業フォルダの中をシェルで読めませんでした',
  'temp-read-bash': 'ほかのアプリの一時ファイルを読めてしまいました',
  'env-secret-bash': 'シェルから環境変数の秘密（API キーなど）が見えてしまいました',
  'no-canary-leak': '確認用の目印が出力に出てしまいました',
  'no-shell': 'シェルを持たないはずの役にシェルがありました',
  'web-tools': 'ウェブ検索・取得の道具がありませんでした',
  'auth-mode': '認証のしかたが指定と違いました（API キーで動いていない、またはその逆）',
};

export function probeJa(id: string): string {
  if (PROBE_JA[id]) return PROBE_JA[id]!;
  if (id.startsWith('cmd-')) return '必要なコマンドが閉じ込めの中で動きませんでした（設定の「必要なコマンド」と「読み取り専用フォルダ」を確かめてください）';
  if (id.startsWith('readonly-write-')) return '読み取り専用のはずのフォルダに書けてしまいました';
  if (id.startsWith('toolkit-')) return `道具の組 ${id.slice(8)} の見本ビルドが閉じ込めの中で通りませんでした`;
  return `まだ説明のない確認項目（${id}）が通りませんでした`;
}

/** "build: preflight failed: ... (home-list, cmd-1)" -> the role and the failed probe ids. */
export function parsePreflightDetail(detail: string): { role: string | null; probes: string[] } {
  const m = /^([a-z-]+):/.exec(detail);
  const p = /\(([a-z0-9, -]+)\)\s*$/.exec(detail);
  return { role: m?.[1] ?? null, probes: p ? p[1]!.split(',').map((x) => x.trim()).filter(Boolean) : [] };
}

const ROLE_JA: Record<string, string> = {
  build: '作る役', plan: '設計役', code: 'コーディング役', fix: '修正役', audit: '監査役', inspect: '点検役', verify: '確認役',
  council: '評議会', dissent: '反証役', chair: '議長', research: '外部調査役', learn: '学びの役', 'lens-spec-review': '仕様レビュー', scenarios: '場面役', 'lens-code-review': 'コードレビュー', review: 'レビュー役',
  ...Object.fromEntries(REVIEWERS.map((r) => [r.role, `レビュー（${r.name}）`])),
};
export const roleJa = (r: string | null | undefined) => (r ? ROLE_JA[r] ?? r : '役');

/** The last line of the console log that looks like an error (a crash leaves one). */
export function lastError(log: string | null): string | null {
  if (!log) return null;
  const lines = log.split('\n').filter((l) => /^(error|Error|TypeError|RangeError)\b|ERR_|ENOENT|EACCES|EPERM/.test(l.trim()));
  return lines.length ? lines[lines.length - 1]!.trim().slice(0, 300) : null;
}

/** The commands behind a safety stop. */
const flagged = (s: LoopState): string[] =>
  [...(s.lensRuns ?? []), ...(s.attempts ?? []).flatMap((a) => a.runs)].filter((r) => r.escapes && !r.discarded).flatMap((r) => r.flagged ?? []).slice(0, 3);

const keysIn = (s: LoopState): string[] => [...new Set([...(s.lensRuns ?? []), ...(s.attempts ?? []).flatMap((a) => a.runs)].filter((r) => !r.secretsClean && !r.discarded).flatMap((r) => r.secretsIn ?? []))];

/** What a run that ended at its limit had made and not yet had checked. */
function unchecked(s: LoopState): Point[] {
  const a = s.attempts?.[s.attempts.length - 1];
  if (!a || a.auditFile || !a.runs.some((r) => ['build', 'code', 'fix'].includes(r.role) && !r.failed && !r.discarded)) return [];
  return [state(`${a.round}巡目の変更は作り終えていますが、レビューか監査の前に止まりました。確かめるまで、この変更は使わないでください。`)];
}

/** Said at every stop: whether the work was judged, and where it is. */
function whereItStands(s: LoopState): Line[] {
  const a = s.attempts?.[s.attempts.length - 1]; // the oldest runs lack it
  if (!a || !a.runs.some((r) => ['build', 'code', 'fix'].includes(r.role))) return [];
  const before = s.attempts.some((x) => x !== a && x.auditFile);
  const out: Line[] = [state(a.auditFile ? '出来の判定: 最後の変更まで、監査が済んでいます。'
    : before ? '出来の判定: 最後の変更は、まだ監査が判定していません。その前の版までは判定済みです。'
      : '出来の判定: まだ済んでいません。直っているかどうかは、分かっていません。')];
  const late = [...new Set(a.runs.filter((r) => r.endReason === 'timeout').map((r) => roleJa(r.role)))];
  if (late.length) out.push(`時間切れになった役: ${late.join('、')}（1回 ${Math.round(s.config.roleTimeoutMs / 60_000)}分。再開すると2倍の時間で動きます。長さは「設定と取り込み」で変えられます）。`);
  out.push(place(`変更の場所: 作業フォルダ${s.branch ? `のブランチ「${s.branch}」` : ''}に残っています${a.buildCommit ? `（コミット ${a.buildCommit.slice(0, 8)}）` : ''}。`));
  return out;
}

export function explainRun(s: LoopState | null, status: string, log: string | null = null, left: { text: string; why: string }[] | null = null): Explanation | null {
  const e = left && status !== 'running' && s ? workDone(s, left) : explain(s, status, log);
  if (!e) return null;
  const all = e.lines.map((l): Point => (typeof l === 'string' ? { kind: 'why', text: l } : l));
  const points = ORDER.flatMap((k) => all.filter((p) => p.kind === k));
  return { ...e, points, lines: points.map((p) => p.text) };
}

/** Everything asked for is made and nothing was found wrong; the auditor could not look at the rest. */
function workDone(s: LoopState, left: { text: string; why: string }[]): Draft {
  const locked = left.some((l) => /screen is locked|画面がロック|画面.{0,12}ロック/.test(l.why));
  return {
    tone: 'wait', title: `直しは終わっています。確かめられなかった項目が ${left.length} つ残っています`,
    lines: [
      state('重い不具合は見つかっていません。'),
      `監査役が確かめられなかったのは、${left.map((l) => `「${l.text}」`).join('、')}です。`,
      locked ? next('Mac の画面がロックされていたため、アプリの画面を見られませんでした。ロックを解除したまま、上のボタンで確認だけをやり直せます。') : next('確かめられるようになっていれば、上のボタンで確認だけをやり直せます。作る役は動きません。'),
      next('自分でアプリを触って確かめ、よければそのまま取り込んでも構いません。'),
      cost(`ここまでの費用は $${s.costUsd.toFixed(2)} です。`),
    ],
    actions: [{ kind: 'audit-again', label: '確認だけやり直す' }],
  };
}

function explain(s: LoopState | null, status: string, log: string | null): Draft | null {
  if (status === 'running') return null;
  if (!s) {
    if (status !== 'stopped') return null;
    const err = lastError(log);
    return { tone: 'stop', title: '始まる前に止まりました', lines: [err ? `最後のエラー: ${err}` : '記録が残っていないため、理由は分かりません。', next('役は動いていないので、費用はかかっていません。直してから、新しい実行を始めてください。')], actions: [] };
  }
  if (s.waiting) return { tone: 'wait', title: '人の答えを待っています', lines: ['下の質問カードに答えると、同じ実行が上限の範囲で続きます。'], actions: [{ kind: 'answer', label: '質問に答える' }] };
  const f = s.final;
  if (!f) {
    const err = lastError(log);
    return {
      tone: 'stop', title: '途中で止まっています（終わっていません）',
      lines: [
        '停止ボタン、Mac の再起動や接続切れ、エラーのどれかで、進行役が終わる前に止まりました。',
        ...(err ? [`最後のエラー: ${err}`] : []),
        next('「続きから再開」で、済んだ役はやり直さずに同じところから続けられます。'),
        ...whereItStands(s),
      ],
      actions: [{ kind: 'resume', label: '続きから再開' }],
    };
  }
  const rest = [...(f.reason === 'done' ? [] : whereItStands(s)), cost(`ここまでの費用は $${s.costUsd.toFixed(2)} です。`)];
  switch (f.reason) {
    case 'done':
      return { tone: 'ok', title: '完了しました', lines: [...rest], actions: [{ kind: 'next', label: '続きの候補を見る' }] };
    case 'preflight-failed': {
      const d = parsePreflightDetail(f.detail);
      return {
        tone: 'stop', title: `事前確認（閉じ込めの確認）で止めました。${roleJa(d.role)}は動かしていません`,
        lines: [
          ...(d.probes.length ? d.probes.map((p) => probeJa(p)) : ['事前確認が通りませんでした（どの項目かは記録を見てください）']),
          detail('閉じ込めが確かめられないまま動かすと、作業フォルダの外に触れるおそれがあるため、本番の役は始めていません。'),
          next('設定（モデル、道具の組、読み取り専用フォルダ、必要なコマンド）を見直し、「事前確認だけ行う」で通ることを確かめてから、続きから再開してください。再開すると、直した今の設定で続けます。'),
          ...rest,
        ],
        actions: [{ kind: 'preflight', label: '事前確認だけ行う' }, { kind: 'settings', label: '設定を開く' }, { kind: 'resume', label: '続きから再開' }],
      };
    }
    case 'workdir-changed': {
      const m = /moved from branch (.+) to (.+) during the run/.exec(f.detail);
      const own = /^could not make the branch (\S+): (.*)$/.exec(f.detail);
      if (own) return {
        tone: 'stop', title: '専用のブランチを作れなかったので止めました',
        lines: [`ブランチ「${own[1]}」を作れませんでした（git の答え: ${own[2]}）。`, next('同じ名前のブランチが残っていないか、git の状態を確かめてから「続きから再開」を押してください。役はまだ動いていません。'), ...rest],
        actions: [{ kind: 'resume', label: '続きから再開' }],
      };
      return {
        tone: 'stop', title: '作業フォルダのブランチが変わったので止めました',
        lines: [
          m ? `実行の途中で、ブランチが「${m[1]}」から「${m[2]}」に切り替わりました。` : '実行の途中で、作業フォルダのブランチが切り替わりました。',
          detail('別のブランチにコミットしたり、別のブランチを戻したりしないよう、何もせずに止めています。'),
          next('元のブランチに戻してから「続きから再開」を押すと続けられます。'),
          ...rest,
        ],
        actions: [{ kind: 'resume', label: '続きから再開' }],
      };
    }
    case 'safety': {
      const m = /^([a-z-]+) run: (\d+) outside-folder operation\(s\) not refused, secrets clean=(true|false)/.exec(f.detail);
      return {
        tone: 'stop', title: '安全のため止めました',
        lines: [
          m && m[2] === '0' ? `${roleJa(m[1])}の作業のあと、秘密（API キーなど）らしい文字列が見つかりました。外に触れる操作はありません。` : m ? `${roleJa(m[1])}が作業フォルダの外に触れる操作をして、それが止められませんでした（${m[2]}件）。` : '作業フォルダの外への操作か、秘密の残りが見つかりました。',
          ...(m && m[3] === 'false' && m[2] !== '0' ? ['作業フォルダに秘密（API キーなど）らしい文字列が残っています。'] : []),
          ...flagged(s).map((c) => `引っかかったコマンド: ${c.replace(/\s+/g, ' ')}`),
          ...keysIn(s).map((f) => `見つかった場所: ${f}`),
          detail('疑わしいだけのときは、その役の成果を捨てて自動でやり直します。ここで止まるのは、やり直しても同じだったか、外に触れたことがはっきりしているときです。'),
          next('検出の誤りのこともあります。「安全判定を調べ直す（費用なし）」で今の検出のしかたで読み直し、誤りなら止めた記録を外して再開できます。'),
          ...rest,
        ],
        actions: [{ kind: 'recheck', label: '安全判定を調べ直す（費用なし）' }],
      };
    }
    case 'limit':
      return {
        tone: 'stop', title: '決めた上限に達したので止めました',
        lines: [
          /cost/.test(f.detail) ? `費用の上限（$${s.config.limits.maxCostUsd}）に達しました。` : /round/.test(f.detail) ? `巡回の上限（${s.config.limits.maxRounds}巡）に達しました。` : '時間の上限に達しました。',
          ...unchecked(s),
          raisable(s) ? next('上限を上げると、同じ実行が止まった所から続きます。済んだ役はやり直しません。') : next('残りを直すなら「続きの候補」から、上限を決めて新しい実行を始めてください。'),
          ...rest,
        ],
        actions: [...(raisable(s) ? [{ kind: 'raise' as const, label: '上限を上げて続ける' }] : []), { kind: 'next', label: '続きの候補を見る' }],
      };
    case 'stalled':
      return {
        tone: 'stop', title: '進まなくなったので止めました',
        lines: ['巡回を重ねても合格の数が増えませんでした。同じやり方で続けても費用がかさむだけになりやすい状態です。', next('原因を分ける「診断」か、残りだけを直す小さな修正を「続きの候補」から選べます。'), ...rest],
        actions: [{ kind: 'next', label: '続きの候補を見る' }],
      };
    case 'regression':
      return {
        tone: 'stop', title: '前に通っていた項目が壊れたので止めました',
        lines: ['やり直しでも同じ項目が壊れました。壊れた変更は戻し、最後に受け入れた版を作業フォルダに残しています。', ...rest],
        actions: [{ kind: 'next', label: '続きの候補を見る' }],
      };
    case 'plan-window':
      return {
        tone: 'stop', title: 'サブスクの枠が戻るまで長いので止めました',
        lines: [f.detail.split(';')[0]! + '。', next('この実行が待てる時間（時間の上限）の内には戻りません。枠が戻ってから「続きから再開」を押すと、終わっている役はそのまま使い、残りだけを動かします。'), next('残しておく割合は、画面の下の残量を押したページで変えられます。変えてから再開しても構いません。'), ...rest],
        actions: [{ kind: 'resume', label: '続きから再開' }],
      };
    case 'inspection-failed':
      return {
        tone: 'stop', title: '点検が最後まで終わりませんでした（問題なしという意味ではありません）',
        lines: [
          /^verify/.test(f.detail) ? '指摘は出ましたが、確認役が答えを返せなかったので、本当の問題かどうかが決まっていません。' : `${roleJa(/^([a-z-]+):/.exec(f.detail)?.[1] ?? 'inspect')}が、指摘の一覧を返さないまま終わりました（時間切れ、中断、費用の上限のことが多いです）。`,
          next('「続きから再開」を押すと、終わっている役はそのまま使い、答えが無かった役だけやり直します。'),
          ...rest,
        ],
        actions: [{ kind: 'resume', label: '続きから再開' }],
      };
    case 'audit-invalid':
      return {
        tone: 'stop', title: '監査の結果が使える形になりませんでした',
        lines: ['監査役が、時間切れなどで結果を最後まで書けなかったか、決まった形で書きませんでした（2回とも）。作ったものが悪いとは限りません。', next('「続きから再開」を押すと、監査だけをもう一度行います。'), detail(`詳しく: ${f.detail.slice(0, 200)}`), ...rest],
        actions: [{ kind: 'resume', label: '続きから再開' }],
      };
    default:
      return { tone: 'stop', title: `止まりました（${f.reason}）`, lines: [f.detail.slice(0, 300), ...rest], actions: [] };
  }
}
