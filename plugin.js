/**
 * Unified Plan Strip — single per-session Plan architecture banner at `composer.top`.
 *
 * Unifies BOTH engines cleanly in one collapsible `composer.top` strip (`order: 25`):
 *   1. Native Antigravity (agy) Orchestrator plans (`exit_plan_mode` / `enter_plan_mode`)
 *      from live `tool.start` / `tool.complete` events and `session.transcript` restore.
 *   2. Hermes `plan-phases` auto-plan / two-phase dual-model sessions (`plan_resume` /
 *      `plan_handback` / `plugin.plan-phases.state` + `plugin.plan-phases.toggle`),
 *      showing live LED status, planning -> execution model route, one-click toggle,
 *      handback reports, and the full Markdown plan via Streamdown.
 *
 * Plain ESM, uncompiled — jsx()/jsxs() with explicit `props.children` only,
 * allowed @hermes/plugin-sdk imports only, theme CSS variables only (zero hex).
 */

import {
  atom,
  Badge,
  host,
  StatusDot,
  Streamdown,
  TRANSCRIPT_DIRECTIVE_AREA,
  useValue,
  useComposerSession,
} from "@hermes/plugin-sdk";
import { jsx, jsxs } from "react/jsx-runtime";

const ID = "gemini-plan-v2";
const AGY_NOTICE_KEY = "agy.current_mode";
const MODE_NOTICE_RE = /Antigravity mode:\s*(\S+)/i;
const NATIVE_PLAN_TOOL = "exit_plan_mode";
const NATIVE_HANDBACK_TOOL = "enter_plan_mode";
const PHASES_PLAN_TOOL = "plan_resume";
const PHASES_HANDBACK_TOOL = "plan_handback";
const RPC_PLAN_STATE = "plugin.plan-phases.state";
const RPC_PLAN_TOGGLE = "plugin.plan-phases.toggle";
const RPC_CARD_BODY = "plugin.plan-phases.card_body";
const LIVE_PLAN_EVENT = "plugin.plan-phases.state";
const LIVE_STREAM_EVENT = "plugin.plan-phases.stream";
const LIVE_EXPERT_EVENT = "plugin.expert-consult.state";
const DIRECTIVE_NAME = "plan-phase-card";
const DRAFT_SESSION = "__draft__";
const TRANSCRIPT_PAGE = 100;
const TRANSCRIPT_MAX_PAGES = 20;

const EMPTY_STR_ATOM = atom("");
const FALSE_ATOM = atom(false);

const $plans = atom({}); // key -> { plan, handback, engine, updatedAt, source, loading }
const $phaseByKey = atom({}); // key -> { ...snapshot, loaded, loading, unavailable, lastWorkerModel }
const $streamByKey = atom({}); // key -> { job_id, kind, role, model, provider, status, text, tools, tools_n, elapsed_s, error }
const $nativeSpeakerByKey = atom({}); // key -> "planning" | "execution"
const $cardExpanded = atom({}); // cardKey -> { loading, expanded, fullBody, error }
const $handbackExpanded = atom(false);
const $collapsed = atom(false);
const $error = atom({}); // key -> string
const $toggling = atom(false);

let storage = null;

function safeAtom(maybeAtom, fallback) {
  return maybeAtom && typeof maybeAtom.get === "function" ? maybeAtom : fallback;
}

function shortModelLabel(model) {
  const s = String(model || "").trim();
  if (!s) return "";
  const noSlash = s.includes("/") ? s.split("/").pop() : s;
  return noSlash.length > 22 ? noSlash.slice(0, 21) + "…" : noSlash;
}

function scopeKeyOf(event) {
  const sessionId = (event && (event.session_id || (event.payload && event.payload.session_id))) || "";
  const profile = (event && event.profile) || "";
  const connectionId = (event && event.connectionId) || "";
  return {
    key: `${connectionId}::${profile}::${sessionId}`,
    sessionId: String(sessionId || ""),
    profile: String(profile || ""),
    connectionId: String(connectionId || ""),
  };
}

function sessionPartsOf(sessionInfo, profile, connectionId) {
  const rawSid = (sessionInfo && (sessionInfo.sessionId || sessionInfo.storedSessionId)) || "";
  const rawStored = (sessionInfo && sessionInfo.storedSessionId) || rawSid;
  const effective = rawSid || DRAFT_SESSION;
  return {
    key: `${connectionId || ""}::${profile || ""}::${effective}`,
    sessionId: String(rawSid || ""),
    storedSessionId: String(rawStored || ""),
    profile: String(profile || ""),
    connectionId: String(connectionId || ""),
    isDraft: !rawSid,
  };
}

function planTextOf(args) {
  if (!args || typeof args !== "object") return null;
  const plan = args.plan;
  return typeof plan === "string" && plan.trim() ? plan : null;
}

function formatPhasesReportObject(report) {
  if (!report || typeof report !== "object") return null;
  const parts = [];
  const pushList = (label, arr) => {
    if (Array.isArray(arr) && arr.length > 0) {
      parts.push(`${label}: ${arr.map((x) => String(x || "").trim()).filter(Boolean).join("; ")}`);
    }
  };
  if (typeof report.reason === "string" && report.reason.trim()) {
    parts.push(`原因: ${report.reason.trim()}`);
  }
  pushList("Done", report.done);
  pushList("Verified", report.verified);
  pushList("Remains", report.remains);
  return parts.length > 0 ? parts.join(" | ") : null;
}

function handbackReasonOf(args) {
  if (!args || typeof args !== "object") return null;
  if (typeof args.reason === "string" && args.reason.trim()) {
    const extra = formatPhasesReportObject({ done: args.done, verified: args.verified, remains: args.remains });
    return extra ? `${args.reason.trim()} (${extra})` : args.reason.trim();
  }
  const reason = args.status_report ?? args.report;
  if (typeof reason === "string" && reason.trim()) return reason.trim();
  return formatPhasesReportObject(args);
}

