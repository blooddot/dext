import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
// Production host stream -> production browser, including Process copy/replay.
// Usage between every chunk reproduces the Pi pattern that defeated adjacency.
const bundle = await build({ entryPoints: ['src/features/conversations/host/agentEventStream.ts'], bundle: true, write: false, platform: 'node', format: 'cjs' });
const module = { exports: {} };
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
export const { AgentEventStream } = module.exports;
const messages = [], log = [];
const stream = new AgentEventStream({ activeSessionId: () => 'active', disposed: () => false,
  post: message => messages.push(message), schedule: () => 0, cancelSchedule: () => {} });
let prose = '', tool = '';
for (let index = 0; index < 1500; index++) {
  prose += '思考中。'; tool += `输出 ${index}\n`;
  stream.append('active', log, { phase: 'reasoning', id: 'r', text: prose, replace: true });
  stream.append('active', log, { phase: 'tool', id: 't', title: 'Run', text: tool, replace: true });
  stream.append('active', log, { phase: 'status', text: '', usage: { outputTokens: index } });
  stream.flush();
}
const wireCharacters = messages.reduce((sum, message) => sum + message.event.text.length, 0);
assert.equal(log.length, 3);
assert.equal(wireCharacters, prose.length + tool.length);

export { messages, wireCharacters, log, prose, tool };
