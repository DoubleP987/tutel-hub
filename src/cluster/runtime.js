import { Worker } from 'node:worker_threads';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { data } from '../database/connection.js';
import { refreshSettings } from '../database/settings.js';
import { startBot, stopBot, botStatus } from '../bot/runtime.js';
import { clusterEnabled, canRunBot, setLeaseDeadline } from './state.js';

export const nodeId = process.env.CLUSTER_NODE_ID || 'standalone';
const primary = process.env.CLUSTER_PRIMARY_NODE || 'homeserver';
const secondary = process.env.CLUSTER_SECONDARY_NODE || 'oracle';
const nodes = [...new Set([primary, secondary])];
// Local safety deadline: stays 3 s inside the 12 s server lease, so the watchdog fences
// this process before another node can take over, while tolerating slow MongoDB replies.
const localLifetime = 9000n * 1000000n;
const serverLifetime = 12000;
// Begin a graceful step-down this long before the watchdog's SIGKILL deadline.
const stepDownMargin = 2500;
const stepDownBudget = 2000;
let timer;
let watchdog;
let stepDownTimer;
let steppingDown = null;
let busy = false;
let owned = false;
let closing = false;
const clock = new BigInt64Array(new SharedArrayBuffer(8));
// Diagnostics for step-downs: which renewal stage was slow, and whether the event loop stalled.
const loopDelay = monitorEventLoopDelay({ resolution: 20 });
let stage = 'idle';
let stageStartedAt = 0;
let tickStartedAt = 0;
let lastRenewedAt = 0;
let stages = {};
let skippedTicks = 0;
// A tick that comes due while the previous one is still running runs right after it,
// instead of being dropped (a dropped tick delays the renewal by a full interval).
let tickDue = false;

function mark(next) {
  const now = performance.now();

  if (stage !== 'idle') {
    stages[stage] = Math.round(now - stageStartedAt);
  }

  stage = next;
  stageStartedAt = now;
}

function collection(name) {
  if (data.kind !== 'mongodb') {
    throw new Error('Automatic failover requires MongoDB');
  }

  return data.database.collection(name);
}

async function initialize() {
  if (!nodes.includes(nodeId)) {
    throw new Error('CLUSTER_NODE_ID must match CLUSTER_PRIMARY_NODE or CLUSTER_SECONDARY_NODE');
  }

  await collection('cluster_leases').updateOne(
    { _id: 'bot' },
    { $setOnInsert: { enabled: true, target: 'auto', owner: null, expiresAt: new Date(0) } },
    { upsert: true },
  );
  await collection('cluster_nodes').createIndex({ expiresAt: 1 });
}

export async function clusterStatus() {
  if (!clusterEnabled()) {
    return { enabled: false, node: nodeId };
  }

  const [lease, status] = await Promise.all([
    collection('cluster_leases').findOne({ _id: 'bot' }),
    collection('cluster_nodes')
      .find({ _id: { $in: nodes } })
      .project({ _id: 0 })
      .toArray(),
  ]);
  return {
    enabled: true,
    node: nodeId,
    target: lease.target,
    botEnabled: lease.enabled,
    activeNode: lease.owner,
    expiresAt: lease.expiresAt,
    nodes: status,
    failoverSeconds: 12,
  };
}

export async function setClusterTarget(target, enabled = true) {
  if (!['auto', ...nodes].includes(target)) {
    throw new Error(`เลือก auto หรือเครื่องที่กำหนด: ${nodes.join(', ')}`);
  }

  await collection('cluster_leases').updateOne(
    { _id: 'bot' },
    { $set: { target, enabled: Boolean(enabled) }, $currentDate: { changedAt: true } },
  );
  return clusterStatus();
}

export async function shutdownLocalNode() {
  const next = nodeId === primary ? secondary : primary;
  return setClusterTarget(next, true);
}

function scheduleStepDown(deadline) {
  clearTimeout(stepDownTimer);
  const remaining = Number((deadline - process.hrtime.bigint()) / 1000000n) - stepDownMargin;
  stepDownTimer = setTimeout(() => void stepDown(), Math.max(0, remaining));
  stepDownTimer.unref();
}

// Renewal did not succeed in time (MongoDB unreachable or slow). Leave Discord
// cleanly instead of waiting for the watchdog. The watchdog clock is left armed
// so SIGKILL still fences us if stopping hangs past the deadline.
function stepDown() {
  if (!owned || steppingDown) {
    return steppingDown;
  }

  console.warn('[cluster] lease renewal overdue; stepping down from Discord');
  console.warn(
    '[cluster] diag: stage=%s stageMs=%d tickMs=%d sinceRenewMs=%d skipped=%d loopMaxMs=%d',
    stage,
    Math.round(performance.now() - stageStartedAt),
    tickStartedAt ? Math.round(performance.now() - tickStartedAt) : -1,
    lastRenewedAt ? Math.round(performance.now() - lastRenewedAt) : -1,
    skippedTicks,
    Math.round(loopDelay.max / 1e6),
  );
  setLeaseDeadline(0n);
  steppingDown = (async () => {
    try {
      await Promise.race([
        stopBot({ resumeLater: true }),
        new Promise((resolve) => setTimeout(resolve, stepDownBudget).unref()),
      ]);
    } catch (error) {
      console.error('[cluster] step-down failed:', error.message);
    } finally {
      owned = false;
      Atomics.store(clock, 0, 0n);
      steppingDown = null;
      console.log('[cluster] stepped down; will rejoin when MongoDB is reachable');
    }
  })();
  return steppingDown;
}

