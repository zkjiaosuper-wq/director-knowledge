# 工程备份与恢复

使用 Python 3.9+ 和私有目录。以能读工程的服务用户执行。下列命令在导演台仓库根目录运行，`STORE` 是工程外的专用备份目录，`NEW` 是另一个空目录。二者的上级目录须已存在。

```sh
B=skills/director/scripts/backup.py
python3 "$B" --store "$STORE" create --root "$PWD" --keep 32 --reserve-mib 6144
python3 "$B" --store "$STORE" list
python3 "$B" --store "$STORE" verify
python3 "$B" --store "$STORE" restore --out "$NEW" --project "$SLUG"
```

- 完整恢复时去掉 `--project`。可多次指定项目。验证和恢复默认使用最新版本，选旧版加 `--version` 和清单编号。目标根目录下保留 `var/projects` 等相对结构。
- 工程、隐藏快照、参考、批注、归档、资产库、固定素材、组合、创作经验和扩展配置一同保存。代码按提交号追溯，另存已安装的技能正文和写回记录。工作进程、临时锁、网页预览缓存和运行环境不恢复。不要将凭据放入工程。
- 如果扩展链接到外部技能目录，创建时加 `--skills-root` 和可信根目录。仅收录引用的技能，恢复为普通文件。需要记下接入仓库版本及其本地入口时加 `--bridge` 和仓库目录。恢复后先核对路径与独立保管的凭据，再决定是否重新绑定。
- 新建时检查源文件是否变化，逐个核对 SHA-256，校验成功后才保留新版本和清理过期对象。可复用宿主已有备份任务。默认保留 32 份，至少保留两份。备份目录权限为 0700，完整复制时包含隐藏标记、清单和对象。备份中有私有素材，不进入 Git 或公开静态站点。
- 在空目录检查 `project.json`、`review/feedback.json`、`assets.lock.json` 和分集文件。对已交付分集执行 `unit verify`、`unit export`，重建独立看板并试播。核实平台状态前保持停创，不靠旧回执重新投稿。
