import { getRuntimeStatus } from "./runtime";
import {
  getMetrics,
  type MemoryMetrics,
  type CpuMetrics,
  type RequestMetrics,
  type ErrorMetrics,
} from "./metrics";
import { getFreezeStatus, type FreezeStatus } from "./freezeDetector";
import { getCrashStatus } from "./crashDetector";
import { getLatestSnapshot } from "./snapshots";
import { getTimelineSize } from "./timeline";
import { getEventStats } from "./eventBus";
import { getWatchdogStatus } from "./watchdog";
import { getRestartSupervisorStatus } from "./restartSupervisor";
import { getPluginSandboxStatus } from "./pluginSandbox";
import { getRuntimeStatePersistenceStatus, isRuntimeStateStale } from "./runtimeState";
import { getRecoveryTrackingStatus } from "./recoveryTracker";
import { getHardeningStatus } from "./hardening";
import { getSecureConfigStatus } from "./secureConfig";
import { getTaskQueueStatus } from "./taskQueue";
import { getTaskEvaluationStatus } from "./taskEvaluation";
import { getTaskPolicyStatus } from "./taskPolicy";
import { getTaskPersistenceStatus } from "./taskPersistence";
import { getQueueOrchestrationStatus, isQueueOrchestratorOperational } from "./queueOrchestrator";
import { getTaskLifecycleStatus } from "./taskLifecycle";
import { getRuntimeSnapshotStatus } from "./runtimeSnapshot";
import { getRuntimeEventBusStatus } from "./runtimeEventBus";
import { getCommandGatewayStatus } from "./commandGateway";
import { getRuntimeStateRegistryStatus } from "./runtimeStateRegistry";
import { getPersistentStoreStatus } from "./persistentStore";
import { getRuntimeDependencyGraphStatus } from "./runtimeDependencyGraph";
import { getCapabilityMatrixStatus } from "./runtimeCapabilityMatrix";
import { getBaselineStatus } from "./baseline";
import { getIdentityAccessStatus } from "./identityAccess";
import { getAccessEnforcementStatus } from "./accessEnforcement";
import { getAuditLogStatus } from "./auditLog";
import { getSessionContextStatus } from "./sessionContext";
import { getLifecycleLedgerStatus } from "./requestLifecycleLedger";
import { getProjectRegistryStatus } from "./projectRegistry";
import { getWidgetRegistryHealthStatus } from "./widgetRegistryHealth";
import { logger } from "../lib/logger";

function failCheck(name: string, label: string, err: unknown): Check {
  logger.warn({ check: name, err: String(err) }, `Health check failed: ${label}`);
  return { name, status: "fail", detail: `${label} internal error` };
}

export type HealthStatus = "healthy" | "degraded" | "unhealthy";
export type CheckStatus = "pass" | "warn" | "fail";

export interface Check {
  name: string;
  status: CheckStatus;
  detail: string;
}

export interface FullHealthReport {
  status: HealthStatus;
  state: string;
  uptimeMs: number;
  memory: MemoryMetrics;
  cpu: CpuMetrics;
  requests: RequestMetrics;
  errors: ErrorMetrics;
  checks: Check[];
  timestamp: string;
}

