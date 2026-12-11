# gemini-plan-v2 — Orchestrator 原生 plan 投影

把 Antigravity（agy）Orchestrator 交给执行模型的**原生计划全文**（`exit_plan_mode`
参数里的 `plan`）投影到主聊天输入框上方的 `composer.top` 横幅。只读：不编辑计划、
不审批、不切模式、不切模型、不碰 todolist。

## 数据来源（全部源码实证，2026-12-09）

| 内容 | 来源 | 说明 |
|---|---|---|
| 原生计划全文 | `tool.start` / `tool.complete` 事件的 `payload.args.plan`（工具名 `exit_plan_mode`） | 完整保真，标题层次保留，不截断不摘要 |
| 历史恢复 | 只读 RPC `session.transcript`（`order: 'latest'` 分页，行 `args.plan`） | 不附着会话、不写行、不发模型请求 |
| 交回状态 | `enter_plan_mode` 工具事件的 `args.reason`（原样显示） | 真实交接才显示，未知阶段不猜 |
| 模式标签 | `notification.show`（`agy.current_mode`） | 仅作标签；没有原生交接时横幅诚实说明，不用样例冒充 |

不再消费 `todo.updated`：agy 的 `update_steps` 已由 Hermes 投影成 todo，
那是另一条线，与本条各司其职。

## 会话归属

数据按 `connectionId::profile::sessionId` 分存；`useComposerSession()` 给出
**这个输入框自己**的会话，主聊天与每个 tile 各答各的，不会把 A 聊的计划画到
B 聊上方。`session.transcript` 恢复同样按会话取，迟到响应不会覆盖当前会话。

## 显示规则

- 没有原生计划且没有恢复数据 → 整条不渲染（没有演示、没有假内容）。
- 读取失败 → 横幅显示具体错误（读取原生计划失败：…），不静默。
- 「已交执行 / 已交回规划」来自真实 `exit_plan_mode` / `enter_plan_mode`
  事件；交回 ≠ 整项任务完成。
- 全文用宿主 Markdown 渲染（`Streamdown`），内部滚动，可折叠。

## 测试

```bash
node --check plugin.js        # 先拷成 .mjs 再查（ESM）
node --test plugin.test.mjs   # 8 场景，全部基于真实记录
```

测试夹具 `tests/fixtures/orchestrator-native.json` 由真实本地 Orchestrator
对话只读提取（`gateway.session_controls.display_projection` 生成投影行），
**不是手造样例**；测试不联网、不发模型请求。

## 排障

- 横幅消失：先看 `desktop.log` 有无 `[error-boundary:contrib:gemini-plan-v2:…]`。
- 成功加载不写日志（`console.log` 不落盘）；要验证热载可临时加
  `console.error` 探针，看完即删。
- 插件卡死失败态：⌘K → Reload desktop plugins。