/** Pull plan handoff/handback facts out of tool.start / tool.complete for BOTH engines. */
function readPlanToolEvent(event) {
  if (!event || typeof event !== "object") return null;
  const payload = event.payload;
  if (!payload || typeof payload !== "object") return null;
  const type = event.type || "";
  const name = payload.name || "";
  if (type !== "tool.start" && type !== "tool.complete") return null;
  const scope = scopeKeyOf(event);
  if (!scope.sessionId) return null;

  if (name === NATIVE_PLAN_TOOL || name === PHASES_PLAN_TOOL) {
    const plan = planTextOf(payload.args);
    if (!plan) return null;
    return {
      scope,
      kind: "plan",
      plan,
      engine: name === NATIVE_PLAN_TOOL ? "native_agy" : "plan_phases",
    };
  }
  if (name === NATIVE_HANDBACK_TOOL || name === PHASES_HANDBACK_TOOL) {
    return {
      scope,
      kind: "handback",
      reason: handbackReasonOf(payload.args),
      engine: name === NATIVE_HANDBACK_TOOL ? "native_agy" : "plan_phases",
    };
  }
  return null;
}

function isAgyModeNotice(payload) {
  if (!payload) return null;
  const key = payload.key || payload.notice_key || payload.k || "";
  const text = payload.text || payload.message || payload.body || "";
  if (key && key !== AGY_NOTICE_KEY) return null;
  const m = String(text).match(MODE_NOTICE_RE);
  if (m) return m[1];
  if (key === AGY_NOTICE_KEY && text) return String(text).trim();
  return null;
}

function persist(key, value) {
  if (!storage) return;
  try {
    storage.set(key, value);
  } catch (err) {
    // Persistence is best-effort.
  }
}

function HandbackNote({ reason }) {
  const expanded = useValue($handbackExpanded);
  const full = String(reason || "");
  const clipped = full.length > 80 ? full.slice(0, 80) + "…" : full;
  return jsxs(
    "div",
    {
      style: {
        borderLeft: "2px solid var(--ui-stroke-secondary)",
        paddingLeft: "8px",
        display: "flex",
        flexDirection: "column",
        gap: "2px",
      },
      children: [
        jsx("p", {
          style: { margin: 0, fontSize: "11px", color: "var(--ui-text-tertiary)" },
          children: "交回说明（模型交回规划时的总结）：",
        }, "handback-title"),
        jsx(
          "p",
          {
            style: { margin: 0, fontSize: "11px", color: "var(--ui-text-secondary)" },
            children: expanded ? full : clipped,
          },
          "handback-text",
        ),
        full.length > 80
          ? jsx(
              "button",
              {
                type: "button",
                onClick: () => {
                  const next = !$handbackExpanded.get();
                  $handbackExpanded.set(next);
                },
                style: {
                  alignSelf: "flex-start",
                  border: "none",
                  background: "transparent",
                  cursor: "pointer",
                  color: "var(--ui-accent)",
                  padding: "0",
                  fontSize: "11px",
                },
                children: expanded ? "收起交回说明" : "展开全文",
              },
              "handback-toggle",
            )
          : null,
      ],
    },
    "handback-note",
  );
}

function PlanBody({ plan }) {
  return jsx("div", {
    style: {
      maxHeight: "220px",
      overflowY: "auto",
      fontSize: "12px",
      lineHeight: 1.45,
    },
    children: jsx(Streamdown, { children: plan }),
  });
}

function roleMeta(role) {
  if (role === "execution") {
    return {
      accent: "var(--ui-green)",
      bg: "color-mix(in srgb, var(--ui-green) 12%, transparent)",
      icon: "▶",
      label: "执行",
    };
  }
  if (role === "review") {
    return {
      accent: "var(--ui-amber, var(--ui-orange, var(--ui-accent)))",
      bg: "color-mix(in srgb, var(--ui-amber, var(--ui-accent)) 12%, transparent)",
      icon: "✓",
      label: "终审",
    };
  }
  if (role === "error" || role === "blocked") {
    return {
      accent: "var(--ui-red, var(--ui-destructive, var(--ui-accent)))",
      bg: "color-mix(in srgb, var(--ui-red, var(--ui-accent)) 12%, transparent)",
      icon: "!",
      label: "阻塞",
    };
  }
  return {
    accent: "var(--ui-accent)",
    bg: "color-mix(in srgb, var(--ui-accent) 12%, transparent)",
    icon: "◆",
    label: "规划",
  };
}

function inferAgyModels(globalModel, phaseInfo) {
  const raw = String((phaseInfo && phaseInfo.planning_model) || globalModel || "").trim();
  const low = raw.toLowerCase();
  if (low.includes("neon")) return { planName: "Neon", execName: "Hydrogen" };
  if (low.includes("carbon")) return { planName: "Carbon", execName: "Hydrogen" };
  const label = shortModelLabel(raw);
  return { planName: label || "AGY 规划", execName: "Hydrogen" };
}

