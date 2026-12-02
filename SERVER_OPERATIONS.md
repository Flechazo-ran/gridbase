# internal-multitable 服务器启停与日常运维说明

## 1. 项目位置

服务器正式部署目录：

```bash
/opt/internal-multitable
```

进入项目目录：

```bash
cd /opt/internal-multitable
```

生产环境统一使用：

```text
.env.production
docker-compose.prod.yml
```

正式服务器可以是 Git 工作区，也可以是无 `.git` 的 release artifact。`IMAGE_TAG` 表示当前
运行应用镜像，Git HEAD 与其通过 `private/deployment-state.json` 分离维护；无 `.git` 时才以
`source-info.json` 提供 release commit。

服务器生产环境**不要使用**：

```bash
./start-local.sh
./stop-local.sh
```

这两个脚本用于本地开发环境，不属于服务器正式生产启停入口。

---

# 2. 查看当前运行状态

执行：

```bash
cd /opt/internal-multitable

docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  ps -a
```

正常情况下包含以下四个长期服务：

```text
postgres
api
web
nginx
```

其中：

* `postgres`：PostgreSQL 数据库
* `api`：后端 NestJS API
* `web`：前端 Next.js
* `nginx`：正式统一访问入口

一次性服务 `migrate`、`seed`、`business-bootstrap` 和 `storage-init` 正常完成时应显示
`Exited (0)`，这不是故障。

---

# 3. 单独停止前端

只停止 Web 前端：

```bash
cd /opt/internal-multitable

docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  stop web
```

查看状态：

```bash
docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  ps -a
```

重新启动前端：

```bash
docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  start web
```

如果希望确保前端容器按照当前 Compose 配置运行，也可以执行：

```bash
docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  up -d web
```

---

# 4. 单独停止后端

只停止 API 后端：

```bash
cd /opt/internal-multitable

docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  stop api
```

重新启动 API：

```bash
docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  start api
```

或者：

```bash
docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  up -d api
```

---

# 5. 单独停止正式访问入口 Nginx

如果需要暂时让整个系统无法通过正式入口访问，但又不停止 Web、API 和数据库：

```bash
cd /opt/internal-multitable

docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  stop nginx
```

恢复：

```bash
docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  start nginx
```

---

# 6. 单独停止数据库

一般日常维护**不要单独停止 PostgreSQL**。

确有需要时：

```bash
cd /opt/internal-multitable

docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  stop postgres
```

恢复：

```bash
docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  start postgres
```

数据库停止后，API 将无法正常访问数据库。

---

# 7. 一键完整停止系统

## 推荐方式

停止：

```bash
cd /opt/internal-multitable

docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  stop
```

也可直接执行仓库提供的：

```bash
./stop-server.sh
```

该命令会停止：

```text
nginx
web
api
postgres
```

但不会删除：

* 数据库 Volume
* 附件 Volume
* 容器
* Docker 镜像
* 项目文件
* 数据库数据

这是日常关机、维护时推荐的完整停止方式。

检查：

```bash
docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  ps -a
```

所有长期服务应显示为：

```text
Exited
```

---

# 8. 日常启动系统

进入项目：

```bash
cd /opt/internal-multitable
```

只启动已经部署的长期服务：

```bash
./start-server.sh
```

该脚本读取 `.env.production`/deployment state 后只启动
`postgres`、`api`、`web`、`nginx` 并执行健康检查。它不会 build、migration、seed、
business-bootstrap、initial-data-seed，也不会修改数据库或删除 Volume。

然后检查：

```bash
docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  ps -a
```

等待服务启动后，应看到：

```text
postgres   running / healthy
api        running / healthy
web        running / healthy
nginx      running / healthy
```

---

# 9. 一键停止完整指令

需要复制粘贴直接执行时：

```bash
cd /opt/internal-multitable && \
./stop-server.sh
```

---

# 10. 一键启动完整指令

需要复制粘贴直接执行时：

```bash
cd /opt/internal-multitable && \
./start-server.sh
```

启动后立即检查：

```bash
cd /opt/internal-multitable && \
docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  ps -a
```

---

# 11. 推荐：启动后健康检查

查看 Compose 状态：

```bash
cd /opt/internal-multitable

docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  ps -a
```

检查正式 Nginx 入口：

```bash
curl -fsS http://127.0.0.1:3100/healthz
```

如实际生产环境 `NGINX_PORT` 已修改，应使用 `.env.production` 中配置的实际端口。

查看端口配置：

```bash
grep '^NGINX_PORT=' .env.production
```

