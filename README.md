# Orca と Grok Bot の要対応ウィジェット

Mac で動いている [Orca](https://github.com/stablyai/orca) のエージェントの状態と、Grok Bot の返答待ちをiPhone のホーム画面・ロック画面のウィジェット（Scriptable）で見る。

![ホーム画面のウィジェット（大・中・小）](docs/home-light.png)

<details>
<summary>ダークモードとロック画面</summary>

![ホーム画面のウィジェット（ダーク）](docs/home-dark.png)

![ロック画面のウィジェット（1 行・丸・長方形）](docs/lock.png)

</details>

画像は例のデータ（Parameter: `demo`）です。`tools/screenshots/make.sh` で、`OrcaStatus.js` をブラウザ上の Scriptable もどきで描いて作っています（Google Chrome が必要）。実機とは文字の詰まり具合などが少し違います。

```
iPhone (Scriptable) --Tailscale--> Mac の server.py :8765/status --> Orca CLI + Grok Bot の保存済み一覧
```

## 必要なもの

- Mac: Orca（`/Applications/Orca.app`）、Tailscale（ログイン済み）、python3（なければ `xcode-select --install`）
- Grok Bot も見る場合は Mac 版を起動してログインしておく。Grok CLI の使用率とは別に取得する。
- iPhone: Tailscale（Mac と同じアカウント）、Scriptable

## Mac 側

```sh
git clone https://github.com/ryokky59/orca-widget.git
cd orca-widget
./install.sh
```

- ログイン時に自動で起動し、落ちたら 30 秒後に再起動する（launchd の `local.orca-widget`）
- 最後に表示される **Tailscale の IP** を iPhone 側で使う
- サーバーは Tailscale の IP にだけ待ち受ける（同じ Wi-Fi の他の端末や localhost からは見えない）。同じ tailnet の端末からは誰でも見られるので、tailnet を他人と共有している場合は注意
- ログ: `~/Library/Logs/orca-widget.log`／手元で確認: `python3 server.py --once`
- 設定を変えて入れ直す: `PORT=8800 ./install.sh`（もう一度実行すると入れ直して再起動）
- 止めて登録を消す: `./uninstall.sh`

## iPhone 側

1. App Store で **Tailscale** を入れ、Mac と同じアカウントでログインして接続。設定で「オンデマンド接続（VPN On Demand）」をオンにすると切れにくい。
2. Safari で `http://<MacのIP>:8765/status` を開き、JSON が出ることを確認。
3. App Store で **Scriptable** を入れ、新規スクリプトに `OrcaStatus.js` の中身を貼って名前を「Orca」にする。
4. ホーム画面長押し → 「＋」→ Scriptable → 好きなサイズを追加 → ウィジェットを長押しして「ウィジェットを編集」→ Script に「Orca」、**Parameter に Mac の IP**（例 `100.101.102.103`）を入れる。
   - ロック画面にも置ける: ロック画面長押し → カスタマイズ → ロック画面 → ウィジェット欄 → Scriptable（丸・長方形）を追加 → タップして Script に「Orca」、Parameter に IP。日付の上の 1 行欄にも置ける。
   - ウィジェットごとに Parameter を入れるのが面倒なら、`OrcaStatus.js` 冒頭の `MAC_HOST` に IP を書いてもよい（Parameter が優先）。
   - Parameter に `demo` と入れると、Mac につながずに例のデータで表示する（見た目の確認やスクリーンショット用）。
   - ホーム画面は IP の末尾に `|signal` のように付けて切り替える。例は `100.101.102.103|signal`。ロック画面は共通。
5. Scriptable でスクリプトを ▶ 実行するとプレビューが出る（このときは `MAC_HOST` が使われる）。
6. タップで Orca アプリのチャットを開くには、`OrcaStatus.js` 冒頭の `ORCA_HOST_ID` に iPhone の Orca アプリでの Mac のホスト ID を入れる（下記。今は調べる手段がない）。

## タップ動作

- Grok Bot の行は `grokbot://app/v1/agent?id=<BotのID>` でその Bot のチャットを指定する。ID のない古いキャッシュではアプリを開く。iPhone での起動は未確認。
- 中・大: Orca の行をタップすると、Orca iOS アプリでそのワークツリーのチャット（そのエージェントのタブ）が開く
- 小とロック画面は先頭の 1 件をタップ先にする。中・大の余白は通常 Orca を開く
- 中・大の使用量: アイコン（とその行）をタップすると Claude / ChatGPT（Codex）/ Grok のアプリが開く。小とロック画面は iOS の制限で場所ごとのタップ先を持てない
- リンク形式: `orca://h/<ホストID>/session/<worktreeId>?paneKey=<paneKey>`（Orca モバイルの Expo Router のルート）
- ホスト ID は iPhone の Orca アプリがペアリング時に作る `host-<ミリ秒時刻>` で、Mac からは分からない。`ORCA_HOST_ID` が空のときはアプリのホームを開くだけ

## 要対応の判定

- Orca の入力待ち・承認待ち・エラーと、Grok Bot の返答待ちを合算する。要対応がある間は一覧をその項目に絞り、両方にあれば中・大の先頭 2 行に 1 件ずつ出す。「ほか N 件」も要対応だけを数える。稼働・未読の完了・今日の完了は Orca の集計。
- Grok Bot は Mac 版 1.16.1 の保存済み一覧（`roster.last-roster`、schemaVersion 4）で `awaitingUserResponse` がある Bot を 1 件ずつ数える。未読だけのものとサイドバーから隠したものは除く。返答待ちの Bot 名、チャットを開くための Bot ID、待ち始めた時刻を返す。会話本文は返さない。Mac アプリの保存が遅れると表示も遅れる。
- 一覧が複数ある場合や保存形式が変わった場合は「Grok Bot 未取得」と表示し、Orca の分だけを出す。Orca が停止していても、Grok Bot の一覧を取得できれば返答待ちを表示する。

## ホーム画面のデザイン

| デザイン | Parameter で試す | 見え方 |
| --- | --- | --- |
| Focus（既定） | `demo\|focus` | 大では要対応の数字に色を付け、待ち時間を右にそろえる |
| Signal | `demo\|signal` | 紺地の集計欄。大では左端に待ち時間、中・大では使用率を 10 分割で表示 |
| Timeline | `demo\|timeline` | 大で余白があれば待ち時間を線上に表示。中央は 30 分、右端は 60 分以上 |
| Pop | `demo\|pop` | 状態色の背景に件数を白抜きで表示。大では余白に応じて待ち項目の背景も強調 |

## 表示

- 稼働（青）/ 要対応（橙: 入力待ち・承認待ち・返答待ち・エラー）/ 未読の完了（緑: 終わったのにまだ Orca で見ていないもの）の件数。中・大は「今日の完了」（今日終わった数。Orca に残っているエージェントだけ数える）も出す
- 件数の出し方はサイズで違う。大: 等幅の 4 列。小・中: いちばん大事な数字 1 つを大きく出し、残りは小さく添える。大きく出すのは 要対応 → 稼働 → 未読の完了 の順で、最初に 1 件以上あるもの
- 各行の左の点・帯・時間ラベルの色がそのエージェントの状態（青: 稼働 / 橙: 要対応 / 赤: 30 分超えの待ち・エラー / 緑: 完了）
- 一覧に出す完了は、未読のものと直近 3 時間に終わったものだけ（`server.py` の `DONE_WINDOW_MS`）。未読の完了は「完了・未読」と太字
- 要対応の行には承認を求めているツール名を出す（例「承認待ち · Bash · 12分」）
- 入力待ち・承認待ちが 30 分を超えると赤字・太字で強調（`OrcaStatus.js` の `LONG_WAIT_MIN`）
- Claude / Codex / Grok の使用上限（`orca account list` の rateLimits）: 使用率をアプリのアイコンつきで表示。ふだんは無彩色で、80% 以上で橙、95% 以上で赤
  - 大: 5 時間・週・月の枠ごとに 1 行、リセット時刻つき。要対応の先頭 2 件が収まらない場合は各サービスの最大使用率に絞る。中・小: 1 サービスにつき、いちばん上限に近い枠を 1 つ（小は % だけ）
  - 取れている枠だけを出す（5 時間枠がないプランもある）。Claude の Fable の週枠は使っているときだけ
  - Orca でログインしていないサービスは「未ログイン」（小は「—」）。Grok は Mac で `grok login` すると出る。使わないサービスは `OrcaStatus.js` の `USAGE_APPS` から消す
  - アイコンは初回に App Store から取って iPhone に保存する。取れないときは頭文字で代用
- ロック画面: Grok Bot の返答待ちがあれば「要対応2 Orca1 Bot1」のように内訳を表示。通常は 1 行「Orca ⚠要対応2 稼働3」（末尾に Claude 5h の %）/ 丸: 中央に要対応の件数（なければ稼働数）、周りのリングが Claude 5h の使用率 / 長方形: 件数・上位 1 件・Claude の使用率。⚠ は 30 分超えの待ちあり、「(古)」は Mac に届かず前回の内容
- 要対応がないときは同じプロジェクト（リポジトリ）をまとめて表示。大: プロジェクト名の見出しの下に、エージェントごとに「タイトル（太字）/ 状態 · 時間 最後のメッセージ」の 2 行（高さに入るだけ。使用量の行数にもより、目安 2〜3 件で、残りは「ほか N 件」）。中・小: 1 プロジェクト 1 行で、一番急ぎのエージェントの「タイトル / リポジトリ · 状態 · 他N」（中は 2 プロジェクト、小は 1 プロジェクト。小では経過時間を省く）
- 小の要対応はリポジトリ名を省き、Grok Bot のときはタイトルの先頭に「Bot」を付ける。`+N` は稼働中のサブエージェント数
- Mac に届かないときは最後に取れた内容を「HH:mm 時点（◯分前）」と赤字で表示（小は「◯分前時点」）
- ライト / ダークの両方に対応（iPhone の外観に合わせて切り替わる）
- 更新間隔は iOS 任せ（目安 5〜15 分）。Scriptable でスクリプトを開けば即時に最新を見られる
