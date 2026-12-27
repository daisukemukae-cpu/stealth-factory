STEALTH FACTORY v4.2

今回の修正:
- 商品写真最大3枚（ライブラリ複数選択 + カメラ撮影）
- 商品一覧に最大3枚表示
- 参考親株/直親株の区分と親株画像
- 商品と顧客の紐付け
- 顧客編集
- 売上登録は sf_register_sale() のDBトランザクションで実行
- SOLD登録時の在庫数0を事前に拒否
- Storage bucket / policies を再実行可能なSQLで準備
- キャッシュキー v6

更新:
1. Supabase SQL Editorで MIGRATION_V4.sql を実行（再実行可能）
2. ZIP内の6ファイルをGitHubリポジトリ直下へ上書き
3. https://daisukemukae-cpu.github.io/stealth-factory/?v=6 を開く

注意:
- SQLは既存データを削除しません。
- すでにSOLDの過去商品を売上に自動登録しません。販売日/価格が不明なまま売上を捏造しないためです。
- product-images は公開読み取り設定です。画像URLを知る人は閲覧できます。個人情報や非公開画像は登録しないでください。
- 本ZIPの静的検査だけでは、実SupabaseのRLS・実アカウント・iPhone Safari/カメラ動作の実機検証は完了できません。SQL実行後の実機テストが必要です。
