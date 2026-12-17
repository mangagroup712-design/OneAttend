# OneAttend ターミナルAPI（Cloudflare Workers版）

ターミナルキオスク用API（ペアリング・端末管理・QRセッション）だけを
Cloudflare Workers に置く構成です。**課金アカウントの有効化は不要**で、
Workers無料プランで動きます。Web画面（`https://1attend.max7.work`）は
現行のままです。

- 実装: `src/index.js`（依存パッケージなしのプレーンJS）
- ルートの `server-terminal.ts`（Express / Cloud Run版）は残してあります。
  挙動・レスポンス形式・QRペイロード・トークン回転・冪等性・副親対応は
  どちらも同じです。

## エンドポイント

| メソッド | パス | 認証 |
|---|---|---|
| GET | `/api/health` | なし |
| POST | `/api/terminal/pairing-code` | Firebase IDトークン |
| GET | `/api/terminal/devices` | Firebase IDトークン |
| POST | `/api/terminal/devices/:id/revoke` | Firebase IDトークン |
| POST | `/api/terminal/pair` | 6桁コード |
| GET | `/api/terminal/groups` | 端末トークン |
| POST | `/api/terminal/sessions/start` | 端末トークン |
| GET | `/api/terminal/sessions/current?groupId=...` | 端末トークン |
| POST | `/api/terminal/sessions/close` | 端末トークン |

CORSは `https://1attend.max7.work` のみ許可しています
（`wrangler.toml` の `ALLOWED_ORIGIN` で変更可）。

## デプロイ手順（Windows）

前提: Node.js が入っていること。Cloudflareアカウント（無料）があること。

```bat
cd OneAttend\worker
npx wrangler login
npx wrangler deploy
```

デプロイが終わると `https://oneattend-terminal-api.<アカウント名>.workers.dev`
のようなURLが表示されます。これがターミナルAPIのURLです。

### サービスアカウントJSONをシークレットに登録

Firebaseコンソール → プロジェクトの設定 → サービスアカウント →
「新しい秘密鍵の生成」でダウンロードしたJSON全体を登録します。

```bat
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT_JSON
```

プロンプトが出たら、JSONファイルの中身（`{` から `}` まで全部）を
貼り付けてEnter。改行が入ってうまく貼れない場合は、base64化した
1行でも読めます。PowerShellでクリップボードに入れる例:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$env:USERPROFILE\Downloads\サービスアカウントのファイル名.json")) | Set-Clipboard
```

**鍵はリポジトリやチャットに貼らないでください。**
`wrangler.toml` に入っているのは秘密でない値
（FirestoreデータベースIDと公開用Firebase APIキー）だけです。

### 動作確認

ブラウザで次を開き、`terminalConfigured` が `true` になっていることを
確認します。

```
https://oneattend-terminal-api.<アカウント名>.workers.dev/api/health
```

```json
{"ok":true,"service":"OneAttend","emailConfigured":false,"terminalConfigured":true}
```

`false` の場合はシークレット未登録か、JSONの貼り付けが途中で
切れています。`wrangler secret put` をやり直してください。

## Web画面側の設定（VITE_TERMINAL_API_URL）

管理画面の「ターミナル端末」パネルがWorkers側のAPIを呼ぶように、
フロントのビルド環境変数にWorkersのURLを設定します。

```
VITE_TERMINAL_API_URL=https://oneattend-terminal-api.<アカウント名>.workers.dev
```

- AI Studioでビルドしている場合は、Secrets／環境変数の設定に
  `VITE_TERMINAL_API_URL` を追加してから再デプロイ（Publish）します。
- 未設定の場合は同一オリジン（Expressサーバー）のAPIを呼びます。

## ターミナル（Pi）側の設定

TUIの接続先をWorkersのURLにします。初回ペアリング時に
`--server` で指定すれば、設定ファイル
（`~/.config/oneattend/terminal.json`）に保存され、次回以降は不要です。

```bash
python3 terminal/oneattend_tui.py --server https://oneattend-terminal-api.<アカウント名>.workers.dev
```

Web管理画面で発行した6桁コードを入力すればペアリング完了です。
詳細は `../terminal/README.md` を参照してください。

## その他

- Firestoreルール（リポジトリ直下の `firestore.rules`）のデプロイは
  別途必要です（副親機能と端末コレクションの遮断のため）。
- ローカル確認: `npx wrangler dev`（シークレットは `.dev.vars` に
  `FIREBASE_SERVICE_ACCOUNT_JSON=...` と書く。`.dev.vars` は
  gitignore済み）。
