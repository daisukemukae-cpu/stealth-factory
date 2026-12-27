STEALTH FACTORY v4
更新内容:
1. 商品写真 最大3枚（写真ライブラリ/カメラ）
2. 参考親株/直親株の区分と親株写真
3. 商品と顧客の紐付け
4. 在庫商品を「売却済み」に変更した際、売却価格・販売先を入力して sales / sale_items に記録
5. 顧客編集ボタンと顧客情報編集
6. キャッシュ更新 v4

更新方法:
- Supabase SQL Editorで MIGRATION_V4.sql を一度実行
- ZIP内の index.html / app.js / style.css / manifest.json / README.txt をGitHubリポジトリ直下に上書き
- GitHub Pages反映後、URL末尾 ?v=4 で開く

注意:
- 既存データは削除しません。
- 「売却済み」へ変更した時点から売上データを作成します。過去に売却済みにした商品は自動で売上化しません。
- 商品画像/親株画像はSupabase Storageの product-images バケットに保存します。
- バケットがpublic設定の場合、画像URLを知る人は画像を閲覧できます。
