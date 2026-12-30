# 项目人声与 TTS 接口

旁白和对白留在项目的 `voice/` 下。没有台词时可省略该目录，或在 `voice/lines.json` 里留空 `lines` 数组。voice.py 只处理本地文件。需要新录音时可以按下面的时间轴交给配音者，或让宿主选择可信的语音合成技能。

```json
{
  "version": 1,
  "duration": 15,
  "lines": [
    {"id":"l01","speaker":"narrator","text":"还差一节。","start":0.4,"end":2.4,"file":"l01.wav"}
  ]
}
```

duration 是锁定画面的总秒数。每句 id 唯一，start 和 end 是从片头起算的秒数，包含起点、不含终点。时间窗重叠时声音也会重叠。文件须与清单同目录，可用 WAV、MP3、FLAC、OGG 或 Opus。拒绝网址、子路径和软链接。推荐每句一个 48 kHz WAV。

## 交接分句

先用 voice.py 列出缺句。将缺句的 id、speaker、text、时长、语气和目标文件名交给配音者或合适的外部技能。已有分句保留，音色与服务配置留在提供方。调用前核对文本外发和计费授权，状态不明先核对回执。

声音返回后，按 file 放到清单目录，再用 voice.py 复验并回听。超出时间窗时，先判断是否调整时码或改稿重录。改词和换音色时换文件名。缺少人声时交付待补清单，保留独立底轨和无声画面。

## 对齐和混音

在本技能目录执行。只传清单会列出 missing 中待补的文件，检查已提供的音频。全部到齐后用 -o 输出新文件，可加 --bed 混入已有拟音。保留独立底轨，避免重复叠加人声。

```sh
python3 scripts/voice.py /work/voice/lines.json
python3 scripts/voice.py /work/voice/lines.json -o /work/voice/stem.wav
python3 scripts/voice.py /work/voice/lines.json --bed /work/foley.wav -o /work/voice/mix.wav
python3 scripts/assemble.py /work/picture.mp4 --audio /work/voice/mix.wav --size 1280x720 --fps 24 -o /work/final-v2.mp4
```

成品 WAV 为 48 kHz 双声道 PCM16，混音采用峰值限制。音频含首尾留白超过窗口时直接报错，请调整台词或时码。合成前确认片长一致，按[终混与对白核验](mix.md)检查，并回听每句首尾、停顿及底轨遮蔽。
