import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import assert from 'node:assert/strict'

const require = createRequire(import.meta.url)
const here = dirname(fileURLToPath(import.meta.url))
const SDK_ROOT = resolve(here, '..', '..', 'hermes-agent', 'apps', 'desktop')
const React = require(join(SDK_ROOT, 'node_modules', 'react'))
const { renderToStaticMarkup } = require(join(SDK_ROOT, 'node_modules', 'react-dom', 'server'))

// Strict jsx/jsxs stubs mirroring React 19's real contract — never lenient.
function jsxShim(type, props, key) {
  if (arguments.length > 3) throw new Error('jsx called with >3 positional args')
  if (props == null) throw new Error('jsx props must not be null')
  if (key != null && typeof key === 'object') throw new Error('jsx key must be a string or null')
  // Real React elements (app singleton), strict contract preserved.
  return React.createElement(type, { ...props, key: key ?? undefined })
}
const jsxsShim = (type, props, key) => {
  if (!Array.isArray(props.children)) throw new Error('jsxs children must be an array')
  return jsxShim(type, props, key)
}

const pluginSrc = readFileSync(join(here, 'plugin.js'), 'utf8')
const fixture = JSON.parse(readFileSync(join(here, 'tests/fixtures/orchestrator-native.json'), 'utf8'))

