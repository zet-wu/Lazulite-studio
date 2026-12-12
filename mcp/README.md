# MCP 语义工具服务

`mcp/` 为外部大语言模型与支持 MCP（Model Context Protocol）的客户端提供语义工具层与 MCP Server，直接复用 `frontend/src/domain/` 与无浏览器依赖的 `frontend/src/adapters/`，通过 `/api/v1` 与 Lazulite Studio 后端通信。

当前共注册 46 个工具、3 个工作流 Prompt（`full_lyric_workflow`、`refine_alignment_anomalies`、`visual_refine_song`）与 1 份参数说明资源（`lazulite://guides/alignment-and-segmentation`），覆盖项目与歌词读取、结构／时间／附属轨道编辑、分词与自动注音、人声分离、全局与局部自动对齐、声学读音核对、异常行筛查、局部声谱图生成及音频切片听审。所有写入与结果应用均复用前端领域命令并通过 `If-Match` 乐观锁（CAS）提交保存，浏览器工作台可通过 SSE 实时同步并支持一步撤销。

默认工作流按异常与重点风险行复核；`visual_refine_song` 供用户显式选择较高 token 成本的全曲视觉精调。参数资源包含短间隙建议、长音／促音声学定界、读音核对、背景人声回退及 AMLL 纯空白正文词说明。

独立人声分离默认 `auto_analyze_pitch=true`，存在就绪 GAME 模型时按主唱／背景结果续接音符分析；关闭时可通过 `start_pitch_analysis(vocal_result_ids=[...])` 为一至两条已有轨道补跑。先等待所有 `pitch` 任务完成，再启动对齐，智能延长即可读取相同人声绑定的音符缓存。首次对齐内联分离仍在对齐完成后续接音符任务，后续对齐可使用缓存。

## 模块划分

| 路径 | 职责 |
| --- | --- |
| `src/xml-shim.ts` | 在 Node 22 下挂载 `@xmldom/xmldom` 所需的 `DOMParser`、`XMLSerializer`、`Node`、`NodeFilter` 及基础 DOM 辅助方法 |
| `src/client.ts` | Studio HTTP 客户端：自动发现 `data/runtime/identity.json`（或读取 `STUDIO_URL`），处理会话/CSRF、`If-Match` 与 `Idempotency-Key` |
| `src/tools/registry.ts` | 协议无关的工具注册表与统一错误映射 |
| `src/tools/cas.ts` | 乐观锁写入封装（读取最新修订 → 执行领域事务 → 序列化校验 → `If-Match` 保存） |
| `src/tools/read.ts` | 只读查询：`list_projects`、`get_project_summary`、`get_source_metadata`、`get_lyrics`（支持分级 JSON、默认全曲 TTML 与显式分页视图） |
| `src/tools/metadata-singers.ts` | 元数据与歌手管理：`update_metadata`、`manage_singers` |
| `src/tools/lyrics-acquisition.ts` | 歌词检索与导入：`search_online_lyrics`、`fetch_online_lyrics`、`get_embedded_lyrics`、`import_lyrics` |
| `src/tools/reading.ts` | 自动注音分析与写入：`analyze_japanese_reading`、`list_dictionaries`、`analyze_dictionary_reading`、`apply_readings` |
| `src/tools/editing.ts`、`src/tools/timing.ts` | 正文与行结构编辑、时间端点与空拍/终止点编辑（支持同批次内通过 `client_ref` 引用新建对象） |
| `src/tools/sublyrics.ts` | 翻译与音译轨道、行内容及逐词计时单元的读取与编辑 |
| `src/tools/transforms.ts` | 分词、罗马字音译生成、从音译反推注音与批处理（默认 `dry_run=true` 先返回预览，确认后落盘） |
| `src/tools/audio-jobs.ts` | 人声分离启动与模型选择（`demucs` / `bs-karaoke`）、GAME 模型查询与显式音符任务启动、任务查询/取消/CPU 重试、声学片段编辑与选用、能量查询及最多 30 秒的音频切片听审（`get_audio_excerpt`） |
| `src/tools/alignment.ts` | 对齐模型查询、全局/局部对齐预览与启动（`preview_alignment`、`start_alignment`）、结果应用及异常行筛查（`inspect_alignment_anomalies`） |
| `src/timeline-visual.ts` | 局部时间轴与声谱可视化（`get_timeline_visual`、`compare_alignment_results`）：复用领域 FFT 与桌面同源 `main_rms` 能量生成最多 15 秒窗口的人声能量曲线、80–8000 Hz 对数声谱、当前保存时间轴与 1–2 路未应用候选对比及分歧标记 PNG 与 JSON 映射 |
| `src/tools/karaoke.ts` | 导唱符读取、合法空隙查询与增删改 |
| `src/guidance.ts` | 内置工作流指引（instructions）、Prompt 模板与对齐/分词参数说明 Resource |
| `src/mcp-server.ts`、`src/transports.ts`、`src/index.ts` | 接入 `@modelcontextprotocol/sdk`，提供 `stdio` 与仅监听回环地址（`127.0.0.1`）的 Streamable HTTP 传输 |
| `scripts/build.mjs` | 使用 esbuild 打包生成单文件 ESM 产物 `dist/server.mjs` |

