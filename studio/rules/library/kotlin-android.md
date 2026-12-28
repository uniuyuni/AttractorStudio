---
description: Kotlin と Android アプリの書き方、層とフォルダ構成
globs: ["**/*.kt", "**/*.kts"]
sources:
  - https://kotlinlang.org/docs/coding-conventions.html
  - https://developer.android.com/kotlin/style-guide
  - https://developer.android.com/topic/architecture/recommendations
  - https://developer.android.com/topic/modularization/patterns
checked: 2026-12-22
---
## フォルダ構成
- `ui` と `data` の層に分け、`ui` の下は画面（機能）ごとにまとめる。`domain` は、複数の画面で使う処理が出てから作る。
- 小さいうちは `app` モジュール1つ。モジュールを分けるのは、別々に使い回すか、大きくなって困ってから。
- ライブラリの版は `gradle/libs.versions.toml` に集める。
- フォルダはパッケージと同じ並び。ファイル名は中のクラス名か、中身を表す名前（`Util.kt` は不可）。

## 層の決まり
- 画面はデータの取得元に直接触らず、Repository を通す。
- ViewModel は画面ごとに1つ。`uiState` を1つの `StateFlow` で出し、画面は `collectAsStateWithLifecycle` で受ける。出来事は画面から ViewModel へ、状態は ViewModel から画面への一方通行。
- ViewModel に `Context`、`Activity`、`Resources` を渡さない。
- 画面の回転で作り直されても、入力や数えた値が消えないようにする（ViewModel か `rememberSaveable`）。
- 依存はコンストラクタで受け取る。小さなアプリでは手で渡してよい。

## 書き方
- 新しい画面は Jetpack Compose。`Unit` を返す Composable は名詞の `PascalCase`（`NameTag`）。
- 1行は100文字まで。`import` に `*` を使わない。複数行の引数の最後にもカンマを付ける。
- `val` と、変更できないコレクションの型を使う。`!!` は使わない。
- 外に出す `StateFlow` の裏側は `_uiState` とする。
- 時間のかかる処理は coroutine で行い、使う Dispatcher は外から渡せるようにする。

## テスト
- ViewModel と Repository に単体テストを書く。mock より、手で書いた fake を使う。
- 画面を変えたら、縦と横の両方で確かめる。