const events = new Map()
const storages = new Map()
let registrations = []
const rpcLog = []
let mockPhaseBySession = {}
const defaultHostRequest = async (method, params = {}) => {
  rpcLog.push([method, params])
  if (method === 'plugin.plan-phases.state') {
    const sid = params.runtime_session_id || params.session_id || ''
    if (mockPhaseBySession[sid]) return { ok: true, ...mockPhaseBySession[sid] }
    return { ok: true, engine: 'native_agy', pair_ready: true, auto_plan: true, unready_reason: '' }
  }
  if (method === 'plugin.plan-phases.toggle') {
    const sid = params.runtime_session_id || params.session_id || ''
    const setting = params.setting || 'auto_plan'
    const cur = mockPhaseBySession[sid] || { engine: 'plan_phases', pair_ready: true, auto_plan: true, plan_feedback: true, final_review: true, planning_model: 'MiniMax-M4', execution_model: 'MiniMax-M3.1-Flash' }
    if (setting === 'final_review') {
      return { ok: false, error: '终审为强制环节，不可关闭', ...cur, final_review: true }
    }
    const key = setting === 'plan_feedback' ? 'plan_feedback' : 'auto_plan'
    mockPhaseBySession[sid] = { ...cur, [key]: Boolean(params.enabled), final_review: true }
    return { ok: true, ...mockPhaseBySession[sid] }
  }
  if (method === 'plugin.plan-phases.card_body') {
    const pid = params.plan_id || ''
    return {
      ok: true,
      plan_id: pid,
      body: pid === 'plan-long-1'
        ? '# 完整规划蓝图\n\n步骤1：...\n' + '细节内容'.repeat(200)
        : '# 完整正文\n\n详细内容',
    }
  }
  // Read-only transcript RPC against the real recorded rows (paged newest-first).
  assert.equal(method, 'session.transcript')
  if (params.session_id !== fixture.session_id) {
    // A second session with its own (real-shaped) recorded plan.
    return { session_id: params.session_id, rows: [{ row_kind: 'message', role: 'assistant', name: 'exit_plan_mode', args: { plan: fixture.plans[0].args.plan }, row_id: 999 }], next_cursor: null, reset: false }
  }
  const rows = fixture.rows.slice().reverse()
  return { session_id: fixture.session_id, rows, next_cursor: null, reset: false }
}
const sandbox = {
  atom(initial) {
    let value = initial
    const listeners = new Set()
    return {
      get: () => value,
      set(next) {
        value = typeof next === 'function' ? next(value) : next
        for (const listener of listeners) listener(value)
      },
      listen(fn) {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    }
  },
  host: {
    state: {
      profile: { get: () => fixture.profile },
      connectionId: { get: () => '' },
      model: { get: () => '' },
      busy: { get: () => false },
    },
    onEvent(type, fn) {
      events.set(type, fn)
      return () => events.delete(type)
    },
    request: defaultHostRequest,
  },
  TRANSCRIPT_DIRECTIVE_AREA: 'transcript.directives',
  StatusDot: (props) => jsxShim('span', { children: `dot:${props.tone}` }),
  Badge: (props) => jsxShim('span', { children: props.children }),
  Streamdown: (props) => jsxShim('div', { children: props.children }),
  useValue(atomLike) {
    return atomLike.get()
  },
  useComposerSession() {
    return sandbox.__composerSession
  },
  jsx: jsxShim,
  jsxs: jsxsShim,
  console,
}
sandbox.__HERMES_PLUGIN_SDK__ = sandbox
vm.createContext(sandbox)
vm.runInContext(
  pluginSrc
    .replace(/import\s*\{[^}]*\}\s*from\s*["'][^"']+["'];?/g, '')
    .replace(/export default \{/, 'globalThis.__plugin = {'),
  sandbox,
)
const plugin = sandbox.__plugin

// Default context for register(): fresh composer session = the fixture session.
sandbox.__composerSession = { sessionId: fixture.session_id, storedSessionId: fixture.session_id }
const disposers = []
const ctx = {
  storage: {
    get: (k) => storages.get(k),
    set: (k, v) => storages.set(k, v),
    remove: (k) => storages.delete(k),
  },
  onDispose(fn) {
    disposers.push(fn)
  },
  register(contribution) {
    registrations.push(contribution)
  },
}
plugin.register(ctx)
assert.equal(registrations.length, 3, 'strip + restore + transcript directive contributions expected')

function renderStrip() {
  const strip = registrations.find((c) => c.id === 'strip-top')
  const element = strip.render()
  return renderToStaticMarkup(element)
}

function renderAll() {
  let html = ''
  for (const contribution of registrations) {
    if (typeof contribution.render === 'function') {
      html += renderToStaticMarkup(contribution.render())
    }
  }
  return html
}

const livePlan = fixture.plans[0]
const envelope = (over) => ({
  type: 'tool.start',
  session_id: fixture.session_id,
  profile: fixture.profile,
  connectionId: '',
  payload: { tool_id: 't1', name: 'exit_plan_mode', args: { plan: livePlan.args.plan } },
  ...over,
})

// 1. Real envelope, real full plan, live source label, heading visible.
events.get('tool.start')(envelope())
let html = renderAll()
assert.ok(html.includes('Gemini Plan'), 'strip should render')
assert.ok(html.includes('实时交接'), 'live provenance expected')
assert.ok(html.includes('Finalized Content &amp; Math Specification'), 'first heading must survive')
assert.ok(!html.includes('读题'), 'demo steps must be gone')
assert.ok(!html.includes('1/3'), 'todo counter must be gone')

// 2. Full fidelity: entire plan text present (no truncation masquerade).
assert.ok(html.includes('Step 1: Prepare'), 'plan step text survives')
assert.ok(html.length > 2000, 'full plan body expected in markup')

// 3. Other-session isolation: a different session's plan must not paint here.
events.get('tool.start')(
  envelope({ session_id: 'other-session', payload: { tool_id: 't2', name: 'exit_plan_mode', args: { plan: '另一个会话的原生计划' } } }),
)
html = renderStrip()
assert.ok(html.includes('Finalized Content'), 'own plan must persist across foreign events')
assert.ok(!html.includes('另一个会话'), 'foreign plan must not leak')

// 4. Duplicate tool.complete must not resurrect an overwritten live plan.
const olderPlan = fixture.plans[1].args.plan
events.get('tool.complete')(
  envelope({ type: 'tool.complete', payload: { tool_id: 't3', name: 'exit_plan_mode', args: { plan: olderPlan } } }),
)
html = renderStrip()
assert.ok(html.includes('Finalized Content'), 'duplicate completion must not downgrade the live plan')

// 5. Handback: real enter_plan_mode marks stage without faking completion.
events.get('tool.start')(
  envelope({
    type: 'tool.start',
    payload: { tool_id: 't4', name: 'enter_plan_mode', args: { reason: '步骤3验证两次失败' } },
  }),
)
html = renderStrip()
assert.ok(html.includes('已交回规划'), 'handback stage reflected in the single badge')
assert.ok(html.includes('交回说明'), 'handback note block labeled')
assert.ok(html.includes('步骤3验证两次失败'), 'handback reason verbatim')
assert.ok(!html.includes('交回待规划'), 'no duplicate second badge')
// 5b. Long handback reason (real shape from the 2026-12-09 screenshot): must be
//     truncated by default with an expander, never fused into one giant line.
events.get('tool.start')(
  envelope({
    type: 'tool.start',
    payload: { tool_id: 't5', name: 'exit_plan_mode', args: { plan: fixture.plans[0].args.plan } },
  }),
)
events.get('tool.start')(
  envelope({
    type: 'tool.start',
    payload: { tool_id: 't6', name: 'enter_plan_mode', args: { reason: 'All 5 execution steps are complete and verified; reporting final status for planning review. ' + 'Detail line. '.repeat(60) } },
  }),
)
html = renderStrip()
assert.ok(html.includes('All 5 execution steps'), 'long reason head visible')
assert.ok(!html.includes('Detail line. Detail line. Detail line. Detail line.'), 'long reason truncated by default')
assert.ok(html.includes('展开全文'), 'expander offered for long reason')
// title bar must not carry plan chapter text (read as fake tabs)
assert.ok(!html.includes('Exact Changes'), 'no chapter preview in title bar')

// 6. Restore path: fresh composer with no live events pulls the newest plan
//    from the read-only transcript (fixture rows via the host.request stub).
sandbox.__composerSession = { sessionId: 'restored-session', storedSessionId: 'restored-session' }
renderAll() // mounts RestoreTrigger; fetch starts
await new Promise((resolve) => setTimeout(resolve, 50))
html = renderAll() // strip now reflects the restored plan
assert.ok(html.includes('计划来源：历史恢复'), 'restored provenance expected')
assert.ok(html.includes('Step 1: Prepare'), 'restored full plan survives')
assert.ok(!html.includes('另一个会话'), 'restore must stay session-scoped')

// 7. Unavailable transcript surfaces a visible error, not silence.
sandbox.__composerSession = { sessionId: 'broken-session', storedSessionId: 'broken-session' }
sandbox.host.request = async () => {
  throw new Error('session.transcript refused')
}
renderAll() // mounts RestoreTrigger for broken-session; fetch rejects
await new Promise((resolve) => setTimeout(resolve, 50))
html = renderStrip()
assert.ok(html.includes('读取原生计划失败'), 'failure must be visible')

// 8. Unload cleanup checked after new Hermes plan-phases + native_agy unified scenarios

// 9. Hermes plan-phases live session: plan_resume + state RPC renders full plan, route badge, and toggle button
sandbox.host.request = defaultHostRequest
const mmSid = 'minimax-plan-phases-session'
mockPhaseBySession[mmSid] = {
  engine: 'plan_phases',
  auto_plan: true,
  phase: 'execution',
  pair_ready: true,
  planning_model: 'MiniMax-M4',
  execution_model: 'MiniMax-M3.1-Flash',
  provider: 'minimax-cn',
  pair_source: 'dynamic_expert',
  unready_reason: '',
  active_plan: '# Fix Chart\n1. Fix axis\n2. Recompile PDF',
  plan_feedback: true,
  final_review: true,
  final_review_turn: false,
}
sandbox.__composerSession = { sessionId: mmSid, storedSessionId: mmSid }
events.get('plugin.plan-phases.state')({
  session_id: mmSid,
  profile: fixture.profile,
  connectionId: '',
  payload: mockPhaseBySession[mmSid],
})
html = renderStrip()
assert.ok(html.includes('MiniMax-M4 → MiniMax-M3.1-Flash'), 'plan-phases route must appear in unified strip')
assert.ok(html.includes('MiniMax-M3.1-Flash'), 'speaker pill must identify active execution model')
assert.ok(html.includes('Fix Chart'), 'full Markdown active_plan must render in Streamdown')
assert.ok(html.includes('自动 Plan：开'), 'auto_plan toggle button expected for plan-phases session')
assert.ok(html.includes('终审：强制开启'), 'locked final-review badge expected for plan-phases session')
assert.ok(html.includes('计划反馈：开'), 'plan-feedback toggle expected for plan-phases session')

const stripElem = registrations.find((c) => c.id === 'strip-top').render()
function findButton(node, testid) {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findButton(item, testid)
      if (found) return found
    }
    return null
  }
  if (typeof node.type === 'function') {
    return findButton(node.type(node.props || {}), testid)
  }
  if (node.type === 'button' && node.props && node.props['data-testid'] === testid) return node
  return node.props ? findButton(node.props.children, testid) : null
}
const toggleBtn = findButton(stripElem, 'plan-auto-toggle')
assert.ok(toggleBtn, 'toggle button element must be present')
toggleBtn.props.onClick()
await new Promise((resolve) => setTimeout(resolve, 20))
assert.ok(rpcLog.some(([m, p]) => m === 'plugin.plan-phases.toggle' && p.enabled === false), 'toggle button must call plugin.plan-phases.toggle RPC')

