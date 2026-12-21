---
vendor: google
checked: 2026-12-22
sources:
  - https://antigravity.google/docs/cli/best-practices/
  - https://antigravity.google/docs/cli/headless/
  - https://antigravity.google/terms
  - https://github.com/google-gemini/gemini-cli/discussions/27274
---
## 要点
- 確かめるコマンドを、そのまま実行できる形で名指しする。
- 調べる、計画する、実行する、の順に進めさせ、確認が通るまで繰り返させる。
- ファイルは正確なパスで示す。
- 権限の決まりは狭く書き、サンドボックスを有効にする。
- サブスクリプション（AI Pro / Ultra）で使えるのは Antigravity CLI だけ。Gemini CLI は 2026-06-18 から API キー専用。
- Antigravity の CLI を別の道具から呼び出すことは規約で認められている。サインイン情報を CLI の外で使うことは禁止。
- 複雑な開発は Gemini 4 Carbon、ふだんの実装は Neon、軽い作業は Hydrogen や Flash。

## For the role
- Explore first, then plan, then change files. Repeat the project's check until it passes, and name the exact command in the report.
- Refer to files by their exact path. Change them with the file tools rather than with shell redirection.
- Nobody can answer you during this run: do not ask and wait. Take the most likely reading, say which one you took, and go on.
- Look at a command's output, not only at whether it ran: a failed command can come back without an error mark.
