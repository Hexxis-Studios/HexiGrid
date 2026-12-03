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
    { view: 'mcp-servers', label: 'MCP servers', icon: 'server' },
    { view: 'plugins', label: 'Plugins', icon: 'plugin' },
    { view: 'hexikeys', label: 'HexiKeys', icon: 'key' }
  ] },
  {
    id: 'connections', label: 'Connections', icon: 'link',
    views: [
      { view: 'providers', label: 'AI connections', icon: 'models' },
      { view: 'models', label: 'Available models', icon: 'models' },
      { view: 'codex-cli', label: 'Codex CLI', icon: 'terminal' },
      { view: 'integrations', label: 'Agent connections', icon: 'link' },
      { view: 'ilands-runner', label: 'iLands Runner', icon: 'runner' },
      { view: 'setup-prompts', label: 'Setup prompts', icon: 'guide' },
      { view: 'setup', label: 'Accounts & devices', icon: 'device' }
    ]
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
