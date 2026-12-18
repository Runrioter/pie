# Side chat 调试复盘：从 overlay 到 fullscreen tab

本文记录 `/side`（side chat）从最初的 overlay 实现，到最终改为 fullscreen 整页 tab 的完整排查过程、根因分析和解决方案，供后续复盘和迭代参考。

相关代码：

- `extensions/lib/side-chat.ts`：side chat 控制器、fullscreen tab 页面、模型循环
- `extensions/lib/side-helpers.ts`：系统提示词、增量换行、工具/推理判定等纯逻辑
- `extensions/lib/side-tabs.ts`：跨 extension 共享的 `main`/`side` tab 状态
- `extensions/lib/pie-status-widget.ts`：底部状态行及 `main`/`side` tab
- `extensions/raw-log.ts`、`extensions/side.ts`：命令注册、状态行工厂、生命周期清理
- `tests/side.test.ts`：控制器、tab 切换、滚动/复制隔离、状态行 tab 等测试

最终提交：`a58a32e feat: move side chat to a fullscreen tab`

---

## 问题时间线

| 阶段 | 用户现象                                                              | 根因                                                                                                                                                                                                        | 解决                                                                                                                                    |
| ---- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | assistant 输出一段就停；实际模型还在生成，只是 overlay 不更新         | 每帧重绘主布局 + 每帧重排整个 thinking 文本，长 thinking 时渲染阻塞事件循环                                                                                                                                 | 增量换行 `IncrementalWrappedText`、消息行缓存、`requestViewRender()` 复用主布局                                                         |
| 2    | 按 `Esc` 先清空 overlay 内容再退出                                    | busy 时 `Esc` 只 abort，流式 partial 被丢弃；需要再按一次才关闭                                                                                                                                             | `Esc` 统一直接 `close()`，abort + 退出一步完成                                                                                          |
| 3    | overlay 内不能滚动，滚轮会滚动底部主窗口；复制会带上 overlay 外部内容 | overlay 只是合成到屏幕上，不在 layout tree 中；滚轮穿透到底层 `ScrollView`；选择基于合成后的屏幕行                                                                                                          | 改为 fullscreen 整页 tab；side 页面使用独立 `ScrollView`；同一时间只渲染当前页面                                                        |
| 4    | assistant thinking 输出两次：一次灰色，一次等一会儿变白色             | 模型在 reasoning 中写出字面量 ` thinking` 等标签；server 的 reasoning parser 把它当控制 token，把 reasoning 切成 thinking + content；tools 开启时 tool-call parser 还可能把示例误解析成 malformed tool call | 概念性问题不暴露 `read` 工具；tag/parser 类问题禁用 reasoning；提示词禁止字面量标签；thinking-only 截断不再自动续写，续写 thinking 隐藏 |

---

## 问题一：thinking 显示卡住，看起来输出一段就停了

### 现象

模型还在生成 thinking，但 overlay 里的内容停在一段不动；等一段时间后突然出现新内容，底部状态变成 `Ready`。

### 排查

1. 先怀疑流式事件处理：确认 `thinking_delta` 事件带 `partial`，`SideChatOverlay` 也在每个 partial 上调用 `requestRender()`。
2. 用真实模型 + 模拟 TUI 渲染，发现渲染次数正常，但单帧渲染耗时随 thinking 增长快速上升。
3. 定位到两个性能问题：
   - **每次 delta 都调用 `tui.requestRender()`**：在 fullscreen 模式下会设置 `contentChanged = true`，导致 TUI 每帧重新渲染整个主会话 layout（包括很长的 transcript），而不是复用缓存。
   - **每次 `render()` 都重新 `wrapTextWithAnsi` 整个 thinking 文本**：thinking 是持续增长的单个文本块，渲染成本是 O(n)，长 thinking（尤其 CJK）下单帧可达几十到几百毫秒，阻塞事件循环。

### 解决