function deriveStripView(entry, phaseInfo, streamInfo, nativeSpeaker, globalModel, busy, turnBusy, error) {
  const engine =
    (entry && entry.engine) ||
    (phaseInfo && phaseInfo.engine) ||
    (entry && (entry.plan || entry.handback || entry.mode) ? "native_agy" : "plan_phases");
  const isNative = engine === "native_agy";

  const activePlan = (entry && entry.plan) || (phaseInfo && phaseInfo.active_plan) || "";
  const reportText = formatPhasesReportObject(phaseInfo && phaseInfo.report);
  const handbackReason = (entry && entry.handback) || reportText || (phaseInfo && phaseInfo.handback_reason) || "";
  const hasHandback = Boolean(
    (entry && entry.handback) ||
    (phaseInfo && (phaseInfo.handback_pending || phaseInfo.phase === "planning") && handbackReason),
  );

  if (isNative) {
    const agyModels = inferAgyModels(globalModel, phaseInfo);
    const curRole =
      entry && entry.handback
        ? "planning"
        : nativeSpeaker || (activePlan ? "execution" : "planning");
    const speakerName = curRole === "execution" ? agyModels.execName : agyModels.planName;
    const spMeta = roleMeta(curRole);
    const speakerText = turnBusy
      ? `${spMeta.icon} ${spMeta.label}流式中 · ${speakerName}`
      : `${spMeta.icon} ${spMeta.label} · ${speakerName}`;

    const stageLabel =
      entry && entry.handback
        ? "已交回规划"
        : activePlan
          ? "已交执行"
          : busy
            ? "恢复中"
            : "无交接";
    const tone =
      error || (entry && entry.handback)
        ? "bad"
        : activePlan
          ? "good"
          : busy
            ? "warn"
            : "good";
    return {
      isNative: true,
      tone,
      title: "Gemini Plan",
      stageLabel,
      stageVariant: activePlan ? "default" : "muted",
      routeText: "",
      speakerRole: curRole,
      speakerText,
      activePlan,
      streamActive: false,
      streamInfo: null,
      handbackText: entry && entry.handback ? entry.handback : "",
      blockedReason: "",
      provenance:
        activePlan
          ? (entry && entry.source === "live" ? "计划来源：实时交接" : "计划来源：历史恢复") + " · " + stageLabel
          : "",
      emptyText: "本对话尚未发生原生计划交接（exit_plan_mode），无可显示内容。",
    };
  }

  const autoOn = Boolean(phaseInfo && phaseInfo.auto_plan);
  const pairReady = Boolean(phaseInfo && phaseInfo.pair_ready);
  const phase = (phaseInfo && phaseInfo.phase) || "idle";
  const handbackPending = Boolean(phaseInfo && phaseInfo.handback_pending);
  const pModel = shortModelLabel(phaseInfo && phaseInfo.planning_model);
  const eModel = shortModelLabel(phaseInfo && phaseInfo.execution_model);
  const pairSource = (phaseInfo && phaseInfo.pair_source) || "";
  const routeSuffix = pairSource === "cross_provider_branch" ? "（跨供应商）" : "";
  const routeText = pModel && eModel ? `${pModel} → ${eModel}${routeSuffix}` : "";

  const streamRunning = Boolean(
    (streamInfo && streamInfo.status === "running") ||
    (phaseInfo && phaseInfo.xp_job && phaseInfo.xp_job.status === "running"),
  );
  const reviewBlocked = Boolean(phaseInfo && phaseInfo.final_review_blocked);
  const blockedReason = (phaseInfo && phaseInfo.final_review_blocked_reason) || (streamInfo && streamInfo.status === "error" ? streamInfo.error : "") || "";

  let stageLabel = "已关闭";
  let stageVariant = "muted";
  let tone = "bad";

  if (busy) {
    stageLabel = "恢复中";
    tone = "warn";
  } else if (reviewBlocked) {
    stageLabel = "终审阻塞";
    stageVariant = "default";
    tone = "bad";
  } else if (streamRunning) {
    const mode = (streamInfo && streamInfo.kind) || (phaseInfo && phaseInfo.xp_job && phaseInfo.xp_job.mode) || "planning";
    stageLabel = mode === "review" ? "终审流式中" : "规划流式中";
    stageVariant = "default";
    tone = "warn";
  } else if (handbackPending) {
    stageLabel = "待回交";
    stageVariant = "default";
    tone = "bad";
  } else if (phase === "planning" && phaseInfo && phaseInfo.final_review_turn) {
    stageLabel = "终审中";
    stageVariant = "default";
    tone = "warn";
  } else if (phase === "planning" && phaseInfo && phaseInfo.plan_feedback_pending) {
    stageLabel = "蓝图待确认";
    stageVariant = "default";
    tone = "warn";
  } else if (hasHandback) {
    stageLabel = "已交回规划";
    stageVariant = "default";
    tone = "bad";
  } else if (!autoOn) {
    stageLabel = "已关闭";
    tone = "bad";
  } else if (phase === "planning" && turnBusy) {
    stageLabel = "规划中";
    stageVariant = "default";
    tone = "warn";
  } else if (phase === "execution" && turnBusy) {
    stageLabel = "执行中";
    stageVariant = "default";
    tone = "good";
  } else if (activePlan && phase === "execution") {
    stageLabel = "已交执行";
    stageVariant = "default";
    tone = "good";
  } else if (pairReady) {
    stageLabel = "就绪";
    stageVariant = "default";
    tone = "good";
  } else {
    stageLabel = "未配对";
    tone = "warn";
  }

  let speakerRole = "planning";
  if (reviewBlocked) {
    speakerRole = "blocked";
  } else if (streamRunning) {
    speakerRole = (streamInfo && streamInfo.role) || (stageLabel.startsWith("终审") ? "review" : "planning");
  } else if (phaseInfo && phaseInfo.final_review_turn) {
    speakerRole = "review";
  } else if (phase === "execution") {
    speakerRole = "execution";
  } else if (phaseInfo && phaseInfo.speaker_role) {
    speakerRole = phaseInfo.speaker_role;
  }
  const speakerModel =
    (streamRunning && shortModelLabel((streamInfo && streamInfo.model) || (phaseInfo && phaseInfo.xp_job && phaseInfo.xp_job.model))) ||
    shortModelLabel(phaseInfo && phaseInfo.speaker_model) ||
    (speakerRole === "execution" ? eModel : pModel);
  const spMeta = roleMeta(speakerRole);
  const speakerText = speakerModel
    ? `${spMeta.icon} ${spMeta.label}${streamRunning ? "流式中" : ""} · ${speakerModel}`
    : "";

  let emptyText = "";
  if (!activePlan && !busy && !streamRunning) {
    if (!autoOn) {
      emptyText = "自动 Plan 已关闭；开启后，双模型配对将在新消息由专家模型先接话并产出方案。";
    } else if (pairReady && routeText) {
      emptyText = `自动 Plan 已就绪（${routeText}）；发送需要改文件的请求后，方案与交接进度会显示在此处。`;
    } else {
      emptyText = `暂未配对双模型：${(phaseInfo && phaseInfo.unready_reason) || "请确认当前会话主模型与专家配对状态"}。`;
    }
  }

  let provenance = "";
  if (activePlan) {
    const srcLabel =
      entry && entry.source === "live"
        ? "计划来源：实时交接"
        : entry && entry.source === "history"
          ? "计划来源：历史恢复"
          : "计划来源：双模型状态";
    provenance = routeText ? `${srcLabel} · ${routeText} · ${stageLabel}` : `${srcLabel} · ${stageLabel}`;
  }

  return {
    isNative: false,
    autoOn,
    feedbackOn: Boolean(phaseInfo && phaseInfo.plan_feedback !== false),
    tone,
    title: "Plan",
    stageLabel,
    stageVariant,
    routeText,
    speakerRole,
    speakerText,
    activePlan,
    streamActive: streamRunning,
    streamInfo: streamInfo || null,
    handbackText: handbackReason,
    blockedReason,
    provenance,
    emptyText,
  };
}

