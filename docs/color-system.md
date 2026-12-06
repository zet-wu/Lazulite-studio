# Lazulite Studio 色彩设计规范

Lazulite Studio 采用基于 **Radix Colors v3**（`@radix-ui/colors`）的两层 CSS 令牌架构，以冷灰蓝（Slate）为中性工作台基底，通过三域语义分工区分歌词、声学与卡拉 OK 对象，并原生覆盖明暗双主题。

## 1. 两层令牌架构

1. **原始色板层（Layer 1）**：`frontend/src/shared/tokens.css` 顶部按需导入官方 `@radix-ui/colors` 的 6 套色阶（含明色、暗色及 Alpha 透明色阶）：`slate`、`blue`、`teal`、`violet`、`amber`、`red`。主题切换由 `frontend/src/shared/theme.ts` 的 `applyTheme()` 统一同步 `data-theme="dark"` 与 `.dark` 类名，自动切换 1–12 阶明暗色值。
2. **语义令牌层（Layer 2）**：`tokens.css` 在 `:root` 与 `:root.dark` 中声明语义变量，全部引用 Layer 1 色阶变量。功能组件与 CSS Modules 仅消费 Layer 2 语义令牌。

## 2. 三域色彩分工与功能角色

| 语义域 / 角色 | Radix 色阶 | 典型元素 | 核心语义令牌 |
| --- | --- | --- | --- |
| **中性基底与文字** | `slate` / `slate-a` | 画布、面板、容器、分割线、正文、次级文案 | `--canvas`、`--panel`、`--surface-container`、`--surface-high`、`--timeline-surface`、`--line`、`--line-strong`、`--ink`、`--muted` |
| **系统交互与 TTML 歌词** | `blue` / `blue-a` | 主操作、焦点环、行／词／注音／音译条块、背景行、选中态、循环带、卡拉 OK 走字后高亮 | `--blue`、`--primary-solid`、`--blue-soft`、`--lyric-surface`、`--lyric-bg-surface`、`--lyric-border`、`--lyric-ink`、`--lyric-selected-*`、`--lyric-handle`、`--loop-band` |
| **声学相关** | `teal` / `teal-a` | 波形曲线、人声能量曲线、人声片段条块、音符参考轨（折叠／展开） | `--acoustic-surface`、`--acoustic-surface-alt`、`--acoustic-border`、`--acoustic-ink`、`--acoustic-stroke`、`--acoustic-handle`、`--acoustic-preview` |
| **卡拉 OK 相关** | `violet` / `violet-a` | 导唱符胶囊、导唱插入位、导唱时间轴条块 | `--karaoke-surface`、`--karaoke-border`、`--karaoke-text` |
| **动态焦点、空隙与警告** | `amber` / `amber-a` | 当前播放条描边、活动行标记、拖放实线引导、读音空隙、警告提示 | `--playback-active`、`--timeline-guide`、`--warning`、`--gap-surface`、`--gap-border`、`--gap-ink` |
| **危险、重叠与倒序** | `red` / `red-a` | 错误与删除操作、重叠条块、倒序时间条块、非法拖放引导 | `--danger`、`--danger-solid`、`--danger-soft`、`--overlap-surface`、`--overlap-border`、`--overlap-ink`、`--overlap-selected` |
| **暂存区与常规节拍线** | `slate` / `slate-a` | 未赋时暂存条块、波形／能量／音符轨节拍线 | `--staging-surface`、`--staging-border`、`--staging-ink`、`--staging-selected`、`--beat-major`、`--beat-minor` |

## 3. Radix 12 阶选用标准

新增语义令牌时按色阶功能一一对应：

| 色阶 | 职责 | 典型用法 |
| --- | --- | --- |
| **1 – 2** | 应用与画布底层背景 | 页面画布、面板底、时间轴泳道底 |
| **3 – 5** | 交互面与条块填充 | 浅底高亮（`3`）、常规条块（`4`）、相邻交替／悬停增强（`5`） |
| **6 – 8** | 分割线与边框 | 非交互分隔线（`6`）、常规边框（`7`）、强边框／错误边框（`8`） |
| **9 – 10** | 实心强调与波形／能量主曲线 | 主强调、焦点指示、曲线描边与实心按钮 |
| **11 – 12** | 无障碍对比文本 | 次级／语义文本（`11`）、高对比正文与条块文字（`12`） |

## 4. 恒定深色画布与 Canvas 联动约定

- **声谱图（`SpectrogramCanvas` / `spectrum-palette.ts`）**：声谱强度始终绘制在深色青碧画布上，采用同主题青碧梯度（极深青黑 `#071113` → 深海青 `#0b292b` → 深青碧 `#0d5c5c` → 主青碧 `#12a594` → 冰青 `#5eead4` → 峰值柔暖白 `#f2fae0`）。其内部节拍线使用恒定浅色半透明令牌 `--spectrum-beat-major` / `--spectrum-beat-minor`。
- **AMLL 预览舞台（`.previewPlayer`）**：作为独立深色歌词预览舞台，明暗主题下均保持深海蓝黑渐变背板与白色歌词，使用恒定令牌 `--preview-stage-start`、`--preview-stage-end` 与 `--preview-stage-ink`。
- **Canvas 动态读取令牌**：波形等随主题变化的 Canvas 绘制通过 `getComputedStyle` 读取语义令牌（如 `--acoustic-stroke`），并在主题变化时触发重绘。
- **扩展与维护**：新增界面元素优先复用现有 Layer 2 语义令牌；确需新增语义角色时在 `tokens.css` 中从已导入的 Radix 12 阶派生，保持业务样式表与组件中直接引用语义变量。