function runChecks(
  state: string,
  memory: MemoryMetrics,
  cpu: CpuMetrics,
  requests: RequestMetrics,
  errors: ErrorMetrics,
): Check[] {
  const checks: Check[] = [];

  checks.push({
    name: "runtime_state",
    status: state === "ready" ? "pass" : "fail",
    detail: `Runtime state is "${state}"`,
  });

  const memOk = typeof memory.rss === "number" && memory.rss > 0;
  checks.push({
    name: "memory",
    status: memOk ? "pass" : "fail",
    detail: memOk
      ? `RSS ${Math.round(memory.rss / 1024 / 1024)} MB, heap ${Math.round(memory.heapUsed / 1024 / 1024)} MB`
      : "Memory data unavailable",
  });

  const cpuOk = typeof cpu.userMs === "number" && typeof cpu.systemMs === "number";
  checks.push({
    name: "cpu",
    status: cpuOk ? "pass" : "fail",
    detail: cpuOk
      ? `User ${cpu.userMs}ms, system ${cpu.systemMs}ms`
      : "CPU data unavailable",
  });

  const countersOk = typeof requests.total === "number" && typeof errors.total === "number";
  checks.push({
    name: "metrics_counters",
    status: countersOk ? "pass" : "fail",
    detail: countersOk
      ? `${requests.total} requests, ${errors.total} errors tracked`
      : "Metrics counters unavailable",
  });

  const errorTotal = errors.total;
  checks.push({
    name: "error_count",
    status: errorTotal === 0 ? "pass" : errorTotal < 10 ? "warn" : "fail",
    detail: `${errorTotal} handler error${errorTotal === 1 ? "" : "s"} recorded`,
  });

  const freeze = getFreezeStatus();
  const freezeCheckStatus: CheckStatus =
    freeze.status === "normal" ? "pass" : freeze.status === "warning" ? "warn" : "fail";
  checks.push({
    name: "event_loop",
    status: freezeCheckStatus,
    detail:
      freeze.lastCheckAt === null
        ? "Detector not yet started"
        : `Lag ${freeze.lastLagMs}ms, max ${freeze.maxLagMs}ms, freezes ${freeze.freezeCount}`,
  });

  const crash = getCrashStatus();
  const crashCheckStatus: CheckStatus =
    crash.status === "stable" ? "pass" : crash.status === "warning" ? "warn" : "fail";
  checks.push({
    name: "crash_detection",
    status: crashCheckStatus,
    detail:
      crash.status === "stable"
        ? "No crashes or warnings detected"
        : crash.status === "warning"
          ? `${crash.warningCount} process warning${crash.warningCount === 1 ? "" : "s"} recorded`
          : `${crash.crashCount} crash${crash.crashCount === 1 ? "" : "es"} — last: ${crash.lastCrashType}`,
  });

  const latestSnap = getLatestSnapshot();
  checks.push({
    name: "snapshot_system",
    status: latestSnap !== null ? "pass" : "warn",
    detail:
      latestSnap !== null
        ? `Latest snapshot at ${latestSnap.createdAt} (reason: ${latestSnap.reason})`
        : "No snapshot exists yet",
  });

  let timelineCheck: Check;
  try {
    const timelineSize = getTimelineSize();
    timelineCheck = {
      name: "timeline",
      status: timelineSize > 150 ? "warn" : "pass",
      detail:
        timelineSize > 150
          ? `Timeline at ${timelineSize}/200 events (near limit)`
          : `Timeline operational, ${timelineSize} events recorded`,
    };
  } catch (err) {
    timelineCheck = failCheck("timeline", "Timeline", err);
  }
  checks.push(timelineCheck);

  let eventBusCheck: Check;
  try {
    const stats = getEventStats();
    eventBusCheck = {
      name: "event_bus",
      status: stats.activeSubscriptions > 50 ? "warn" : "pass",
      detail:
        stats.activeSubscriptions > 50
          ? `Event bus overloaded: ${stats.activeSubscriptions} active subscriptions`
          : `Event bus operational, ${stats.totalEmitted} events emitted`,
    };
  } catch (err) {
    eventBusCheck = failCheck("event_bus", "Event bus", err);
  }
  checks.push(eventBusCheck);

  let watchdogCheck: Check;
  try {
    const wd = getWatchdogStatus();
    watchdogCheck = {
      name: "watchdog",
      status: wd.status === "healthy" ? "pass" : wd.status === "degraded" ? "warn" : "fail",
      detail:
        wd.status === "healthy"
          ? `Watchdog operational, ${wd.degradedCount} degraded observations`
          : `Watchdog degraded: ${wd.degradedCount} observations, ${wd.missedHealthChecks} missed checks`,
    };
  } catch (err) {
    watchdogCheck = failCheck("watchdog", "Watchdog", err);
  }
  checks.push(watchdogCheck);

  let restartSupervisorCheck: Check;
  try {
    const rs = getRestartSupervisorStatus();
    restartSupervisorCheck = {
      name: "restart_supervisor",
      status: rs.restartRecommended ? "warn" : "pass",
      detail: rs.restartRecommended
        ? `Restart recommended (blocked): ${rs.recommendationReason}`
        : `No restart needed, ${rs.recommendationCount} total recommendations`,
    };
  } catch (err) {
    restartSupervisorCheck = failCheck("restart_supervisor", "Restart supervisor", err);
  }
  checks.push(restartSupervisorCheck);

  let pluginSandboxCheck: Check;
  try {
    const ps = getPluginSandboxStatus();
    pluginSandboxCheck = {
      name: "plugin_sandbox",
      status: "pass",
      detail: `Sandbox operational, ${ps.registeredPluginCount} plugin(s) registered, all permissions denied`,
    };
  } catch (err) {
    pluginSandboxCheck = failCheck("plugin_sandbox", "Plugin sandbox", err);
  }
  checks.push(pluginSandboxCheck);

  let runtimeStateCheck: Check;
  try {
    const rs = getRuntimeStatePersistenceStatus();
    const stale = isRuntimeStateStale();
    runtimeStateCheck = {
      name: "runtime_state_persistence",
      status: stale ? "warn" : "pass",
      detail: stale
        ? `Runtime state persistence stale — last saved: ${rs.lastSavedAt ?? "never"}`
        : `Runtime state persisted ${rs.saveCount} time(s), last at ${rs.lastSavedAt}`,
    };
  } catch (err) {
    runtimeStateCheck = failCheck("runtime_state_persistence", "Runtime state persistence", err);
  }
  checks.push(runtimeStateCheck);

  let recoveryTrackerCheck: Check;
  try {
    const rt = getRecoveryTrackingStatus();
    recoveryTrackerCheck = {
      name: "recovery_tracker",
      status: rt.activeObservationCount > 0 ? "warn" : "pass",
      detail:
        rt.activeObservationCount > 0
          ? `${rt.activeObservationCount} active recovery condition(s): ${Object.entries(rt.severitySummary).filter(([, v]) => v > 0).map(([k, v]) => `${v} ${k}`).join(", ")}`
          : `No active recovery conditions, ${rt.totalTrackedConditions} total tracked`,
    };
  } catch (err) {
    recoveryTrackerCheck = failCheck("recovery_tracker", "Recovery tracker", err);
  }
  checks.push(recoveryTrackerCheck);

  let hardeningCheck: Check;
  try {
    const h = getHardeningStatus();
    hardeningCheck = {
      name: "hardening",
      status: h.status === "warning" ? "warn" : "pass",
      detail:
        h.status === "clean"
          ? "No violations recorded"
          : h.status === "hardened"
            ? `Hardened — ${h.blockedCount} blocked, ${h.warningCount} warning(s), last: ${h.lastViolationType}`
            : `${h.warningCount} warning(s) recorded, last: ${h.lastViolationType}`,
    };
  } catch (err) {
    hardeningCheck = failCheck("hardening", "Hardening", err);
  }
  checks.push(hardeningCheck);

  let secureConfigCheck: Check;
  try {
    const sc = getSecureConfigStatus();
    secureConfigCheck = {
      name: "secure_config",
      status: sc.status === "unsafe" ? "fail" : sc.status === "degraded" ? "warn" : "pass",
      detail:
        sc.status === "safe"
          ? `Config safe — env: ${sc.env}, ${Object.keys(sc.safeConfigSummary).length} key(s) present`
          : sc.status === "degraded"
            ? `Config degraded — ${sc.warnings.length} warning(s): ${sc.warnings[0]}`
            : `Config unsafe — ${sc.missingCount} required key(s) missing`,
    };
  } catch (err) {
    secureConfigCheck = failCheck("secure_config", "Secure config", err);
  }
  checks.push(secureConfigCheck);

  let taskQueueCheck: Check;
  try {
    const tq = getTaskQueueStatus();
    taskQueueCheck = {
      name: "task_queue",
      status: tq.blockedTasks > 0 ? "warn" : "pass",
      detail:
        tq.totalTasks === 0
          ? `Task queue operational — no tasks, execution blocked: ${tq.executionBlocked}`
          : tq.blockedTasks > 0
            ? `${tq.blockedTasks} blocked task(s), ${tq.queuedTasks} queued, execution blocked: ${tq.executionBlocked}`
            : `${tq.queuedTasks} queued task(s), execution blocked: ${tq.executionBlocked}`,
    };
  } catch (err) {
    taskQueueCheck = failCheck("task_queue", "Task queue", err);
  }
  checks.push(taskQueueCheck);

  let taskEvalCheck: Check;
  try {
    const te = getTaskEvaluationStatus();
    taskEvalCheck = {
      name: "task_evaluation",
      status: te.warningTasks > 0 ? "warn" : "pass",
      detail:
        te.totalEvaluations === 0
          ? `Task evaluation operational — no evaluations yet, execution blocked: ${te.executionStillBlocked}`
          : te.warningTasks > 0
            ? `${te.warningTasks} warning task(s), ${te.approvedTasks} approved, ${te.blockedTasks} blocked, execution blocked: ${te.executionStillBlocked}`
            : `${te.totalEvaluations} evaluated — ${te.approvedTasks} approved, ${te.blockedTasks} blocked, execution blocked: ${te.executionStillBlocked}`,
    };
  } catch (err) {
    taskEvalCheck = failCheck("task_evaluation", "Task evaluation", err);
  }
  checks.push(taskEvalCheck);

  let taskPolicyCheck: Check;
  try {
    const tp = getTaskPolicyStatus();
    const hasDecisions = tp.blockedCount > 0 || tp.approvalRequiredCount > 0;
    taskPolicyCheck = {
      name: "task_policy",
      status: hasDecisions ? "warn" : "pass",
      detail:
        tp.totalPolicyEvaluations === 0
          ? `Task policy engine operational — ${tp.totalPolicyEvaluations === 0 ? "no evaluations yet" : `${tp.totalPolicyEvaluations} evaluated`}, execution blocked: ${tp.executionBlocked}`
          : hasDecisions
            ? `${tp.blockedCount} blocked, ${tp.approvalRequiredCount} approval-required, ${tp.allowedCount} allowed, execution blocked: ${tp.executionBlocked}`
            : `${tp.totalPolicyEvaluations} evaluated — ${tp.allowedCount} allowed, ${tp.warningCount} warned, execution blocked: ${tp.executionBlocked}`,
    };
  } catch (err) {
    taskPolicyCheck = failCheck("task_policy", "Task policy engine", err);
  }
  checks.push(taskPolicyCheck);

  let taskPersistenceCheck: Check;
  try {
    const tp = getTaskPersistenceStatus();
    const isStale = tp.lastSavedAt === null && tp.persistedTaskCount === 0;
    taskPersistenceCheck = {
      name: "task_persistence",
      status: !tp.operational ? "fail" : isStale ? "warn" : "pass",
      detail: !tp.operational
        ? `Task persistence not yet operational`
        : isStale
          ? `Task persistence operational — no tasks saved yet, execution blocked: ${tp.executionBlocked}`
          : `${tp.persistedTaskCount} task(s) persisted, last saved: ${tp.lastSavedAt}, execution blocked: ${tp.executionBlocked}`,
    };
  } catch (err) {
    taskPersistenceCheck = failCheck("task_persistence", "Task persistence", err);
  }
  checks.push(taskPersistenceCheck);

  let queueOrchestratorCheck: Check;
  try {
    const operational = isQueueOrchestratorOperational();
    const qo = getQueueOrchestrationStatus();
    const needsAttention = qo.blockedCount > 0 || qo.approvalRequiredCount > 0;
    queueOrchestratorCheck = {
      name: "queue_orchestration",
      status: !operational ? "fail" : needsAttention ? "warn" : "pass",
      detail: !operational
        ? "Queue orchestrator not yet initialized"
        : needsAttention
          ? `${qo.blockedCount} blocked, ${qo.approvalRequiredCount} approval-required, ${qo.readyCount} ready, execution blocked: ${qo.executionBlocked}`
          : `${qo.totalQueued} task(s) in plan, ${qo.readyCount} ready, orchestration mode: ${qo.orchestrationMode}`,
    };
  } catch (err) {
    queueOrchestratorCheck = failCheck("queue_orchestration", "Queue orchestrator", err);
  }
  checks.push(queueOrchestratorCheck);

  let taskLifecycleCheck: Check;
  try {
    const tl = getTaskLifecycleStatus();
    taskLifecycleCheck = {
      name: "task_lifecycle",
      status: !tl.operational ? "fail" : tl.rejectedTransitions > 0 ? "warn" : "pass",
      detail: !tl.operational
        ? "Task lifecycle state machine not yet initialized"
        : tl.rejectedTransitions > 0
          ? `${tl.rejectedTransitions} rejected transition(s), ${tl.allowedTransitions} allowed, ${tl.trackedTaskCount} task(s) tracked, execution blocked: ${tl.executionBlocked}`
          : `${tl.trackedTaskCount} task(s) tracked, ${tl.allowedTransitions} transition(s) recorded, execution blocked: ${tl.executionBlocked}`,
    };
  } catch (err) {
    taskLifecycleCheck = failCheck("task_lifecycle", "Task lifecycle", err);
  }
  checks.push(taskLifecycleCheck);

  let runtimeSnapshotCheck: Check;
  try {
    const rs = getRuntimeSnapshotStatus();
    runtimeSnapshotCheck = {
      name: "runtime_snapshot",
      status: !rs.operational
        ? "fail"
        : rs.retentionNearLimit
          ? "warn"
          : "pass",
      detail: !rs.operational
        ? "Runtime snapshot system not yet initialized"
        : rs.retentionNearLimit
          ? `Retention near limit: ${rs.activeSnapshotCount}/${rs.maxActiveSnapshots} active snapshots, ${rs.archivedSnapshotCount} archived`
          : `${rs.activeSnapshotCount} active snapshot(s), ${rs.archivedSnapshotCount} archived, last: ${rs.lastSnapshotReason ?? "none"}`,
    };
  } catch (err) {
    runtimeSnapshotCheck = failCheck("runtime_snapshot", "Runtime snapshot system", err);
  }
  checks.push(runtimeSnapshotCheck);

  let runtimeEventBusCheck: Check;
  try {
    const reb = getRuntimeEventBusStatus();
    runtimeEventBusCheck = {
      name: "runtime_event_bus",
      status: !reb.operational
        ? "fail"
        : reb.dispatchFailures > 0
          ? "warn"
          : reb.retentionNearLimit
            ? "warn"
            : "pass",
      detail: !reb.operational
        ? "Runtime event bus not yet initialized"
        : reb.dispatchFailures > 0
          ? `Dispatch failure(s) detected: ${reb.dispatchFailures}, ${reb.totalEmitted} events emitted`
          : reb.retentionNearLimit
            ? `Event retention near limit: ${reb.retainedEventCount}/${reb.maxRetainedEvents} events retained`
            : `Runtime event bus operational, ${reb.totalEmitted} events emitted, ${reb.activeSubscriberCount} subscriber(s)`,
    };
  } catch (err) {
    runtimeEventBusCheck = failCheck("runtime_event_bus", "Runtime event bus", err);
  }
  checks.push(runtimeEventBusCheck);

  let commandGatewayCheck: Check;
  try {
    const cg = getCommandGatewayStatus();
    commandGatewayCheck = {
      name: "command_gateway",
      status: !cg.operational
        ? "fail"
        : cg.hasBlockedOrPendingApproval
          ? "warn"
          : "pass",
      detail: !cg.operational
        ? "Command gateway not yet initialized"
        : cg.hasBlockedOrPendingApproval
          ? `Command gateway active — ${cg.totalBlocked} blocked, ${cg.totalApprovalRequired} pending approval, ${cg.totalEvaluated} evaluated`
          : `Command gateway operational — ${cg.totalReceived} received, ${cg.totalEvaluated} evaluated, no blocked commands`,
    };
  } catch (err) {
    commandGatewayCheck = failCheck("command_gateway", "Command gateway", err);
  }
  checks.push(commandGatewayCheck);

  let runtimeStateRegistryCheck: Check;
  try {
    const rsr = getRuntimeStateRegistryStatus();
    const missingCore = !rsr.coreSubsystemsPresent;
    runtimeStateRegistryCheck = {
      name: "runtime_state_registry",
      status: !rsr.operational
        ? "fail"
        : missingCore
          ? "fail"
          : rsr.hasUnhealthySubsystems || rsr.hasDegradedOrBlockedSubsystems
            ? "warn"
            : "pass",
      detail: !rsr.operational
        ? "Runtime state registry not yet initialized"
        : missingCore
          ? "One or more core subsystems missing from registry"
          : rsr.hasUnhealthySubsystems || rsr.hasDegradedOrBlockedSubsystems
            ? `Registry active — ${rsr.registeredSubsystemCount} subsystems registered; ${rsr.degradedCount} degraded, ${rsr.blockedCount} blocked, ${rsr.unhealthyCount} unhealthy`
            : `Registry operational — ${rsr.registeredSubsystemCount} subsystems registered, core subsystems present`,
    };
  } catch (err) {
    runtimeStateRegistryCheck = failCheck("runtime_state_registry", "Runtime state registry", err);
  }
  checks.push(runtimeStateRegistryCheck);

  let dependencyGraphCheck: Check;
  try {
    const dg = getRuntimeDependencyGraphStatus();
    dependencyGraphCheck = {
      name: "runtime_dependency_graph",
      status: !dg.operational
        ? "fail"
        : dg.hasCycles
          ? "warn"
          : "pass",
      detail: !dg.operational
        ? "Runtime dependency graph not yet initialized"
        : dg.hasCycles
          ? `Dependency graph active — ${dg.totalNodes} nodes, ${dg.cycleCount} cycle(s) detected`
          : `Dependency graph operational — ${dg.totalNodes} nodes, max depth ${dg.maxDepth}, no cycles`,
    };
  } catch (err) {
    dependencyGraphCheck = failCheck("runtime_dependency_graph", "Runtime dependency graph", err);
  }
  checks.push(dependencyGraphCheck);

  let capabilityMatrixCheck: Check;
  try {
    const cm = getCapabilityMatrixStatus();
    capabilityMatrixCheck = {
      name: "runtime_capability_matrix",
      status: !cm.operational
        ? "fail"
        : cm.invalidReferenceCount > 0
          ? "warn"
          : "pass",
      detail: !cm.operational
        ? "Runtime capability matrix not yet initialized"
        : cm.invalidReferenceCount > 0
          ? `Capability matrix active — ${cm.totalSubsystems} subsystems, ${cm.invalidReferenceCount} invalid reference(s) detected`
          : `Capability matrix operational — ${cm.totalSubsystems} subsystems, ${cm.totalReadCapabilities} read, ${cm.totalWriteCapabilities} write, ${cm.totalEmitCapabilities} emit capabilities, all valid`,
    };
  } catch (err) {
    capabilityMatrixCheck = failCheck("runtime_capability_matrix", "Runtime capability matrix", err);
  }
  checks.push(capabilityMatrixCheck);

  let baselineLockCheck: Check;
  try {
    const bl = getBaselineStatus();
    baselineLockCheck = {
      name: "baseline_lock",
      status: !bl.operational
        ? "warn"
        : bl.baselineStatus === "intact"
          ? "pass"
          : "warn",
      detail: !bl.operational
        ? "Baseline lock file not loaded — BASELINE_LOCK.json missing or unreadable"
        : bl.baselineStatus === "intact"
          ? `Baseline intact — ${bl.endpointCount.live} endpoints, ${bl.subsystemCount.live} subsystems, ${bl.graphNodeCount.live} nodes, ${bl.cycleCount.live} cycles, ${bl.invalidReferenceCount.live} invalid refs`
          : `Baseline drift detected — endpoints: ${bl.endpointCount.live}/${bl.endpointCount.baseline}, subsystems: ${bl.subsystemCount.live}/${bl.subsystemCount.baseline}, nodes: ${bl.graphNodeCount.live}/${bl.graphNodeCount.baseline}`,
    };
  } catch (err) {
    baselineLockCheck = failCheck("baseline_lock", "Baseline lock", err);
  }
  checks.push(baselineLockCheck);

  let identityAccessCheck: Check;
  try {
    const ia = getIdentityAccessStatus();
    identityAccessCheck = {
      name: "identity_access",
      status: ia.operational ? "pass" : "warn",
      detail: ia.operational
        ? `Identity access operational — ${ia.actorTypes.length} actor types, ${ia.roleCount} roles, execute always blocked`
        : "Identity access foundation not yet initialized",
    };
  } catch (err) {
    identityAccessCheck = failCheck("identity_access", "Identity access", err);
  }
  checks.push(identityAccessCheck);

  let accessEnforcementCheck: Check;
  try {
    const ae = getAccessEnforcementStatus();
    accessEnforcementCheck = {
      name: "access_enforcement",
      status: ae.operational ? "pass" : "warn",
      detail: ae.operational
        ? `Access enforcement operational — ${ae.routePolicyCount} route policies, mode: ${ae.enforcementMode}, execution blocked`
        : "Access enforcement layer not yet initialized",
    };
  } catch (err) {
    accessEnforcementCheck = failCheck("access_enforcement", "Access enforcement", err);
  }
  checks.push(accessEnforcementCheck);

  let auditLogCheck: Check;
  try {
    const al = getAuditLogStatus();
    auditLogCheck = {
      name: "audit_log",
      status: al.operational ? "pass" : "warn",
      detail: al.operational
        ? `Audit log operational — ${al.entryCount}/${al.capacity} entries, newest: ${al.newestEntryAt ?? "none"}`
        : "Audit log not yet initialized",
    };
  } catch (err) {
    auditLogCheck = failCheck("audit_log", "Audit log", err);
  }
  checks.push(auditLogCheck);

  let sessionContextCheck: Check;
  try {
    const sc = getSessionContextStatus();
    sessionContextCheck = {
      name: "session_context",
      status: sc.operational ? "pass" : "warn",
      detail: sc.operational
        ? `Session context operational — ${sc.sessionCount}/${sc.capacity} sessions, role: ${sc.defaultRole}, actorType: ${sc.defaultActorType}`
        : "Session context not yet initialized",
    };
  } catch (err) {
    sessionContextCheck = failCheck("session_context", "Session context", err);
  }
  checks.push(sessionContextCheck);

  let lifecycleLedgerCheck: Check;
  try {
    const ll = getLifecycleLedgerStatus();
    if (!ll.operational) {
      lifecycleLedgerCheck = {
        name: "request_lifecycle_ledger",
        status: "warn",
        detail: "Request lifecycle ledger not yet initialized",
      };
    } else if (ll.slowRequestCount > 0) {
      const p95 = ll.percentiles?.p95 ?? null;
      lifecycleLedgerCheck = {
        name: "request_lifecycle_ledger",
        status: "warn",
        detail: `Slow requests detected — ${ll.slowRequestCount} record(s) exceed ${ll.slowThresholdMs}ms threshold, p95: ${p95 !== null ? p95 + "ms" : "N/A"}, records: ${ll.recordCount}/${ll.capacity}`,
      };
    } else {
      const p50 = ll.percentiles?.p50 ?? null;
      lifecycleLedgerCheck = {
        name: "request_lifecycle_ledger",
        status: "pass",
        detail: `Lifecycle ledger operational — ${ll.recordCount}/${ll.capacity} records, p50: ${p50 !== null ? p50 + "ms" : "N/A"}, slow: 0/${ll.slowThresholdMs}ms`,
      };
    }
  } catch (err) {
    lifecycleLedgerCheck = failCheck("request_lifecycle_ledger", "Request lifecycle ledger", err);
  }
  checks.push(lifecycleLedgerCheck);

  let persistentStoreCheck: Check;
  try {
    const ps = getPersistentStoreStatus();
    if (!ps.operational) {
      persistentStoreCheck = {
        name: "persistent_store",
        status: "fail",
        detail: "Persistent store not initialized",
      };
    } else if (ps.keyCount >= Math.floor(ps.maxKeys * 0.8)) {
      persistentStoreCheck = {
        name: "persistent_store",
        status: "warn",
        detail: `Persistent store nearing capacity — ${ps.keyCount}/${ps.maxKeys} keys`,
      };
    } else {
      persistentStoreCheck = {
        name: "persistent_store",
        status: "pass",
        detail: `Persistent store operational — ${ps.keyCount}/${ps.maxKeys} keys, ${ps.bytesUsed} bytes`,
      };
    }
  } catch (err) {
    persistentStoreCheck = failCheck("persistent_store", "Persistent store", err);
  }
  checks.push(persistentStoreCheck);

  let projectRegistryCheck: Check;
  try {
    const pr = getProjectRegistryStatus();
    projectRegistryCheck = {
      name: "project_registry",
      status: pr.operational ? (pr.atCapacity ? "warn" : "pass") : "warn",
      detail: pr.operational
        ? pr.atCapacity
          ? `Project registry at capacity — ${pr.projectCount}/${pr.maxProjects} projects`
          : `Project registry operational — ${pr.projectCount}/${pr.maxProjects} projects`
        : "Project registry not yet initialized",
    };
  } catch (err) {
    projectRegistryCheck = failCheck("project_registry", "Project registry", err);
  }
  checks.push(projectRegistryCheck);

  let widgetContractRegistryCheck: Check;
  try {
    const wch = getWidgetRegistryHealthStatus();
    widgetContractRegistryCheck = {
      name: "widget_contract_registry",
      status: wch.registryHealthy ? "pass" : "fail",
      detail: wch.detail,
    };
  } catch (err) {
    widgetContractRegistryCheck = failCheck("widget_contract_registry", "Widget contract registry health check", err);
  }
  checks.push(widgetContractRegistryCheck);

  return checks;
}

function computeStatus(checks: Check[]): HealthStatus {
  if (checks.some((c) => c.status === "fail")) return "unhealthy";
  if (checks.some((c) => c.status === "warn")) return "degraded";
  return "healthy";
}

export function getFullHealth(): FullHealthReport {
  const metrics = getMetrics();
  const state = getRuntimeStatus();
  const checks = runChecks(state, metrics.memory, metrics.cpu, metrics.requests, metrics.errors);
  const status = computeStatus(checks);

  return {
    status,
    state,
    uptimeMs: metrics.uptimeMs,
    memory: metrics.memory,
    cpu: metrics.cpu,
    requests: metrics.requests,
    errors: metrics.errors,
    checks,
    timestamp: metrics.timestamp,
  };
}
