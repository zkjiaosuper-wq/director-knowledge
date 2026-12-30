# 剧集和游戏版本

每次交付前按[制作复盘](retrospective.md)准备本单元的 `REPORT`。后续单元和返修用各自的验证记录。

视频统一按剧集管理，一集也保留集号。视频和交互场景从 ep01 开始，游戏从 v1 开始。每部作品共用一份原始 idea.md 和一张看板卡。无单元旧作保留原目录与状态。每一集或每次游戏发版称为一个单元。项目内一次只制作一个单元，期间收到的建议走批注。

作者只需交 `idea.md`，可选参考放进 `refs/`。每次建集，CLI 把本次委托写入 `units/<集号>/brief.md`。首集未传 `--brief` 时沿用原点子，续集会引用上集交接。导演维护 `bible.md` 中的共同设定、`continuity.md` 中的变化和各集的 `handoff.md`。同一集的补充意见走批注。

## 交付、验收和锁定

看板可筛选剧集、按版本或旧格式。作品类型独立保留。单元 kind 为 episode 时按集管理，version 时按版本管理。主卡汇总交付、待验收、待发布、审核和锁定数量。点进度可选集。阶段条和默认播放入口仍指向当前委托。`finish` 表示交付待验收。作者或获授权的验收方确认后才用 `lifecycle 项目目录 accept --unit ep01 --sha256 "$SHA"` 登记待发布。独立线下核实发布的作品可手动 `lock --published`，已绑定发布包的版本只能通过回执确认。离线版验收并确认定稿后用 `lock --offline --unit ep01`。创作中的导演不自行验收、发布或锁定。

每集独立保留交付与交接摘要。前集已交付且接到后续委托时可以新开一集，后补上一集的验收或发布只改对应单元。已锁定的一集仍可有下一集。整部作品明确完结且各集均锁定后才用 `unit close 项目目录 --unit 当前编号` 关闭后续创作。一次性交付的已锁定作品保留原样。

正式交付前按本集最新必读稿和交接记录自查。换稿后通读，按确切路径回复并重新交付。正式上线视频验收绑定当前原片、封面、审片记录、发布标题和作品说明。已验收的材料一旦变动，取片会被拦下。看板提示「需复验」，原始验收记录保留供核对。已冻结的剧集快照发生变化时先恢复原版或重新交付。

## 连续委托

默认只开一集。新作有明确范围时，在首次 `init` 或 `adopt` 使用 `--unit ep01 --through ep06`。已有作品接到新的连续委托时，在新一轮 `unit start` 加 `--through`，含指定末集。只支持 episode，集号使用同一前缀与递增数字。P 是项目目录，D 是导演 CLI。先接管原项目，保留根目录点子与脚本原件。

```sh
node "$D" unit start "$P" --id ep03 --kind episode --title 雨停 --through ep06 --brief '按 refs/serial.md 第三到六集续拍'
node "$D" status "$P"
# 完成本集的剧本、试景、制作、审片和交接后
node "$D" finish "$P" --unit ep03 --file units/ep03/final.mp4 --reflect < "$REPORT"
node "$D" unit verify "$P" --unit ep03
node "$D" unit next "$P" --unit ep03 --title 回信 --brief '从上集的站台接片'
```

- 每轮只派一次，当前会话负责逐集制作。`commission.first`、`through` 给出首末集，`next` 是唯一可接续的集号。每次开集才建目录，把本轮初始要求带进新 `brief.md`。单集追加的参考稿和批注留在原集。
- 先处理硬要求、返修和重画。已评估的建议及时回复，未处理的普通建议随下一集保留。完成交付、校验快照并确认 `next` 后再用 `unit next`。同一集号重试不会连跳。上一集可以独立验收、送审或锁定。没有 next 时结束。中断后读 status，从已有阶段接续。
- 委托人要求提前结束时用 `node "$D" unit stop "$P" --unit ep04`。使用实际当前集号，保留当前集，停止自动开下一集。另行授权后可用新编号开始下一轮。截止不代表整剧完结。

## 分集创作快照

`finish` 给 episode 留下独立快照，验收与锁定核对该版。返修重新交付后，旧摘要留在 `snapshot_history`。无单元旧作与游戏版本沿用原流程。

