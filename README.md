# webu-attendance

We部の活動日における出欠を、Discord Poll とスプレッドシートで自動集計するシステム。

## 目的

毎週の活動日に「誰が出席し、誰が出席していないか」を継続的に記録・可視化することで、運営が長期欠席メンバー（例: 3週連続で欠席している部員）を察知できるようにする。

集計されたデータは Google スプレッドシートに蓄積され、運営は **dashboard シートだけを見れば** 各メンバーの出欠傾向を把握できる。

## 全体像

```
木曜 08:43 JST  ─┐
                 │ Cloudflare Workers (Cron) が GitHub Actions を起動し、Discord に Poll を自動投稿
                 │   → 「【YYYY-MM-DD】本日の出欠を回答してください」
                 │   → 選択肢: 遅刻 / 欠席 / 就活（8時間後に Discord 側で自動締切）
                 │
木曜 17:13 JST  ─┤ Cloudflare Workers (Cron) が GitHub Actions を起動し、Poll の投票結果を集計
                 │   → Discord から投票者リストを取得
                 │   → members シートと突合し「遅刻 / 欠席 / 就活 / 未回答」を判定
                 │   → raw_log に追記、dashboard を再生成
                 │
任意のタイミング ─┘ 運営が dashboard シートを目視確認
                   → 連続欠席や未回答が続くメンバーを察知
```

## 運用

### 通常運用（確定した活動日）

