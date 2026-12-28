---
description: TypeScript と JavaScript の書き方、フォルダ構成
globs: ["**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"]
sources:
  - https://google.github.io/styleguide/tsguide.html
  - https://typescript-eslint.io/users/configs
checked: 2026-12-22
---
## フォルダ構成
- ソースは `src/`、機能ごとのフォルダに分ける。中身をまとめて書き出すだけの `index.ts` を増やさない。
- テストの場所は1つに決める（`test/` にまとめるか、対象の隣の `*.test.ts`）。すでにある方に合わせる。
- ファイル名は、すでにある流儀に合わせる。新しいプロジェクトでは `kebab-case`。

## 書き方
- `tsconfig.json` は `strict: true`。エラーを消すために設定をゆるめない。
- `any` を使わない。形の分からない値は `unknown` で受け、確かめてから使う。外から来るデータ（JSON、通信、ファイル）は入口で検査する。
- `as` と `!` は、実行時の確認で置き換えられないときだけ。理由をコメントに書く。
- 名前付きの export を使い、default export は使わない。型だけの読み込みは `import type`。
- 名前: 型は `UpperCamelCase`、値と関数は `lowerCamelCase`、モジュールの定数は `CONSTANT_CASE`。`I` や `T` の接頭辞は付けない。
- 比較は `===`。`null` と `undefined` をまとめて見るときだけ `== null`。
- 投げるのは `Error` だけ。包み直すときは `cause` に元のエラーを入れる。
- Promise を待たずに放置しない。並べて動かす数に上限をつける。

## 画面
- 外から来た文字を `innerHTML` に入れない。
