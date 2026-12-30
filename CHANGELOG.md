# Changelog

## Unreleased

- macOS 用 `./VSR.command console gt.wav pred.wav` 同时打开工作台和底部 IPython。也可以在构建前端后运行 `uv run --extra console vsr console gt.wav pred.wav`。点击 IPython，按 Shift+Enter 运行当前代码，Alt+↑/↓ 查看历史。仅运行可信代码，窗口拥有本机文件权限。请勿分享启动链接。
- 在 I 模式点击 Arrivals（到达点）或从下方 RIR 面板进入。点击竖线对照每条轨道的采样点、文件时间、相对主峰的延迟及电平。用表格的 I ↗ 查看原始采样点。STFT 标签显示完整尾音，点击任意一幅图，其他图会同步标出这个时间和频率。
- 轨名旁的 × 关闭整条轨道，遇到未保存的编辑会先确认。同一轨道有多个视图时，+ 旁的 − 只关当前视图。
- 修正非整数屏幕缩放下导出 PDF 时频谱细线的偏移。
- [Python 示例和房间参数](docs/manual-checks.md#python-rir) 可在内嵌 IPython、脚本和 Notebook 中复用。

- `vsr listen --host 100.64.0.10 "$pack"` 在后台启动只读试听服务并打印链接，手机或另一台电脑直接打开即可试听，`vsr listen --stop` 停止。只接受回环与私有地址；页面只能试听已登记的包。登记其他节点打印的链接后，一个列表里可以看到各节点的包。启动前校验整个试听包。
- 试听页：标签页显示包标题；详情分块，条件参数排成对照表；频谱悬停读数，⌘/Ctrl 或 Shift 加滚轮缩放；手机上可在波形上纵向滚动；场景音频传输量减半。
- `./VSR.command "$path"` 或 `vsr "$path"` 可直接打开音频和目录。传入试听包、manifest.json 或含试听包的项目目录时自动进入试听。没有 comparison.toml 的旧包按清单中的条件名显示。
- 试听页点「工作台」接续当前音频、目录、播放位置和循环选段。A/B 同时打开两条，正在听的条件排第一。重复进入保留编辑。
- V 拖动和手填 Offset 后可用 Cmd/Ctrl+Z 撤销、Cmd/Ctrl+Shift+Z 重做。
- macOS 双击 `Listen.command` 或在工作台点「试听」。粘贴含 `comparison.toml` 和 `manifest.json` 的包目录，也可以直接粘贴项目根目录浏览多个包。命令行可用 `./Listen.command "$project"` 或 `vsr listen "$pack"`。
- 单击条件切换声音，拖动波形选段循环。开启 A/B 后按 A、B 键对比同一段，点「频谱」同步查看两个条件各自的左右声道。「编辑 A/B」把选段带到工作台，编辑结果另存。已有离线页可继续独立使用。准备新包见 [vsr-listening](skills/vsr-listening/SKILL.md)。

- macOS 双击 `VSR.command` 启动，拖入音频后按 `0` 查看全段。单条音频默认铺满绘图区。
- 按 `E` 在频谱上框选，Space 试听、拖动增益条调整 ±24 dB、Delete 擦除。按 `B` 沿干扰声涂抹，可调笔径。每笔可单独撤销，只有显式保存才写入源文件。
- 点选框上的 EQ，按选框预设中心频率和 Q。在 Selection EQ 拖动控制点，切换 Original 和 Preview EQ 试听。Apply EQ 在所选时间和声道内应用滤波器，频率范围由曲线决定。
- Frequency Analysis 支持短时谱峰与音名、8 组曲线定格和复制数据。Inspect 可检查振幅、双声道相位相关性、响度、疑似削波、脉冲和静音。点击诊断结果定位到原音频。

## 0.3.0 - 2026-11-27

### Added

- M6 — 数据集扫描、筛选表格、分组 LTAS 与 CSV 导出。
- M7 — RIR broadband 与倍频带 EDC、EDT/T20/T30、C50/C80、D50、DRR 和 Lundeby 噪声底估计。
- M7 — ESS 扫频预览与测量、回环延迟校准、raw/RIR 文件与无效测量状态。
- H48 — RIR 系数–延迟视图，可标记直达声与后续到达并读取采样点、系数和延迟差。

## 0.2.0 - 2026-11-18

### Added

- M4 — 单轨与多轨流式录音、输入通道映射、电平与波形预览、物理回环延迟校准、overdub 和区间混音导出。
- M5 — Analyzer 插件发现与热更新、参数表单、六种结果显示，以及内置 F0、能量、VAD 和 Griffin–Lim。新增 WORLD Harvest 插件编写示例。

### Changed

- M4 / D52 — 多轨播放与混音按轨道偏移、增益及静音和独奏状态对齐。录音结束后可在通知和轨道属性中查看带时间的溢出或欠载警告。
- M5 / D53 — 同一源轨和 analyzer 重跑时复用结果轨 ID。源文件变化或移除会使已有结果标记为过期。

### Fixed

- M4 — 预留时频工具的顶部控件空间，使首次框选时绘图区保持稳定。
- M5 — 在途频谱计算期间切换设置时及时推进缓存代次，避免旧代次的分析结果回写缓存。

## 0.1.0 - 2026-11-18

### Added

- M0 — 本地音频工作区，支持打开和拖放文件、波形浏览、选区与多 lane 同步播放，以及计算设备切换。
- M1 — STFT 频谱、频率分析、显示预设、时频框选与试听，以及可见工作区的单页 PDF 导出。
- M2 — Tensor 导入与 `vsr.show()` 推送、feature lane、mel 频谱、Python 静态绘图与配套 skill 安装。
- M3 — 时域编辑、频谱删除与增益、提取为新 lane、分组撤销与重做，以及 WAV 和 FLAC 保存。

### Changed

- M2 / D49 — CLI 的冷启动和热启动均将 Tensor 路径交给本次启动对应的浏览器解释流程。

### Fixed

- M3 — 对隐式保存检查来源格式与唯一性。保存中断时保留原文件和未保存状态。
