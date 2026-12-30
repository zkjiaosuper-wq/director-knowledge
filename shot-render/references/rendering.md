# 本地测速和渲染交接

交互网页和游戏通常由观众设备绘制。只有导出视频时需要逐帧采集。使用可信的可跳帧 HTML，暴露 `window.renderFrame(t, frame)`。以下命令在本技能目录执行，P 指项目目录，review 已存在。

## 先测速

```sh
python3 scripts/render.py "$P/shot.html" --seconds 15 --fps 24 --size 1280x720 \
  --cpu-budget 300 --probe-only --report "$P/review/probe.json"
```

--probe-only 仅在本机抽测最多 9 帧。首帧单独计时，其余采样均值乘剩余帧数，预留 25% 余量。estimatedCpuSeconds 是估算值。编码开销、复杂镜头和共享负载会改变实际用时。更换设备、限核、场景或分辨率后重新测速。

默认 --backend auto 在 WebGL2 超过时间目标时标记 recommended=gpu。backend 表示本机执行方式。--backend cpu 固定推荐本机。两者均不会启动外部任务。

试景、测速和导出默认不额外限核，等同于 `--cpu-cores 0`。Linux 上如需让本次任务最多使用 3 个逻辑核，给测速和导出都加 `--cpu-cores 3`。启动进程已有的 CPU 范围和服务配额仍然生效。报告里的 `cpuCores` 为 `null` 表示未加限制，数字表示本次限制后可用的逻辑核数。`--threads` 只调节 FFmpeg 的编解码和滤镜线程，默认值为 2，浏览器不受此参数限制。

## 本地导出

```sh
python3 scripts/render.py "$P/shot.html" "$P/picture-v1.mp4" --seconds 15 \
  --fps 24 --size 1280x720 --threads 2 --report "$P/review/render-v1.json"
```

预览可以降低尺寸或先导短段。为成片和报告使用新文件名，保留原版本。

`render.py` 从第 0 帧开始，缩短 `--seconds` 只能取开头。复核中段时，在临时工作副本中把局部帧 `i` 映射到原片帧 `n = 起始帧 + i`，调用原来的 `renderFrame(n / fps, n)`。保留原片总时长、相机轨迹和随机种子。全片导出使用原入口。

## 交给其他执行环境

定稿后，若本地耗时过长，由调用者查看当前环境的渲染技能。综合启动、传输、费用和授权选择。未配置时保留估算，可继续本地渲染或缩短预览。

只交接获准使用的无声场景、必需依赖、时长、帧率、分辨率和输出要求。先检查内联数据，不要传整个项目。回传后核对实际渲染方式、编码、时长、帧数和解码，并用首中尾关键帧复核光影、文字和动画。确认外部任务收尾后，再在本地合成声音。