assert.equal(findButton(stripElem, 'plan-review-toggle'), null, 'final-review toggle button must be absent when locked')
const feedbackBtn = findButton(stripElem, 'plan-feedback-toggle')
assert.ok(feedbackBtn, 'plan-feedback toggle element must be present')
feedbackBtn.props.onClick()
await new Promise((resolve) => setTimeout(resolve, 20))
assert.ok(
  rpcLog.some(([m, p]) => m === 'plugin.plan-phases.toggle' && p.setting === 'plan_feedback' && p.enabled === false),
  'plan-feedback toggle must send setting=plan_feedback'
)

// 10. plan_handback renders 已交回规划 and verbatim reason
events.get('tool.start')({
  type: 'tool.start',
  session_id: mmSid,
  profile: fixture.profile,
  connectionId: '',
  payload: {
    tool_id: 'ph1',
    name: 'plan_handback',
    args: { done: ['d1'], verified: ['v1'], remains: ['r1'], reason: '几何刻度仍重叠' },
  },
})
html = renderStrip()
assert.ok(html.includes('已交回规划'), 'plan_handback should set 已交回规划 stage')
assert.ok(html.includes('几何刻度仍重叠'), 'plan_handback reason must appear verbatim')

// 11. native_agy engine renders 原生 AGY cleanly without 未配对
const agySid = 'native-agy-clean-session'
events.get('plugin.plan-phases.state')({
  session_id: agySid,
  profile: fixture.profile,
  connectionId: '',
  payload: { engine: 'native_agy', pair_ready: true, auto_plan: true, unready_reason: '' },
})
sandbox.__composerSession = { sessionId: agySid, storedSessionId: agySid }
html = renderStrip()
assert.ok(html.includes('原生 AGY'), 'native AGY session should show 原生 AGY badge')
assert.ok(!html.includes('未配对'), 'native AGY session must never show 未配对')

