# 交付后小修快速迭代

本项目进入持续小修后，业务代码、数据库事实和附件文件的生命周期必须继续分离。日常改动只通过 Git 交付；服务器更新由受保护的 Compose 流程完成。

## 本地开发

1. 修改目标功能。
2. 运行与改动范围匹配的验证；常用基础检查为 `pnpm lint`、`pnpm typecheck`、`pnpm build`、`pnpm db:validate`。
3. 检查 `git diff`，确认没有环境文件、备份、附件或发布包。
4. 创建清晰 commit 并 `git push`。

普通 UI 修复不需要数据库操作。API 修改应连同目标 API 或测试验证提交。新增 Prisma migration 时，先确认迁移内容和兼容性；服务器更新会先创建备份，再执行 `prisma migrate deploy`。

## 服务器更新

下一阶段在服务器完成 Git 工作区和 `.env.production` 配置后，使用：

```bash
scripts/deployment/update-production.sh
```

该脚本会拒绝脏工作区和非快进历史，记录当前 commit，获取指定分支，创建 PostgreSQL 与附件备份，快进到目标 commit，构建需要的服务，执行 migration、管理员 seed 与幂等 Business Bootstrap，重启 API/Web/Nginx，并运行健康检查。成功 commit 会记录在 Git ignored 的 `.deployment/` 下。

使用 `pnpm deploy:verify` 可在不 fetch、不修改 Git 或 Docker 状态的情况下检查本地脚本与 Compose 配置。

`initial-data` 服务保留在同名 Compose profile 中，只能在明确批准的首次数据初始化时运行。它绝不是日常更新步骤。

## 禁止操作

不要在日常部署中执行以下命令：

```bash
docker volume rm
docker compose down -v
prisma migrate reset
git reset --hard
```

代码回滚与数据库回滚不是同一件事。若 migration 已经执行，不能仅依靠 Git 切换代码恢复数据库；应先停止更新，基于已验证备份和迁移影响制定恢复方案。
