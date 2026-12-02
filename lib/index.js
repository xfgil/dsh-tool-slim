/**
 * dsh-tool-slim — 按会话裁掉用不上的工具。
 *
 * 只做一件事：拿一份名单，把名单上的工具从**主对话**的工具清单里划掉。
 *
 * 为什么用 `ctx.tools.restrict()` 而不是删插件 / 改注册：
 *   - 它只加一层「拒绝掩码」，工具照常注册、插件照常加载、别的插件照样能调。
 *   - 掩码挂在 agent 作用域上，那个会话结束就自动解除，不留后患。
 *   - 子代理有自己的作用域，父会话的掩码传不下去（见 host 文档：
 *     "Restrict global tools for the calling agent scope"），所以子代理不受影响。
 *
 * 为什么不改别人的插件：
 *   我们自己的插件不碰别的插件的源码，也不碰 node_modules——升级一次全没的教训
 *   写在 AGENTS.md 里。划清单是本插件自己的事。
 *
 * 想加回某个工具：把它从下面 SLIM 里删掉，重启。想在切回来之前临时用一次：
 * 直接问我要，我也可以绕开（掩码只挡模型这一侧，我改代码不受它影响）。
 */

/**
 * 要从主对话里划掉的工具。
 *
 * 选的标准（2026-11-30 数过 500 个会话文件、5.4 万次工具调用）：
 * 最近 30 天在主对话和子代理里**一次都没被调用过**，且不属于任何关键链路。
 *
 * ⚠️ 只写在这一个文件里，别在别处再抄一份——两处名单不一致时最难查。
 * ⚠️ 名字写错不会炸（下面会按当前注册的工具名求交集），但也**不会生效**；
 *    加了新条目之后看日志里那行「实际划掉 N 个」对不对得上。
 */
const SLIM = [
  // B站账号运营那套（同包里的 bili_search / bili_subtitle / bili_scan / bili_comments 留着）
  'bili_config',
  'bili_login_poll',
  'bili_login_start',
  'bili_reply',
  'bili_send_dynamic',
  'bili_send_message',
  'bili_setup',
  'bili_triple',

  // mnemon 的管理/维护入口（mnemon_recall / document_* / runtime_memory 留着）
  'mnemon_document_manage',
  'mnemon_link',
  'mnemon_memory_body_create',
  'mnemon_memory_body_merge',
  'mnemon_memory_body_update',
  'mnemon_related',
  'mnemon_remember',
  'mnemon_view_action',
  'mnemon_view_route',

  // 边角功能
  'cache_search',
  'create_goal',
  'create_worktree',
  'feedback_meme_wiki',
  'free_search_test',
  'get_goal',
  'link_download',
  'search_context',
  'session_event_read',
  'session_event_trace',
  'sidebar_open',
  'terminal_signal',
  'update_goal',
  'user_terminal_list',
  'user_terminal_read',
  'weather',

  // 文风蒸馏（fishtalk_pack / fishtalk_check / fishtalk_feed 留着）
  'fishtalk_deep',
  'fishtalk_learn',

  // MCP 资源通道：本机没挂任何 MCP 资源服务器，四个都是空转
  'list_mcp_resource_templates',
  'list_mcp_resources',
  'read_mcp_resource',
  'mcp__wincu__windows_computer_use_wait_for',
  // 注：unsaid 不在名单里——那是我自己提的功能，留着。
];

/** 当前作用域里实际能看见的工具名；拿不到就返回 null（调用方退化成逐个试）。 */
function knownToolNames(agentCtx) {
  try {
    const defs = agentCtx.tools.definitions();
    if (Array.isArray(defs)) {
      const names = defs.map((d) => d?.name).filter((n) => typeof n === 'string');
      if (names.length > 0) return new Set(names);
    }
  } catch { /* 换个办法 */ }
  try {
    const schemas = agentCtx.tools.schemas();
    if (Array.isArray(schemas)) {
      const names = schemas.map((s) => s?.name ?? s?.function?.name).filter((n) => typeof n === 'string');
      if (names.length > 0) return new Set(names);
    }
  } catch { /* 放弃，退化成逐个试 */ }
  return null;
}