// 11b. final-review turn shows 终审中 even though a handback report exists
const frSid = 'final-review-session'
events.get('plugin.plan-phases.state')({
  session_id: frSid,
  profile: fixture.profile,
  connectionId: '',
  payload: { engine: 'plan_phases', auto_plan: true, phase: 'planning', pair_ready: true, planning_model: 'MiniMax-M4', execution_model: 'MiniMax-M3.1-Flash', final_review: true, final_review_turn: true, active_plan: '# P' },
})
sandbox.__composerSession = { sessionId: frSid, storedSessionId: frSid }
html = renderStrip()
assert.ok(html.includes('终审中'), 'final-review turn must show 终审中')

// 14. Revised active_plan overwrites stale curPlan.plan in applyPlanStatePayload
const revSid = 'rev-plan-overwrite-session'
sandbox.__composerSession = { sessionId: revSid, storedSessionId: revSid }
events.get('plugin.plan-phases.state')({
  session_id: revSid,
  profile: fixture.profile,
  connectionId: '',
  payload: {
    engine: 'plan_phases',
    auto_plan: true,
    phase: 'planning',
    pair_ready: true,
    planning_model: 'MiniMax-M4',
    execution_model: 'MiniMax-M3.1-Flash',
    active_plan: '# Draft v1\nOld step',
  },
})
html = renderStrip()
assert.ok(html.includes('Draft v1'), 'initial blueprint Draft v1 must render')
events.get('plugin.plan-phases.state')({
  session_id: revSid,
  profile: fixture.profile,
  connectionId: '',
  payload: {
    engine: 'plan_phases',
    auto_plan: true,
    phase: 'executing',
    pair_ready: true,
    planning_model: 'MiniMax-M4',
    execution_model: 'MiniMax-M3.1-Flash',
    active_plan: '# Final v2\nNew revised step',
  },
})
html = renderStrip()
assert.ok(html.includes('Final v2'), 'revised blueprint Final v2 must render')
assert.ok(!html.includes('Draft v1'), 'stale Draft v1 must be overwritten by Final v2')

