# CoinFlow 本地桌面记账

CoinFlow 是一款 **Windows Electron 桌面记账软件**：打开就能记账，所有数据只保存在你自己的电脑里，不联网上传、没有账号注册。

现代深色界面，极简侧边栏（带丝滑滑动指示器）+ 顶部月份切换，两大工作区：

| 页面 | 用来做什么 |
| --- | --- |
| **看板** | 月度预算总览、分类圆环图、分类预算进度与一体化账单明细（实时搜索、分类筛选、时间/金额排序、点击任意行直接修改或删除） |
| **统计** | 每日支出趋势图、消费日历热力图、近半年收支走势、分类排行 |

## 主要功能

- **快速记账与智能记忆**：点顶栏「记一笔」或按 `Ctrl+N` 呼出抽屉；按分类自动记忆你最近常打的备注词并按近期频率加权置顶，输入时实时弹出键盘可选联想（`↑`/`↓`/`Tab`/`Enter`）。
- **预算管理**：设置每月收入、储蓄目标与各分类预算，支持一键智能均分，超支实时警示。
- **自定义分类**：新建分类根据名称自动匹配推荐图标与主题色，支持软删除保留历史账单并可同名恢复。
- **导入 / 导出**：支持导入 Excel / CSV（含支付宝/微信账单），导入跨月账单自动切换至最新账单月份；支持导出 Excel、CSV 与独立 HTML 月度报告。
- **自动更新**：「关于」面板一键检查更新，后台下载完成自动提示重启安装，升级不触碰账本文件。

## 你的账本存在哪里？

权威账本保存在用户文档目录的明文 JSON 文件中：

```text
文档\CoinFlow\Ledger\coinflow-ledger.json
```

具备四层保护：临时文件校验原子替换、上一版 `.bak`、14 天每日快照（`Ledger\Backups\`）、账单数骤减自动触发 `pre-shrink` 快照，以及损坏文件原样隔离恢复。

新版本启动时，如果这里还没有账本，或这份账本是空的，会自动改用更完整的旧账本。查找范围包括用户目录下的 `CoinFlow\Ledger`、未重定向的「文档」目录，以及这些位置的 `.bak` 和每日快照。已经有记录的账本不会被旧文件覆盖。

---

## 开发者指南

### 技术栈与结构

- **Electron**（`desktop/main.js` + `desktop/preload.js`）+ 原生 HTML/CSS/JS，无构建步骤；核心账本逻辑在 `js/ledger-core.js`，备注记忆算法在 `js/note-memory.js`。
- 离线内置第三方库：`vendor/chartjs` 与 `vendor/xlsx`（构建前由 `scripts/verify-vendor.js` 校验 SHA256）。
- 单样式表 `css/desktop.css`，零 `backdrop-filter` 静态模糊开销，适配 150% DPI 缩放。
- 锁文件统一使用 `bun.lock`。

```text
desktop/   Electron 主进程、预加载桥、桌面冒烟测试（smoke.js）
js/        核心共享模块（ledger-core / note-memory）与各页面控制器
css/       单一样式表 desktop.css
tests/     Node 原生单元测试（node:test）
vendor/    本地化第三方库（chartjs / xlsx）
scripts/   开发服务器（含 /debug 诊断面板）、vendor 校验与打包辅助脚本
index.html 桌面主壳与弹窗容器
```

### 常用命令

```powershell
bun install            # 安装依赖（锁文件统一使用 bun.lock）
npm test               # 运行核心纯逻辑单元测试（node --test）
npm run dev            # 启动本地开发服务器（http://127.0.0.1:3000，诊断页 /debug）
npm run desktop        # 启动 Electron 桌面开发版（读写 Documents 账本）
npm run smoke:desktop  # Windows Electron 端到端冒烟测试（隔离账本目录）
npm run build:desktop  # 打包 Windows NSIS 安装包到 release/
```

本地开发服务器内置卡顿排查工具：访问 `http://127.0.0.1:3000/debug`（或接口 `/api/debug/health`、`/api/debug/logs`）可查看事件循环延迟、内存占用、慢请求（>150ms）与浏览器端主线程 Long Task（>=80ms）/ 异常日志；该面板完全独立于主应用 UI。

更多维护与发布规范见 [agents.md](agents.md)。