- 新增 `IncrementalWrappedText`（`side-helpers.ts`）：
  - 已完成的行只换行、着色一次；
  - 只保留最后一行 pending，增量追加时只重排这一小段；
  - 输出与完整 `wrapTextWithAnsi` 保持一致，支持宽度变化、文本替换和 ANSI 回退。
- 已完成消息按 message 缓存渲染行（`messageLineCache`），避免重复换行。
- 流式更新优先调用 `tui.requestViewRender()`（存在时），让 fullscreen 模式复用主界面 layout cache，只重绘 overlay；不存在时回退 `requestRender()`。

> 后续 side chat 改为整页 tab 后，side 页面本身成为 layout root，内容更新需要 `requestRender()` 才能重新渲染页面组件；但此时主页面已不在 layout tree 中，重绘成本只包含 side 页面。

---

## 问题二：按 Esc 先清空内容再退出

### 现象

按 `Esc` 后 overlay 内容先被清空，然后才退出。

### 根因

原逻辑在 busy 时按 `Esc` 只做 abort：

```ts
if (this.busy && this.abortController) {
	this.status = 'Aborting…';
	this.abortController.abort();
	this.requestRender();
	return;
}
```

abort 会丢弃当前流式 partial，但 overlay 不会关闭；用户需要再按一次 `Esc` 才退出。中间就表现为“内容先清空，然后才退出”。

### 解决

- `Esc` 统一调用 `close()`：`close()` 内部会 abort 当前请求、恢复主页面并关闭 tab。
- 底部提示在 busy 时也显示 `Esc close · PgUp/PgDn scroll`。
- 新增测试：busy 时按 `Esc` 直接关闭并 abort。

---

## 问题三：overlay 滚动穿透与复制串内容

### 现象

1. overlay 内滚轮无法滚动自己的内容，反而滚动底部主窗口。
2. 在 overlay 内拖选复制，会复制到 overlay 窗口外部的主窗口内容。

### 根因

- overlay 通过 `ctx.ui.custom({ overlay: true })` 渲染，只是被合成到屏幕上，**不在 layout tree 中**。
- fullscreen TUI 的滚轮路由会找指针下最近的 `ScrollView`；overlay 不是 `ScrollView`，事件穿透到底层主 transcript 的 `ScrollView`。
- 全屏选择/复制基于合成后的屏幕行；overlay 没有自己的 `ScrollView`，选择范围会包含 overlay 下面的主窗口文本。

### 方案演进

先考虑过 **sibling pane**（左右分栏，主页面和 side 页面同时存在）。原型验证了 `HStack` + 两个 `ScrollView` 可以让滚动和复制隔离，但用户澄清想要的是 **像新 tab 一样的独立页面**，而不是同屏分栏。

### 最终方案：fullscreen 整页 tab

- 通过 `ViewportTUI.setLayoutRoot()` 在**主页面 layout root** 和**side 页面**之间切换。
- side 页面是一个 `VStack`：
  - header（模型、ephemeral、token 用量）
  - conversation `ScrollView`（`primary: true`、`follow: "end"`、`overscroll: "contain"`、`scrollbar: "auto"`）
  - input 区域（复用 `Editor` 及主编辑器的边框颜色/水平 padding；side chat 状态/快捷键提示位于 input 顶部分割线之上）
  - 底部状态行（复用 `PieStatusWidget`）
  - 复用主 session 的 footer（从主 layout 的 footer 组件直接渲染，保证切 tab 时底部 UI 不跳动）
- 同一时间只渲染当前页面，主页面不在 side 页面下面：
  - 滚轮/PageUp/PageDown 只滚动 side 的 `ScrollView`；
  - 选择/复制使用 side `ScrollView` 的 `scrollContentLines`，不会包含主页面内容；
  - 切回 main 时主页面状态和焦点保留。
- side chat 在 main tab 时仍可继续流式生成，底部 `side` tab 显示 `side ●`。

