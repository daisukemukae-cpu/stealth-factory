STEALTH FACTORY PWA v1

公開手順（iPhoneでも可能）
1. GitHubで新しいPublic repositoryを作成。
2. ZIP内のファイル5点をリポジトリ直下へアップロード。
3. Settings > Pages > Deploy from a branch > main / root > Save。
4. 公開URLをSafariで開き、共有 > ホーム画面に追加。

初回接続: Supabase > Project Settings > API から Project URL と anon/public key（または publishable key）を入力。
service_role / secret keyは絶対に使わない。
Supabase Authで登録済みユーザーとしてログイン。

現行版: 商品・顧客の一覧/登録、商品検索、売上一覧。売上登録、商品編集・削除、画像、スタッフ招待は次段階。
本番利用前にRLSを必ず見直すこと。特に顧客・商品・売上明細へのスタッフ権限を最小化する。オフライン時は画面の基本ファイルのみ利用可能で、データ更新には通信が必要。