async function yieldLease() {
  if (!owned) {
    return;
  }

  clearTimeout(stepDownTimer);
  setLeaseDeadline(0n);
  // Release is acknowledged only after Discord and voice sockets are closed.
  await stopBot();
  await collection('cluster_leases').updateOne(
    { _id: 'bot', owner: nodeId },
    { $set: { owner: null, expiresAt: new Date(0) } },
  );
  owned = false;
  Atomics.store(clock, 0, 0n);
  setLeaseDeadline(0n);
  console.log('[cluster] released Discord ownership');
}

async function tick() {
  if (busy || closing || steppingDown) {
    if (busy) {
      skippedTicks++;
      tickDue = true;
    }

    return;
  }

  busy = true;
  tickStartedAt = performance.now();
  stages = {};
  skippedTicks = 0;
  try {
    let lease = null;
    let started;

    // While we own the lease, renew it first: one round trip, so a slow heartbeat or
    // read later in the tick cannot push the renewal past the step-down margin.
    if (owned) {
      mark('renew');
      started = process.hrtime.bigint();
      lease = await collection('cluster_leases').findOneAndUpdate(
        {
          _id: 'bot',
          owner: nodeId,
          enabled: true,
          target: { $in: [nodeId, 'auto'] },
          $expr: { $gt: ['$expiresAt', '$$NOW'] },
        },
        [{ $set: { expiresAt: { $add: ['$$NOW', serverLifetime] } } }],
        { returnDocument: 'after' },
      );

      if (lease && !steppingDown && process.hrtime.bigint() < started + localLifetime) {
        const deadline = started + localLifetime;
        setLeaseDeadline(deadline);
        Atomics.store(clock, 0, deadline);
        scheduleStepDown(deadline);
        lastRenewedAt = performance.now();
      }
    }

    // Independent reads/writes run together instead of one after another.
    mark('heartbeat+control');
    const [heartbeat, control, primaryState] = await Promise.all([
      collection('cluster_nodes').findOneAndUpdate(
        { _id: nodeId },
        [
          {
            $set: {
              node: nodeId,
              status: botStatus().ready ? 'online' : botStatus().enabled ? 'starting' : 'standby',
              now: '$$NOW',
              expiresAt: { $add: ['$$NOW', serverLifetime] },
              musicSource: process.env.MUSIC_SOURCE_OVERRIDE || 'per-guild',
            },
          },
        ],
        { upsert: true, returnDocument: 'after' },
      ),
      collection('cluster_leases').findOne({ _id: 'bot' }),
      collection('cluster_nodes').findOne({ _id: primary }),
    ]);
    const primaryAlive = primaryState && primaryState.expiresAt > heartbeat.now;
    const eligible =
      control.enabled &&
      (control.target === nodeId ||
        (control.target === 'auto' && (nodeId === primary || !primaryAlive)));

    if (!eligible) {
      await yieldLease();
      return;
    }

    if (!lease) {
      started = process.hrtime.bigint();
      mark('lease');
      lease = await collection('cluster_leases').findOneAndUpdate(
        {
          _id: 'bot',
          enabled: true,
          target: control.target,
          $expr: { $or: [{ $lte: ['$expiresAt', '$$NOW'] }, { $eq: ['$owner', nodeId] }] },
        },
        [{ $set: { owner: nodeId, expiresAt: { $add: ['$$NOW', serverLifetime] } } }],
        { returnDocument: 'after' },
      );
    }

    if (!lease) {
      if (owned) {
        await yieldLease();
      }

      return;
    }

    const deadline = started + localLifetime;

    // A step-down began while this renewal was in flight; rejoin on a later tick.
    if (steppingDown) {
      return;
    }

    if (process.hrtime.bigint() >= deadline) {
      await yieldLease();
      return;
    }

    owned = true;
    setLeaseDeadline(deadline);
    Atomics.store(clock, 0, deadline);
    scheduleStepDown(deadline);
    lastRenewedAt = performance.now();
    // settings.js also refreshes on its own timer; never hold the lease tick for it.
    void refreshSettings().catch(() => {});

    if (!botStatus().enabled && canRunBot()) {
      // Login must not block subsequent lease renewal ticks.
      void startBot().catch((error) =>
        console.error('[cluster] Discord start failed:', error.message),
      );
    }
  } catch (error) {
    console.error('[cluster] renewal unavailable:', error.name);
    // The step-down timer leaves Discord before the deadline; the independent
    // watchdog still fences us if the main thread is blocked.
  } finally {
    mark('idle');
    const total = Math.round(performance.now() - tickStartedAt);

    if (total > 1500) {
      console.warn(
        '[cluster] slow renewal tick %dms %j loopMaxMs=%d',
        total,
        stages,
        Math.round(loopDelay.max / 1e6),
      );
    }

    busy = false;

    if (tickDue) {
      tickDue = false;
      setImmediate(() => void tick());
    }
  }
}

// Report event-loop stalls (synchronous work blocking timers and MongoDB replies).
setInterval(() => {
  const max = Math.round(loopDelay.max / 1e6);

  if (max > 500) {
    console.warn('[loop] event loop stalled up to %dms in the last 10s', max);
  }

  loopDelay.reset();
}, 10000).unref();

export async function startCluster() {
  if (!clusterEnabled()) {
    return;
  }

  await initialize();
  loopDelay.enable();
  watchdog = new Worker(new URL('./watchdog.js', import.meta.url), {
    execArgv: [],
    workerData: { clock: clock.buffer, pid: process.pid },
  });
  watchdog.unref();
  timer = setInterval(() => void tick(), 2000);
  await tick();
}

export async function stopCluster() {
  if (!clusterEnabled()) {
    return;
  }

  closing = true;
  clearInterval(timer);
  clearTimeout(stepDownTimer);
  await steppingDown;
  await yieldLease();
  await watchdog?.terminate();
}