### 底部状态行复用为 tab 切换器

- `PieStatusWidget` 在 side chat 打开时显示 `main` / `side` tab：
  - 当前 tab 使用 `selectedBg`；
  - 非当前 tab 使用 `toolPendingBg`；
  - `side ●` 表示 side 正在流式生成。
- 点击 `main` / `side` 切换页面。
- side 页面通过 `raw-log.ts` 注册的 status widget 工厂创建自己的 `PieStatusWidget` 实例，和主页面共享同一份状态。

### 跨 extension 状态共享

Pi 加载每个 extension 时使用 `moduleCache: false`，不同 extension 文件里的模块实例不共享。因此：

- 新增 `extensions/lib/side-tabs.ts`，把 tab 状态挂在 `globalThis[Symbol.for("@megorich/pie/side-tabs")]` 上；
- 状态包含 `open`、`active`、`streaming`、`switchTab`、`submit`、`closeSide`、`createStatusWidget`；
- `raw-log.ts` 注册状态行工厂，`side.ts` / `raw-log.ts` 在 `session_shutdown` 时清理。

### 生命周期与 TUI 模式切换

- 通过一个隐藏的零尺寸 overlay guard：
  - 获取 TUI 实例（`ctx.ui.custom` 的 factory 参数）；
  - 阻止 side tab 打开期间切换 TUI 模式（`switchTuiMode` 会因 `hasOverlayEntries` 返回 false）；
  - 关闭时调用 `done()` 移除 guard。
- `session_shutdown` 时关闭 side tab、恢复主 layout root、清理共享状态。
- 非 fullscreen 模式不再提供 overlay fallback，直接提示 `Side chat requires fullscreen TUI mode`。

---

## 问题四：thinking 输出两次（灰色 + 白色）

### 第一层：length 续写导致 reasoning 重启

早期为了修复“输出一段就停”，加入了 `length` 截断自动续写：

- 第一轮 response 在 thinking 阶段达到输出上限；
- 追加隐藏续写提示 `Continue exactly where you stopped...`；
- 模型重新开始 reasoning，产生第二个 assistant message；
- side tab 中出现两段 thinking（第一段灰色，第二段 thinking + 白色回答），看起来像 thinking 输出了两次。

修复：

- 如果 `length` 截断时只有 thinking、没有回答文本，不再自动续写，直接显示 `Response was truncated before completion.`。
- 如果截断回复已经有回答文本，继续续写，但续写回复中的 thinking block 在流式阶段和最终消息中隐藏，只显示续写文本。
- 续写提示仍保留，但不会在 thinking-only 截断时触发。

### 第二层：模型输出字面量标签，server parser 切分

用户提供了具体 prompt：

> 请你讲讲chat template, tool call 格式 + thinking tag解析这一套耦合的东西暴露的痛点

用当前模型复现后发现：

- 模型没有调用 `read` 工具。
- 模型在 reasoning 中直接写出了字面量 ` thinking` 作为例子。
- Unsloth server 的 reasoning parser 把字面量 ` thinking` 当成控制 token，把 reasoning 切成：
  - thinking block（灰色）
  - content/text block（白色，从 ` thinking` 之后的 reasoning 继续）
- 如果 tools 开启，server 的 tool-call parser 还可能把回答里的 tool call 格式示例误解析成 malformed tool call，触发额外 assistant 轮次，进一步造成 thinking 重复。

#### 为什么主 Pi agent 看起来没问题？

对比主 agent 和 side chat 的请求：

- 主 agent 使用完整 coding system prompt（`<tools>`、`<rules>`、`<docs>`、`<model>` 等）和完整工具集（`read`、`bash`、`edit`、`write`）。
- 模型在主 agent 中通常会先调用 `bash`/`read` 工具（原生 tool-call 格式），而不是直接回答；主 UI 对 thinking block 使用独立的 Markdown/可折叠组件，切分不那么明显。
- Pi agent 本身**没有**针对字面量标签做特殊解析或修复；用主 agent 的 system prompt 实测同一个问题时，也可能出现 thinking + reasoning 文本的切分，只是表现形式不同。

