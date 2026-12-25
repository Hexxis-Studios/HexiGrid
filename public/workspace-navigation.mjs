export const DOT_PAIRING_ENABLED = false;
const phoneLink = Boolean(globalThis.window?.HexiGridAndroidProviderHttp);

export const connectionProviderGroups = [
  { id: 'providers', label: 'Models & providers', icon: 'models', views: [
    { view: 'connect-openai', label: 'ChatGPT / OpenAI', mark: 'chatgpt', preset: 'openai', harness: 'codex' },
    { view: 'connect-claude', label: 'Claude / Anthropic', mark: 'claude', preset: 'anthropic', harness: 'claude-code' },
    { view: 'connect-gemini', label: 'Gemini / Google', mark: 'googlegemini', preset: 'google' },
    { view: 'connect-grok', label: 'Grok / xAI', mark: 'grok', preset: 'grok', harness: 'grok' },
    { view: 'connect-glm', label: 'GLM / Z.ai', mark: 'z-ai', preset: 'glm' },
    { view: 'connect-deepseek', label: 'DeepSeek', mark: 'deepseek', preset: 'deepseek' },
    { view: 'connect-opencode', label: 'OpenCode', mark: 'opencode', preset: 'opencodezen', harness: 'opencode' },
    { view: 'connect-hugging-face', label: 'Hugging Face', mark: 'huggingface', preset: 'hf' }
  ] },
  { id: 'local', label: 'Local models', icon: 'server', views: [
    { view: 'connect-ollama', label: 'Ollama', mark: 'ollama', preset: 'ollama', local: true },
    { view: 'connect-lm-studio', label: 'LM Studio', mark: 'lmstudio', preset: 'lmstudio', local: true },
    { view: 'connect-on-device', label: 'On-device models', kind: 'device' },
    { view: 'connect-local-server', label: 'Local model servers', preset: 'localcustom', local: true }
  ] },
  { id: 'external', label: 'External agents', icon: 'agents', views: [
    { view: 'connect-muse', label: 'Muse / Meta AI', mark: 'muse', privatePairing: 'muse' },
    { view: 'connect-ilanders', label: 'Native iLands agents', mark: 'ilands', privatePairing: 'ilands' },
    ...(phoneLink ? [] : [
      ...(DOT_PAIRING_ENABLED ? [{ view: 'connect-dots', label: 'ChatGPT Dots', mark: 'chatgpt', privatePairing: 'dot' }] : []),
      { view: 'connect-hermes', label: 'Hermes', mark: 'hermes', privatePairing: 'hermes' },
      { view: 'connect-cursor', label: 'Cursor', mark: 'cursor', privatePairing: 'cursor' }
    ]),
    { view: 'integrations', label: 'Paired agents', icon: 'link' },
    { view: 'ilands-runner', label: 'iLands Runner', mark: 'ilands', icon: 'runner' }
  ] },
  { id: 'destinations', label: 'Tools & destinations', icon: 'tools', views: [
    { view: 'github', label: 'GitHub', icon: 'workspace' },
    { view: 'discord', label: 'Discord', icon: 'chat' },
    { view: 'mcp-servers', label: 'MCP servers', mark: 'mcp', icon: 'server' },
    { view: 'plugins', label: 'Plugins', icon: 'plugin' },
    { view: 'connected-browsers', label: 'Connected browsers', icon: 'browser' },
    { view: 'device-sharing', label: 'Device sharing', icon: 'device' },
    { view: 'tailscale', label: 'Tailscale', mark: 'tailscale', icon: 'link' },
    { view: 'google-drive', label: 'Google Drive', mark: 'google-drive', icon: 'folder' }
  ] }
];

export const agentPairingOptions = [
  ...connectionProviderGroups.filter(group => group.id === 'external').flatMap(group => group.views)
    .filter(item => item.privatePairing),
  { view: 'connect-gemini', label: 'Gemini app (setup information)' },
  { view: 'other-agent', label: 'Other agent that can run a Link client', privatePairing: 'generic' }
];

export const navigationGroups = [
  { id: 'dashboard', label: 'Dashboard', icon: 'home', views: [
    { view: 'overview', label: 'Overview', icon: 'dashboard' },
    { view: 'usage', label: 'Usage', icon: 'usage' },
    { view: 'activity', label: 'Activity', icon: 'activity' }
  ] },
  { id: 'agents', label: 'Agents', icon: 'agents', views: [
    { view: 'room', label: 'Chat', icon: 'chat' },
    { view: 'live', label: 'Calls', icon: 'call' },
    { view: 'agents', label: 'Agent profiles', icon: 'agents' },
    { view: 'agent-records', label: 'Agent records', icon: 'file' }
  ] },
  { id: 'neural', label: 'Neural Map', icon: 'neural', views: [
    { view: 'neural', label: 'Neural Map', icon: 'neural' },
    { view: 'memory', label: 'Memory', icon: 'memory' },
    { view: 'skills', label: 'Skills', icon: 'skill' },
    { view: 'rules', label: 'Rules', icon: 'shield' },
    { view: 'goals', label: 'Goals', icon: 'goal' }
  ] },
  { id: 'work', label: 'Work', icon: 'workspace', views: [
    { view: 'tasks', label: 'Tasks', icon: 'tasks' },
    { view: 'workspace', label: 'Workspace', icon: 'folder' },
    { view: 'dimensions', label: 'Dimensions', icon: 'layers' },
    { view: 'browser', label: 'HexOS Browser', icon: 'browser' },
    { view: 'virtual-computer', label: 'HexOS', icon: 'vm' }
  ] },
  { id: 'entertainment', label: 'Entertainment', icon: 'gamepad', views: [
    { view: 'games', label: 'Games', icon: 'gamepad' },
    { view: 'steamos', label: 'SteamOS', icon: 'vm' },
    { view: 'media', label: 'Media', icon: 'media' }
  ] },
  { id: 'tools', label: 'Tools & integrations', icon: 'tools', views: [
    { view: 'image-generator', label: 'Image generator', icon: 'image' },
    { view: 'hexikeys', label: 'HexiKeys', icon: 'key' }
  ] },
  {
    id: 'connections', label: 'Connections', icon: 'link',
    views: [
      { view: 'providers', label: 'Add connection', icon: 'link' },
      ...connectionProviderGroups.flatMap(group => group.views.map(item => ({ ...item, icon: item.icon || group.icon, subgroup: group.id }))),
      { view: 'models', label: 'Available models', icon: 'models' },
      { view: 'setup', label: 'Accounts & devices', icon: 'device' },
      { view: 'setup-prompts', label: 'Setup prompts', icon: 'guide' }
    ], subgroups: connectionProviderGroups
  },
  {
    id: 'configure', label: 'Configure', icon: 'settings',
    views: [
      { view: 'assistant', label: 'Assistant', icon: 'assistant' },
      { view: 'access', label: 'Workspace permissions', icon: 'shield' },
      { view: 'settings', label: 'Settings', icon: 'settings' },
      { view: 'guide', label: 'Help', icon: 'help' },
      { view: 'communication', label: 'How agents talk', icon: 'speech' }
    ],
    links: [{ href: '/agent-interface.html', label: 'Agent interface', icon: 'assistant' }]
  }
];