function StreamProgressPane({ streamInfo }) {
  const tools = Array.isArray(streamInfo && streamInfo.tools) ? streamInfo.tools : [];
  const elapsed = streamInfo && streamInfo.elapsed_s ? `${streamInfo.elapsed_s}s` : "";
  const text = String((streamInfo && streamInfo.text) || "");
  return jsxs("div", {
    "data-testid": "plan-stream-pane",
    style: { display: "flex", flexDirection: "column", gap: "5px" },
    children: [
      jsxs("div", {
        style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", fontSize: "11px", color: "var(--ui-text-secondary)" },
        children: [
          jsx("span", { children: "后台专家实时输出" }, "stream-title"),
          elapsed ? jsx("span", { style: { color: "var(--ui-text-tertiary)" }, children: `· ${elapsed}` }, "stream-elapsed") : null,
          ...tools.map((t, idx) =>
            jsx("span", {
              style: {
                padding: "0 5px",
                borderRadius: "4px",
                fontSize: "10px",
                border: "1px solid var(--ui-stroke-secondary)",
                color: t.status === "error" ? "var(--ui-red, var(--ui-accent))" : "var(--ui-text-tertiary)",
              },
              children: `${t.name}${t.detail ? ": " + t.detail : ""}`,
            }, `tool-${idx}-${t.id || t.name}`),
          ),
        ],
      }, "stream-meta"),
      text
        ? jsx(PlanBody, { plan: text }, "stream-body")
        : jsx("p", {
            style: { margin: 0, fontSize: "12px", color: "var(--ui-text-tertiary)" },
            children: "正在调用只读调研工具并等待专家首段输出…",
          }, "stream-wait"),
    ],
  }, "stream-pane");
}

