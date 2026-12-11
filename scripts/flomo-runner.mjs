import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import { StringDecoder } from "node:string_decoder";

const MAX_TIMER_MS = 2 ** 31 - 1;

// A detached POSIX process group covers local members only. An independent
// browser service needs its own execution and TaskSpace termination receipts.
export async function runFlomoRunner(file, args, {
  cwd, env, timeout = 32 * 60_000, maxBuffer = 2 * 1024 * 1024,
  termGraceMs = 1_000, exitWaitMs = 1_000, onStarted,
} = {}) {
  if (process.platform === "win32") throw new Error("flomo-runner-posix-required");
  for (const value of [timeout, termGraceMs, exitWaitMs]) {
    if (!Number.isInteger(value) || value < 1 || value > MAX_TIMER_MS) throw new RangeError("invalid-runner-time-limit");
  }
  if (!Number.isSafeInteger(maxBuffer) || maxBuffer < 1) throw new RangeError("invalid-runner-buffer-limit");

  const child = spawn(file, args, { detached: true, cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    let failure, cleanupTimer, finalSignal, exitCode, closed = false, groupGone = false, settled = false;
    let killed = false, leaderExited = false, registrationSettled = !onStarted, receivedSignal = null;
    const streams = {};
    const deadline = setTimeout(() => stop("ETIMEDOUT", "flomo-runner-timeout"), timeout);
    const signalNames = ["SIGINT", "SIGTERM", "SIGHUP"];
    const signalHandlers = new Map();

    // ESRCH is terminal for this invocation. Never signal a numeric group again
    // once we have observed its disappearance.
    function groupSignal(signal) {
      if (groupGone || !child.pid) return false;
      // After the leader has been reaped, its numeric PGID can be recycled.
      // Observation remains conservative; stop sending signals altogether.
      if (signal !== 0 && leaderExited) return true;
      try {
        process.kill(-child.pid, signal);
        if (signal !== 0) killed = true;
        return true;
      } catch (error) {
        if (error.code === "ESRCH") groupGone = true;
        return !groupGone; // Permission errors cannot attest termination.
      }
    }
    function finish() {
      if (settled || !registrationSettled) return;
      settled = true;
      clearTimeout(deadline);
      clearInterval(cleanupTimer);
      for (const [signal, handler] of signalHandlers) process.removeListener(signal, handler);
      const result = {};
      for (const [name, stream] of Object.entries(streams)) {
        child[name].destroy();
        const bytes = Buffer.concat(stream.chunks, stream.size);
        result[name] = stream.overflow ? new StringDecoder("utf8").write(bytes) : bytes.toString("utf8");
      }
      child.unref();
      if (failure) {
        reject(Object.assign(failure, result, { killed, signal: finalSignal ?? null, exitCode: exitCode ?? null,
          processGroupTerminated: groupGone, childClosed: closed, ...(receivedSignal ? { receivedSignal } : {}) }));
      } else {
        resolve(result);
      }
    }
    function finishIfStopped() {
      if (!closed || !groupGone) return;
      finish();
    }
    function stop(code, message) {
      if (failure || settled) return;
      failure = Object.assign(new Error(message), { code });
      clearTimeout(deadline);
      groupSignal("SIGTERM");
      const killAt = performance.now() + termGraceMs;
      const endAt = killAt + exitWaitMs;
      let escalated = false;
      function check() {
        const remains = groupSignal(0);
        if (!remains && closed) return finish();
        const now = performance.now();
        if (remains && now >= killAt && !escalated) {
          escalated = true;
          groupSignal("SIGKILL");
        }
        if (now >= endAt) {
          groupGone = !groupSignal(0);
          finish();
        }
      }
      cleanupTimer = setInterval(check, Math.min(25, termGraceMs, exitWaitMs));
      check();
    }
    for (const name of ["stdout", "stderr"]) {
      const stream = streams[name] = { chunks: [], size: 0, overflow: false };
      child[name].on("data", (chunk) => {
        const keep = Math.min(chunk.length, maxBuffer - stream.size);
        if (keep) {
          stream.chunks.push(chunk.subarray(0, keep));
          stream.size += keep;
        }
        if (keep < chunk.length) {
          stream.overflow = true;
          stop("ERR_CHILD_PROCESS_STDIO_MAXBUFFER", `${name} maxBuffer length exceeded`);
        }
      });
      child[name].on("error", (error) => stop(error.code, `flomo-runner-${name}-error`));
    }
    child.once("error", (error) => {
      if (child.pid) return stop(error.code, "flomo-runner-process-error");
      // Spawn failed before an execution group existed.
      failure = Object.assign(new Error("flomo-runner-spawn-failed"), { code: error.code });
      finish();
    });
    child.once("exit", (code, signal) => {
      leaderExited = true;
      exitCode = code;
      finalSignal = signal;
      // An inherited pipe can delay "close" indefinitely after the leader
      // exits. Sample now so such a pipe never keeps an absent group eligible
      // for a later signal.
      const remains = groupSignal(0);
      if (remains && !failure) {
        stop(code || "ERR_FLOMO_RUNNER_GROUP_ACTIVE", "flomo-runner-left-process-group-active");
      }
    });
    child.once("close", (code, signal) => {
      leaderExited = true;
      closed = true;
      exitCode = code;
      finalSignal = signal;
      if (settled) return;
      const remains = groupSignal(0);
      groupGone = !remains;
      if (failure) {
        if (!remains) finishIfStopped();
        return;
      }
      if (code !== 0) return stop(code ?? "ERR_FLOMO_RUNNER_SIGNAL", "flomo-runner-exited");
      if (remains) return stop("ERR_FLOMO_RUNNER_GROUP_ACTIVE", "flomo-runner-left-process-group-active");
      finishIfStopped();
    });
    for (const signal of signalNames) {
      const handler = () => {
        receivedSignal = signal;
        stop("ERR_FLOMO_RUNNER_INTERRUPTED", `flomo-runner-interrupted-${signal}`);
      };
      signalHandlers.set(signal, handler);
      process.on(signal, handler);
    }
    if (Number.isSafeInteger(child.pid) && typeof onStarted === "function") {
      Promise.resolve().then(() => onStarted({ pid: child.pid })).then(() => {
        registrationSettled = true;
        finishIfStopped();
      }, () => {
        registrationSettled = true;
        stop("ERR_FLOMO_RUNNER_START_REGISTRATION_FAILED", "flomo-runner-start-registration-failed");
      });
    } else {
      registrationSettled = true;
    }
  });
}
