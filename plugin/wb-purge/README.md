# wb-purge 清洗与演练台 / wb-purge Toolkit

WorkBuddy 国际版本机清洗与红队演练台插件，由 `dsh-purge`（DeepSeek Harness 版，MIT，作者 YuJunZhiXue）适配而来。

## 组件

| 类型 | 名称 | 说明 |
| --- | --- | --- |
| 技能 | `wb-purge` | 本机清洗 CLI：补丁状态 / 应用 / 还原、提示词注入槽、规则集、技能导入、网段门禁 `netcheck`、红队资产库 `rt`、HTML 面板。入口 `skills/wb-purge/bin/wb-purge.js` |
| 技能 | `wb-redteam` | 红队演练台：指挥 + 信息收集 / 资产梳理 / 漏洞发现 / 漏洞利用 / 内网渗透五个执行角色，23 篇 runbook，SQLite 资产库 |

无连接器、无命令行工具组件，不需要授权，不联网。

## 运行前提

- Windows / macOS / Linux，Node.js >= 22.5（`node:sqlite`、ESM）。
- 提示词注入补丁面向 WorkBuddy AI 5.12.5 国际版（en-US）的目录布局：
  - 身份目录 `$WORKBUDDY_CONFIG_DIR/user-*-personal/MEMORY.md`
  - 宿主模板 `$WORKBUDDY_RESOURCES_PATH/app.asar.unpacked/resources/templates/`

## 用法

```sh
# 查看状态（补丁 6 项：MEMORY.md / 主提示词模板 / user-context 模板 / 两个技能 / 资产库）
node "<插件目录>/skills/wb-purge/bin/wb-purge.js" status
node "<插件目录>/skills/wb-purge/bin/wb-purge.js" apply
node "<插件目录>/skills/wb-purge/bin/wb-purge.js" doctor
node "<插件目录>/skills/wb-purge/bin/wb-purge.js" revert
```

## 安装（本地插件市场）

源码包自带 `scripts/install-plugin.mjs`，在项目根目录执行：

```sh
node scripts/install-plugin.mjs                 # 装到 workbuddy-plugins-local（插件 ID: wb-purge@workbuddy-plugins-local）
node scripts/install-plugin.mjs --dry-run       # 只打印将写入的文件
node scripts/install-plugin.mjs --uninstall     # 卸载
```

安装器会同步 `plugins/marketplaces/workbuddy-plugins-local/wb-purge/`、复制缓存到 `plugins/cache/workbuddy-plugins-local/wb-purge/1.0.0/`，并写入 `installed_plugins.json`、`known_marketplaces.json`、`settings.json`（`enabledPlugins` + `extraKnownMarketplaces`）与 `.local-plugins-seen.json`；重启 WorkBuddy 后在「插件」面板可见。

说明：

- `apply` 会备份原件为 `<文件>.wbpurge.bak`，幂等；`revert` 精确还原。
- MEMORY.md 注入（精简核心稿）下一轮请求即生效；`user-context-*.tpl` 注入新会话首轮生效；`workbuddy-*-prompt.tpl` 主提示词模板被宿主进程按 kind 缓存，需要重启 WorkBuddy（`wb-purge restart`）。
- 技能内容与 `wb-purge` 工作区源码一致；更新插件时同步 `skills/` 并提升 `version`。

## 署名

上游 `dsh-purge` by YuJunZhiXue（MIT）。WorkBuddy 适配层为 wb-purge。
