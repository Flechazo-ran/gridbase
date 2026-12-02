# Project Structure

## 1. Monorepo

项目使用 pnpm workspace 管理 Web、API 和共享包。单一仓库可以统一 TypeScript 严格模式、代码质量命令和版本变更，同时保留每个应用独立启动、测试和构建的能力。当前规模不需要额外引入任务编排层。

## 2. Web 与 API 分离

`apps/web` 负责浏览器界面与交互，`apps/api` 负责 REST 接口和服务端规则。两者进程、端口、构建产物相互独立，便于开发、测试以及未来通过 Nginx 组合部署。

## 3. 不使用微服务

V1 面向单单位内网部署，功能边界尚不足以抵消微服务带来的网络调用、部署、观测和数据一致性成本。后端采用单体 NestJS 应用并按模块组织，与冻结规格中“不使用微服务”的范围一致。

## 4. shared 的职责

`packages/shared` 只容纳 Web 与 API 都真正需要的稳定 TypeScript 类型和少量通用常量。它不承载数据库访问、框架适配或领域流程，也不预先堆积未来枚举。

## 5. formula-engine 独立的原因

公式解析与计算具有独立的安全边界、语法模型和测试需求，因此使用独立 package。初始工程结构只验证包的构建与测试链路，不实现解析器或求值器，也不存在动态代码执行。

## 6. PostgreSQL 与 Prisma 的未来位置

Core schema 在 `apps/api` 的数据库边界内提供 Prisma 配置和迁移，并由后端模块通过明确的数据访问层使用。最初的 `apps/api/src/database` 仅为空目录占位，不含连接、Schema 或业务模型。

## 7. 文件存储的未来位置

仓库内 `storage` 仅作为本地开发存储边界占位，内容默认不进入 Git。正式部署时文件位于源码目录之外，由环境配置指向服务器数据目录或 NAS，并在下载时经 API 校验。

## 8. 范围边界

项目结构基线包括独立可启动的 Web/API、健康检查、Swagger、共享包、公式包以及基础测试和构建链路。

PostgreSQL、Prisma 和 migrations 位于 Core schema 边界。认证、用户与权限、动态表与字段、记录读写、DataGrid、Relation、Formula、Lookup、Rollup、附件和业务数据迁移均由各自模块负责。