#### 只禁止 tool call 够不够？

不够。

- 禁止 tool call 可以减少 tool-call parser 误解析，但模型在解释 thinking tag 时仍可能写出字面量 ` thinking`，server 的 reasoning parser 仍会切分。
- 实测在提示词中要求“不要输出字面量标签”后，模型仍可能在 reasoning 或代码示例中写出 ` thinking`。
- 更可靠的做法是：**让这类问题不启用 server 的 reasoning parser**。

#### 最终修复

1. **条件暴露工具**（`shouldExposeSideTools`）：
   - 只有消息看起来像文件/路径请求（`@file`、路径、文件扩展名、`文件/路径/读取/打开/查看` 等）才发送 `read` 工具；
   - 概念性问题不发送 tools，避免 server 的 tool-call parser 误解析示例。
2. **概念性问题禁用 reasoning**（`shouldDisableSideReasoning`）：
   - 问题涉及 `chat template`、`thinking tag`、`think tag`、`reasoning tag`、`reasoning_content`、`special token`、`tool call 格式/format` 时，该轮 `reasoning` 传 `undefined`；
   - server 不启用 reasoning parser，模型直接返回单个干净的 text block。
3. **提示词强约束**：
   - 两个系统提示词都明确要求不要输出字面量尖括号标签/raw special token，需要提及时用文字描述或 HTML 转义形式（如 `&lt;think&gt;`）。
   - 工具提示词明确：除非用户明确问文件/路径，否则不要调用工具；概念性问题直接回答。
4. **保留 length 续写修复**：
   - thinking-only 截断不再续写；
   - 续写 thinking 隐藏。

#### 验证

用原 prompt + 当前模型实测：

- 修复前：thinking 被切成灰色 + 白色两段，或出现 malformed tool call。
- 修复后：返回单个 text block（约 3019 字符），无 thinking 重复、无 tool call、无 malformed tool call。

---

## 关键实现总结

### 渲染性能

- `IncrementalWrappedText`：增量换行，已完成行只处理一次，pending 只保留一行（用于 thinking/tool call 等紧凑内容）。
- Assistant 文本块使用 `Markdown` 组件 + 由当前主题构建的 `MarkdownTheme`，支持标题、强调、列表、引用、链接和带语法高亮的代码块；流式阶段每个文本块复用一个 `Markdown` 实例，最终消息行按宽度缓存。
- `messageLineCache`：已完成消息按宽度缓存渲染行。
- `SideChatConversationView`：按 controller version + width 缓存完整 conversation lines。
- 流式更新在 side tab 激活时调用 `tui.requestRender()`；在 main tab 时只更新状态行 `side ●`，不重绘主页面。

### 布局与交互

- side tab 是真正的 layout root，不是 overlay。
- side conversation 是 `ScrollView` 布局节点，支持：
  - 滚轮/PageUp/PageDown 独立滚动；
  - 滚动条；
  - 基于 `scrollContentLines` 的选择/复制；
  - `overscroll: "contain"` 防止穿透。
- `main` / `side` tab 复用底部 `PieStatusWidget` 状态行。
- 隐藏 overlay guard 负责获取 TUI 实例、阻止 TUI 模式切换、关闭时清理。

### 跨 extension 状态

- `globalThis[Symbol.for("@megorich/pie/side-tabs")]` 共享 tab 状态和状态行工厂。
- `session_shutdown` 清理，避免 `/reload`、`/new`、`/resume` 后残留。

### 模型请求策略

- 文件/路径请求：发送 `read` 工具，使用工具版 system prompt。
- 概念性问题：不发送 tools，使用无工具 system prompt。
- chat template / thinking tag / tool call 格式 / special token 类问题：该轮禁用 reasoning。
- 所有提示词都包含禁止字面量标签/raw special token 的强约束。

