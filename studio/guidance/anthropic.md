---
vendor: anthropic
checked: 2026-12-22
sources:
  - https://code.claude.com/docs/en/best-practices.md
  - https://claude.dev/blog/which-claude-model-should-you-build-with/
  - https://code.claude.com/docs/en/legal-and-compliance.md
---
## 要点
- 合否が出る確認（テスト、ビルド、画面）を必ず渡す。無いと「できたように見える」で止まる。
- 完了の報告には、実行したコマンドとその出力を書かせる。
- リポジトリを読めばわかることは指示に書かない。
- 書いた本人ではない役が、仕様と照らして確かめる。書き方の好みは指摘させない。
- 守らせたい決まりは文章ではなく設定で止める（スタジオの閉じ込めがこれにあたる）。
- モデルを上げる前に、考える深さ（effort）を上げてみる。
- ふだんの開発は Opus、範囲の決まった実装は Sonnet、分類や下読みは Haiku、設計や大きな作り直しは Fable。

## For the role
- Find the check that proves the task is done before you start, and run it before you finish. Put the command and its last lines in the report.
- Read the files you are about to change, and one existing example of the same kind, before writing.
- Fix the cause of a failure, not its message: do not silence an error or weaken a test to get past it.
- Search narrowly and read only what the task needs; a long exploration crowds out the work.