## 常用命令

```sh
pnpm --dir mcp typecheck
pnpm --dir mcp test
pnpm --dir mcp build
```

源码变更验证包含 MCP 类型检查、相关行为测试和 bundle 重建。开发启动使用 `pnpm --dir mcp start`，每次先从当前源码构建 `dist/server.mjs` 再启动；更改已运行服务的源码后需重启该进程。`dist/` 是本地构建产物，由 Git 忽略。stdio 客户端使用下面的 Node 入口，构建信息输出到 stderr，stdout 保留给 MCP 消息。

## 连接方式

- **本地打包版默认 Streamable HTTP**：`portable.py` 启动时会自动拉起内置 Node 22 与 `app/mcp/server.mjs`，在同端口回环地址暴露 `http://127.0.0.1:15173/mcp`（校验回环 Host/Origin）。
- **独立 `stdio` 模式**：

```sh
node mcp/scripts/start.mjs --transport stdio --data-dir path/to/data
```

## 核心工具工作流说明

- **线上搜词与导入**：`search_online_lyrics` 接收 `query` 或结构化 `title`，并支持 `artist`、`album`、`source`。共享 `searchKeywords` 为各源生成检索变体，AMLL 使用曲名，`identityScore` 按曲名、歌手和专辑匹配度排序；候选按源内 ID 去重后分页，`offset` 默认 0、`limit` 默认 20、最大 50，返回 `total`、`has_more` 和各源 `source_counts`。计数覆盖本轮查询聚合结果；各源失败通过 `source_errors` 返回。`fetch_online_lyrics` 用共享解码器预览 LYS、KRC 等格式，KRC 已解码内嵌附属轨由 `has_embedded_sublyrics` 标识，直接把 `content` 交给 `import_lyrics` 即可导入译文与罗马音。酷狗歌曲哈希通过项目扩展键 `kugouMusicId` 保存，与桌面取词共用后端。导入后识别正文中的词／曲／编／混音等资料行，整理到 `update_metadata` 的结构化字段，并从正文移除。
- **背景轨复核**：`list_vocal_results` 默认摘要包含 `diagnostics`。`backing_stft_mid=true` 的 Mid_STFT 中置软掩蔽突出居中叠唱、抑制左右展宽和声。真实背景人声呈宽立体声／左右摆位，或结果出现 `no_vocal_evidence`／能量异常偏低时，使用 `extract_backing=true, backing_stft_mid=false`、省略 `force_separation`，复用原背景音频重算并复核。

