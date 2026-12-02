# dsh-tool-slim

用一个可编辑的名单，把用不上的工具从**主对话**的工具清单里划掉。

## 它做什么

DSH 每轮请求都会把整个工具清单（名字 + 描述 + 参数）重新发给模型。清单越长，
每次请求的固定开销越大。这个插件只做一件事：在你指定的会话里，把名单上的工具
挡在模型视野之外。

- **只挡主对话**。子代理有自己的作用域，照常拿到全部工具。
- **不删注册、不关插件、不碰 `node_modules`**。底层用的是宿主自带的
  `ctx.tools.restrict({ deny })`——一层拒绝掩码，会话结束自动解除。
- **名单在源码里**，改 `lib/index.js` 顶部的 `SLIM` 数组，重启生效。

## 装

在 profile 的 `package.json` 里挂一个 link 依赖，再加进 `dsh.profile.bundles`：

```json
{
  "dependencies": { "dsh-tool-slim": "link:D:/Plugins/dsh-tool-slim" },
  "dsh": { "profile": { "bundles": ["...", "dsh-tool-slim"] } }
}
```

然后 `pnpm install`，重启 DSH。

## 配

```yaml
- insert:
    - id: tool-slim
      name: dsh-tool-slim
      config:
        enabled: true   # 改成 false 就整个空转，不用卸包
```

## 名单怎么维护

打开 `lib/index.js`，改 `SLIM` 数组里的名字。

- 名字要和工具清单里的 `name` 一字不差。写错了不会炸，但也不会生效。
- 启动日志里会有一行 `[tool-slim] 实际划掉 N 个工具`；对不上就是有名字写错了。
- 想临时拿回某个工具：从名单里删掉它，重启。

## 已知边界

- 掩码在 `agent/created` 时挂。**已经开着的会话不受影响**，新会话才生效。
- 懒加载的工具（比如 `windows_computer_use_*` 那批，要先用 `..._tools` 打开）
  在挂掩码那一刻可能还没注册，会被当作「当前不存在」跳过，等于没裁掉。
- 插件升级或卸载后，掩码随作用域一起消失，不需要清理。

## 支持版本

DSH `0.1.7-rc.1` 及以上（依赖 `ctx.tools.restrict()` 与 `agent/created`）。
