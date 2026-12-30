# 为分件角色接入统一人形动作

所有可复用的人物在图鉴里共用 [humanoid-v1](humanoid-v1.md)。皮肤蒙皮和分件枢轴是两种实现方式。以米为单位，+Y 向上、+Z 朝前。控制器通过 createRig 提供 Hips、Torso、Head，以及左右 Arm 的 Upper、Elbow、Hand 与左右 Leg 的 Upper、Knee、Foot。需要 bind、apply、脚底接触点和关节限制。

## 从角色提取动作

只使用已审查且允许复用的本地控制器与插件。以下命令在技能目录运行，需要 Node.js 22.15+。导出数据保存在工作室私有目录，不把角色文件、动作数据或凭据放入公共仓库。

```sh
node scripts/parts.cjs --three three.core.js --trusted-rig rig.js \
  --plugins basic.js,greet.js --actor carrier@1 --extract carrier.json \
  --share idle=actor-carry-idle,walk=actor-carry-walk,interact=actor-pick-high original.glb
node scripts/actor-motion.cjs pack library.json carrier.json
export DIRECTOR_ACTOR_MOTIONS="$PWD/library.json"
node scripts/collection.cjs list
node scripts/parts.cjs --three three.core.js --trusted-rig rig.js --adapt all playback.glb
```

1. --extract 记录插件实际输出的姿势通道、时长和预览文件摘要。--share 为有独立表现的动作指定通用模板。普通待机、走跑和招呼用已有的工作室动作。高位采摘用 interact=actor-pick-high，低位采摘用 interact=actor-pick-low，跪姿循环用 rest=actor-kneel。
2. pack 可接多个角色的提取文件。相同 ID 要求姿态采样完全一致。同源动作只登记一次。当前求解器支持上述五项。新增动作先在 actor-motion.cjs 声明来源和动作，再在 actor-pose.cjs 校准接触与活动范围。新编号须另行验证。
3. --adapt all 只用通用动作库。按腿长、负重、靴子和长裙校准关节，再计算衣物变形。没有原生跑步插件的角色用缩短步幅的通用跑步模板。单项测试可用 --adapt walk,sit,stand。坐站按实际座高检查，游泳需单独设置水面，采摘和负重等道具由场景提供。
4. 审核预览后在私有的 studio-rig-previews/v1 清单登记 rig=humanoid-v1、status=adapted、scope=authenticated-library 及版本、片段和文件摘要。看板进程同时指定 DIRECTOR_RIG_BINDINGS 和 DIRECTOR_ACTOR_MOTIONS。可在动作库文件旁放 covers/<动作 ID>.webp。
5. 配方只含两个引用。授权工作区用 `node scripts/collection.cjs locate recipe.json --catalog data/assets.json` 检查版本、文件摘要、动作名和片段编号。返回的 file 相对看板根目录，index 从 0 开始。素材许可不随配方转移。
