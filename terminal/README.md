# OneAttend ターミナルキオスク

Raspberry Pi 3 級の低スペック端末で、QRコード・巨大時計（FIGlet
`bigmono12`）・遅刻判定カウントダウン・出席状況だけを表示する
ターミナル専用画面です。ブラウザは使いません。

## 仕組み

- 認証はペアリング方式です。Web管理画面（Googleログイン済み）で
  6桁のペアリングコードを発行し、ターミナルで入力すると、
  スコープ限定・失効可能な端末トークンが発行されます。
- Googleアカウントのパスワードやトークンは端末に置きません。
  端末トークンは `~/.config/oneattend/terminal.json`（権限600）に
  保存されます。
- グループ選択はターミナル上で行い、前回の選択を記憶します。
  受付中のセッションがあれば起動時に自動でその画面へ復帰します。
- QRのトークン回転（30秒ごと）はサーバー側で行われます。

## サーバー側の準備（管理者）

1. Firebaseコンソール → プロジェクトの設定 → サービスアカウント →
   「新しい秘密鍵の生成」でJSONキーをダウンロードします。
2. ホスティング環境のシークレット設定に、環境変数
   `FIREBASE_SERVICE_ACCOUNT_JSON` としてJSON全体（またはbase64化した
   文字列）を登録します。**リポジトリやチャットに貼らないでください。**
3. デプロイ後、`GET /api/health` の `terminalConfigured` が `true` に
   なっていることを確認します。
4. Firestoreルール（`firestore.rules`）をデプロイします。
   `terminalDevices` / `devicePairingCodes` はクライアントから
   読み書き不可になっています。

## 端末側の準備（Raspberry Pi）

必要なもの: Python 3.10+ のみ（標準ライブラリ＋同梱のQRエンコーダ）。
追加パッケージは不要です。

ストレージを使わない1行起動（推奨）。何もダウンロード・保存されず、
ペアリング設定（数百バイト）だけが残ります:

```bash
curl -s https://raw.githubusercontent.com/mangagroup712-design/OneAttend/main/terminal/oneattend.py | python3 - --demo  # デモ
curl -s https://raw.githubusercontent.com/mangagroup712-design/OneAttend/main/terminal/oneattend.py | python3 -          # 本番
```

cloneして使う場合:

```bash
git clone https://github.com/mangagroup712-design/OneAttend.git
cd OneAttend
python3 terminal/oneattend_tui.py --demo   # まずデモ表示で確認
python3 terminal/oneattend_tui.py          # 本番（初回はペアリング）
```

`oneattend.py` は `build_single.py` で生成する単一ファイル版です。
TUIを変更したら `python3 terminal/build_single.py` で再生成してください。

ターミナルAPIをCloudflare Workersに置いている場合は、初回起動時に
`--server` でWorkersのURLを指定してください。ペアリング成功時に
設定ファイルへ保存され、次回以降は指定不要です（デプロイ手順は
`../worker/README.md`）。

```bash
python3 terminal/oneattend_tui.py --server https://oneattend-terminal-api.<アカウント名>.workers.dev
```

### 画面サイズと日本語表示

- 推奨: 170列 × 48行（1920×1080でフォントサイズ約11px相当）。
  最低 100列 × 30行（この場合はQRが半ブロック描画、時計は秒なし）。
- 素のLinuxコンソール（tty）は日本語フォントが弱いため、最小構成の
  Wayland + ターミナル（foot等）か X + xterm 等で、日本語対応の
  等幅フォント（Noto Sans Mono CJK 等）を指定して全画面表示するのが
  現実的です。Chromiumより桁違いに軽く動きます。
- 例（foot）: `foot --fullscreen -o font="Noto Sans Mono CJK JP:size=11" python3 terminal/oneattend_tui.py`

### 自動起動（systemd ユーザーユニット例）

`~/.config/systemd/user/oneattend-terminal.service`:

```ini
[Unit]
Description=OneAttend terminal kiosk
After=graphical-session.target

[Service]
ExecStart=/usr/bin/foot --fullscreen -o font="Noto Sans Mono CJK JP:size=11" /usr/bin/python3 /home/pi/OneAttend/terminal/oneattend_tui.py
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
```

```bash
systemctl --user enable --now oneattend-terminal.service
```

## 操作

| キー | 動作 |
|---|---|
| ↑↓ / j k + Enter | グループ選択 |
| Enter | 活動名・遅刻判定時刻の確定（既定値のまま連打で開始） |
| q | 受付終了の確認 |
| g | グループ選択へ戻る（受付は継続） |
| Ctrl-C | 終了 |

## オプション

```
python3 terminal/oneattend_tui.py [--demo] [--server URL] [--config PATH]
```

- `--demo`: サーバー不要のダミーデータ表示
- `--server`: 接続先（既定 `https://1attend.max7.work`）
- `--config`: 設定ファイルの場所

## 同梱物とライセンス

- `vendor/segno_encoder.py` / `vendor/segno_consts.py`:
  [segno](https://github.com/heuer/segno) のQRエンコーダ部分のみを
  同梱（BSDライセンス、`vendor/SEGNO-LICENSE` 参照）。
- `bigmono12_digits.py`: FIGlet `bigmono12` フォントの数字字形を
  抽出したもの。コロンは狭い自作字形です。