// 15. plugin.plan-phases.stream running event renders StreamProgressPane live tools & text
const streamSid = 'live-stream-session'
sandbox.__composerSession = { sessionId: streamSid, storedSessionId: streamSid }
events.get('plugin.plan-phases.state')({
  session_id: streamSid,
  profile: fixture.profile,
  connectionId: '',
  payload: {
    engine: 'plan_phases',
    auto_plan: true,
    phase: 'planning',
    pair_ready: true,
    planning_model: 'gpt-6.1-sol',
    execution_model: 'GLM-5.3-Flash',
  },
})
events.get('plugin.plan-phases.stream')({
  session_id: streamSid,
  profile: fixture.profile,
  connectionId: '',
  payload: {
    job_id: 'j1',
    kind: 'planning',
    role: 'planning',
    model: 'gpt-6.1-sol',
    provider: 'openai-codex',
    status: 'running',
    text: '正在检索代码并规划步骤...',
    tools: [{ id: 't1', name: 'read_file', detail: 'plugin.py', status: 'done' }],
    tools_n: 1,
    elapsed_s: 3.2,
  },
})
html = renderStrip()
assert.ok(html.includes('后台专家实时输出'), 'StreamProgressPane header expected')
assert.ok(html.includes('read_file: plugin.py'), 'StreamProgressPane tool chip expected')
assert.ok(html.includes('正在检索代码并规划步骤...'), 'StreamProgressPane streaming Markdown expected')
assert.ok(html.includes('规划流式中'), 'strip badge should report 规划流式中 while planning stream runs')

// 16. InlinePlanPhaseCard directive renders plan/review/handoff + card_body full expansion
const cardReg = registrations.find((c) => c.id === 'plan-phase-card')
assert.ok(cardReg && cardReg.data && typeof cardReg.data.render === 'function', 'plan-phase-card transcript directive must register')
const cardSid = 'inline-card-session'
sandbox.__composerSession = { sessionId: cardSid, storedSessionId: cardSid }
const planCardElem = cardReg.data.render({
  sessionId: cardSid,
  streaming: false,
  source: '::plan-phase-card',
  attrs: {
    kind: 'plan',
    role: 'planning',
    plan_id: 'plan-long-1',
    truncated: '1',
    excerpt: '摘要...',
    model: 'gpt-6.1-sol',
    elapsed_s: '4.2',
    tools_n: '3',
  },
})
const planCardHtmlBefore = renderToStaticMarkup(planCardElem)
assert.ok(planCardHtmlBefore.includes('展开完整正文'), 'truncated plan card must offer expand button')
const expandBtn = findButton(planCardElem, 'plan-card-expand')
assert.ok(expandBtn, 'plan-card-expand button expected')
expandBtn.props.onClick()
await new Promise((resolve) => setTimeout(resolve, 25))
assert.ok(
  rpcLog.some(([m, p]) => m === 'plugin.plan-phases.card_body' && p.plan_id === 'plan-long-1' && p.session_id === cardSid),
  'clicking plan-card-expand must call plugin.plan-phases.card_body with directive sessionId'
)
const planCardHtmlAfter = renderToStaticMarkup(
  cardReg.data.render({
    sessionId: cardSid,
    streaming: false,
    source: '::plan-phase-card',
    attrs: {
      kind: 'plan',
      role: 'planning',
      plan_id: 'plan-long-1',
      truncated: '1',
      excerpt: '摘要...',
      model: 'gpt-6.1-sol',
      elapsed_s: '4.2',
      tools_n: '3',
    },
  }),
)
assert.ok(planCardHtmlAfter.includes('完整规划蓝图'), 'expanded plan card must display RPC full body')
assert.ok(planCardHtmlAfter.includes('收起完整正文'), 'expanded plan card must toggle button label')

