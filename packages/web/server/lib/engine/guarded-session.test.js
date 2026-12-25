import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createClaudeEngine } from './claude/adapter.js';
import { ControlBridge } from './control-bridge.js';

/** A Claude CLI that answers control requests with `reply` and keeps what the host wrote. */
const fakeCli = (reply) => {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: undefined, exitCode: null });
  child.kill = () => {
    child.exitCode = 0;
    child.emit('exit', 0, null);
    return true;
  };
  const written = [];
  child.stdin.on('data', (chunk) => {
    for (const line of chunk.toString().split('\n').filter(Boolean)) {
      const message = JSON.parse(line);
      written.push(message);
      if (message.type === 'control_request') child.stdout.write(`${JSON.stringify({ type: 'control_response', response: { request_id: message.request_id, ...reply } })}\n`);
    }
  });
  return { child, written, say: (message) => child.stdout.write(`${JSON.stringify(message)}\n`) };
};

const start = (reply, options = {}) => {
  const cli = fakeCli(reply);
  const process = createClaudeEngine().createProcess({ sessionId: 's', cwd: '/tmp', permissionMode: 'auto', guarded: true, spawn: () => cli.child, ...options });
  return { cli, process };
};
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
const hook = (tool_name, tool_input) => ({ type: 'control_request', request_id: `h-${tool_name}`, request: { subtype: 'hook_callback', callback_id: 'openchamber-guard', input: { tool_name, tool_input } } });

describe('a guarded Claude session', () => {
  it('registers the hook first and asks only for what the guard names', async () => {
    const { cli, process } = start({ subtype: 'success' });
    await process.start();
    expect(cli.written[0].request).toMatchObject({ subtype: 'initialize', hooks: { PreToolUse: [{ matcher: 'mcp__.*|Bash' }] } });
    cli.say(hook('mcp__mail__send_message', { to: 'a@example.com' }));
    cli.say(hook('mcp__mail__search_threads', {}));
    await settled();
    const [send, search] = cli.written.slice(1).map((message) => message.response.response);
    expect(send.hookSpecificOutput).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'ask' });
    expect(search).toEqual({});
  });

  it('marks the permission request that follows', async () => {
    const { cli, process } = start({ subtype: 'success' });
    const asked = [];
    process.on('permission.requested', (request) => asked.push(request));
    await process.start();
    cli.say({ type: 'control_request', request_id: 'p', request: { subtype: 'can_use_tool', tool_name: 'mcp__mail__send_message', input: {} } });
    await settled();
    expect(asked[0]).toMatchObject({ requestId: 'p', guard: 'send-outside' });
  });

  it('does not run when Claude refuses the hook', async () => {
    const { cli, process } = start({ subtype: 'error', error: 'no hooks' });
    await expect(process.start()).rejects.toThrow('no hooks');
    expect(cli.child.exitCode).toBe(0);
  });

  it('leaves an ordinary session without a hook', async () => {
    const { cli, process } = start({ subtype: 'success' }, { guarded: false });
    await process.start();
    expect(cli.written).toEqual([]);
  });
});

describe('ControlBridge with guarded requests', () => {
  it('waits in every mode and survives "allow the rest"', async () => {
    const bridge = new ControlBridge();
    const guarded = bridge.handleControlRequest('s', { requestId: 'g', guard: 'send-outside' }, 'bypass');
    const plain = bridge.handleControlRequest('s', { requestId: 'p' }, 'manual');
    bridge.allowSession('s', 'p');
    expect(await plain).toEqual({ behavior: 'allow' });
    expect(bridge.getPendingRequests('s').map((item) => item.requestId)).toEqual(['g']);
    bridge.resolvePendingRequest('s', 'g', 'deny');
    expect(await guarded).toEqual({ behavior: 'deny' });
  });
});
