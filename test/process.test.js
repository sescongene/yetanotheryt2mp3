import test from 'node:test';
import assert from 'node:assert/strict';
import { run, friendlyError } from '../src/process.js';

test('process runner passes arguments literally and parses split output lines', async () => {
  const lines = [];
  const result = await run(process.execPath, ['-e', 'console.log(process.argv[1]); console.log("second")', '$(touch should-not-exist); `literal`'], { onLine: line => lines.push(line) });
  assert.equal(result, '$(touch should-not-exist); `literal`\nsecond\n');
  assert.deepEqual(lines, ['$(touch should-not-exist); `literal`', 'second']);
});
test('process cancellation terminates a running child', async () => {
  const controller = new AbortController();
  const result = run(process.execPath, ['-e', 'console.log("ready"); setInterval(()=>{},1000)'], { signal: controller.signal, onLine: () => controller.abort(new Error('Cancelled by test')) });
  await assert.rejects(result, /Cancelled by test/);
});
test('process runner bounds stdout and reports missing executables', async () => {
  await assert.rejects(run(process.execPath, ['-e', 'console.log("x".repeat(2000))'], { maxOutput: 100 }), /too much output/);
  await assert.rejects(run('/nonexistent/wavedrop-tool', []), error => error.code === 'ENOENT');
});

test('streamed stdout bounds each line without accumulating progress output', async () => {
  const lines = [];
  const result = await run(process.execPath, ['-e', 'process.stdout.write("progress\\r\\n".repeat(20) + "finished")'], {
    captureStdout: false,
    maxOutput: 16,
    onLine: line => lines.push(line)
  });
  assert.equal(result, '');
  assert.deepEqual(lines, [...Array(20).fill('progress'), 'finished']);
  await assert.rejects(run(process.execPath, ['-e', 'process.stdout.write("x".repeat(17))'], {
    captureStdout: false,
    maxOutput: 16,
    onLine: () => {}
  }), /too much output/);
});

test('split UTF-8 output preserves non-English video titles', async () => {
  const result = await run(process.execPath, ['-e', 'const b=Buffer.from("音楽");process.stdout.write(b.subarray(0,1));setTimeout(()=>process.stdout.write(b.subarray(1)),10)']);
  assert.equal(result, '音楽');
});

test('unavailable quality is distinguished from an unavailable video', () => {
  assert.match(friendlyError(new Error('Requested format is not available.')), /lower quality/);
  assert.match(friendlyError(new Error('This video is unavailable')), /public, unrestricted/);
});
