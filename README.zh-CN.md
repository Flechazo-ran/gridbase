<div align="center">

<img src="apps/web/public/brand/app-icon.png" alt="GridBase" width="96" />

# GridBase

开源、可私有部署的多人在线多维表格系统。

[English](README.md) · **简体中文** · [日本語](README.ja-JP.md)

[![License](https://img.shields.io/github/license/Flechazo-ran/gridbase)](LICENSE)
[![Release](https://img.shields.io/github/v/release/Flechazo-ran/gridbase)](https://github.com/Flechazo-ran/gridbase/releases)
![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)

</div>

## 简介

GridBase 让团队自己搭建数据表、把表互相关联起来，在浏览器里协同处理同一份数据。所有服务都跑在你自己的服务器上：一个 PostgreSQL 数据库、一个 API、一个 Web 应用，前面由 Nginx 统一入口。

项目自带一套示例业务配置（`business-configs/customer-contract-standard/`），用于管理客户合同、客户、标准、单位和参编名单。可以直接使用，也可以作为搭建自己业务表的参考。

## 功能

- **数据表与字段**：13 种字段类型：单行文本、多行文本、数字、金额、日期、复选框、单选、多选、附件、关联、引用（Lookup）、汇总（Rollup）、公式。
- **公式**：自带类型化公式引擎（`packages/formula-engine`），包括解析、类型检查和执行限制。
- **关联、引用、汇总**：跨表关联记录，并基于关联记录计算字段值。
- **表格视图**：筛选、排序、分组、隐藏列、调整列顺序、冻结列，可为每张表保存共享视图。
- **导入导出**：支持 XLSX 和 CSV，导入前可先预览。
- **附件**：私有文件存储，上传时校验文件类型和文件签名。
- **成员与权限**：按表授予 `none`（无权限）、`view`（查看）、`edit`（编辑）、`manage`（管理）四级权限，另有系统管理员。
- **回收站与审计日志**：可恢复已删除的表、字段和记录，可查看谁改了什么。
- **安全**：Argon2id 密码哈希、数据库保存的会话、登录频率限制。
- **运维**：Docker Compose 部署、增量部署、备份与恢复脚本。

暂不支持：看板、日历、甘特图视图。

## 技术栈

| 部分 | 技术 |
| --- | --- |
| Web | Next.js 16、React 19、Ant Design 5 |
| API | NestJS 11、Prisma 7 |
| 数据库 | PostgreSQL 18 |
| 部署 | Docker Compose、Nginx |
| 工具链 | pnpm workspaces、TypeScript、Jest、Vitest、Playwright |

## 快速开始（Docker）

环境要求：Docker Engine 24+，Compose v2.20+；至少 2 核 CPU、4 GB 内存、30 GB 磁盘。

**1. 获取代码并生成配置**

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

`SESSION_COOKIE_SECURE=false` 是为了试用时能通过普通 HTTP 登录。正式使用并配置好 HTTPS 后，请改回 `true`。

**2. 构建、初始化并启动**

```bash
dc() { docker compose --env-file .env.production -f docker-compose.prod.yml "$@"; }

dc build                          # 首次构建需要几分钟
dc up -d --wait postgres
dc run --rm migrate               # 创建数据库表结构
dc run --rm seed                  # 创建首个管理员
dc run --rm storage-init          # 准备附件存储目录
dc run --rm business-bootstrap    # 创建示例业务表
dc up -d --wait postgres api web nginx
```

**3. 登录**

打开 <http://localhost:3100>，用 `admin` / `admin` 登录。**登录后请立即在账号菜单里修改密码。**

可选：导入虚构的演示数据（8 个标准、46 家单位、200 份合同）：

```bash
dc --profile initial-data run --rm initial-data
```

**停止与再次启动**

```bash
dc stop
dc start postgres api web nginx
```

正式环境不要运行 `docker compose down -v`，它会删除数据库和附件的数据卷。

## 源码部署

适合本地开发，或不想为应用构建容器的场景。PostgreSQL 仍然通过 Docker 运行。

环境要求：Node.js 22+、pnpm 10+、Docker（含 Compose v2）。

```bash
git clone https://github.com/Flechazo-ran/gridbase.git
cd gridbase
cp .env.example .env
sed -i.bak "s/^SESSION_SECRET=.*/SESSION_SECRET=$(openssl rand -hex 32)/" .env && rm .env.bak

pnpm install
pnpm db:generate                  # 生成 Prisma Client（build 之前必须执行）
pnpm build                        # 构建共享包、API 和 Web

./start-local.sh                  # 启动 PostgreSQL、执行迁移、启动 API 和 Web
pnpm db:seed                      # 创建首个管理员（admin / admin）
pnpm --filter @gridbase/api business:bootstrap   # 创建示例业务表
```

- Web：<http://localhost:3100>
- API：<http://localhost:3101/api>，Swagger 文档在 <http://localhost:3101/api/docs>

用 `./status-local.sh` 查看状态，`./stop-local.sh` 停止。日志在 `private/logs/local/`。

## 生产部署

长期运行的服务器建议用部署脚本，不要手动执行 Compose 步骤。先把 `.env.production.example` 复制成 `.env.production` 并填好配置，然后：

```bash
export PROJECT_DIR=$(pwd)
./deploy-server.sh --force        # 首次安装：完整构建并执行所有初始化任务
./deploy-server.sh                # 之后更新：只重建上次部署以来有变化的部分
./start-server.sh                 # 日常启动（不构建、不跑数据任务）
./stop-server.sh                  # 日常停止（保留全部数据）
./scripts/backup.sh               # 备份数据库和附件
```

`deploy-server.sh` 需要宿主机安装 Node.js。它会把上次成功部署的版本记录在 `private/deployment-state.json`，只处理受改动文件影响的服务。

正式环境请在 GridBase 前面配置 HTTPS（例如在 3100 端口前加一层反向代理），并保持 `SESSION_COOKIE_SECURE=true`。

完整的运维手册、环境变量说明和备份恢复流程见 [docs/deployment](docs/deployment/README.md)。

## 配置

`.env.production` 中的主要配置：

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `IMAGE_TAG` / `WEB_IMAGE_TAG` | API 和 Web 的镜像标签，一般取 12 位 Git 提交号 | 必填 |
| `POSTGRES_PASSWORD` | 数据库密码 | 必填 |
| `SESSION_SECRET` | 会话签名密钥，至少 32 个字符 | 必填 |
| `NGINX_PORT` | Web 页面端口 | `3100` |
| `API_PORT` | 直接访问 API 的端口 | `3101` |
| `WEB_ORIGIN` | Web 页面的访问地址，用于 CORS | `http://localhost:3100` |
| `SESSION_COOKIE_SECURE` | 会话 Cookie 只通过 HTTPS 发送 | `true` |
| `SESSION_TTL_HOURS` | 会话有效期（小时） | `12` |
| `PASSWORD_MIN_LENGTH` | 密码最小长度 | `10` |
| `ENABLE_SWAGGER` | 是否在 `/api/docs` 提供 API 文档 | `false` |

## 目录结构

```text
apps/
  api/                 NestJS API、Prisma schema 与迁移
  web/                 Next.js Web 应用
packages/
  formula-engine/      公式解析、类型检查与计算
  shared/              API 与 Web 共用的类型
business-configs/      示例业务配置与导入模板
docker/                Nginx 配置
docs/                  API、架构与部署文档
scripts/               本地启动、部署、备份、恢复与测试脚本
tests/e2e/             Playwright 端到端测试
```

## 开发

```bash
pnpm lint                         # ESLint 检查
pnpm typecheck                    # TypeScript 类型检查
pnpm --filter @gridbase/api test  # API 单元测试
pnpm --filter @gridbase/web test  # Web 单元测试
pnpm test:e2e                     # Playwright 端到端测试
```

集成测试（`pnpm test:records`、`pnpm test:views` 等）依赖 `./start-local.sh` 启动的本地 PostgreSQL，每个测试会自己创建并删除临时数据库。

## 文档

- [API 参考](docs/api/)
- [架构说明](docs/architecture/)
- [部署文档](docs/deployment/README.md)
- [示例业务配置](docs/business/customer-contract-standard.md)

## 参与贡献

欢迎提交 Issue 和 Pull Request。提交 PR 前请先运行 `pnpm lint`、`pnpm typecheck` 和单元测试。

## 许可证

[MIT](LICENSE)
