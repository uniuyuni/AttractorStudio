---
description: Python の書き方、フォルダ構成、テスト
globs: ["**/*.py", "**/pyproject.toml"]
sources:
  - https://peps.python.org/pep-0008/
  - https://packaging.python.org/discussions/src-layout-vs-flat-layout/
checked: 2026-12-22
---
## フォルダ構成
- 配布するパッケージは `src/<パッケージ>/`。手元で動かすだけのアプリは、一番上に `<パッケージ>/` を置いてよい。どちらも、テストは `tests/`、設定は `pyproject.toml` にまとめる。
- 入口は `<パッケージ>/__main__.py`。中身は関数の呼び出しだけにする。
- 計算と、画面・ファイル・通信を別のモジュールに分ける。計算の側は画面のライブラリを読み込まない。

## 書き方
- 名前: クラスは `CapWords`、関数と変数は `snake_case`、定数は `UPPER_CASE`、内部用は先頭に `_`。
- 読み込みは先頭にまとめ、標準、外部、自分のコードの順に空行で区切る。`import *` は使わない。
- 公開する関数には型を付ける。まとまった値は辞書でなく `dataclass` にする。
- `None` とは `is None` で比べる。引数の既定値に `[]` や `{}` を書かない。
- `except:` と、何もしない `except Exception:` は書かない。捕まえる範囲は狭くし、別の例外にするときは `raise X from e`。
- パスは `pathlib`、ファイルは `with` で開き、文字コードは `encoding="utf-8"` と書く。
- 1行の長さと書式は、`pyproject.toml` の設定（ruff など）に従う。設定がなければ99文字まで。

## 数値と画像
- 配列は要素ごとのループでなく NumPy の演算で処理する。
- 整数と小数、ビット深度、値の範囲（0〜1 か 0〜255 か）を、関数の説明に書く。途中で精度を落とさない。

## テスト
- pytest を使い、ファイルは `tests/test_<対象>.py`。小数は許す誤差を決めて比べる。一時ファイルは `tmp_path`。