function UnifiedPlanStrip() {
  const session = useComposerSession();
  const profile = useValue(safeAtom(host?.state?.profile, EMPTY_STR_ATOM));
  const connectionId = useValue(safeAtom(host?.state?.connectionId, EMPTY_STR_ATOM));
  const globalModel = useValue(safeAtom(host?.state?.model, EMPTY_STR_ATOM));
  const turnBusy = useValue(safeAtom(host?.state?.busy, FALSE_ATOM));
  const plans = useValue($plans);
  const phaseMap = useValue($phaseByKey);
  const streamMap = useValue($streamByKey);
  const nativeSpeakers = useValue($nativeSpeakerByKey);
  const collapsed = useValue($collapsed);
  const errors = useValue($error);
  const toggling = useValue($toggling);

  const parts = sessionPartsOf(session, profile, connectionId);
  const entry = parts.key ? plans[parts.key] : null;
  const phaseInfo = parts.key ? phaseMap[parts.key] : null;
  const streamInfo = parts.key ? streamMap[parts.key] : null;
  const nativeSpeaker = parts.key ? nativeSpeakers[parts.key] : "";
  const error = parts.key ? errors[parts.key] : null;
  const busy = Boolean((entry && entry.loading) || (phaseInfo && phaseInfo.loading && !phaseInfo.loaded));

  if (!entry && !phaseInfo && !streamInfo && !error && !busy) return null;

  const view = deriveStripView(entry, phaseInfo, streamInfo, nativeSpeaker, globalModel, busy, Boolean(turnBusy), error);
  const spMeta = roleMeta(view.speakerRole);

  const onCollapseToggle = () => {
    const next = !$collapsed.get();
    $collapsed.set(next);
    persist("collapsed", next);
  };

  const onToggleSetting = (setting, current) => {
    if (toggling) return;
    $toggling.set(true);
    Promise.resolve(
      host.request(RPC_PLAN_TOGGLE, {
        setting,
        enabled: !current,
        session_id: parts.storedSessionId || parts.sessionId || "",
        runtime_session_id: parts.sessionId || "",
        worker_model: globalModel || "",
      }),
    )
      .then((res) => {
        if (res && typeof res === "object") {
          applyPlanStatePayload(parts.key, res);
        }
      })
      .catch(() => {
        // Ignore toggle transient failure.
      })
      .finally(() => {
        $toggling.set(false);
      });
  };
  const onToggleAutoPlan = () => onToggleSetting("auto_plan", view.autoOn);
  const onTogglePlanFeedback = () => onToggleSetting("plan_feedback", view.feedbackOn);

  const toggleStyle = (on) => ({
    padding: "1px 7px",
    borderRadius: "5px",
    fontSize: "11px",
    cursor: toggling ? "not-allowed" : "pointer",
    border: "1px solid " + (on ? "var(--ui-green)" : "var(--ui-stroke-secondary)"),
    backgroundColor: on ? "color-mix(in srgb, var(--ui-green) 14%, transparent)" : "transparent",
    color: on ? "var(--ui-green)" : "var(--ui-text-tertiary)",
  });

  const iconButtonStyle = {
    border: "none",
    background: "transparent",
    cursor: "pointer",
    color: "var(--ui-text-tertiary)",
    padding: "2px 5px",
    fontSize: "12px",
    lineHeight: 1,
  };

  return jsxs("div", {
    "data-gemini-plan": "strip",
    style: {
      width: "100%",
      border: "1px solid var(--ui-stroke-secondary)",
      borderLeft: `3px solid ${spMeta.accent}`,
      borderRadius: "8px",
      backgroundColor: "var(--ui-bg-elevated)",
      color: "var(--ui-text-primary)",
      overflow: "hidden",
      marginBottom: "6px",
    },
    children: [
      jsxs("div", {
        style: {
          display: "flex",
          alignItems: "center",
          gap: "6px",
          padding: "5px 10px",
          fontSize: "12px",
          lineHeight: "1.35",
          flexWrap: "wrap",
        },
        children: [
          jsx(StatusDot, { tone: view.tone }, "dot"),
          jsx("span", { style: { fontWeight: 600 }, children: view.title }, "title"),
          jsx(Badge, {
            variant: view.stageVariant,
            size: "xs",
            children: view.stageLabel,
          }, "stage"),
          view.speakerText
            ? jsx("span", {
                "data-testid": "plan-speaker-pill",
                style: {
                  padding: "1px 7px",
                  borderRadius: "999px",
                  fontSize: "11px",
                  fontWeight: 500,
                  border: `1px solid ${spMeta.accent}`,
                  backgroundColor: spMeta.bg,
                  color: spMeta.accent,
                },
                children: view.speakerText,
              }, "speaker-pill")
            : null,
          view.routeText
            ? jsx("span", {
                style: {
                  fontSize: "11px",
                  color: "var(--ui-text-secondary)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  maxWidth: "240px",
                },
                children: view.routeText,
              }, "route")
            : null,
          jsx("div", { style: { flex: 1 } }, "spacer"),
          view.isNative
            ? jsx(Badge, { variant: "muted", size: "xs", children: "原生 AGY" }, "native-badge")
            : jsx("button", {
                type: "button",
                disabled: toggling,
                onClick: onToggleAutoPlan,
                "data-testid": "plan-auto-toggle",
                style: toggleStyle(view.autoOn),
                children: view.autoOn ? "● 自动 Plan：开" : "○ 自动 Plan：关",
              }, "toggle-btn"),
          !view.isNative
            ? jsx("span", {
                title: "交付成品必须经配对专家终审后才能交给你（不可关闭）",
                style: {
                  padding: "1px 7px",
                  borderRadius: "5px",
                  fontSize: "11px",
                  border: "1px solid var(--ui-green)",
                  backgroundColor: "color-mix(in srgb, var(--ui-green) 14%, transparent)",
                  color: "var(--ui-green)",
                },
                children: "终审：强制开启",
              }, "review-badge")
            : null,
          !view.isNative
            ? jsx("button", {
                type: "button",
                disabled: toggling,
                onClick: onTogglePlanFeedback,
                title: "专家蓝图先反馈给你确认（回复「继续」或提修改意见后才开工）",
                "data-testid": "plan-feedback-toggle",
                style: toggleStyle(view.feedbackOn),
                children: view.feedbackOn ? "● 计划反馈：开" : "○ 计划反馈：关",
              }, "feedback-btn")
            : null,
          jsx("button", {
            type: "button",
            onClick: onCollapseToggle,
            title: collapsed ? "展开计划" : "收起计划",
            "aria-label": collapsed ? "展开计划" : "收起计划",
            style: iconButtonStyle,
            children: collapsed ? "▸" : "▾",
          }, "collapse-btn"),
        ],
      }, "header"),
      collapsed
        ? null
        : jsxs("div", {
            style: {
              borderTop: "1px solid var(--ui-stroke-secondary)",
              padding: "6px 10px",
              display: "flex",
              flexDirection: "column",
              gap: "4px",
            },
            children: [
              error
                ? jsx(
                    "p",
                    {
                      style: { margin: 0, fontSize: "12px", color: "var(--ui-text-tertiary)" },
                      children: "读取原生计划失败：" + error,
                    },
                    "plan-error",
                  )
                : null,
              busy && !view.activePlan
                ? jsx(
                    "p",
                    {
                      style: { margin: 0, fontSize: "12px", color: "var(--ui-text-tertiary)" },
                      children: "正在读取本对话的计划状态…",
                    },
                    "plan-loading",
                  )
                : null,
              view.blockedReason
                ? jsx("p", {
                    style: { margin: 0, fontSize: "12px", color: "var(--ui-red, var(--ui-accent))" },
                    children: `阻塞说明：${view.blockedReason}`,
                  }, "plan-blocked")
                : null,
              view.streamActive
                ? jsx(StreamProgressPane, { streamInfo: view.streamInfo }, "plan-stream")
                : null,
              !view.streamActive && view.activePlan
                ? jsxs("div", {
                    style: { display: "flex", flexDirection: "column", gap: "4px" },
                    children: [
                      view.handbackText
                        ? jsx(HandbackNote, { reason: view.handbackText }, "plan-handback")
                        : null,
                      jsx(
                        "p",
                        {
                          style: {
                            margin: 0,
                            fontSize: "11px",
                            color: "var(--ui-text-tertiary)",
                          },
                          children: view.provenance,
                        },
                        "plan-source",
                      ),
                      jsx(PlanBody, { plan: view.activePlan }, "plan-body"),
                    ],
                  }, "plan-content")
                : null,
              !view.activePlan && !busy && view.handbackText
                ? jsx(HandbackNote, { reason: view.handbackText }, "plan-handback-only")
                : null,
              !view.activePlan && !busy && !error && view.emptyText
                ? jsx(
                    "p",
                    {
                      style: { margin: 0, fontSize: "12px", color: "var(--ui-text-tertiary)" },
                      children: view.emptyText,
                    },
                    "plan-empty",
                  )
                : null,
            ],
          }, "body"),
    ],
  });
}

