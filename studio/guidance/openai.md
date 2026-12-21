---
vendor: openai
checked: 2026-12-22
sources:
  - https://learn.chatgpt.com/docs/learn/best-practices.md
  - https://learn.chatgpt.com/docs/non-interactive-mode.md
  - https://learn.chatgpt.com/docs/models?surface=cli
---
## 要点
- 指示は「目標・前提・制約・完了の条件」の4つで書く。
- 難しい仕事は先に計画を立て、迷う点は始める前に決めておく。
- テストと lint を走らせ、自分の差分を見直すところまで頼む。
- 1つの会話では1つの成果だけを扱う。
- サンドボックスは狭く保ち、必要なときだけ広げる。
- いちばん難しい通しの作業は Astra（考える深さは低めから）、ふだんの実装は Sol、大量の要約は Luna（深さは高めから）。
- API キーは CODEX_API_KEY で渡せる。何もしなければ保存済みの ChatGPT サインインが使われる。

## For the role
- Work from the goal, the constraints and the done criteria in the task. Carry the work through to the end in this session; do not stop at a plan.
- Run the tests and the linter the project has, then read your own diff once for leftovers before you report.
- The sandbox and the approval setting are fixed: do not ask for escalated permissions. If something is refused, say so in the report and go on with what is possible.
- Change files with apply_patch, inside the work folder only.