---

## 测试覆盖

`tests/side.test.ts` 覆盖：

- `IncrementalWrappedText` 与完整 `wrapTextWithAnsi` 的一致性（英文、中文、长单词、换行、ANSI、宽度变化、文本替换）。
- 控制器流式回复、tool call 轮次、thinking 增量渲染。
- `length` 续写：有文本时续写、thinking-only 截断停止、续写 thinking 隐藏、最大续写次数。
- 瞬时流错误重试、无 terminal 事件重试、不可重试错误。
- fullscreen tab 打开、切换、关闭、恢复主 layout root 和焦点。
- 用真实 `TuiAltScreen` + fake terminal 验证：
  - side 页面滚轮不影响 main；
  - side 页面选择/复制不包含 `MAIN-*` 内容；
  - 切换 tab 后页面内容正确。
- 状态行 `main` / `side` tab 渲染、点击切换、`side ●` 流式指示。
- 工具暴露策略：概念性问题无 tools，文件问题有 `read`。
- reasoning 禁用策略：tag/parser 类问题 `reasoning` 为 `undefined`，普通问题保持当前 thinking level。

---

## 复盘与经验

1. **overlay 不是 layout 页面**
   - overlay 只参与绘制，不参与 layout tree 的滚动、焦点、选择/复制路由。
   - 需要独立滚动、选择、复制或复杂交互时，优先考虑真正的 layout 页面（`setLayoutRoot` / `ScrollView`），而不是继续修补 overlay。

2. **流式渲染要避免 O(n) 重排和整页重绘**
   - 长 thinking 是持续增长的文本块，必须增量换行并缓存已完成行。
   - 只改 overlay 时用 `requestViewRender()` 复用主 layout cache；改成整页 tab 后，主页面不在 layout tree 中，重绘成本自然下降。

3. **Pi extension 的模块隔离**
   - 每个 extension 加载时 `moduleCache: false`，模块级变量不跨 extension 共享。
   - 跨 extension 状态使用 `globalThis[Symbol.for(...)]`（Pi 自己的 theme 也是这种方式）。

4. **模型输出可能触发 server parser**
   - 当问题涉及 chat template、tool call 格式、thinking tag、special token 时，模型会在 reasoning/回答中引用这些标签。
   - server 的 reasoning/tool-call parser 可能把字面量标签或示例当成真实控制 token，造成切分、截断或 malformed tool call。
   - Extension 侧可做的规避：
     - 非文件问题不发送 tools；
     - 这类概念性问题禁用 reasoning；
     - 提示词禁止字面量标签/raw special token。
   - 彻底修复仍在 server 侧：parser 应只把真正的控制 token 当控制 token，而不是生成文本中的字面量示例。

5. **排查方法**
   - 用用户的原 prompt 和原模型复现，不要只测简单问题。
   - 对比主 agent 与 side chat 的 system prompt、tools、请求选项和消息上下文。
   - 检查 provider 原始 stream events（`thinking_delta` / `text_delta` / `toolcall_*` / `finish_reason`），判断是模型输出问题还是 UI 渲染问题。
   - 用真实 `TuiAltScreen` + fake terminal 做集成测试，验证滚动、选择/复制、tab 切换和 layout root 恢复。

---

## 后续可做

- 在 Pi 侧提供公开的 `getLayoutRoot()` 或 sibling/tab 页面 API，减少对 `TuiAltScreen.layoutRoot` 私有字段的依赖。
- 在 server 侧修复 reasoning/tool-call parser 对字面量标签的处理，或提供关闭 parser 的请求选项。
- 评估是否将 side chat 的“概念性问题禁用 reasoning”策略做成更通用的“安全回答模式”。
- 增加真实 Pi TUI 的端到端测试（mock provider + PTY），覆盖真实输入/渲染路径。