const reviewCardHtml = renderToStaticMarkup(
  cardReg.data.render({
    sessionId: cardSid,
    streaming: false,
    source: '::plan-phase-card',
    attrs: {
      kind: 'review',
      status: 'blocked',
      verdict: '终审阻塞',
      model: 'gpt-6.1-sol',
      excerpt: '超时阻塞',
    },
  }),
)
assert.ok(reviewCardHtml.includes('终审阻塞'), 'blocked review card must render 终审阻塞')

const handoffCardHtml = renderToStaticMarkup(
  cardReg.data.render({
    sessionId: cardSid,
    streaming: false,
    source: '::plan-phase-card',
    attrs: {
      kind: 'handoff',
      from_role: 'planning',
      from_model: 'Neon',
      to_role: 'execution',
      to_model: 'Hydrogen',
      reason: '原生计划已交执行',
    },
  }),
)
assert.ok(handoffCardHtml.includes('Neon') && handoffCardHtml.includes('Hydrogen') && handoffCardHtml.includes('原生计划已交执行'), 'handoff card must show Neon -> Hydrogen and reason')

// 17. Native AGY speaker transitions: exit_plan_mode -> 执行 · Hydrogen, enter_plan_mode -> 规划 · Neon
const agySid2 = 'native-agy-speaker-session'
sandbox.__composerSession = { sessionId: agySid2, storedSessionId: agySid2 }
events.get('plugin.plan-phases.state')({
  session_id: agySid2,
  profile: fixture.profile,
  connectionId: '',
  payload: { engine: 'native_agy', pair_ready: true, auto_plan: true, planning_model: 'gemini-3-neon', unready_reason: '' },
})
events.get('tool.start')({
  type: 'tool.start',
  session_id: agySid2,
  profile: fixture.profile,
  connectionId: '',
  payload: {
    tool_id: 'agy-exit-1',
    name: 'exit_plan_mode',
    args: { plan: '# Native Plan\n1. Step A' },
  },
})
html = renderStrip()
assert.ok(html.includes('执行 · Hydrogen'), `expected 执行 · Hydrogen after exit_plan_mode, got: ${html}`)
events.get('tool.start')({
  type: 'tool.start',
  session_id: agySid2,
  profile: fixture.profile,
  connectionId: '',
  payload: {
    tool_id: 'agy-enter-1',
    name: 'enter_plan_mode',
    args: { reason: 'recheck step A' },
  },
})
html = renderStrip()
assert.ok(html.includes('规划 · Neon'), `expected 规划 · Neon after enter_plan_mode, got: ${html}`)

// 12. Zero hardcoded hex colors in updated plugin.js
assert.equal((pluginSrc.match(/#[0-9a-fA-F]{3,8}\b/g) || []).length, 0, 'zero hex colors required')

// Final unload cleanup check
for (const dispose of disposers) dispose()
assert.equal(events.size, 0, 'all gateway listeners must detach')

console.log('plugin.test.mjs: 17 scenarios passed (native AGY + stream UI + directive cards + unified plan-phases)')
