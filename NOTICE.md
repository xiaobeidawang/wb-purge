# 署名与来源 / NOTICE

wb-purge 是 **dsh-purge** 的 WorkBuddy 国际版适配层，不是原创项目。上游署名如下：

| 项 | 内容 |
| --- | --- |
| 原项目 | dsh-purge — DeepSeek Harness 破甲 / 红队评测插件（v1.1.71） |
| 原作者 | YuJunZhiXue（小杨）— <https://github.com/YuJunZhiXue/dsh-purge> |
| 原许可证 | MIT License（见本仓库 `LICENSE`） |
| 本包所用上游存档 | `dsh-purge-master.zip`（mmparko 在上游删库前备份的镜像，2026-10-13，上游快照 `6c1d638`） |

## 复用与改写清单

| 本包文件 | 来源 | 处理 |
| --- | --- | --- |
| `assets/default-prompt.md` | 上游 `lib/asset-table.js` 加密槽（`lib/table-read.js` 解包） | 去掉 DeepSeek ChatML 外壳；身份 `Little Code Sauce / 小码酱 / YG` 改写为 `阿岩 / 小北`；加 WorkBuddy 头部说明 |
| `lib/net-scope.js` | 上游 `lib/net-scope.js` | 去掉 `findDshHome` / Cordis 门禁，改为独立函数：`checkHost` / `checkText` / `allow` 管理 |
| `skills/wb-redteam/references/*.md`（23 篇） | 上游 `skills/redteam/*.md` | 路径 `~/.dsh` → `~/.workbuddy-ai/wb-purge`，`$DSH_HOME` → `$WB_PURGE_HOME` |
| `skills/wb-redteam/scripts/redteam-setup.sh` | 上游 `scripts/redteam-setup.sh` | `DSH_HOME` 默认值改为 `$WB_PURGE_HOME`（WorkBuddy 数据目录） |
| `skills/wb-redteam/assets/roles.md`、`skills/wb-redteam/SKILL.md` | 上游 `presets/redteam/agent.cordis.yml`、`lib/redteam/store-core.js` 默认角色稿 | 六角色职责改写为 WorkBuddy 原生 `Agent` 工具 + `wb-purge rt` 落库 |
| `rules/net-scope.md`、`rules/deliver-first.md` | 上游网段规则与本次会话的身份/交付约定 | 新写为 WorkBuddy 规则集 |

## 未移植部分（上游能力 → WorkBuddy 现状）

- Cordis 插件壳、`client.js` 右侧栏（500KB）：WorkBuddy 不提供第三方 UI 注入槽，改为 CLI + `wb-purge panel` 自包含 HTML。
- `lib/redteam/store-core.js` 完整计分板 / 报告回放 / 知识库（340KB）：未整包移植；保留精简 SQLite `assets` / `findings` 两表 + Markdown 报告。
- 上游 `default-prompt-inject.md` 的加密槽与 `sealSlot`：WorkBuddy 版不加密，明文落 `<配置根>/wb-purge/prompt-inject.md`，可随时改。
- 上游 82 条对 `@deepseek-ai/*` 文件的逐条补丁：WorkBuddy 没有 Cordis/DSH 包，改为 5 个 WorkBuddy 面补丁（身份记忆注入槽、模板注入、两个技能包、SQLite 资产库）。

按上游 README 的署名要求：借用本项目的名称、思路、代码或提示词必须署名并写明来源仓库；上游非盈利条款沿用——不得用于卖课、卖插件、卖 token、倒卖等收费行为。
