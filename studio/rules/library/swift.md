---
description: Swift と SwiftUI の書き方、フォルダ構成、並行処理
globs: ["**/*.swift"]
sources:
  - https://www.swift.org/documentation/api-design-guidelines
  - https://google.github.io/swift/
checked: 2026-12-22
---
## フォルダ構成
- Swift パッケージは `Sources/<ターゲット>/` と `Tests/<ターゲット>Tests/`。画面のないロジックは、アプリ本体と別のターゲットにして、画面なしでテストできるようにする。
- ターゲットの中は機能ごとのフォルダに分ける。`Models`、`Views`、`Services` だけの分け方は、小さなアプリに限る。
- ファイル名は主な型の名前（`MyType.swift`）。準拠を足す拡張は `MyType+MyProtocol.swift`。

## 書き方
- 呼び出す側で読んで分かる名前にする。引数は型でなく役割で名づける。状態を変えるものは動詞（`sort()`）、変えずに返すものは `sorted()` の形。
- 1行は100文字まで。公開範囲は必要な分だけ（既定は `private` か `internal`）。
- `!`、`as!`、`try!` はテスト以外で使わない。やむを得ないときは、安全な理由をコメントに書く。
- 値がないことは Optional で表す（`-1` や空文字で表さない）。失敗の理由が複数あるなら `throws`。

## 並行処理
- 新しいコードは `async`/`await` と actor で書く。画面の状態に触る型は `@MainActor`。
- `async` の中でスレッドを止めて待たない（セマフォ、`waitUntilExit()`、同期の読み取り）。共用のスレッドは CPU の数しかなく、同時に重なると全体が固まる。外部プロセスは専用の待ち行列で動かし、同時に動かす数に上限をつける。
- 件数に応じて増える処理は、実際にありうる件数で試す。

## SwiftUI
- 対応する最低の OS で使える範囲で、新しい書き方を選ぶ: `NavigationStack`、`@Observable`、`foregroundStyle`、`clipShape(.rect(cornerRadius:))`、2引数の `onChange`。
- `body` で重い計算、ファイルの読み書き、プロセスの起動をしない。
- 画面の文言や色を、ロジックの型に持ち込まない。

## テスト
- 新しいテストは、プロジェクトがすでに使っている方（XCTest か Swift Testing）に合わせる。
