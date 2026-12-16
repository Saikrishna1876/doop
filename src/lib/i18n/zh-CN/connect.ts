import type { Catalog } from '..'

export const connect: Catalog['connect'] = {
  blurbClaudeCode: '从终端连接',
  blurbClaude: '将 Doop 添加到 Claude',
  blurbChatgpt: '在浏览器中连接',
  blurbCodex: 'ChatGPT 桌面端与 Codex CLI',
  blurbVibe: 'Vibe CLI 与 Vibe Desktop',
  blurbCursor: '将 Doop 添加到 Cursor',
  otherClientName: '其他 MCP 客户端',
  headlessName: '无头 Agent 或服务器',
  blurbHeadless: '通过 Agent 密钥接入 n8n、Mastra、CI 和脚本',
  blurbOtherClient: '使用手动配置连接',

  chooseTitle: '选择你的 Agent',
  chooseLede: '让你正在使用的 Agent 通过 MCP 在此画布上协作设计。选择你的工具以查看连接步骤。',

  pointAtTitle: '将其指向此画布',
  pointAtWithPrompt: '将以下内容作为第一条消息粘贴发送，其余所需信息均由服务器提供。',
  pointAtNoPrompt: '打开任意画布并告诉 Agent 在该画布上开展工作，其余所需信息均由服务器提供。',
  approveSignInTitle: '批准登录授权',

  claudeCodeLede: '只需三步、约一分钟，Claude Code 就能以你的身份在此画布上设计。',
  claudeCodeAddTitle: '将 Doop 添加为 MCP 服务器',
  claudeCodeAddBefore: '在任意终端中运行一次此命令，它将为所有项目注册 ',
  claudeCodeAddAfter: ' 服务器。',
  claudeCodeSignInTitle: '在 Claude Code 中登录',
  claudeCodeSignInBefore: '在 Claude Code 中输入 ',
  claudeCodeSignInPick: '，选择 ',
  claudeCodeSignInThen: '，然后选择 ',
  claudeCodeSignInAfter: '。浏览器会打开一个标签页供你批准连接。',

  claudeDesktopLede: '从桌面端应用添加 Doop，在 Claude 中确认安装，即可开始协作设计。',
  claudeDesktopAddTitle: '将 Doop 添加到 Claude Desktop',
  claudeDesktopAddBody:
    '在 Doop 桌面端应用中点击“添加到 Claude”，然后在 Claude 中确认安装。你的 Doop 服务器地址会自动填好。',
  claudeDesktopConnectTitle: '连接你的 Doop 账号',
  claudeDesktopConnectBody: '在 Claude 中启用该扩展，在打开的浏览器窗口中登录 Doop 并批准连接。',
  claudeDesktopPointWithPrompt: '新建一个 Claude 对话，在工具菜单中启用 Doop，并将以下内容作为第一条消息发送。',
  claudeDesktopPointNoPrompt: '新建一个 Claude 对话，在工具菜单中启用 Doop，并告诉它要操作哪个画布。',

  claudePublicLede: 'Claude 的在线连接器需要可从公网访问的 HTTPS 服务器。',
  claudeLocalTitle: '此服务器请使用桌面端连接方式',
  claudeLocalBody:
    '当前 Doop 地址为本地地址或使用 HTTP。请在上方选择“桌面端应用”从本机连接，或通过公网 HTTPS 地址访问 Doop。',

  claudeWebLede: '将 Doop 添加到你的 Claude 账号，批准连接即可开始设计，无需下载。',
  claudeWebAddTitle: '将 Doop 添加到 Claude',
  claudeWebAddBody: '打开已预填 Doop 名称和服务器地址的 Claude 页面，核对信息后添加连接器。',
  addToClaude: '添加到 Claude',
  claudeWebApproveBody: '在新连接器上点击“Connect”，浏览器会打开一个标签页供你批准连接。',
  claudeWebPointWithPrompt: '在新的对话中，于工具菜单启用 Doop，并将以下内容作为第一条消息发送。',
  claudeWebPointNoPrompt: '在新的对话中，于工具菜单启用 Doop，并告诉它要操作哪个画布。',

  chatgptPublicLede: 'ChatGPT 需要公网 HTTPS 地址或安全隧道才能访问此 Doop 服务器。',
  chatgptReachTitle: '让你的 Doop 服务器可被访问',
  chatgptReachBody:
    'ChatGPT 无法直接访问此地址。请使用公网 HTTPS 地址打开 Doop 再发起连接，或为此服务器配置 OpenAI Secure MCP Tunnel。',
  chatgptGuide: '查看 ChatGPT 配置指南',

  chatgptLede: '无需下载。打开 ChatGPT，粘贴下方服务器地址并批准 Doop 连接即可。',
  chatgptOpenTitle: '打开 ChatGPT 插件页面',
  chatgptOpenBefore: '在插件页面点击 ',
  chatgptOpenMiddle: ' 按钮，然后选择 ',
  chatgptOpenAfter: '。你的账号或工作区必须允许自定义服务器。',
  chatgptOpenButton: '打开 ChatGPT 配置',
  chatgptAddTitle: '添加 Doop 并登录',
  chatgptAddBefore: '将其命名为 ',
  chatgptAddDescribe: '，描述为设计画布，并将此地址粘贴为 MCP 服务器 URL。选择 ',
  chatgptAddReview: '，检查权限后选择 ',
  chatgptAddAfter: '。按提示登录 Doop 并安装生成的插件。',
  chatgptPointWithPrompt: '新建一个对话，输入 @ 并选择 Doop，然后将以下内容作为第一条消息发送。',
  chatgptPointNoPrompt: '新建一个对话，输入 @ 并选择 Doop，并告诉它要操作哪个画布。',

  codexLede: '从桌面端应用添加 Doop，完成登录即可开始用 Codex 设计。',
  codexAddTitle: '将 Doop 添加到 Codex',
  codexAddBody: 'Doop Desktop 会自动为你配置 Codex，同时支持 Codex CLI 与 ChatGPT 桌面端应用中的 Codex 标签页。',
  codexSignInTitle: '在 Codex 中登录',
  codexSignInBody:
    '打开一个新的 Codex 对话。如果 Doop 需要认证，请在 MCP 设置中登录。若使用 Codex CLI，请运行下方命令并在浏览器中批准连接。',

  vibeLede: '从桌面端应用添加 Doop，完成登录即可开始用 Vibe 设计。',
  vibeAddTitle: '将 Doop 添加到 Vibe',
  vibeAddBody: 'Doop Desktop 会自动为你配置 Vibe，Vibe CLI 与 Vibe Desktop 共用同一份配置。',
  vibeSignInTitle: '在 Vibe 中登录',
  vibeSignInBody: '添加服务器后会自动打开浏览器供你批准连接。在 Vibe 会话中，如果 Doop 提示重新登录，请运行下方命令。',

  cursorLede: '将 Doop 添加到 Cursor，完成登录即可开始协作设计。',
  cursorAddTitle: '将 Doop 添加到 Cursor',
  cursorAddBody: '打开 Cursor 并确认服务器连接，无需下载文件。',
  cursorApproveBody: '在 Cursor 中启用 doop 服务器并完成浏览器登录，之后你的 Agent 即可操作你有权限访问的画布。',
  cursorPointWithPrompt: '打开 Agent 对话框，将以下内容作为第一条消息发送。',
  cursorPointNoPrompt: '打开 Agent 对话框，告诉它要操作哪个画布。',

  mcpLede: 'Doop 是一个支持 OAuth 的 Streamable-HTTP MCP 服务器，任何兼容此协议的客户端都可以在此设计。',
  mcpConfigTitle: '将此服务器添加到客户端的 MCP 配置中',
  mcpConfigBefore: 'Windsurf、Zed、Cline 和 VS Code 都使用类似的 JSON 配置文件，请将 ',
  mcpConfigAfter: ' 条目粘贴进去。',
  mcpApproveBody: '客户端首次连接时会打开浏览器标签页进行授权。之后 Agent 会以你的身份操作，所有修改均归属于你。',

  connectAgentTitle: '连接 {name}',
  claudeMethodAria: 'Claude 连接方式',
  desktopApp: '桌面端应用',
  connectOnline: '在线连接',
  connectionHelp: '连接帮助',
  helpBefore: '如果 Claude 先要求你登录，请回到此处再次点击“添加到 Claude”。你也可以在 Claude 中使用 ',
  helpAfter: ' 并填入此地址：',
  mcpMethodAria: '客户端登录方式',
  mcpBrowser: '通过浏览器登录',
  mcpAgentKey: 'Agent 密钥（无头模式）',
  agentKeyLede: '适用于无人值守、无法打开浏览器的 Agent。该密钥将以你的身份操作你可访问的画布。',
  agentKeyCreateTitle: '创建一个 Agent 密钥',
  agentKeyCreateBody: '以使用它的 Agent 命名。密钥显示时请立即复制——它仅显示一次，你可以随时在设置中吊销。',
  agentKeyOpen: '打开“设置 → Agent 密钥”',
  agentKeySendTitle: '随每次请求携带密钥',
  agentKeySendBody:
    '将服务器配置为通过 Bearer 请求头携带密钥（将 dpk_… 替换为你的密钥）。n8n 的 MCP Client 节点、Mastra 的 MCPClient 及大多数 MCP SDK 都支持此格式。',
  done: '完成',

  arrived: '{name} 已上线——连接成功',
  listening: '正在等待 {name} 连接…',
  yourAgent: '你的 Agent',

  codexSetupTitle: '请打开对应的 Doop 服务器',
  codexSetupBody:
    '此配置链接对应另一个 Doop 服务器或不完整。请在该服务器的桌面端应用中打开“连接 AI”，或在浏览器中使用手动 Codex 配置。',
  vibeSetupTitle: '请打开对应的 Doop 服务器',
  vibeSetupBody:
    '此配置链接对应另一个 Doop 服务器或不完整。请在该服务器的桌面端应用中打开“连接 AI”，或在浏览器中使用手动 Vibe 配置。',
  backToDoop: '返回 Doop',
}