- 自动保留原始点子、设定、连续性、本集委托、剧本、分镜、交接、审片文档、封面、交付件及支持的制作源文件。项目 `src/`、`.draft/set/` 和本集 `.draft/` 中的常用源码、模型、纹理、拟音等会随附。保留本集资产锁、锁定的资产原件和点子或委托中直接引用的 `refs/` 文件。不要把密钥放在这些目录。
- 跨集复用时，把复拍所需的原始输入固定到本集 `.draft/inputs/`，`.draft/BUILD.md` 用本集相对路径记录动作和校验结果。导出到空目录，断开前集路径，至少重建混音和代表帧。不要让脚本去上一集的工作目录找素材。
- 中间视频、逐帧缓存和临时目录默认不收。按实际重建需要，在 finish 后追加一个或多个 `--include 路径`，使用项目根相对文件名。例如 `--include effects/snow.bin --include units/ep03/plate.mp4`。不自动解析代码中的外部依赖，交付前用导出副本复验。
- 私有 `.snapshots/` 按文件内容去重。迁移时保留整个项目和隐藏目录。看板只读本集冻结的三份背景文稿和公开的单集产物。旧集可在改动共享文件前用 `unit snapshot` 显式补录，以手头资料为准。已有独立分集缺少快照时，首次续拍会在开新集前补录，保留各集原状态。更早发生的验收、绑定发布候选或定稿也会触发补录。保留「补录」标记，勿冒充当时原件。

```sh
# 只有缺少快照的历史交付才需要这一行
node "$D" unit snapshot "$P" --unit ep01
node "$D" unit verify "$P" --unit ep01
node "$D" unit export "$P" --unit ep01 --out "$NEW_DIR"
```

已交付且尚未验收的集漏收复拍材料时，可单独补全导出。准备工程外的绝对目录 `BUNDLE`，仅放 `BUILD.md` 和 `inputs/` 下的必要媒体文件。核对来源、授权和摘要。`BASE` 必须是该集原快照摘要。

```sh
node "$D" unit supplement "$P" --unit ep02 --base "$BASE" --from "$BUNDLE"
node "$D" unit verify "$P" --unit ep02
```

补件仅用于复拍导出，不改成片和工程状态，不启动任务。每个原快照可补一次，完全相同的命令可重试。归档作品保持归档。默认导出补全版，指定原摘要仍导出原版。

`NEW_DIR` 必须是原项目外尚不存在的绝对目录。导出包含材料及 `.snapshot.json`。加 `--snapshot 摘要` 可取某个旧版，原工程始终保留。快照校验失败时先导出并比较，不能凭新文件刷新旧版摘要。

## 发布方如何取用

正式上线视频在所选单元目录保留原片、`cover.jpg` 或 `cover.png`、`review.md`、`title.txt` 和 `caption.txt`。无单元旧作文件放在项目根目录。两个文本分别是观众看到的标题和说明，按[导演交付规范](../SKILL.md)写。不要跨集取用。发布方独立检查权限、内容和审核结果，默认沿用导演定稿。

```sh
node "$D" release list "$PROJECTS" --all
node "$D" release copy "$P" --unit ep01 --sha256 "$SHA"
node "$D" release list "$PROJECTS"
node "$D" release get "$P" --unit ep01 --sha256 "$SHA"
node "$D" release sync "$P" --unit ep01 < receipt.json
```

- `copy` 只读预览待验收、已验收或候选中的该版文案。核对 `project`、`unit`、`sha256`、`title`、`caption` 和来源 `title_source`、`caption_source`。新交付缺项会阻止 `finish`。升级前已交付且无标题文件时保留原作品和单元标题，来源标作 `project`。旧片缺少独立说明时停止取片，请导演补齐并重新交付、验收。不要改写已绑定的候选。
- list 返回 items 和 blocked。默认只列已验收、未取片、未归档且允许对外的交付。--all 可查验收前后的历史状态。无单元旧作省略 --unit。get 会核对原片、交接和已验收的配套材料。所有路径相对项目目录。项目顶层 delivery_file 仅代表当前单元。
- sync 只登记可信发布方已核对的回执，不连接平台。回执包含 project、unit（无单元旧作为 null）、sha256、platform、id（发布包编号）、revision（正整数）和 status。候选登记用 candidate，外部送审用 pending_review，未确认用 unknown，退回用 rejected。绑定同包同版后，真实发布确认用 published，并提供 published 为 true 和实际可得的 work_id。不要用候选编号代填作品编号。
- 发布方负责校验平台证据。导演台校验项目、单元、摘要、版本先后和状态变化。重复回执不重复写入。未知结果先查原包，不得重投。退回后先留存旧版再返修，改片重新交付和验收。所有已有单元均锁定后显示「待续」，明确完结才关闭项目。

