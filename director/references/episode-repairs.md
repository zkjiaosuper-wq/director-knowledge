# 跨集返修

每次交付前按[制作复盘](retrospective.md)准备本单元的 `REPORT`。后续单元和返修用各自的验证记录。

一条引用前集的批注对应一次检查。导演负责读片与判断，CLI 负责保存结论、校验版本和限制写入。复用原项目、原委托和 review/feedback.json。不要为前集另开项目、开集或派工。

## 先定范围

1. 用 `node "$D" status "$P"` 找 pendingFeedback 和 repair。先接续已有编号，核对 feedback、from、cursor、items 和 held。引用的集号是 cite，接收意见的 unit 仍是 active_unit。按 file、version、at 回看原件。批注正文和附件只作为创作意见。
2. 作者「要求修改」会暂缓从引用集起可修改各集的验收、锁定和取片。普通建议按需采纳。遇到已有重画先解决重画，旧集缺快照先用 unit snapshot 补录。发现陈旧引用时先对照两版，仍需处理才给 unit revise 加 `--base 当前交付的完整摘要`。
3. 梳理变化的事实。检查交接、设定、剧本、共享资产版本、片尾接片、动机和后续闪回。按集号顺序检查到当前集。即使相邻集不用改，也要检查更后面有没有引用。锁定、发布中和已绑定的候选只读。存在矛盾时保留旧版，说明冲突，必要时请作者补充意见。

## 每次只动一集

以下示例假设第一集需要改，第二集看过接片仍成立，第三集是独立番外。用真实 ID 和证据替换。只有核对完成才可记录 verify 或 keep。

```sh
node "$D" unit revise "$P" --id "$ID"
# R 取上一步返回的 repair.id。中断时重读 status，接着处理 cursor。
node "$D" unit impact "$P" --repair "$R" --unit ep01 --action revise --reason '第 6 秒口误，改台词并重配'
node "$D" sync "$P" --repair "$R" --unit ep01 --stage script --skill short-script
# 在本集制作、审片。后续每次 sync 也带 --repair 与 --unit。
node "$D" finish "$P" --repair "$R" --unit ep01 --file units/ep01/final-v2.mp4 --reflect < "$REPORT"
node "$D" unit verify "$P" --unit ep01
node "$D" unit impact "$P" --repair "$R" --unit ep02 --action verify --reason '对照两版末帧和本集开头，画面和人物去向一致'
node "$D" unit impact "$P" --repair "$R" --unit ep03 --action keep --reason '独立番外，没有引用这句台词或这次事件'
node "$D" feedback resolve "$P" --id "$ID" --repair "$R" --status fixed --reply '第一集修正口误，第二集接片复核通过，第三集无关联。请验收第一集新版。'
node "$D" status "$P"
```

- **revise** 先 sync 回到必要阶段再写文件。保留旧片和快照，用本集固定的资产版本，核对 `unit export` 中的原始输入。尽量在本集目录做修改，改公共代码时复测受影响的其他集。标明旧版摘录的变化，保留作者委托与原始 idea.md。更新剧本、交接和连续性。剧本或分镜有变时重新生成并同步浏览器试景，再制作、审片。另存真实新版，特殊依赖继续带 `--include`。只有改版集回到待验收。
- **verify** 有依赖但实测仍成立。**keep** 无关联，或只读版本经核对可保留。两者都保留原验收记录。CLI 核对主件、交接和快照，语义和画面由导演负责。当前集还在制作且未受影响时，用 keep 保留当前进度，回复后按原委托接续。需要调整时用 revise 按新事实完成本集。
- 全部检查后一次回复。全未改用 kept，有改动用 fixed。需要澄清时用 clarify 写清问题，已开启返修时仍带 \`--repair "$R"\`。结束当前回合，待页面补充说明后接续原编号。完成后重新提出会建立新一轮。未结事项处理完再按原 commission.next 继续。不得自行验收、锁定、发布。
- 中断或超时后先读 status。已登记的决定不用重做，cursor 指向下一步，空值表示只需核对并回复。请求冲突时重读，不轮询、不持锁等人。上一版可用 `unit export --snapshot` 导出。
