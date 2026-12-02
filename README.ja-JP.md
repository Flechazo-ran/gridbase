<div align="center">

<img src="apps/web/public/brand/app-icon.png" alt="GridBase" width="96" />

# GridBase

オープンソースでセルフホスト可能な、複数人で使えるデータベース型スプレッドシート。

[English](README.md) · [简体中文](README.zh-CN.md) · **日本語**

[![License](https://img.shields.io/github/license/Flechazo-ran/gridbase)](LICENSE)
[![Release](https://img.shields.io/github/v/release/Flechazo-ran/gridbase)](https://github.com/Flechazo-ran/gridbase/releases)
![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)

</div>

## 概要

GridBase では、チームが自分たちでテーブルを作り、テーブル同士をリンクし、同じデータをブラウザ上で共同編集できます。すべて自分のサーバー上で動作します。構成は PostgreSQL データベース、API、Web アプリ、その前段の Nginx です。

顧客契約、顧客、標準規格、組織、参加者リストを管理するサンプル業務設定（`business-configs/customer-contract-standard/`）が付属しています。そのまま使うことも、独自のテーブル設計の参考にすることもできます。

> 画面の表示言語は現在、中国語のみです。

## 機能

- **テーブルとフィールド**：13 種類のフィールド型：テキスト、長文テキスト、数値、通貨、日付、チェックボックス、単一選択、複数選択、添付ファイル、リレーション、ルックアップ、ロールアップ、数式。
- **数式**：型付きの数式エンジン（`packages/formula-engine`）。構文解析、型チェック、実行制限を備えています。
- **リレーション、ルックアップ、ロールアップ**：テーブルをまたいでレコードをリンクし、リンク先の値から計算できます。
- **グリッドビュー**：フィルター、並べ替え、グループ化、列の非表示・並び替え・固定。テーブルごとに共有ビューを保存できます。
- **インポート／エクスポート**：XLSX と CSV に対応。インポート前にプレビューできます。
- **添付ファイル**：非公開のファイルストレージ。ファイル種別とシグネチャを検証します。
- **メンバーと権限**：テーブル単位のアクセスレベル `none`、`view`、`edit`、`manage`、およびシステム管理者。
- **ゴミ箱と監査ログ**：削除したテーブル、フィールド、レコードを復元でき、誰が何を変更したかを確認できます。
- **セキュリティ**：Argon2id によるパスワードハッシュ、データベース管理のセッション、ログイン試行回数の制限。
- **運用**：Docker Compose によるデプロイ、差分デプロイ、バックアップとリストアのスクリプト。

未対応：カンバン、カレンダー、ガントチャートのビュー。

## 技術スタック

| 構成 | 技術 |
| --- | --- |
| Web | Next.js 16、React 19、Ant Design 5 |
| API | NestJS 11、Prisma 7 |
| データベース | PostgreSQL 18 |
| デプロイ | Docker Compose、Nginx |
| ツール | pnpm workspaces、TypeScript、Jest、Vitest、Playwright |

## クイックスタート（Docker）

必要環境：Docker Engine 24 以上、Compose v2.20 以上。CPU 2 コア、メモリ 4 GB、ディスク 30 GB 以上。

**1. コードの取得と設定ファイルの作成**

```bash
git clone https://github.com/Flechazo-ran/gridbase.git
cd gridbase
cp .env.production.example .env.production

TAG=$(git rev-parse --short=12 HEAD)
sed -i.bak \
  -e "s/^IMAGE_TAG=.*/IMAGE_TAG=$TAG/" \
  -e "s/^WEB_IMAGE_TAG=.*/WEB_IMAGE_TAG=$TAG/" \
  -e "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 16)/" \
  -e "s/^SESSION_SECRET=.*/SESSION_SECRET=$(openssl rand -hex 32)/" \
  -e "s/^SESSION_COOKIE_SECURE=.*/SESSION_COOKIE_SECURE=false/" \
  .env.production && rm .env.production.bak
```

`SESSION_COOKIE_SECURE=false` は、試用時に HTTP のままログインできるようにするための設定です。HTTPS で公開したら `true` に戻してください。

**2. ビルド、初期化、起動**

```bash
dc() { docker compose --env-file .env.production -f docker-compose.prod.yml "$@"; }

dc build                          # 初回ビルドには数分かかります
dc up -d --wait postgres
dc run --rm migrate               # データベーススキーマを作成
dc run --rm seed                  # 最初の管理者を作成
dc run --rm storage-init          # 添付ファイル用ストレージを準備
dc run --rm business-bootstrap    # サンプル業務テーブルを作成
dc up -d --wait postgres api web nginx
```

**3. ログイン**

<http://localhost:3100> を開き、`admin` / `admin` でログインします。**ログイン後すぐにアカウントメニューからパスワードを変更してください。**

任意：架空のデモデータ（標準規格 8 件、組織 46 件、契約 200 件）を読み込む場合：

```bash
dc --profile initial-data run --rm initial-data
```

**停止と再起動**

```bash
dc stop
dc start postgres api web nginx
```

本番環境では `docker compose down -v` を実行しないでください。データベースと添付ファイルのボリュームが削除されます。

## ソースからのデプロイ

開発用、またはアプリをコンテナ化せずに動かしたい場合の手順です。PostgreSQL は引き続き Docker で動かします。

必要環境：Node.js 22 以上、pnpm 10 以上、Docker（Compose v2）。

```bash
git clone https://github.com/Flechazo-ran/gridbase.git
cd gridbase
cp .env.example .env
sed -i.bak "s/^SESSION_SECRET=.*/SESSION_SECRET=$(openssl rand -hex 32)/" .env && rm .env.bak

pnpm install
pnpm db:generate                  # Prisma Client を生成（build の前に必須）
pnpm build                        # 共有パッケージ、API、Web をビルド

./start-local.sh                  # PostgreSQL 起動、マイグレーション適用、API と Web を起動
pnpm db:seed                      # 最初の管理者を作成（admin / admin）
pnpm --filter @gridbase/api business:bootstrap   # サンプル業務テーブルを作成
```

- Web：<http://localhost:3100>
- API：<http://localhost:3101/api>、Swagger UI は <http://localhost:3101/api/docs>

状態確認は `./status-local.sh`、停止は `./stop-local.sh` です。ログは `private/logs/local/` に出力されます。

## 本番デプロイ

常時稼働させるサーバーでは、手動の Compose 手順ではなくデプロイスクリプトを使ってください。`.env.production.example` を `.env.production` にコピーして値を設定し、次を実行します。

```bash
export PROJECT_DIR=$(pwd)
./deploy-server.sh --force        # 初回インストール：すべてビルドし、初期化ジョブをすべて実行
./deploy-server.sh                # 以降の更新：前回デプロイ以降に変更された部分だけを再ビルド
./start-server.sh                 # 日常の起動（ビルドやデータ処理は行わない）
./stop-server.sh                  # 日常の停止（データはすべて保持）
./scripts/backup.sh               # データベースと添付ファイルをバックアップ
```

`deploy-server.sh` にはホスト側の Node.js が必要です。最後に成功したデプロイを `private/deployment-state.json` に記録し、変更されたファイルに関係するサービスだけを更新します。

本番では GridBase を HTTPS の背後に置き（例：ポート 3100 の前にリバースプロキシを置く）、`SESSION_COOKIE_SECURE=true` のままにしてください。

運用手順、環境変数、バックアップとリストアの詳細は [docs/deployment](docs/deployment/README.md) を参照してください。

## 設定

`.env.production` の主な設定：

| 変数 | 説明 | 既定値 |
| --- | --- | --- |
| `IMAGE_TAG` / `WEB_IMAGE_TAG` | API と Web のイメージタグ。通常は 12 文字の Git コミット ID | 必須 |
| `POSTGRES_PASSWORD` | データベースのパスワード | 必須 |
| `SESSION_SECRET` | セッション署名用の秘密鍵（32 文字以上） | 必須 |
| `NGINX_PORT` | Web 画面のポート | `3100` |
| `API_PORT` | API に直接アクセスするポート | `3101` |
| `WEB_ORIGIN` | Web 画面の公開 URL（CORS に使用） | `http://localhost:3100` |
| `SESSION_COOKIE_SECURE` | セッション Cookie を HTTPS でのみ送信 | `true` |
| `SESSION_TTL_HOURS` | セッションの有効期間（時間） | `12` |
| `PASSWORD_MIN_LENGTH` | パスワードの最小文字数 | `10` |
| `ENABLE_SWAGGER` | `/api/docs` で API ドキュメントを公開 | `false` |

## ディレクトリ構成

```text
apps/
  api/                 NestJS API、Prisma スキーマとマイグレーション
  web/                 Next.js Web アプリ
packages/
  formula-engine/      数式の構文解析、型チェック、評価
  shared/              API と Web で共有する型
business-configs/      サンプル業務設定とインポート用テンプレート
docker/                Nginx 設定
docs/                  API、アーキテクチャ、デプロイのドキュメント
scripts/               ローカル起動、デプロイ、バックアップ、リストア、テストのスクリプト
tests/e2e/             Playwright による E2E テスト
```

## 開発

```bash
pnpm lint                         # ESLint
pnpm typecheck                    # TypeScript の型チェック
pnpm --filter @gridbase/api test  # API のユニットテスト
pnpm --filter @gridbase/web test  # Web のユニットテスト
pnpm test:e2e                     # Playwright による E2E テスト
```

統合テスト（`pnpm test:records`、`pnpm test:views` など）には `./start-local.sh` で起動したローカルの PostgreSQL が必要です。各テストは一時データベースを作成し、終了後に削除します。

## ドキュメント

- [API リファレンス](docs/api/)
- [アーキテクチャ](docs/architecture/)
- [デプロイ](docs/deployment/README.md)
- [サンプル業務設定](docs/business/customer-contract-standard.md)

ドキュメントは英語または中国語で書かれています。

## コントリビュート

Issue と Pull Request を歓迎します。Pull Request を作成する前に、`pnpm lint`、`pnpm typecheck`、ユニットテストを実行してください。

## ライセンス

[MIT](LICENSE)