---

# 12. 查看日志

查看所有服务最近日志：

```bash
cd /opt/internal-multitable

docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  logs --tail=200
```

实时查看：

```bash
docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  logs -f
```

只看后端：

```bash
docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  logs --tail=200 api
```

只看前端：

```bash
docker compose \
  --env-file .env.production \
  -f docker-compose.prod.yml \
  logs --tail=200 web
```

---

# 13. 首次部署与例行 release 更新

仅使用与目标提交匹配的正式 release artifact；不要部署过期目录或过期 tar 包。先核对：

```bash
node scripts/deployment/source-version.mjs . json
grep '^IMAGE_TAG=' .env.production
docker compose --env-file .env.production -f docker-compose.prod.yml config --quiet
```

保留服务器已有 `.env.production` 的所有 secret、端口和 origin。也必须保留 `private/`、
PostgreSQL Volume 和附件 Volume。随后使用 `./deploy-server.sh`，它依据 deployment state
只构建受影响服务；仅脚本/文档变更不会更新 `IMAGE_TAG`，并检查 `ps -a`、`images`、`/healthz` 与 `/login`。
不会覆盖其他生产配置。常规代码升级不执行 restore、`dropdb`、`createdb`、`prisma migrate reset`
或 `docker compose down -v`。

首次正式基线初始化才可额外使用 `./deploy-server.sh --initial-data`。

从 backup 恢复使用：

```bash
./restore-server.sh /path/to/backup-<backupId> --confirm <backupId>
```

目标数据库和附件 Volume 自动从生产 Compose 解析，不要手填 `RESTORE_TARGET_DB`。非空目标默认
失败；明确替换时使用 `--replace --confirm <backupId>`。恢复只停止 API/Web/Nginx，成功后只启动
长期服务，不重新执行 seed/bootstrap。

---

# 14. `stop` 和 `down` 的区别

日常维护推荐：

```bash
docker compose ... stop
```

`stop`：

* 停止服务
* 不删除容器
* 不删除网络
* 不删除 Volume
* 数据保留
* 下一次可以直接 `up -d` 或 `start`

而：

```bash
docker compose ... down
```

会删除当前 Compose 创建的容器和网络。

虽然默认不会删除数据库 Volume，但正式服务器日常停机没有必要使用 `down`。

因此：

```text
日常停机：stop
日常启动：./start-server.sh
版本重建/重新部署：按正式部署流程操作
彻底清理：仅由管理员按专门维护流程操作
```

---

# 15. 严禁执行的操作

正常运维不要执行：

```bash
docker compose down -v
```

不要执行：

```bash
docker volume rm ...
```

不要执行：

```bash
docker system prune --volumes
```

不要执行：

```bash
pnpm prisma migrate reset
```

不要执行任何会删除 PostgreSQL Volume 的命令。

这些操作可能导致正式业务数据被删除。

---

# 16. 日常操作速查

| 操作       | 命令                                                                                         |
| -------- | ------------------------------------------------------------------------------------------ |
| 查看状态     | `docker compose --env-file .env.production -f docker-compose.prod.yml ps -a`               |
| 停止前端     | `docker compose --env-file .env.production -f docker-compose.prod.yml stop web`            |
| 启动前端     | `docker compose --env-file .env.production -f docker-compose.prod.yml up -d web`           |
| 停止后端     | `docker compose --env-file .env.production -f docker-compose.prod.yml stop api`            |
| 启动后端     | `docker compose --env-file .env.production -f docker-compose.prod.yml up -d api`           |
| 停止 Nginx | `docker compose --env-file .env.production -f docker-compose.prod.yml stop nginx`          |
| 完整停止     | `docker compose --env-file .env.production -f docker-compose.prod.yml stop`                |
| 完整启动     | `./start-server.sh`                                                                         |
| 查看全部日志   | `docker compose --env-file .env.production -f docker-compose.prod.yml logs --tail=200`     |
| 查看后端日志   | `docker compose --env-file .env.production -f docker-compose.prod.yml logs --tail=200 api` |
| 查看前端日志   | `docker compose --env-file .env.production -f docker-compose.prod.yml logs --tail=200 web` |

---

# 17. 最常用的两条命令

## 完整停止

```bash
cd /opt/internal-multitable && \
docker compose --env-file .env.production -f docker-compose.prod.yml stop
```

## 完整启动

```bash
cd /opt/internal-multitable && \
./start-server.sh
```

服务器正式环境统一使用以上生产 Compose 命令，不再使用 `start-local.sh` / `stop-local.sh`。
