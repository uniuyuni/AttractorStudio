/**
 * STATUS.md: a hand-over note the facilitator rewrites after every step, from its own state (never by a model).
 * It must be enough for a person, or a fresh session of any tool, to carry on when this system stops being used,
 * the connection drops for a long time, or a spending limit cuts a run short.
 */
import type { Audit } from './audit.ts';
import type { Criteria } from './criteria.ts';
import { nextStep, type LoopState } from './loopState.ts';

export interface HandoffInput {
  state: LoopState;
  criteria: Criteria;
  /** Audit of the last accepted round (what the work folder currently contains), or null before the first one. */
  acceptedAudit: Audit | null;
  /** Final message of the builder for the accepted round. */
  acceptedReport: string | null;
  /** Files changed since the loop started, relative to the work folder. */
  changedFiles: string[];
  runRoot: string;
  now: string;
}

const STEP_TEXT: Record<string, string> = {
  begin: '次の巡を始める', build: '作る役を起動する', commit: '作る役の変更を記録する', snapshot: '監査用の複製を作る',
  audit: '監査役を起動する', judge: '監査結果から続行か終了かを判定する', finished: 'なし（終了済み）',
};
const one = (s: string, n = 240) => s.replace(/\s+/g, ' ').trim().slice(0, n);

/** The first words of every hand-over note the facilitator writes (how a project's own STATUS.md is told apart). */
export const STATUS_MARK = '# STATUS（進行役が自動で書き直します';

/** Pure. */
export function renderStatus(i: HandoffInput): string {
  const s = i.state;
  const step = nextStep(s);
  const a = s.attempts[s.attempts.length - 1];
  const L: string[] = [STATUS_MARK + '。手で編集しても次の手順で上書きされます）', '', `更新: ${i.now}　実行 ID: ${s.runId}`, ''];

  L.push('## いまの状態', '');
  if (s.final) L.push(s.final.kind === 'done' ? '- **完了**: 必須の基準がすべて達成と監査されました。' : `- **打ち切り（${s.final.reason}）**: ${s.final.detail}。作業は終わっていません。`);
  else L.push(`- **途中**: ${a ? `${a.round} 巡目（${a.attempt} 回目）` : '開始前'}。次の手順は「${STEP_TEXT[step.kind] ?? step.kind}」。`);
  if (!s.final && a?.phase === 'start') L.push('- 作る役の実行中に止まった場合、作業フォルダに途中の変更が残っていることがあります（`git status` で確認できます）。再開すると作る役はその状態から続けます。');
  L.push(`- 作業フォルダの中身: ${s.accepted ? `${s.accepted.round} 巡目の成果（コミット ${s.accepted.commit.slice(0, 8)}）。監査で後退と判定された巡の変更は戻してあります。` : 'まだ監査を通った巡はありません。'}`);
  L.push(`- ここまでの費用と時間: $${s.costUsd.toFixed(2)}（上限 $${s.config.limits.maxCostUsd}）、${(s.elapsedMs / 60000).toFixed(1)} 分、上限 ${s.config.limits.maxRounds} 巡。`);

  L.push('', '## 基準ごとの結果（最後に採用された監査）', '');
  if (!i.acceptedAudit) L.push('- まだ監査結果がありません。');
  else {
    const by = new Map(i.acceptedAudit.items.map((x) => [x.id, x]));
    const pass = i.criteria.items.filter((c) => by.get(c.id)?.verdict === 'pass').map((c) => c.id);
    L.push(`- 達成（${pass.length}/${i.criteria.items.length}）: ${pass.join(', ') || 'なし'}`);
    for (const c of i.criteria.items.filter((c) => by.get(c.id)?.verdict !== 'pass')) {
      L.push(`- **${c.id}** ${c.required ? '（必須）' : '（任意）'} ${by.get(c.id)?.verdict ?? '未監査'}: ${c.text}`, `  - 根拠: ${one(by.get(c.id)?.evidence ?? '')}`);
    }
  }

  const findings = (i.acceptedAudit?.findings ?? []);
  const order = { critical: 0, major: 1, minor: 2 } as const;
  L.push('', '## 未解決の指摘（重い順）', '');
  const open = findings.filter((f) => !f.beyondSpec).sort((x, y) => order[x.severity] - order[y.severity]);
  L.push(...(open.length ? open.map((f) => `- [${f.severity}${f.itemId ? ' ' + f.itemId : ''}] ${one(f.text, 400)}`) : ['- なし']));
  const beyond = findings.filter((f) => f.beyondSpec);
  if (beyond.length) L.push('', '### 仕様書に書かれていない点（仕様を広げるかどうかは人が決める）', '', ...beyond.map((f) => `- ${one(f.text, 300)}`));

  L.push('', '## 判定の経過と決定', '');
  const judged = s.attempts.filter((x) => x.judgement);
  L.push(...(judged.length ? judged.map((x) => `- ${x.round} 巡目（${x.attempt} 回目）: ${x.judgement!.state}、達成 ${x.judgement!.passCount}。${x.judgement!.dropped.length ? `後退した項目 ${x.judgement!.dropped.join(', ')} があったため変更を戻した。` : ''}${one(x.judgement!.reason, 160)}`) : ['- まだ判定はありません。']));

  L.push('', '## 変更されたファイル（開始時から）', '', ...(i.changedFiles.length ? i.changedFiles.slice(0, 60).map((f) => `- ${f}`) : ['- なし']));
  if (i.changedFiles.length > 60) L.push(`- ほか ${i.changedFiles.length - 60} 件`);

  if (i.acceptedReport?.trim()) L.push('', '## 作る役の最後の報告（主張であり、監査済みの事実ではありません）', '', i.acceptedReport.trim().slice(0, 3000));

  L.push('', '## 続け方', '');
  if (s.final?.kind === 'done') L.push('- この仕組みでの作業は終わりです。上の「仕様書に書かれていない点」を見て、仕様を広げるかを決めてください。');
  else {
    L.push(`- **この仕組みで続ける**: \`studio loop --workdir ${s.config.workdir} --id ${s.runId}\`（同じ ID で、止まった手順から再開します。${s.final ? '打ち切り後に続ける場合は、新しい ID で上限を上げて起動します。' : ''}）`);
    L.push('- **この仕組みを使わずに続ける**: 作業フォルダはそのまま普通の git リポジトリです。上の未達の基準と未解決の指摘を、重い順に直してください。仕様と基準の写しは下の記録フォルダにあります。');
  }
  L.push('', '## 記録の場所', '', `- 記録フォルダ: ${i.runRoot}`, '- 仕様と基準: `loop/spec.md`、`loop/criteria.json`　監査: `loop/audits/`　作る役の報告: `loop/reports/`　まとめ: `summary.md`', '- 渡した決まりとスキルの版: `loop/context.json`', '');
  return L.join('\n');
}