## 启动与接续

以下 D 为导演 CLI 路径，P 为项目目录。在根目录第一次接管 idea.md 用 adopt。只在接到新委托时用 unit start。连续范围内的后续集用 unit next。编号保持稳定。例子中作品类型已在 idea.md 写明。

```sh
node "$D" adopt "$P" --unit ep01 --kind episode --title 末班车 --brief '邮差追着车上的红伞跑。'
node "$D" status "$P"
node "$D" sync "$P" --unit ep01 --stage storyboard --skill shot-design --targets .draft/frames --study .draft/notes.json --next '检查红伞的位置'
node "$D" finish "$P" --unit ep01 --file units/ep01/final.mp4 --reflect < "$REPORT"
node "$D" unit list "$P"
```

游戏在自己的项目中使用 version，按完整可玩版本交付。收到后续关卡需求时，继续在相同项目内使用另一个版本编号。

```sh
node "$D" unit start "$P" --id v0.2 --kind version --title 第二关 --brief '保留第一关得分，增加风向变化。'
node "$D" sync "$P" --unit v0.2 --stage build --next '用旧存档进入第二关'
node "$D" finish "$P" --unit v0.2 --file units/v0.2/game.html --reflect < "$REPORT"
```

- 每次接续先查 status，核对 active_unit。读 idea.md、本次 units/编号/brief.md、上一份 handoff.md 全文与成品、根目录设定和连续性记录、资产锁以及未决批注。首次制作由导演按当前作品实情建立设定和连续性记录。
- unit start 自动创建单元目录和 brief.md，记录委托、前次交付位置和交接摘录。重复编号只返回当前状态，即使换标题也不会重置。每次 sync 和 finish 都带 --unit，避免旧会话写入后续单元。交付路径相对项目根，--targets 和 --study 相对单元目录。完整的工作文件、验收截图和交付文件放入本单元目录，批注仍走项目的 review/feedback.json。返修前保留旧版。
- 未交付时继续现有单元。当前已交付且还有连续委托时按 next 推进。收到下一轮委托才使用新编号。已交付的无单元旧作首次续拍时，原主件以 legacy 记录保留，先从实际交付和记录提取初始设定。不要改动旧作品来配合续作。
- 前集默认只读。引用交付时，批注进入当前单元，保留 cite、file、version、at 和原片摘要。按[跨集返修](episode-repairs.md)核对到当前集。只改有实际影响的集，保留旧版与未改集验收状态。游戏版本继续按当前委托处理。

## 每次交接要留下什么

| 文件 | 由导演按实情维护 |
|---|---|
| 根目录 bible.md（剧集） | 世界规则、角色造型与声音、场景布局、全剧走向。区分锁定设定和可改计划 |
| 根目录 design.md（版本） | 核心玩法、输入输出、关卡规则、存档兼容方式、稳定的启动与测试命令 |
| 根目录 continuity.md | 只记已发生的变化并标明单元编号。剧集写人物所知、道具归属、时间地点与伏笔，游戏写已交付关卡、兼容性和未解决问题 |
| units/编号/handoff.md | 本次承接了哪些状态、结尾实际状态、试验结果与证据、下一次从哪里接续。建议把待验证设想单列 |

例如上一集结束时红伞还留在车厢左排，邮差并不知情。下一集若从站台开场，核对末帧的列车方向、雨势和人物视线，交代邮差怎样得知红伞位置。游戏版本则用上一版存档实测恢复、旧关重玩、新关解锁和异常存档。应记录真实检查结果。

交付时用 finish 指向当前单元内经验证的视频或网页。CLI 检查主件、对应设定、continuity.md 和本次 handoff.md 文件是否存在且有内容。含义、衔接和可玩性由导演实测。需要共享角色、场景、动作或配乐时按[资产复用](asset-library.md)锁定项目版本。有资产锁的项目交付前自动校验，同时把当次锁快照写入单元目录。unit list 的 assets_lock 指向该快照，里面的文件路径相对项目根。旧版原件保留在 assets/pinned/，迁移时须一并带走。