/** 只裁主对话：子代理有自己的作用域，本来就不该被父会话的名单影响。 */
function isMainConversation(agent) {
  const header = agent?.session?.header;
  if (!header) return true; // 结构不认识时按主对话处理，宁可裁也不误留
  if (header.origin === 'subagent') return false;
  if ((header.delegationDepth ?? 0) > 0) return false;
  return true;
}

/** 给一个 agent 挂上掩码，返回 disposer（拿不到就返回 null）。 */
function restrictAgent(agent, deny, log) {
  const agentCtx = agent?.ctx;
  if (!agentCtx?.tools || typeof agentCtx.tools.restrict !== 'function') {
    log('agent 上没有 tools.restrict，跳过');
    return null;
  }

  const known = knownToolNames(agentCtx);
  if (known) {
    const hit = deny.filter((name) => known.has(name));
    const missing = deny.filter((name) => !known.has(name));
    if (missing.length > 0) log(`名单里有 ${missing.length} 个当前不存在的工具（忽略）：${missing.join(', ')}`);
    if (hit.length === 0) {
      log('交集为空，没有可划掉的工具');
      return null;
    }
    try {
      const dispose = agentCtx.tools.restrict({ deny: hit });
      log(`实际划掉 ${hit.length} 个工具`);
      return typeof dispose === 'function' ? dispose : null;
    } catch (error) {
      log(`一次性划掉失败，改成逐个试：${error?.message ?? error}`);
    }
  }

  // 兜底：一个一个来，未知名字只影响它自己
  const disposers = [];
  for (const name of deny) {
    try {
      const dispose = agentCtx.tools.restrict({ deny: [name] });
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch { /* 这个名字当前不存在，跳过 */ }
  }
  if (disposers.length === 0) {
    log('逐个试也没划掉任何工具');
    return null;
  }
  log(`逐个划掉 ${disposers.length} 个工具`);
  return () => {
    for (const dispose of disposers) {
      try { dispose(); } catch { /* 已经解除 */ }
    }
  };
}

/**
 * 插件入口。
 * config.enabled === false 时整个插件空转（方便临时关掉，不用卸包）。
 */
export function apply(ctx, config = {}) {
  const log = (msg) => {
    try { ctx.logger?.info?.(`[tool-slim] ${msg}`); } catch { /* 没有 logger 就算了 */ }
  };

  if (config?.enabled === false) {
    log('config.enabled=false，不生效');
    return;
  }

  const deny = SLIM.filter((name) => typeof name === 'string' && name.trim()).map((name) => name.trim());

  // agent 对象 -> 解除掩码的函数。真正的清理靠 agent 自己 dispose（掩码挂在它的作用域上），
  // 这份只是为了插件卸载时也一并撤掉。
  const disposers = new Map();

  const onCreated = ({ agent }) => {
    try {
      if (!isMainConversation(agent)) return;
      if (disposers.has(agent)) return;
      const dispose = restrictAgent(agent, deny, log);
      if (dispose) disposers.set(agent, dispose);
    } catch (error) {
      // 这里绝不能抛出去：agent/created 的监听器失败会让整个会话创建回滚。
      try { ctx.logger?.warn?.(`[tool-slim] 挂掩码失败：${error?.message ?? error}`); } catch { /* ignore */ }
    }
  };

  ctx.on('agent/created', onCreated);

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      for (const dispose of disposers.values()) {
        try { dispose(); } catch { /* 已经解除 */ }
      }
      disposers.clear();
    }, 'tool-slim: release restrictions');
  }

  log(`已就绪，名单 ${deny.length} 个`);
}

export { SLIM, isMainConversation, knownToolNames };
