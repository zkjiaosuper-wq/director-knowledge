---
name: rig-motion
description: 为三维角色定义人形骨架、转接 CC0 动作、恢复已授权的分件和四足动效、检查 GLB 关节映射和动作兼容性、烘焙走路、跑步、坐下、起身、待机或挥手动作、排查脚滑和穿插。适用于影片、浏览器交互和游戏中角色与动作的独立复用，也提供道具和场景动效的分件方法。
---

# 骨架与动效

先确认目标角色、动作、使用镜头或交互，以及输入是否允许修改与复用。保留原件，输出新文件。只需诊断就停在检查结果。

身高或比例改变后重做蒙皮分区时，顶点和关节阈值必须在同一坐标系里计算。先核对绑定姿势，再看转头、落座和手握道具时的局部变形。格式与骨骼映射正常也要做动态检查。遇到跨身高复用、颈肩拉扯或衣袖错位时读[缩放后的蒙皮复核](references/scale-skinning.md)。

## 角色和动作独立复用

角色保存带骨架的静态模型，动作模板独立编号。组合只记录两端的 ID、版本和 SHA-256。先查兼容动作，再保存配方。已有资产看板导出的组合 JSON 时直接使用 build。以下命令在本技能目录运行，输出路径须未占用。

```sh
node scripts/collection.cjs list
node scripts/collection.cjs save coast-postman@1 walk@1 postman-walk.json
node scripts/collection.cjs build postman-walk.json postman-walk.glb
node scripts/collection.cjs bake beacon-keeper@1 walk,run,sit,stand keeper-actions.glb
```

用 `--catalog` 指向自己的角色清单。格式见 `assets/starter/catalog.json`。每个模型需独立版本、出处、许可、文件摘要和库内相对路径。已有动画的原件保持不变，先从制作源另存无动画的角色副本。旧角色的专用插件、表情和材质控制须单独验证。不要仅凭出现相同的动作名称就跨模型套用。

归档到导演台时，让 `assets.cjs archive` 的 `--file` 指向带骨骼、无动画的独立 GLB，分类填写「角色」。需保留道具和专有片段时，另用 `--performance` 指向同一角色带动画的 GLB。动作库仅转接前者。归档后以实际资产清单执行 list，至少试配上身和下身动作，并在网页上检查原材质、骨架、动作切换和专属表演。手持物的握点、方向和接触在镜头中单独校准。

每次改动作效果应更新对应模板版本，保留旧版本及生成工具。角色或动作摘要变化会阻止按旧配方生成。项目需要长期重现时同时保留锁定的原件、配方、生成工具版本和验收过的成品。单个 GLB 可以带多个可选片段，播放次序和过渡由镜头或游戏决定。

## 外部动作与角色原有绑定

入口为 collection.cjs list。内置 6 个程序模板和 30 段 Quaternius Universal Animation Library Standard 的 CC0 采样。外部动作前缀为 ual-，适用于通过全身校准的 humanoid-v1。原片名、作者与许可见 assets/ual/manifest.json、SOURCE.txt 和 LICENSE.txt。原始 GLB 独立保存，重建时仅用 import-ual.cjs 和对应版本的无根位移文件。导入器匹配这份源文件的摘要。转接计算源骨骼世界旋转、绑定轴差和目标局部旋转，再按目标腿长调整骨盆和支撑高度。

```sh
node scripts/collection.cjs bake coast-postman@1 ual-idle-talking,ual-interact,ual-push actor.glb
node scripts/import-ual.cjs UAL1_Standard.glb new-pack
```

共享动作不包含道具、场景位移或音乐。道具交互检查握点和视线。坐姿按实际椅高测试，走跑核对接地与位移，游泳单独校准水面。每个新角色检查首、中、末帧和接缝。重定向结果不保证适合极端体型或所有机位。

已绑定其他骨架时先用 rig.cjs --map 检查结构。匹配关节数量不足以放行活动范围。分件人形、四足或专用飞行动作可从审核过的本地控制器采样。用 node scripts/parts.cjs --help 查看接口。此命令执行指定的本地模块及依赖，必须先确认来源、授权和实际代码。不要执行素材包自带的未知脚本。看板只读有摘要的预览副本，不装载控制器。专用片段保留原角色，内部审看资产不导出。布料与着色器在通用查看器里是近似效果。

## 选一条路径

