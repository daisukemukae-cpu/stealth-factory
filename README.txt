STEALTH FACTORY v4.4

今回の修正:
- 売却処理は sf_register_sale() のみが在庫数・売却ステータスを変更するよう整理
- 商品編集で先に sold / stock_quantity を書き込んでから売上登録する不整合を修正
- 売却時の販売先（店舗 / イベント / DM）をRPCへ渡し、SALESで販売先別集計
- 顧客のInstagram IDとURLを保存し、クリックでInstagramを開く
- 既存の仕入れ関連カラム（purchase_amount, purchase_currency, exchange_rate, shipping_cost_jpy, quarantine_cost_jpy, other_cost_jpy, paypal_fee_rate）を使用
- INVENTORYに仕入原価合計と見込利益を表示
- 売却済み商品の表示在庫を0に統一
- v4.4用のSQLは再実行可能。既存の売上・顧客・商品を削除しない

適用順:
1. Supabase SQL Editorで MIGRATION_V4.sql を1回実行
2. ZIP内のファイルをGitHubリポジトリ直下へ上書き
3. https://daisukemukae-cpu.github.io/stealth-factory/?v=8 を開く

重要:
- 仕入原価 = 仕入金額×為替レート + PayPal手数料 + 送料 + 検疫費 + その他費用
- PayPal手数料率は入力画面でパーセント（例: 5）として入力し、DBには0.05で保存
- 商品編集画面から「売却済み」に変更した場合は、その商品に残っている在庫全数を売却登録する
- 一部数量だけ売る場合はSALESタブのADD SALEから登録する
- 移行SQLは status='sold' かつ stock_quantity>0 の商品を0に補正する。売上履歴は追加・削除しない
- SQL/JavaScriptの静的検査は実施するが、実Supabase・GitHub Pages・iPhone Safariでの実機動作は、適用後の確認が必要


v4.4.1 追加対応:
- 仕入れ通貨に TWD（台湾ドル）を明示的に追加
- 既存データとの互換性のため NTD も選択肢に残す（NTDもTWDと同じ台湾ドルとして為替レート計算）
- 為替レート欄を「1通貨あたりの日本円」と明確化。TWDは1台湾ドルあたりの円レートを入力
- 為替レートは自動取得ではなく手入力。適用日のレートを確認して入力する
