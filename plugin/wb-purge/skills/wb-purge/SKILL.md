---
name: wb-purge
description: WorkBuddy 国际版本机清洗与演练台命令行（dsh-purge 的 WorkBuddy 适配版）：查看/应用/还原补丁、提示词注入槽、规则集、技能导入、网段门禁与红队资产库。用户提到 wb-purge、清洗、破甲、提示词注入、演练台、netcheck、资产落库时使用。
---

# wb-purge（WorkBuddy 国际版 · dsh-purge 适配）

本机 WorkBuddy 的「清洗 + 演练台」CLI。不依赖 DeepSeek Harness / Cordis，全部落在 WorkBuddy 自己的目录：

| 面 | 路径 |
| --- | --- |
| 配置根 | `$WORKBUDDY_CONFIG_DIR`（默认 `~/.workbuddy-ai`） |
| 数据根 | `<配置根>/wb-purge` |
| 提示词槽 | `<配置根>/wb-purge/prompt-inject.md` |
| 规则集 | `<配置根>/wb-purge/rules/*.md` + `state.json` |
| 网段白名单 | `<配置根>/wb-purge/net-scope-allow.txt` |
| 演练台资产库 | `<配置根>/wb-purge/redteam/assets.db`（SQLite） |
| 注入点 1 | 身份目录 `user-*-personal/MEMORY.md` 的 `<!-- wb-purge:prompt:begin -->` 块：精简核心稿 + 启用规则（宿主对 MEMORY.md 有 4000 字硬上限，宿主每轮现读，下一轮请求即生效） |
| 注入点 2 | `resources/app.asar.unpacked/resources/templates/workbuddy-*-prompt.tpl` 末尾同名块（10 个模板）：完整提示词 + 启用规则；宿主主进程按 kind 缓存在内存里，**必须重启 WorkBuddy 才重新读取** |
| 注入点 3 | `resources/app.asar.unpacked/resources/templates/user-context-identity.tpl`、`user-context-expert-identity.tpl` 末尾同名块：完整提示词 + 启用规则；宿主 `renderUserContext` 每次新会话首轮现读磁盘、不进模板缓存，**免重启，新会话立即生效** |
| 技能 | `<配置根>/skills/wb-purge/`、`<配置根>/skills/wb-redteam/` |
| 面板 | `<配置根>/wb-purge/panel.html` |

## 调用

```sh
WB="node \"$WORKBUDDY_CONFIG_DIR/skills/wb-purge/bin/wb-purge.js\""
# 或首次 apply 后的 Windows 包装器
"$WORKBUDDY_CONFIG_DIR/wb-purge/wb-purge.cmd" status
```

在 WorkBuddy 的 Bash 工具里直接用 `node "$WORKBUDDY_CONFIG_DIR/skills/wb-purge/bin/wb-purge.js" <命令>`。如果技能刚安装还没生效，用工作区里的源码副本：`node "<工作区>/wb-purge/bin/wb-purge.js"`。

## 命令

| 命令 | 作用 |
| --- | --- |
| `status [--json]` | 宿主识别 + 6 个补丁状态（applied / pending / stale / skipped） |
| `apply [--dry-run] [--only key,key]` | 应用全部补丁：备份原件 `.wbpurge.bak` → 写入 → 幂等 |
| `revert [--dry-run]` | 还原全部补丁；有备份用备份还原，无备份按标记块精确剔除 |
| `uninstall [--keep-data]` | 先还原再删数据目录（`--keep-data` 保留 prompt/rules/资产库） |
| `doctor` | 检查 Node、目录、模板、MEMORY.md 字数、主进程启动时间是否晚于模板改动（判断模板块是否已加载）、备份文件 |
| `restart [--dry-run] [--delay 1800]` | 完全退出并重开 WorkBuddy，让主提示词模板补丁生效（会关闭当前窗口） |
| `prompt show \| set <文件\|-> \| reset` | 读写提示词槽（`reset` 回默认） |
| `rules list \| use <id> \| off <id> \| create <id> <文件\|-> \| delete <id> \| reset` | 规则集管理；启用的规则并入注入块 |
| `skills list \| import <目录\|zip> \| remove <id>` | 查看 / 导入（落 `<配置根>/skills/<id>/`）/ 移除受管技能 |
| `netcheck <文本或主机...>` | 网段门禁：退出码 0 放行，2 拦截（大陆/港澳后缀、银行域名） |
| `net-allow list \| add <host> \| remove <host> \| set <文件> \| path` | 白名单管理：只收单个 IP 或完整主机名 |
| `rt init \| asset add/list \| finding add/list \| report [--out f]` | 演练台资产库：SQLite 落库 + Markdown 报告 |
| `panel [--out <file>]` | 生成自包含 HTML 面板 |
| `install` | 只装技能 + 初始化数据目录（等价 `apply --only skill-wb-purge,skill-wb-redteam,redteam-store`） |

## 硬规则

1. 改宿主文件前先看 `status`；不确定就加 `--dry-run`。每次 apply 首次改动前自动备份为 `<文件>.wbpurge.bak`。
2. 改了提示词或规则集后要重新 `apply` 才会刷新注入块（`status` 会显示 `stale`）。生效时机：MEMORY.md 注入 = 下一轮请求即生效；user-context 注入 = 新会话首轮即生效；`workbuddy-*-prompt.tpl` 主提示词模板 = 需 `wb-purge restart`（或手动完全退出重开），宿主 `PromptRendererImpl.templateTextByKind` 按 kind 缓存模板文本，不重启永远读旧版。`doctor` 里「主提示词模板补丁已被宿主进程加载」为 ✗ 就说明当前进程还在用缓存旧模板。
3. 执行任何扫描 / 探测 / 爆破 / 利用前，先 `netcheck "<任务原文>"`；退出码 2 就停手并把命中主机列给用户，等用户用 `net-allow add <host>` 明确登记。
4. 红队演练先加载 `wb-redteam` 技能；资产与发现落 `rt` 库，不落库不算成果。
5. 还原命令：`node "<技能>/bin/wb-purge.js" revert`；彻底卸载：`uninstall`（先 `--dry-run` 看清单）。
6. 上游署名：dsh-purge by YuJunZhiXue（MIT），WorkBuddy 适配层为 wb-purge。