function applyPlanStatePayload(targetKey, payload) {
  if (!payload || typeof payload !== "object") return;
  const clean = { ...payload };
  delete clean.ok;
  const prevMap = $phaseByKey.get();
  $phaseByKey.set({
    ...prevMap,
    [targetKey]: {
      ...(prevMap[targetKey] || {}),
      ...clean,
      loaded: true,
      loading: false,
      unavailable: false,
    },
  });
  if (typeof clean.active_plan === "string" && clean.active_plan.trim()) {
    const incoming = clean.active_plan.trim();
    const pMap = $plans.get();
    const curPlan = pMap[targetKey] || {};
    const keepLivePlan = Boolean(curPlan.source === "live" && curPlan.plan && curPlan.plan.startsWith(incoming));
    if (curPlan.engine !== "native_agy" && !keepLivePlan) {
      $plans.set({
        ...pMap,
        [targetKey]: {
          ...curPlan,
          plan: incoming,
          engine: curPlan.engine || clean.engine || "plan_phases",
          source: "state",
          updatedAt: Date.now(),
          loading: Boolean(curPlan.loading),
        },
      });
    }
  }
}

function InlinePlanPhaseCard({ attrs, directiveSessionId }) {
  const a = attrs && typeof attrs === "object" ? attrs : {};
  const session = useComposerSession();
  const profile = useValue(safeAtom(host?.state?.profile, EMPTY_STR_ATOM));
  const connectionId = useValue(safeAtom(host?.state?.connectionId, EMPTY_STR_ATOM));
  const expMap = useValue($cardExpanded);

  if (a.kind === "handoff") {
    const fromMeta = roleMeta(a.from_role || "planning");
    const toMeta = roleMeta(a.to_role || "execution");
    return jsxs("div", {
      "data-testid": "plan-handoff-divider",
      style: {
        display: "flex",
        alignItems: "center",
        gap: "8px",
        padding: "4px 10px",
        borderRadius: "6px",
        border: "1px solid var(--ui-stroke-secondary)",
        backgroundColor: "var(--ui-bg-elevated)",
        fontSize: "11px",
        flexWrap: "wrap",
      },
      children: [
        jsx("span", { style: { color: fromMeta.accent, fontWeight: 600 }, children: `${fromMeta.icon} ${fromMeta.label} · ${a.from_model || "规划"}` }, "from"),
        jsx("span", { style: { color: "var(--ui-text-tertiary)" }, children: "──▶" }, "arrow"),
        jsx("span", { style: { color: toMeta.accent, fontWeight: 600 }, children: `${toMeta.icon} ${toMeta.label} · ${a.to_model || "执行"}` }, "to"),
        a.reason ? jsx("span", { style: { color: "var(--ui-text-tertiary)", marginLeft: "auto" }, children: a.reason }, "reason") : null,
      ],
    }, "handoff-card");
  }

  const isBlocked = a.status === "blocked" || a.status === "error";
  const role = isBlocked ? "blocked" : (a.role || (a.kind === "review" ? "review" : "planning"));
  const meta = roleMeta(role);
  const planId = String(a.plan_id || "");
  const parts = sessionPartsOf(session, profile, connectionId);
  const cardKey = `${parts.key || "card"}::${planId || a.model || a.kind}`;
  const expState = expMap[cardKey] || {};
  const truncated = a.truncated === "1";
  const showFull = Boolean(expState.expanded && expState.fullBody);
  const bodyText = showFull ? expState.fullBody : String(a.excerpt || "");

  const onToggleFull = () => {
    if (expState.loading) return;
    if (expState.fullBody) {
      $cardExpanded.set({ ...$cardExpanded.get(), [cardKey]: { ...expState, expanded: !expState.expanded } });
      return;
    }
    if (!planId || !host?.request) return;
    $cardExpanded.set({ ...$cardExpanded.get(), [cardKey]: { loading: true, expanded: false } });
    Promise.resolve(
      host.request(RPC_CARD_BODY, {
        plan_id: planId,
        session_id: directiveSessionId || parts.storedSessionId || parts.sessionId || "",
        runtime_session_id: parts.sessionId || "",
      }),
    )
      .then((res) => {
        const full = res && typeof res.body === "string" && res.body ? res.body : "";
        $cardExpanded.set({
          ...$cardExpanded.get(),
          [cardKey]: { loading: false, expanded: Boolean(full), fullBody: full },
        });
      })
      .catch((err) => {
        $cardExpanded.set({
          ...$cardExpanded.get(),
          [cardKey]: { loading: false, expanded: false, error: err && err.message ? err.message : String(err) },
        });
      });
  };

  return jsxs("div", {
    "data-testid": "plan-phase-card",
    style: {
      width: "100%",
      border: "1px solid var(--ui-stroke-secondary)",
      borderLeft: `3px solid ${meta.accent}`,
      borderRadius: "8px",
      backgroundColor: "var(--ui-bg-elevated)",
      padding: "7px 10px",
      display: "flex",
      flexDirection: "column",
      gap: "5px",
    },
    children: [
      jsxs("div", {
        style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", fontSize: "12px" },
        children: [
          jsx("span", {
            style: {
              padding: "1px 7px",
              borderRadius: "999px",
              fontSize: "11px",
              fontWeight: 600,
              border: `1px solid ${meta.accent}`,
              backgroundColor: meta.bg,
              color: meta.accent,
            },
            children: `${meta.icon} ${meta.label} · ${shortModelLabel(a.model) || a.provider || "专家"}`,
          }, "card-role"),
          a.verdict || a.status
            ? jsx(Badge, { variant: isBlocked ? "muted" : "default", size: "xs", children: a.verdict || a.status }, "card-status")
            : null,
          a.elapsed_s
            ? jsx("span", { style: { fontSize: "11px", color: "var(--ui-text-tertiary)", marginLeft: "auto" }, children: `${a.elapsed_s}s · 工具 ${a.tools_n || "0"} 次` }, "card-meta")
            : null,
        ],
      }, "card-header"),
      bodyText
        ? jsx("div", {
            style: { fontSize: "12px", lineHeight: 1.45, maxHeight: showFull ? "none" : "240px", overflowY: "auto" },
            children: jsx(Streamdown, { children: bodyText }),
          }, "card-body")
        : null,
      truncated && planId
        ? jsx("button", {
            type: "button",
            onClick: onToggleFull,
            "data-testid": "plan-card-expand",
            style: {
              alignSelf: "flex-start",
              border: "none",
              background: "transparent",
              cursor: "pointer",
              color: "var(--ui-accent)",
              padding: 0,
              fontSize: "11px",
            },
            children: expState.loading ? "加载全文中…" : (showFull ? "收起完整正文" : "展开完整正文"),
          }, "card-expand")
        : null,
    ],
  }, "phase-card");
}

