import type { Catalog } from '..'

export const agentKeys: Catalog['agentKeys'] = {
  loadFailed: '无法加载你的密钥',
  createFailed: '无法创建该密钥',
  revokeFailed: '无法吊销该密钥',

  title: 'Agent 密钥',
  description:
    '用于 MCP 端点的 Bearer 凭证，适用于无法打开浏览器登录的无头 Agent（如 Mastra 工作流、n8n、CI）。密钥将代表你的身份：其所有设计操作都归属于你，访问范围与你一致。吊销后会立即失效。',
  newKeyRow: '新建密钥',
  creating: '创建中…',
  createKey: '创建密钥',
  namePlaceholder: '用途名称，例如 mastra-prod',
  nameAria: 'Agent 密钥名称',

  yourNewKey: '你的新密钥',
  copyNow: '请立即复制——密钥仅显示一次，服务端仅保存其哈希值。',
  headlessConfigLabel: '无头客户端的 MCP 配置',

  revokeAria: '吊销 {name}',
  revoke: '吊销',
  createdLastUsed: '创建于 {created} · 上次使用于 {used}',
  createdNeverUsed: '创建于 {created} · 从未使用',
  noKeysRow: '暂无密钥',
  noKeysNote: '交互式客户端（Claude Code、Codex）无需密钥——它们会通过 OAuth 登录。',

  revokeConfirmTitle: '吊销“{name}”？',
  revokeConfirmDescription: '使用该密钥的 Agent 将立即失去访问权限。',
  revokeConfirm: '吊销密钥',

  connectedTitle: '已连接的 Agent',
  connectedDescription:
    '通过浏览器授权登录的 Agent，例如 Claude Code、Codex 或 Cursor。断开连接前它们都会以你的身份操作；断开后会立即退出登录，如需再次使用可重新发起授权。',
  connectedLoadFailed: '无法加载已连接的 Agent',
  connectedDisconnectFailed: '无法断开该 Agent 的连接',
  connectedUsed: '连接于 {connected} · 上次使用于 {used}',
  disconnect: '断开连接',
  disconnectAria: '断开 {name}',
  noConnectedRow: '暂未连接',
  noConnectedNote: '你在浏览器中批准授权后，Agent 会显示在这里。',
  disconnectConfirmTitle: '断开“{name}”？',
  disconnectConfirmDescription: '其访问令牌和刷新令牌会立即失效。如需再次使用，请重新连接并批准授权。',
  disconnectConfirm: '断开连接',
}
