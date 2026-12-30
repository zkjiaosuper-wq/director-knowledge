---
name: cos-storage
description: 按需关联、查询或解除南京 COS 的 MP4 看板预览。先查同步方式，索引模式只复用已有映射。不要用于私密素材或正式发布。
---

# 南京 COS 视频预览

在工作室根目录运行。Python 3.9+，使用 Linux 或 macOS 文件锁。扩展不持有云凭据，不启动后台任务。先用 mode 查看配置。index_only 为 true 时只复用已有映射，未命中的新片保留本地审片。不要创建上传目录、启动旧定时器或要求重复投递。

```sh
C=extensions/cos-storage/scripts/cos.py
python3 "$C" mode
python3 "$C" status
python3 "$C" attach <项目ID>
python3 "$C" attach <项目ID> --unit ep01
python3 "$C" attach <项目ID> --file review/v2.mp4
python3 "$C" detach <项目ID>
```

- 默认只匹配原交付 MP4 的内容摘要，旧作品还要核对迁入凭据。可选 --file 相对于项目目录，分集使用 units/ep01/ 内的完整相对路径。每个项目保留一个当前预览。查看 ready、pending、stale 状态。内容变更需重新核验并关联。
- 仅在用户明确同意公开这份视频且已核对权限与费用时，可对 attach 增加 --queue-public-preview。旧通道可能压缩并公开读取预览，播放器登录只保护看板入口。禁止交给它未公开审片、人声分轨、参考资料或工程源文件。禁止将预览当成母版。关联与解除均不表示验收或发布。解除不会撤回已经进入版本目录的上传，也不会删除对象。
- index_only 为 false 仅说明存在队列目录。另行核实上传服务运行中、授权和费用后才可投递。按现有同步周期查 status，不要重复入队。已有映射也需实际播放，确认可跳转、画面与声音正常。

## 主机接入

```sh
python3 "$C" configure --feed "$FEED_DIR" --origin "$COS_ORIGIN" --index-only
python3 "$C" refresh
```

只读索引目录只需 versions-cos.json。独立安装了上传服务时，首次配置可省略 --index-only 并指定同时含 versions/ 的目录。COS_ORIGIN 为已有南京桶的 HTTPS 源。另装扩展可在子命令前加 --var 指向工作室 var 目录。配置与关联只在本机。用既有看板的文件监听器观察 cos-bindings.json 和 versions-cos.json，变化时先 refresh，再以 DIRECTOR_PREVIEW_INDEX 指向 var/preview-index.json 生成进度。每次媒体请求先验证会话和摘要，再通过同源代理向固定的 board-previews/ 读取对应片段。只转发 Range 和 If-Range，不转发登录凭据或返回源站跳转。缺失扩展时去掉此绑定，普通项目仍可使用。

## 修复已发布作品的旧播放源

仅对有明确发布记录的作品，用 `python3 "$C" reconnect <项目ID> [其他项目ID ...]` 关联现有预览。它不上传、不重写作品，也不改平台状态。服务器私有的 var/cos-published.json 由管理员逐项核对，按项目 ID 保存 kind 和 digest。version 必须在版本索引命中。fixed 仅用于已经由登录网关逐项固定对象键和 ETag 的历史作品，digest 为网关登记的 64 位十六进制路由标识。项目文件和浏览器都不能指定主机或任意路径。实际检查 MP4 起始段、跳转段和画面解码后再交付。解除仍用 detach。记录变化时重新核验。
