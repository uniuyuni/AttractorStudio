# color-enhancer（レンズの味・色補正プロトタイプ）

ShadeWave に組み込む前の色補正プロトタイプを、進行役で最初から作る題材。
画面の確認は macOS の VM（`studio-gui-color`）で行う。

- `spec.md`: うにさんの案件定義（原文のまま）
- `criteria.json`: 合格基準 31 項目（必須30、デザインの G1 は必須でない。`/mnt/project-files/step1/acceptance-criteria.md` を元に、確かめ方を VM 前提で書いたもの）
- `rules.md`: このプロジェクトの決まり（Python 3.11 + Kivy、テストとアプリは VM で動かす、など）
- `vm-prepare.sh`: VM の中身（Python、Kivy をソフトウェア描画向けに組み直し、NumPy など）

## 用意（一度だけ、費用なし）

```
cd ~/Projects/AttractorStudio/studio
bash scripts/vm-prepare.sh studio-gui-color trials/color-enhancer/vm-prepare.sh   # 済みなら不要
pixi run --manifest-path ../pixi.toml node src/cli.ts project-new --name color-enhancer-1 --from trials/color-enhancer \
  --vm studio-gui-color --vm-note "Python 3.11 at ~/venv/bin/python with Kivy, NumPy, SciPy, Numba, Pillow and pytest" --max-rounds 4
```

そのあと `studio serve` の画面でプロジェクトを開き、上限額を入れて開始する（API 利用分。開始の2回押しが本人の承認）。
