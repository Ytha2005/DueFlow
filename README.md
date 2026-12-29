# DueFlow

面向中国大学生的开源免费、**纯本地运行**的高校多平台作业与 DDL 聚合看板。

把分散在**超星学习通、雨课堂、智慧树、课堂派、中国大学 MOOC、U校园 5.0 及高校教务系统**等多个学习平台的作业和截止时间，合并进一个干净的桌面窗口，防止忘交。

- 官网与在线预览：[https://ythqwq.xyz/dueflow/](https://ythqwq.xyz/dueflow/)
- GitHub Releases：[https://github.com/Ytha2005/DueFlow/releases/latest](https://github.com/Ytha2005/DueFlow/releases/latest)

---

## 下载安装

前往官网（自动优选 OSS 高速直连 / GitHub Releases）或本仓库 Releases 下载安装包：

- **macOS（Apple Silicon M1/M2/M3/M4）**：下载 `DueFlow-*-mac-arm64.dmg`，拖入「应用程序」即可使用。
  - *首次打开如遇未签名提示*：在终端执行 `xattr -cr /Applications/DueFlow.app` 后双击打开。
- **Windows（64 位）**：下载 `DueFlow-*-win-x64-setup.exe` 双击安装。
  - *首次运行如遇 SmartScreen 提示*：点击「更多信息 → 仍要运行」。

安装一次后，后续小版本更新与平台接口热修均支持**应用内一键增量热更新**（百 KB 级补丁、SHA-256 校验、异常自动回滚，无需重装整包）。

---

## 核心特性

1. **多平台作业合一**：目前支持超星学习通、雨课堂（标准版 / 长江 / 荷塘 / 黄河）、智慧树、课堂派、中国大学 MOOC、U校园 5.0 以及高校教务系统（已接入西安交通大学思源学堂 `lms.xjtu.edu.cn`，更多高校与平台可在软件内一键反馈持续适配）。
2. **极简防忘交视图**：按「已逾期 / 今天截止 / 本周 / 更晚」自动分组排序，突出作业名、课程与精确倒计时，平台仅用左侧色点区分；勾选完成立刻消失，随时可打开「显示已完成」回看。
3. **应用内直达提交**：点击作业复用本机隔离分区里的登录态直接打开官网作业页，免二次扫码、不挤掉线；交完关闭窗口后台自动刷新，已交作业直接移出待办。
4. **后台自动同步与保活**：启动即同步，后台每 30 分钟静默刷新、每 25 分钟会话保活，切回窗口或休眠唤醒后按需补刷。
5. **100% 本地与隐私保护**：通过各平台独立官方窗口扫码或网页登录，绝不保存明文密码，所有会话与数据均留在本地系统目录，不经过任何第三方服务器。

---

## 开发者本地构建与发版

需要 Node.js 20+（推荐 22 / 24）。

```bash
# 安装依赖 & 构建
npm install
npm run build:core && npm run build:ui && npm run build:desktop

# 运行全部单元测试（含核心适配器、零签名热更新、E2EE 中转）
npm test

# 运行 Electron 无头冒烟自检
npm run test:smoke

# 打包桌面端安装包
npm run package:mac        # packages/desktop/release/DueFlow-*-mac-arm64.dmg
npm run package:win        # packages/desktop/release/DueFlow-*-win-x64-setup.exe

# 构建跨平台免签名增量热更新补丁（.dfpatch + update.json）
npm run build:patch

# 同步到 OSS 镜像并刷新官网 downloads.json / update.json
npm run publish:mirrors
```

### 目录结构
- `packages/core`：数据模型、各平台只读适配器（易变接口集中于 [`packages/core/src/platforms.ts`](packages/core/src/platforms.ts)）与幂等合并逻辑
- `packages/ui`：浅色 / 深色响应式前端界面
- `packages/desktop`：Electron 桌面壳（`main.ts` 不可变底座 + `app-runtime.ts` 可热更运行时 + `hot-updater.ts` 零签名热更新器 + 隔离分区会话管理）
- `website`：静态官网、在线交互演示窗口、宣传视频与图文素材
- `scripts`：`build-patch.mjs`、`publish-mirrors.mjs` 与宣传素材渲染脚本

## License

MIT License
