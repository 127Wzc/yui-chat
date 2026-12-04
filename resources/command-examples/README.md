# 指令采集示例

维护者提供的已整理采集样本，供管理台按需导入和离线检索回归使用，不随插件启动自动导入。

| 框架 | 文件 | 条目数 |
| --- | --- | ---: |
| TRSS / Yunzai | [commands-prepared.json](commands-prepared.json) | 1330 |
| GSCore | [gscore-commands-prepared.json](gscore-commands-prepared.json) | 538 |
| AstrBot | [astrbot-commands-prepared.json](astrbot-commands-prepared.json) | 22 |

共 1890 条。样本对应采集时的插件目录；导入前核对本机插件、权限及参数，保留其中的待核实声明。导入方式见[指令知识](../../docs/command-knowledge.md)，回归方式见[检索评测](../../docs/command-retrieval-benchmark.md)。

TRSS 与 GSCore 样本整理游戏范围、时间范围、查看与导入、统计与明细及帮助说明，并调整已核实示例；AstrBot 样本保持原文。原始注册规则、权限、来源、采集指纹和永久 ID 保留。重新导入后按内容摘要更新受影响的知识与向量，已有线上目录不会因更新仓库文件自动替换。

回归测试直接读取这三份正式源 JSON 和当前题库，不另存整理前的全量副本。输入摘要清单用于核对本轮测试数据；更新成品后同步维护摘要，不改写历史报告或为通过测试调整预期答案。
