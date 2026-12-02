/**
 * 自测：不连宿主，拿一个假的 ctx 跑一遍 apply()，检查
 *   1) 主对话会挂上掩码，子代理不会；
 *   2) 名单里当前不存在的名字不会让整批失败（要能逐个兜底）；
 *   3) 监听器自己出错不会把异常抛回宿主（否则 session 创建会回滚）。
 *
 * 跑法：node test/selftest.mjs
 */

import assert from 'node:assert/strict';
import { apply, SLIM, isMainConversation } from '../lib/index.js';

/** 造一个假的 agent：带 session.header 和一个能记事的 tools。 */
function fakeAgent({ origin, depth, toolNames }) {
  const calls = [];
  let disposed = 0;
  return {
    calls,
    get disposed() { return disposed; },
    session: { header: { origin, delegationDepth: depth } },
    ctx: {
      tools: {
        definitions: () => toolNames.map((name) => ({ name })),
        restrict(filter) {
          calls.push(filter);
          return () => { disposed += 1; };
        },
      },
    },
  };
}

/** 造一个假宿主 ctx，收集监听器和 effect。 */
function fakeCtx() {
  const listeners = [];
  const effects = [];
  return {
    listeners,
    effects,
    on: (event, fn) => { listeners.push({ event, fn }); },
    effect: (fn, label) => { effects.push({ fn, label }); },
    logger: { info: () => {}, warn: () => {} },
  };
}

// 1) isMainConversation 的判据
assert.equal(isMainConversation({ session: { header: { origin: undefined, delegationDepth: 0 } } }), true);
assert.equal(isMainConversation({ session: { header: { origin: 'subagent', delegationDepth: 1 } } }), false);
assert.equal(isMainConversation({ session: { header: { origin: undefined, delegationDepth: 2 } } }), false);
assert.equal(isMainConversation({}), true, '结构不认识时按主对话处理');

// 2) 主对话挂上掩码，且只挡名单里真实存在的
{
  const ctx = fakeCtx();
  apply(ctx, { enabled: true });

  const main = fakeAgent({ depth: 0, toolNames: ['read', 'write', 'weather', 'bili_reply'] });
  const sub = fakeAgent({ origin: 'subagent', depth: 1, toolNames: ['weather'] });

  for (const { fn } of ctx.listeners) fn({ agent: main, source: 'startup' });
  for (const { fn } of ctx.listeners) fn({ agent: sub, source: 'startup' });

  assert.equal(main.calls.length, 1, '主对话应该只挂一次（一次划掉一批）');
  const deny = main.calls[0].deny;
  assert.ok(deny.includes('weather'), 'weather 在名单里且存在，应该被划掉');
  assert.ok(deny.includes('bili_reply'), 'bili_reply 在名单里且存在，应该被划掉');
  assert.ok(!deny.includes('read'), 'read 不在名单里，不能动');
  assert.ok(deny.length === 2, `应该只划掉 2 个，实际 ${deny.length}：${deny.join(',')}`);
  assert.equal(sub.calls.length, 0, '子代理不该被划');
}

// 3) 名单里全是当前不存在的名字 → 不能抛，也不能挂空掩码
{
  const ctx = fakeCtx();
  apply(ctx, { enabled: true });
  const main = fakeAgent({ depth: 0, toolNames: ['read', 'write'] });
  for (const { fn } of ctx.listeners) fn({ agent: main, source: 'startup' });
  assert.equal(main.calls.length, 0, '交集为空时不该调 restrict');
}

// 4) 一次性划掉抛错 → 退化成逐个，且仍然挡掉了存在的名字
{
  const ctx = fakeCtx();
  apply(ctx, { enabled: true });
  const denied = [];
  const agent = {
    session: { header: { delegationDepth: 0 } },
    ctx: {
      tools: {
        definitions: () => [{ name: 'weather' }, { name: 'read' }],
        restrict(filter) {
          if (filter.deny.length > 1) throw new Error('host refused batch');
          denied.push(...filter.deny);
          return () => {};
        },
      },
    },
  };
  for (const { fn } of ctx.listeners) fn({ agent, source: 'startup' });
  assert.deepEqual(denied, ['weather'], `逐个兜底应该只挡掉 weather，实际 ${denied.join(',')}`);
}

// 5) 监听器内部出错不能抛回宿主
{
  const ctx = fakeCtx();
  apply(ctx, { enabled: true });
  const broken = {
    session: { header: { delegationDepth: 0 } },
    get ctx() { throw new Error('boom'); },
  };
  assert.doesNotThrow(() => {
    for (const { fn } of ctx.listeners) fn({ agent: broken, source: 'startup' });
  }, 'agent/created 监听器抛错会让会话创建回滚，必须自己吞掉');
}

// 6) enabled=false 时不挂任何监听
{
  const ctx = fakeCtx();
  apply(ctx, { enabled: false });
  assert.equal(ctx.listeners.length, 0);
}

// 7) 插件卸载时撤掉所有已挂的掩码
{
  const ctx = fakeCtx();
  apply(ctx, { enabled: true });
  const main = fakeAgent({ depth: 0, toolNames: ['weather'] });
  for (const { fn } of ctx.listeners) fn({ agent: main, source: 'startup' });
  assert.equal(main.disposed, 0);
  for (const { fn } of ctx.effects) {
    const cleanup = fn();
    if (typeof cleanup === 'function') cleanup();
  }
  assert.equal(main.disposed, 1, '卸载时要解除掩码');
}

// 8) 名单本身的基本约束
assert.ok(Array.isArray(SLIM) && SLIM.length > 0, '名单不能空');
assert.equal(new Set(SLIM).size, SLIM.length, '名单里不能有重复项');
assert.ok(!SLIM.includes('read') && !SLIM.includes('write') && !SLIM.includes('pwsh'),
  '基础工具不能进名单');
assert.ok(!SLIM.includes('unsaid'), 'unsaid 说过要留着');

console.log(`ok — ${SLIM.length} 个名字，8 组断言全过`);