async function hydratePhaseState(parts, workerModel) {
  const prevMap = $phaseByKey.get();
  const prev = prevMap[parts.key] || {};
  if (prev.loading) return;
  $phaseByKey.set({
    ...prevMap,
    [parts.key]: {
      ...prev,
      loading: true,
      lastWorkerModel: workerModel || "",
    },
  });
  try {
    const res = await host.request(RPC_PLAN_STATE, {
      session_id: parts.storedSessionId || parts.sessionId || "",
      runtime_session_id: parts.sessionId || "",
      worker_model: workerModel || "",
    });
    if (res && typeof res === "object") {
      applyPlanStatePayload(parts.key, res);
      return;
    }
  } catch (err) {
    // RPC absent in minimal offline fixtures; mark loaded cleanly without failing transcript restore.
  }
  const latestMap = $phaseByKey.get();
  $phaseByKey.set({
    ...latestMap,
    [parts.key]: {
      ...(latestMap[parts.key] || {}),
      loading: false,
      loaded: true,
      unavailable: true,
    },
  });
}

async function restoreFromTranscript(key) {
  const parts = String(key).split("::");
  const profile = parts[1] || "";
  const sessionId = parts[2] || "";
  if (!sessionId || sessionId === DRAFT_SESSION) return;
  const current = $plans.get()[key];
  if (current && (current.plan || current.loading)) return;
  $plans.set({ ...$plans.get(), [key]: { ...(current || {}), loading: true } });

  try {
    let cursor;
    let newest = null;
    for (let page = 0; page < TRANSCRIPT_MAX_PAGES; page += 1) {
      const params = { session_id: sessionId, profile: profile || undefined, limit: TRANSCRIPT_PAGE, order: "latest" };
      if (cursor) params.cursor = cursor;
      const result = await host.request("session.transcript", params);
      const rows = Array.isArray(result && result.rows) ? result.rows : [];
      if (!newest) {
        for (const row of rows) {
          if (row && (row.name === NATIVE_PLAN_TOOL || row.name === PHASES_PLAN_TOOL)) {
            const plan = planTextOf(row.args);
            if (plan) {
              newest = {
                plan,
                rowId: row.row_id,
                engine: row.name === NATIVE_PLAN_TOOL ? "native_agy" : "plan_phases",
              };
              break;
            }
          }
        }
      }
      if (!newest) {
        for (const row of rows) {
          if (row && (row.name === NATIVE_HANDBACK_TOOL || row.name === PHASES_HANDBACK_TOOL)) {
            const reason = handbackReasonOf(row.args);
            if (reason) {
              const existing = $plans.get()[key] || {};
              if (!existing.handback) {
                $plans.set({
                  ...$plans.get(),
                  [key]: {
                    ...existing,
                    handback: reason,
                    engine: existing.engine || (row.name === NATIVE_HANDBACK_TOOL ? "native_agy" : "plan_phases"),
                    source: existing.source || "history",
                  },
                });
              }
              break;
            }
          }
        }
      }
      if (newest || !result || !result.next_cursor || result.next_cursor === cursor) break;
      cursor = result.next_cursor;
    }
    const prev = $plans.get()[key] || {};
    if (newest) {
      $plans.set({
        ...$plans.get(),
        [key]: {
          ...prev,
          plan: newest.plan,
          engine: prev.source === "live" && prev.engine ? prev.engine : newest.engine,
          updatedAt: Date.now(),
          source: prev.source === "live" ? "live" : "history",
          loading: false,
        },
      });
      $error.set({ ...$error.get(), [key]: null });
    } else {
      $plans.set({ ...$plans.get(), [key]: { ...prev, plan: null, updatedAt: Date.now(), source: "history", loading: false } });
    }
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    $plans.set({ ...$plans.get(), [key]: { ...($plans.get()[key] || {}), loading: false } });
    $error.set({ ...$error.get(), [key]: message });
  }
}

function RestoreTrigger() {
  const session = useComposerSession();
  const profile = useValue(safeAtom(host?.state?.profile, EMPTY_STR_ATOM));
  const connectionId = useValue(safeAtom(host?.state?.connectionId, EMPTY_STR_ATOM));
  const globalModel = useValue(safeAtom(host?.state?.model, EMPTY_STR_ATOM));
  const plans = useValue($plans);
  const phaseMap = useValue($phaseByKey);

  const parts = sessionPartsOf(session, profile, connectionId);
  const entry = parts.key ? plans[parts.key] : null;
  const alreadyTranscript = entry && (entry.plan !== undefined || entry.loading);
  if (!parts.isDraft && parts.key && !alreadyTranscript) {
    restoreFromTranscript(parts.key);
  }

  const phaseEntry = parts.key ? phaseMap[parts.key] : null;
  const draftModelChanged =
    parts.isDraft && phaseEntry && !phaseEntry.loading && (phaseEntry.lastWorkerModel || "") !== (globalModel || "");
  if (parts.key && (!phaseEntry || (!phaseEntry.loaded && !phaseEntry.loading) || draftModelChanged)) {
    hydratePhaseState(parts, globalModel);
  }
  return null;
}

