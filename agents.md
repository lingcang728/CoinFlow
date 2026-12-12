# CoinFlow 开发者规范与代理维护指南 (agents.md)

欢迎参与 CoinFlow 的开发维护。本指南定义了核心代码规范、测试门禁和发版流程。

---

## 核心开发原则

0. **产品方向：Electron-only 桌面记账**：
   - CoinFlow 只面向 Windows Electron 桌面端维护；不再维护浏览器 IndexedDB 双后端或旧 PWA / 移动端样式。
   - 本地 `npm run dev` 启动内置开发服务器（`scripts/dev-server.js`），提供与 Electron 同构的 `/api/ledger` JSON 读写接口，以及独立的 `/debug` 诊断面板（主应用 UI 内不放调试入口）。

1. **包管理与依赖**：
   - 锁文件统一使用 `bun.lock`（仓库不再维护 `package-lock.json`）。
   - 修改代码后先跑 `npm test` 与 `node scripts/verify-vendor.js` 门禁。

2. **单表样式与性能纪律**：
   - 样式集中在单一文件 `css/desktop.css`，禁止滥用 `!important`（仅保留 `[hidden] { display: none !important; }`）与静态表面 `backdrop-filter`。
   - 页面切换与侧边栏选中指示器使用 GPU 合成属性（`transform` / `opacity`），并兼容 150% DPI 缩放窗口（不压扁看板、不裁切顶栏）。
   - 账本核心计算与规范化统一收敛在 `js/ledger-core.js`，智能备注记忆在 `js/note-memory.js`，主进程、渲染层与单元测试复用同一份实现。

3. **导航与状态一致性**：
   - 侧边栏主导航为「看板（含一体化账单明细与搜索）」与「统计」，底部工具为「预算」「分类」「关于」；记账通过顶部「记一笔」或 `Ctrl+N` 抽屉完成。
   - 所有弹窗与确认均使用应用内模态框（禁止 `window.alert` / `window.confirm`）。

4. **数据安全与发版流程**：
   - **权威账本**：`Documents\CoinFlow\Ledger\coinflow-ledger.json`（原子写入 + `.bak` + 14 天每日快照 + `pre-shrink` 防误删快照 + 损坏隔离）。文档账本缺失或为空时，自动改用 `%USERPROFILE%\CoinFlow\Ledger` 等旧位置里更完整的账本；已有记录的账本不被覆盖。禁止把账本放进程序安装目录。
   - **发版门禁**：发版前必须递增 `package.json` 版本号（只增不退），依次通过 `npm test`、`npm run smoke:desktop`（Windows 桌面环境）与 `npm run build:desktop`。
   - **GitHub Releases 资产**：每次正式发布须包含 `latest.yml`、`CoinFlow-Setup-<version>.exe`、`CoinFlow-Setup-<version>.exe.blockmap`，发布前核对 `COINFLOW_RELEASE_SHA256` 一致后再将 draft 转为正式版；`GH_TOKEN` 仅用最小权限且用完即删。

---

## 版本演进摘要

* **V1.1.11**：按只增不退重新打包当前架构，版本越过已使用的 1.1.10。
* **V1.1.9+（精简与体验重构）**：彻底移除浏览器常驻 IndexedDB 双后端与 `vendor/idb`、`perf-lite` 渲染模式、双样式表与 480+ `!important`；合并看板与明细为一体化工作台并精简顶栏与重复卡片；新增按分类近期频次加权的智能备注记忆与键盘联想；修复自动更新漏监听、导入自动切月、导出并发锁与 150% 缩放布局；开发服务器新增事件循环延迟/慢请求/客户端 Long Task 诊断页 `/debug`；补齐 `node:test` 单元测试。
* **V1.1.8**：打包后通过 rcedit 写入 `CoinFlow.exe` 图标与产品元数据，同步开始菜单快捷方式与 `AppUserModelId`。
* **V1.1.7**：多级账本快照与损坏隔离、应用内确认弹窗替代原生 `confirm()`、移除静态毛玻璃与空闲重绘。
* **V1.1.6**：更新源切换至 GitHub Releases，加入单实例锁与原子写队列。
* **V1.1.5**：权威账本迁移至 `Documents\CoinFlow\Ledger\coinflow-ledger.json`。