- **日文注音分析**：`analyze_japanese_reading.ranges` 由服务端本轮读音分析与共享假名锚点投影生成，独立于已有 ruby；`words.ruby` 保留当前值供比对。`ranges` 保留跨词候选的 `[base_start, base_end)` Unicode 码点范围并标记 `crosses_word_boundary=true`；`auto_merge` 控制后端数字与量词分组。词典多字分组可按实际读音拆注，例如部屋→部(へ)＋屋(や)、景色→景(け)＋色(し,き)；今日／大人／風邪等熟字训可合并整词后注音。分析保持项目原文与注音，应用已有注音的替换由 `apply_readings(overwrite_existing=true)` 控制。

- **全局与局部自动对齐**：`preview_alignment` 与 `start_alignment` 整曲可通过 `line_role=all|main|background` 按角色过滤并保持项目跳过标记；局部至少一个读音叶且具备有效时间包络，还支持传入互斥的 `scope_line_ids`、`scope_word_ids` 或 `scope_ids` 执行局部对齐，并可分别指定 `audio_source`（`vocals` / `original`）与 `crop_vocals`。局部对齐会截取所选目标的最小起点到最大终点作为连续音频窗口；因此重算不相邻的多处异常行时，应按单行或连续相邻行拆分为独立任务逐个预览、运行并应用。
- **异常筛查与声谱/多候选对比复核**：`inspect_alignment_anomalies` 用于快速筛查极短音节、同行同元音时长失衡或缺失时间轴的候选行。无注音且仅含空白／Unicode 标点的正文词按后端规则跳过，长音符号 `ー〜～~` 保持发音检查；筛出候选后，可配合 `get_timeline_visual` 查看人声能量曲线、局部声谱与编号读音条（检查长拖音尾音提前结束、间奏边界吸引或相邻词滑移），或调用 `get_audio_excerpt` 获取对应时间窗的音频切片复核；局部换模型重算后，可先不应用结果，使用 `compare_alignment_results` 在同一当前修订上对比“当前保存时间轴”与 1–2 个候选任务的时间轴与分歧边界（默认阈值 80 ms），确认后再调用 `apply_alignment_result` 或直接 `edit_timing` 微调端点。
- **批处理闭合短空隙**：`batch_edit_lyrics` 的 `smooth` 操作会沿着同一行内的连续读音单元（有注音的词按各个注音、无注音的词按正文词）消除短于阈值的微小空隙或轻微重叠，并自动同步父词与父行的时间包络；`include_non_cjk` 默认关闭，开启后可一并处理拉丁字母等非中日韩读音（纯空白与标点始终跳过）。

`inspect_alignment_phonetics(project_id, job_id)` 在初轴后返回全部覆盖行的紧凑读音摘要；日语优先使用 NextFire 任务，其他语言使用 MMS_FA。`anomalies` 使用低置信字符规则，`full` 支持最多 5 行或 15 秒窗口的峰流与 1–5 个候选读音评分。候选为窗口的完整显式读音；助词转换只作用于原正文投影，不改写显式候选。查询可用于已应用或未应用的成功任务，并保持文档和任务确认状态。任务矩阵按项目保留最近 10 次成功对齐，较早任务保留默认摘要。

## 日语多模型融合

调用 `preview_alignment` 时传 `model_id="fusion"`，在 `fusion_model_ids` 中列出至少两个可用模型的 ID。使用分离人声和默认的 `smart_extend="auto"`。启动时复用 `model_preview`，无需再传模型列表。也可以直接启动并提供同一组模型参数。

作业成功后用 `inspect_alignment_fusion` 传入 `project_id` 和 `job_id` 查询待核对对象。可按 `line_ids` 或 `start_ms`、`end_ms` 筛选，用 `offset` 和 `limit` 分页。没有最终时间的对象请按行或全曲查询。返回值对应作业输入版本。合法插补已包含在可应用的时间中，`interpolated` 表示起止都要核对。