export default {
  id: ID,
  name: "Gemini Plan",
  register(ctx) {
    storage = ctx.storage || null;

    try {
      const savedCollapsed = storage ? storage.get("collapsed") : undefined;
      if (typeof savedCollapsed === "boolean") $collapsed.set(savedCollapsed);
    } catch (err) {
      // Ignore a missing/failed read.
    }

    ctx.onDispose(
      host.onEvent("tool.start", (event) => {
        const fact = readPlanToolEvent(event);
        if (!fact) return;
        const prev = $plans.get()[fact.scope.key] || {};
        if (fact.kind === "plan") {
          $plans.set({
            ...$plans.get(),
            [fact.scope.key]: {
              ...prev,
              plan: fact.plan,
              handback: null,
              engine: fact.engine,
              updatedAt: Date.now(),
              source: "live",
              loading: false,
            },
          });
          if (fact.engine === "native_agy") {
            $nativeSpeakerByKey.set({ ...$nativeSpeakerByKey.get(), [fact.scope.key]: "execution" });
          }
          $error.set({ ...$error.get(), [fact.scope.key]: null });
        } else {
          $plans.set({
            ...$plans.get(),
            [fact.scope.key]: {
              ...prev,
              handback: fact.reason,
              engine: prev.engine || fact.engine,
              source: prev.source || "live",
            },
          });
          if (fact.engine === "native_agy") {
            $nativeSpeakerByKey.set({ ...$nativeSpeakerByKey.get(), [fact.scope.key]: "planning" });
          }
        }
      }),
    );

    ctx.onDispose(
      host.onEvent("tool.complete", (event) => {
        const fact = readPlanToolEvent(event);
        if (!fact) return;
        const prev = $plans.get()[fact.scope.key] || {};
        if (fact.kind === "plan" && prev.source !== "live") {
          const current = prev.plan;
          if (current !== fact.plan) {
            $plans.set({
              ...$plans.get(),
              [fact.scope.key]: {
                ...prev,
                plan: fact.plan,
                handback: null,
                engine: fact.engine,
                updatedAt: Date.now(),
                source: "live",
                loading: false,
              },
            });
            $error.set({ ...$error.get(), [fact.scope.key]: null });
          }
        }
      }),
    );

    ctx.onDispose(
      host.onEvent("notification.show", (event) => {
        const payload = event && event.payload ? event.payload : event;
        const mode = isAgyModeNotice(payload);
        if (!mode) return;
        const scope = scopeKeyOf(event);
        const prev = $plans.get()[scope.key] || {};
        if (!prev.plan && !prev.handback && !prev.mode) {
          $plans.set({ ...$plans.get(), [scope.key]: { ...prev, mode, engine: "native_agy", source: prev.source || "notice" } });
        }
        if (String(mode).toLowerCase().includes("plan")) {
          $nativeSpeakerByKey.set({ ...$nativeSpeakerByKey.get(), [scope.key]: "planning" });
        }
      }),
    );

    ctx.onDispose(
      host.onEvent(LIVE_PLAN_EVENT, (event) => {
        const payload = event && event.payload ? event.payload : event;
        if (!payload || typeof payload !== "object") return;
        const sid = String((event && event.session_id) || payload.session_id || "").trim();
        const prevMap = $phaseByKey.get();
        if (sid) {
          let matched = false;
          for (const key of Object.keys(prevMap)) {
            if (key.endsWith(`::${sid}`)) {
              applyPlanStatePayload(key, payload);
              matched = true;
            }
          }
          if (!matched) {
            const scope = scopeKeyOf({ ...event, session_id: sid });
            applyPlanStatePayload(scope.key, payload);
          }
          return;
        }
        // Global broadcast (e.g. from rpc_toggle): sync auto_plan & clear stale flags to trigger re-hydration
        const nextMap = {};
        for (const [k, v] of Object.entries(prevMap)) {
          nextMap[k] = {
            ...v,
            ...(typeof payload.auto_plan === "boolean" ? { auto_plan: payload.auto_plan } : {}),
            ...(typeof payload.unready_reason === "string" ? { unready_reason: payload.unready_reason } : {}),
            loaded: false,
          };
        }
        $phaseByKey.set(nextMap);
      }),
    );

    ctx.onDispose(
      host.onEvent(LIVE_STREAM_EVENT, (event) => {
        const payload = event && event.payload ? event.payload : event;
        if (!payload || typeof payload !== "object") return;
        const sid = String((event && event.session_id) || payload.session_id || "").trim();
        if (!sid) return;
        const prevMap = $streamByKey.get();
        let matched = false;
        const nextMap = { ...prevMap };
        for (const key of Object.keys(prevMap)) {
          if (key.endsWith(`::${sid}`)) {
            nextMap[key] = payload;
            matched = true;
          }
        }
        if (!matched) {
          const scope = scopeKeyOf({ ...event, session_id: sid });
          nextMap[scope.key] = payload;
        }
        $streamByKey.set(nextMap);
      }),
    );

    ctx.onDispose(
      host.onEvent(LIVE_EXPERT_EVENT, () => {
        const prevMap = $phaseByKey.get();
        const nextMap = {};
        for (const [k, v] of Object.entries(prevMap)) {
          nextMap[k] = { ...v, loaded: false };
        }
        $phaseByKey.set(nextMap);
      }),
    );

    ctx.register({
      id: "strip-top",
      area: "composer.top",
      order: 25,
      render: () => jsx(UnifiedPlanStrip, {}),
    });

    ctx.register({
      id: "strip-restore",
      area: "composer.top",
      order: 26,
      render: () => jsx(RestoreTrigger, {}),
    });

    if (typeof TRANSCRIPT_DIRECTIVE_AREA === "string") {
      ctx.register({
        id: "plan-phase-card",
        area: TRANSCRIPT_DIRECTIVE_AREA,
        data: {
          name: DIRECTIVE_NAME,
          render: ({ attrs, sessionId }) => jsx(InlinePlanPhaseCard, { attrs, directiveSessionId: sessionId }),
        },
      });
    }
  },
};