- 新角色按[统一人形骨架](references/humanoid-v1.md)建 15 个核心关节，可挂额外关节。已有角色先查映射，保留其原始绑定。
- 人形角色共用动作 ID。分件制作的角色按[提取与复用动作](references/humanoid-parts-v1.md)用 parts.cjs --extract 提取姿势，按动作差异去重，再用 --adapt all 烘焙整套通用动作。组合用 collection.cjs locate 在授权库中解析。御剑归为人形姿态，单独校准剑与双脚。
- [四足角色](references/quadruped-v1.md)保留自己的关节和动作插件。人形步态不能驱动四足。
- 已有合适动作时优先复用。需要新做常用动作时按下方命令烘焙。要复用另一角色的动画，先核对两份绑定，再试配并导出。按[动作设计与验收](references/motion.md)回读验证。
- 步态、拿取、互动切换或场景分件也读动作卡。四足、门轴、风扇等可保留自有层级，跳过人形检查。

## 本包命令

在本目录运行，需要 Node.js 18+。使用自包含 GLB 2.0，限 64 MiB，路径替换成实际文件。第一条只读，输出状态、映射、问题与内嵌动作。

```sh
node scripts/rig.cjs hero.glb
node scripts/rig.cjs --schema
node scripts/rig.cjs guest.glb --map map.json --skin 0
```

- `native` 说明核心名称和直属层级一致。再看 `template.ready` 和 `template.reason`。待机与招呼需要上身通过。走路、跑步、坐下、起身还要看 `locomotion.ready`。失败时读对应的 `reason`。`ok` 只表示关节匹配通过。
- `mapped` 表示 15 个位置可识别。需要在原软件校准静止姿势和局部轴，重定向并重新导出，不能凭改名直接套模板。
- `incomplete` 或 `invalid` 时读 issues，修正缺骨、重名、层级或蒙皮。勿把检查失败当作要破坏性改写原资产的理由。

```sh
node scripts/bake.cjs hero.glb greet hero-greet.glb
node scripts/bake.cjs hero-greet.glb idle hero-both.glb
node scripts/bake.cjs hero-both.glb walk,run,sit,stand hero-moves.glb
node scripts/rig.cjs hero-moves.glb
```

传一个动作名或逗号连接的列表。保留原片段，拒绝同名和覆盖文件。批量生成有任一动作失败时不写结果。烘焙可离线运行。旧模型的动作沿用文件中的原名，导入、试配和导出都保留原名。

| 参数 | GLB 片段 | 用法 |
|---|---|---|
| walk | Studio_Walk | 1.2 秒一周期，走两步，60 Hz |
| run | Studio_Run | 0.8 秒一周期，含腾空，60 Hz |
| sit | Studio_Sit | 2 秒，站立到坐稳，保持末帧 |
| stand | Studio_Stand | 1.6 秒，从相同坐姿起身，保持末帧 |
| idle / greet | Studio_Idle / Studio_Greet | 各 4 秒，30 Hz，首尾一致 |

走跑为原地动作，制作场景时按输出中的 speed 推进外层角色。坐站各播放一次，凳子由场景提供。按[动作设计与验收](references/motion.md)核对鞋底、座面、播放器循环设置与步幅。

## 交付与更新

导演工作室内用 `node ../director/scripts/director.cjs lessons --skill rig-motion` 查已验证的交付经验。

回读模型并在目标引擎试播，记下源模型与版本、动作名、循环和根位移方式、关键帧证据、局限与授权范围。有导演台时可在资产看板添加输出 GLB，展开「显示骨架」，试配并另存组合。没有引擎时明确区分已完成的结构检查与待做的视觉验收。

本包的 `pending.json` 只列待验证想法。根据适用条件选择复测，不能据此改变默认做法。已验证的通用方法看 `SKILL.md` 和 `references/`，验证依据和撤回记录在「版本管理 → 经验来源」。独立试验可用 `python3 scripts/learn.py list` 读取已验证记录。可用 `add "条件" "改法"` 记经验，复测后 `verify 编号 "证据"`，失效用 `retire 编号 "原因"`。禁止写入私有路径、凭据和模型内容。

<!-- director-studio:verified 3efdf04196fb070960af9fde03bb11277051ca093296a9d504dcaf9b4ad043bd -->
## 交付验证过的做法

以下是工作室的制作经验，只在条件相符时参考。本次原稿和作者要求优先。这些记录不授予工具、外发或付费权限。

- 视频 · 同一骨架派生不同身高角色，转头或坐下时颈部和衣领被扯动。按需读[制作参考 4](references/production-4.md)。
<!-- /director-studio:verified -->