何もしなくてよい。Cloudflare Workers の Cron Trigger が毎週木曜に GitHub Actions を起動し、
[We部 年間予定](https://docs.google.com/spreadsheets/d/1mRXdJOBE7aVyQNBJnMQ4wN7PAPj5Qe5YFj1JFgmanj4/edit?gid=0)
で活動がある日だけ処理する。
- `Post Attendance Poll`: 木曜 08:43 JST
- `Collect Attendance Poll`: 木曜 17:13 JST（Poll 締切の十数分後）

#### 活動日の決まり方

活動日の一覧はリポジトリに持たない。実行のたびに年間予定を読むので、**予定を変えるときは年間予定だけを直す**。
その日の「学校行事他」「内容」の 2 列を見て、次のように決める（言葉の一覧は `src/activity-schedule.ts`）。

| 予定表の書き方 | 動き |
|---|---|
| `活動1`、`最終活動日`、`TD2-3`、`We部`・`LT会`・`チーム` を含む | 投稿・集計する |
| 空欄、祝日、`デジタルワークス` など学校の行事 | 何も出さず正常終了 |
| `中止`・`休み`・`活動なし` などを含む | 何も出さず正常終了 |
| どれとも判断できない、予定表を読めない、列・曜日・年度が合わない | 何も出さず**実行を失敗**にする |

失敗したときは Actions のログに理由が出る。予定表を直してから手動で実行し直す。
予定表の直しは、Discord に何も送らない空実行で確かめられる（鍵も不要）。

```bash
npm run check-activity-day -- 2027-01-07 2027-02-04
```

年度が変わって予定表が別ファイルになったら、`src/activity-schedule.ts` の `SCHEDULE_CSV_URL` を差し替える
（リンクを知っている人が閲覧できる設定にし、列の見出しは `2026学校行事他` のように年度を付けた同じ形にする）。

公開リポジトリの無活動による定期実行停止を防ぐため、2026年12月17日までは
`Keep Scheduled Workflows Active` が月1回だけ維持用コミットを作成する。
12月17日より後は更新を行わない。

> 時刻が「09:00」「17:05」のような綺麗な時刻ではなく半端なのは、GitHub Actions
> の schedule が top of the hour 付近で大幅遅延する事象を回避するため。
> 詳細は各 workflow ファイルのコメント参照。

### 起動の仕組み (Cloudflare Workers が主系、GitHub の schedule は保険)

GitHub Actions の `schedule` は数時間遅れることがある (06:43 JST 指定が 11:30〜15:00 にずれた)。
そこで `cron-trigger/` の Cloudflare Worker が Cron Trigger で時刻どおりに起動し、
GitHub API の `workflow_dispatch` で各 workflow を呼ぶ。

| Cron (UTC) | JST | 起動する workflow |
|---|---|---|
| `43 23 * * WED` | 木曜 08:43 | `post-poll.yml` |
| `13 8 * * THU` | 木曜 17:13 | `collect-poll.yaml` |

- dispatch に失敗したら 1 回だけリトライし、それでも失敗したら Cloudflare の Cron イベント履歴にエラーが残る
- 各 workflow の `schedule` は保険として残している。主系で既に動いていれば、
  post-poll は「既に投稿済み」、collect-poll は「既に集計済み」でスキップする
- 同時に走らないよう、各 workflow に `concurrency` を付けて直列にしている
- Cloudflare の Cron は曜日が 1=日曜〜7=土曜で GitHub (0=日曜) と違うため、`WED` のように英語名で書く。
  時刻を変えるときは `cron-trigger/wrangler.toml` と `cron-trigger/src/index.ts` の `JOBS` を両方直す

#### デプロイとトークン更新

Worker は junhat6 個人の Cloudflare アカウント (ID `29a0469ba7d11f29ac94e3ed41f388a8`、`cron-trigger/wrangler.toml` の `account_id`) に置いている。
使うトークンは 1Password の Automation 保管庫にある。

- `webu-attendance-cloudflare-deploy` (欄 `credential`): Cloudflare API トークン (Workers Scripts: Edit、Account Settings: Read。このアカウントだけ)。
  User Details: Read が無いので、アカウント ID は `wrangler.toml` と `CLOUDFLARE_ACCOUNT_ID` で渡す
- `GitHub Personal Access Token` (欄 `credential`): junhat6 の classic PAT (`repo` スコープ)。Worker の `GITHUB_TOKEN` に入れて `workflow_dispatch` を呼ぶ

```bash
cd cron-trigger
npm ci
export CLOUDFLARE_ACCOUNT_ID=29a0469ba7d11f29ac94e3ed41f388a8
export CLOUDFLARE_API_TOKEN="$(op read 'op://Automation/webu-attendance-cloudflare-deploy/credential')"
npx wrangler deploy                      # Worker と Cron をデプロイ
op read 'op://Automation/GitHub Personal Access Token/credential' | npx wrangler secret put GITHUB_TOKEN
```

GitHub トークンの期限が来たら、新しいトークンを作って保管庫を更新し、最後の `wrangler secret put` だけやり直す
(Worker の再デプロイは不要)。動作確認は Cloudflare ダッシュボードの Worker → Settings → Trigger Events で
手動実行するか、`npx wrangler dev --test-scheduled` を起動して
`curl "http://localhost:8787/cdn-cgi/local/scheduled?cron=43+23+*+*+WED"` を叩く
(どちらも本物の workflow が起動するので、投稿済みの日に試す)。

### Discord サーバーのメンバーが変わったとき

新しい部員がサーバーに参加した／退会した／表示名やロールが変わったとき、運営が手動で **Sync Members** を実行する。
これをやらないと、新メンバーが集計対象に含まれない／退会者が `dashboard` に残り続ける。

手順:
1. GitHub の **Actions** タブを開く
2. 左サイドバーから **Sync Members** を選択
3. **Run workflow** ボタン → ブランチは `main` のまま → **Run workflow**

挙動: Discord Guild の最新状態で `members` シートを **全上書き**する。Bot は除外され、ロール未付与の人も載る（Discord 側が真実）。

### 不定期の活動日（夏休みのイベント等、木曜以外で活動するとき）

cron は木曜固定のままにしている。木曜以外で出欠を取りたい場合は、当日に運営が **手動で** Poll 投稿と集計を実行する。
手動実行も年間予定で判定するので、年間予定に活動が無い日は「年間予定に活動が無い日でも…」のチェックを入れて実行する。
（Cloudflare からの起動も GitHub からは手動実行と同じに見えるため、チェックが無ければ休みの日として扱う）

朝（活動開始前後）:
1. **Actions** → **Post Attendance Poll** → **Run workflow**

夜（Poll 締切後）:
2. **Actions** → **Collect Attendance Poll** → **Run workflow**

冪等性は担保されているので二重実行しても安全:
- post-poll: 同日に既に投稿済みならスキップ（お知らせが未投稿なら、お知らせだけ投稿する）
- collect-poll: 既に集計済みならスキップ（強制再集計したい場合は `activity_log` の `status` を `posted` に戻す）

### 出欠状況の確認

スプレッドシートの **dashboard シート** を開く。

- 行: 部員（チーム → 表示名でソート）
- 列: 活動日（左から古い順）
- セル: `遅`=遅刻 / `×`=欠席 / `就`=就活 / `△`=未回答 / 空=記録なし（過去の `○`=出席も表示）

**注目すべきパターン**: 直近の数列で `×` や `△` が連続しているメンバー。例えば3週連続で `×` が並ぶ部員はチームに参加できていない可能性があり、運営からの声かけが必要かもしれない。

## スプレッドシート構成

| シート名 | 役割 | 更新タイミング |
|---|---|---|
| `members` | 部員一覧（Discord ID, 表示名, ロール, 参加日） | `sync-members` 実行時に**全上書き** |
| `activity_log` | 活動日 → Poll メッセージID と集計ステータスの対応（F列 `announcementMessageId` はお知らせのメッセージID） | `post-poll` で追記・F列更新、`collect-poll` で `status` 更新 |
| `raw_log` | 日次の出欠生ログ（日付 × 部員 × 出欠ステータス） | `collect-poll` で UPSERT |
| `dashboard` | 運営が見る集計ビュー（横軸=日付、縦軸=部員） | `collect-poll` のたびに `raw_log` から再生成 |

運営が日常的に見るのは `dashboard` だけでよい。他のシートは内部状態。

## ローカル開発

### セットアップ

```bash
npm install
cp .env.example .env
# .env を編集して値を埋める
# Service Account の JSON を secrets/sa-key.json に配置(Git 管理外)
```

### 環境変数

| 変数 | 用途 |
|---|---|
| `DISCORD_BOT_TOKEN` | Discord Bot の認証トークン |
| `DISCORD_CHANNEL_ID` | Poll を投稿するチャンネルID |
| `DISCORD_GUILD_ID` | `sync-members` でメンバー一覧を取る Guild ID。お知らせの出欠リンク（Poll へのリンク）にも使い、未設定ならリンク行を省く |
| `DISCORD_ANNOUNCE_CHANNEL_ID` | 活動日のお知らせ（`@everyone` の定型文）を投稿するチャンネルID。未設定ならお知らせだけスキップ |
| `ACTIVITY_PLACE` | お知らせに書く活動場所（既定 `Optim`） |
| `GOOGLE_SHEET_ID` | スプレッドシートID |
| `GOOGLE_SA_KEY_PATH` | Service Account JSON のパス（ローカル用） |

GitHub Actions では `GOOGLE_SA_KEY_JSON` (中身そのもの) を Secrets に入れる。`DISCORD_CHANNEL_ID` / `DISCORD_GUILD_ID` / `DISCORD_ANNOUNCE_CHANNEL_ID` / `ACTIVITY_PLACE` は Variables。
お知らせを投稿するには、bot にそのチャンネルの「チャンネルを見る」「メッセージを送信」「@everyone・@here・すべてのロールにメンション」権限が要る。

### スクリプト

```bash
npm run post-poll      # Poll 投稿
npm run collect-poll   # 結果集計 + dashboard 再生成
npm run sync-members   # members シートを Discord と同期
npm run test-discord   # Discord API 疎通確認
npm run test-sheets    # Sheets API 疎通確認
npm run check-activity-day  # 活動日の判定だけを確かめる空実行（Discord に送らない）
npm test               # ユニットテスト（外部 API は呼ばない）
```

## アーキテクチャ

- **Discord REST API**: Bot Token 認証で Poll 投稿・投票者取得・Guild メンバー取得
- **Google Sheets API**: Service Account 認証でシート読み書き
- **Cloudflare Workers**: Cron Trigger で時刻どおりに `workflow_dispatch` を呼ぶ (`cron-trigger/`)
- **GitHub Actions**: 投稿・集計の本体。`workflow_dispatch` で起動され、`cron` は保険

設計方針:
- **冪等性**: post-poll / collect-poll は二重実行しても壊れない（重複投稿・重複集計を `activity_log` の状態でガード）
- **責務の分離**: 集計ロジック (`src/dashboard.ts`) はシート操作を含まない純粋関数で、テスト容易性を確保
- **Discord 側を信頼**: メンバーマスタは Discord Guild が真実。`members` シートは派生データなので `sync-members` で全上書きする
