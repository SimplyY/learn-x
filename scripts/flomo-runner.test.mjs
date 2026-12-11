import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { runFlomoRunner } from "./flomo-runner.mjs";

const run = (code, options) => runFlomoRunner(process.execPath, ["-e", code], options);

test("launches a real POSIX group leader and captures each output separately", async () => {
  const result = await run(`
    process.kill(-process.pid, 0);
    process.stdout.write('out:' + process.env.RUNNER_TEST_VALUE);
    process.stderr.write('err');
  `, { env: { RUNNER_TEST_VALUE: "ok" } });
  assert.deepEqual(result, { stdout: "out:ok", stderr: "err" });
});

test("preserves nonzero exit, diagnostics, and spawn failure", async () => {
  await assert.rejects(run("process.stderr.write('fixture'); process.exitCode=7"), {
    code: 7, stderr: "fixture", killed: false, processGroupTerminated: true, childClosed: true,
  });
  await assert.rejects(runFlomoRunner("/no/such/flomo-runner-fixture", []), { code: "ENOENT" });
});

test("records the started process group before reporting completion", async () => {
  let startedPid;
  const result = await run("process.stdout.write('ok')", {
    onStarted: ({ pid }) => { startedPid = pid; },
  });
  assert.equal(result.stdout, "ok");
  assert.ok(Number.isSafeInteger(startedPid) && startedPid > 1);
  assert.throws(() => process.kill(-startedPid, 0), { code: "ESRCH" });
});

test("terminates the child group when its runner receives SIGTERM", async () => {
  const moduleUrl = new URL("./flomo-runner.mjs", import.meta.url).href;
  const wrapper = `
    import { runFlomoRunner } from ${JSON.stringify(moduleUrl)};
    const hold = setInterval(() => {}, 1000);
    runFlomoRunner(process.execPath, ["-e", "process.on('SIGTERM',()=>{}); setInterval(()=>{},1000)"], {
      timeout: 10000, termGraceMs: 60, exitWaitMs: 600,
      onStarted: ({ pid }) => console.log(JSON.stringify({ ready: true, pid }))
    }).catch((error) => {
      console.log(JSON.stringify({ code: error.code, receivedSignal: error.receivedSignal,
        processGroupTerminated: error.processGroupTerminated, childClosed: error.childClosed }));
      clearInterval(hold);
    });
  `;
  const runner = spawn(process.execPath, ["--input-type=module", "-e", wrapper], { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  runner.stdout.setEncoding("utf8");
  runner.stdout.on("data", (chunk) => { stdout += chunk; });
  const ready = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("runner-signal-fixture-start-timeout")), 3000);
    const check = () => {
      const line = stdout.split(/\r?\n/).find((value) => value.includes('"ready":true'));
      if (!line) return;
      clearTimeout(timeout);
      resolve(JSON.parse(line));
    };
    runner.stdout.on("data", check);
    runner.once("error", reject);
    runner.once("exit", (code) => {
      if (code !== null && !stdout.includes('"ready":true')) reject(new Error("runner-signal-fixture-exited-before-start"));
    });
  });
  const stdoutEnd = once(runner.stdout, "end");
  runner.kill("SIGTERM");
  await once(runner, "exit");
  await stdoutEnd;
  const result = JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
  assert.equal(ready.pid > 1, true);
  assert.deepEqual(result, { code: "ERR_FLOMO_RUNNER_INTERRUPTED", receivedSignal: "SIGTERM",
    processGroupTerminated: true, childClosed: true });
  assert.throws(() => process.kill(-ready.pid, 0), { code: "ESRCH" });
});

for (const name of ["stdout", "stderr"]) {
  test(`limits ${name} by bytes and keeps complete UTF-8 characters`, async () => {
    await assert.rejects(run(`process.${name}.write('猫'.repeat(32)); setInterval(()=>{},1000)`, { maxBuffer: 7 }),
      { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", [name]: "猫猫", processGroupTerminated: true });
  });
}

test("terminates a timed-out group including a grandchild that ignores SIGTERM", async () => {
  const code = `
    const {spawn}=require('node:child_process');
    process.on('SIGTERM',()=>{});
    const child=spawn(process.execPath,['-e',
      "process.on('SIGTERM',()=>{}); console.log(process.pid); setTimeout(()=>{},6000);"],
      {stdio:['ignore','inherit','inherit']});
    setTimeout(()=>{},6000);
  `;
  await assert.rejects(run(code, { timeout: 700, termGraceMs: 75, exitWaitMs: 900 }), (error) => {
    assert.equal(error.code, "ETIMEDOUT");
    assert.equal(error.killed, true);
    assert.equal(error.processGroupTerminated, true);
    assert.equal(error.childClosed, true);
    const grandchild = Number(error.stdout.trim());
    assert.ok(Number.isSafeInteger(grandchild) && grandchild > 1);
    assert.throws(() => process.kill(grandchild, 0), { code: "ESRCH" });
    return true;
  });
});

test("allows a cooperative group to exit after SIGTERM", async () => {
  const code = `
    process.on('SIGTERM',()=>{process.stdout.write('term'); process.exitCode=0; clearInterval(timer)});
    const timer=setInterval(()=>{},1000);
  `;
  await assert.rejects(run(code, { timeout: 500, termGraceMs: 500 }), {
    code: "ETIMEDOUT", stdout: "term", signal: null, killed: true,
    processGroupTerminated: true, childClosed: true,
  });
});

test("a reaped leader and live group yield unconfirmed termination without a late group signal", async () => {
  const code = `
    const {spawn}=require('node:child_process');
    const child=spawn(process.execPath,['-e','setTimeout(()=>{},2000)'],{stdio:'ignore'});
    console.log(child.pid); child.unref();
  `;
  await assert.rejects(run(code, { timeout: 3000, termGraceMs: 50, exitWaitMs: 70 }), (error) => {
    assert.equal(error.code, "ERR_FLOMO_RUNNER_GROUP_ACTIVE");
    assert.equal(error.processGroupTerminated, false);
    assert.equal(error.childClosed, true);
    assert.equal(error.killed, false);
    const orphan = Number(error.stdout.trim());
    assert.ok(Number.isSafeInteger(orphan) && orphan > 1);
    assert.doesNotThrow(() => process.kill(orphan, 0));
    return true;
  });
});

test("bounds completion when an outside-group child retains the pipe", async () => {
  const code = `
    const {spawn}=require('node:child_process');
    const child=spawn(process.execPath,['-e','setTimeout(()=>{},3500)'],
      {detached:true,stdio:['ignore','inherit','ignore']});
    console.log(child.pid); child.unref();
  `;
  const began = performance.now();
  await assert.rejects(run(code, { timeout: 600, termGraceMs: 75, exitWaitMs: 100 }), (error) => {
    const outside = Number(error.stdout.trim());
    assert.ok(Number.isSafeInteger(outside) && outside > 1);
    assert.equal(error.code, "ETIMEDOUT");
    assert.equal(error.processGroupTerminated, true);
    assert.equal(error.childClosed, false);
    assert.ok(performance.now() - began < 2800);
    assert.doesNotThrow(() => process.kill(outside, 0));
    return true;
  });
});
