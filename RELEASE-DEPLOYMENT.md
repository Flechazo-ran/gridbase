# Release Deployment

生产目录是 release artifact，正式配置使用 `.env.production` 和
`docker-compose.prod.yml`。服务器可以没有 `.git`；`source-info.json` 提供 release
commit 和 `imageTag`。`IMAGE_TAG` 表示当前运行应用镜像；它不必等于仓库最新 HEAD。

## 首次部署

1. 将完整 release artifact 上传到服务器，并从 `.env.production.example` 创建服务器自己的
   `.env.production`。只填写服务器 secret、端口和 origin。
2. 确认 `source-info.json`、Compose 文件、脚本和构建文件都在 release 目录中。
3. 执行：

   ```bash
   ./deploy-server.sh
   ```

   该命令按 `private/deployment-state.json` 与当前 HEAD 的变更增量执行；仅运维/文档变更不会
   build。应用变更时只构建并重建受影响服务，migration/seed/bootstrap 也只在需要时执行。
   `--initial-data` 只用于明确批准的首次正式基线初始化。

## 版本升级

上传新的完整 release artifact 后执行 `./deploy-server.sh`。它会安全同步 `IMAGE_TAG`，不覆盖
数据库密码、SESSION_SECRET、origin、端口或其他配置。它不会删除 PostgreSQL/附件 Volume，
也不会执行 restore、`migrate reset` 或 `down -v`。

## 日常启停

```bash
./stop-server.sh
./start-server.sh
```

`start-server.sh` 只启动已经部署的 `postgres`、`api`、`web`、`nginx` 容器并执行健康检查；
不会 build、migration、seed、business bootstrap、initial-data-seed 或修改业务数据。

## 数据库恢复

普通恢复要求目标数据库为空。使用显式 backup ID 确认：

```bash
./restore-server.sh /path/to/backup-<backupId> --confirm <backupId>
```

恢复脚本从生产 Compose 实际配置解析目标数据库和附件 Volume。备份 manifest 中的 source
database 只用于审计，不会覆盖生产目标。恢复期间停止 API/Web/Nginx，保持 PostgreSQL 运行；
成功后只启动长期服务，不运行 seed 或 bootstrap。

目标非空时默认失败。确需替换时必须明确使用：

```bash
./restore-server.sh /path/to/backup-<backupId> --replace --confirm <backupId>
```

`--replace` 只允许删除并重建当前生产数据库，保留其他数据库；`postgres`、`template0`、
`template1` 和与生产配置不一致的目标会在任何 destructive 操作前拒绝。附件恢复使用
当前 Compose 的 `attachments_data` Volume；临时 staging 以 backup/run 唯一命名并在结束时清理。

## 安全边界

常规部署和启停不得使用 `docker compose down -v`、`docker volume rm`、`dropdb`、
`createdb` 或 `prisma migrate reset`。Git commit 与数据库/附件 backup 是不同的恢复资产。
