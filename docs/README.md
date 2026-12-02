# 内部多维表格管理系统部署手册

## 1. 项目介绍

`internal-multitable` 是面向内网业务的多人在线表格管理系统，用于统一管理客户合同、客户、标准、单位和正式参编名单。合同事实保存在“客户合同信息总表”；客户管理表和标准管理表为派生业务视图，不保存重复合同数据。

系统由 Next.js Web、NestJS API、PostgreSQL 和 Nginx 组成。发布包使用 Docker Compose 部署，首次启动会自动执行数据库迁移、创建首个管理员并初始化六个业务入口。

## 2. 环境要求

建议在受支持的 64 位 Linux 服务器上部署：Ubuntu Server 22.04 LTS 或 24.04 LTS、Debian 12，或与其兼容的发行版。

| 项目 | 最低建议 | 生产建议 |
| --- | --- | --- |
| Docker Engine | 24.0+ | 当前稳定版 |
| Docker Compose Plugin | v2.20+ | 当前稳定版 |
| CPU | 2 核 | 4 核 |
| 内存 | 4 GB | 8 GB |
| 可用磁盘 | 30 GB | 100 GB 以上（含备份空间） |

服务器需要能够获取 Docker 镜像和构建依赖；如处于完全离线网络，请先按本单位镜像仓库规范准备 Node、PostgreSQL、Nginx 镜像和 pnpm 依赖缓存。

## 3. 首次部署

将发布包解压到服务器，例如 `/opt/internal-multitable`，进入该目录后创建生产配置：

```bash
cd /opt/internal-multitable
cp .env.production.example .env.production
chmod 600 .env.production
```

编辑 `.env.production`。至少替换以下占位值：

- `POSTGRES_PASSWORD`：数据库高强度密码。
- `SESSION_SECRET`：至少 32 个随机字符的会话密钥。
- `WEB_ORIGIN`：用户实际访问地址，例如 `https://tables.intra.example`；没有反向代理和 HTTPS 时可使用 `http://<服务器地址>:3100`。
- `NGINX_PORT`：对内服务端口，默认 `3100`。`API_PORT` 默认为 `3101`，仅在需要直接诊断 API 时开放或访问。

启动服务并检查状态：

```bash
./deploy-server.sh
docker compose --env-file .env.production -f docker-compose.prod.yml ps
./scripts/health-check.sh --mode compose
```

浏览器访问 `http://<服务器地址>:<NGINX_PORT>`。若配置了 HTTPS 反向代理，则访问配置的 `WEB_ORIGIN`。

`deploy-server.sh` 会依次完成 PostgreSQL 健康检查、数据库迁移、管理员初始化、业务表元数据初始化、API、Web 和 Nginx 启动。日常停止服务使用 `./stop-server.sh`，日常启动使用 `./start-server.sh`；不要使用带 `-v` 的命令，以免删除业务数据卷。

## 4. 首次初始化

空数据库首次启动时，系统仅在不存在有效管理员的情况下创建管理员：

- 账号：`admin`
- 初始密码：`admin`

已有管理员时，初始化过程不会覆盖账号、重置密码或修改权限。首次登录后，请立即通过右上角账号菜单的“修改密码”设置新的高强度密码。管理员可在系统管理的成员管理页面创建账号、分配表级权限和重置其他账号密码。

## 5. 业务空表导入

离线模板位于 `business-configs/templates/`：

1. `客户合同信息总表.xlsx`
2. `客户管理表.xlsx`
3. `标准管理表.xlsx`
4. `标准库.xlsx`
5. `单位信息库.xlsx`
6. `参编名单导入模板.xlsx`

每份模板均包含“数据填写”和“字段说明”两个工作表。填写后，在对应业务表的工具栏选择导入，上传 Excel，核对字段映射和预览结果，再确认提交。导入合同前，应先导入标准库和单位信息库，以确保“客户单位”和“标准名称”能关联到现有实体。

客户管理表和标准管理表是派生视图，仅用于查看和导出；其字段不可作为独立业务数据导入。合同的“剩余应收”“付款状态”“参编状态”和“系统记录标识”由系统计算或生成，附件应在合同记录中上传。标准库的参编统计字段同样不可导入。

正式参编名单请使用“参编名单导入”入口：选择标准后粘贴名单，或上传 `参编名单导入模板.xlsx` 中整理的来源内容，查看解析与变化预览，解决确有歧义的单位匹配后，确认导入或覆盖当前名单。该流程会保留历史名单版本，不会修改合同金额、到账、付款状态或附件。

## 6. 数据备份与恢复

在生产服务正常运行时创建备份：

```bash
BACKUP_MODE=compose BACKUP_ROOT=/srv/internal-multitable-backups ./scripts/backup.sh
```

备份包含 PostgreSQL 数据库导出、附件归档、校验和清单文件。建议将备份目录置于发布目录和 Docker 数据卷以外的受控存储，并按照本单位备份策略进行异机保存。

验证备份完整性：

```bash
BACKUP_ROOT=/srv/internal-multitable-backups ./scripts/backup/verify-backup.sh /srv/internal-multitable-backups/<备份目录>
```

恢复会要求显式确认，并且默认只能恢复到空的生产目标。使用 `./restore-server.sh <backup> --confirm <backupId>`；生产数据库和附件 Volume 自动从 Compose 配置解析。非空目标只有在明确使用 `--replace --confirm <backupId>` 时才允许替换。

## 7. 升级方式

1. 确认当前服务健康，并创建、验证一份完整备份。
2. 解压新发布包到新目录，不覆盖旧目录。
3. 将旧版本的 `.env.production` 安全复制到新目录，核对新增配置项并保持相同的 `COMPOSE_PROJECT_NAME`，以继续使用现有 Docker 数据卷。
4. 在新目录执行 `./deploy-server.sh`；它只更新 `.env.production` 的 `IMAGE_TAG`，不会覆盖 secret、origin、端口或数据卷。
5. 使用 `ps` 和 `./scripts/health-check.sh --mode compose`，确认 Web、API、PostgreSQL 均正常。

升级或维护期间不得执行 `docker compose down -v`，也不要删除 PostgreSQL 或附件数据卷。数据库迁移由部署流程执行；若迁移失败，停止继续升级并从已验证备份恢复。
