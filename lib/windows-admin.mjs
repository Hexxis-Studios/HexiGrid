import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

export const WINDOWS_ADMIN_CAPABILITY = 'windows-admin-tasks';
const namePattern = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,79}$/;
const schedulerScript = String.raw`
$ErrorActionPreference = 'Stop'
$scheduler = New-Object -ComObject Schedule.Service
$scheduler.Connect()
try { $folder = $scheduler.GetFolder('\HexiGrid') }
catch {
  if ($env:HEXIGRID_ADMIN_TASK_OPERATION -ne 'list') { throw }
  '[]'
  return
}
if ($env:HEXIGRID_ADMIN_TASK_OPERATION -eq 'list') {
  ConvertTo-Json -InputObject @($folder.GetTasks(0) | Where-Object {
    $_.Enabled -and $_.Definition.Settings.AllowDemandStart -and
      ($_.Definition.Principal.RunLevel -eq 1 -or $_.Definition.Principal.UserId -in @('SYSTEM','S-1-5-18'))
  } | ForEach-Object { $_.Name }) -Compress
  return
}
$task = $folder.GetTask($env:HEXIGRID_ADMIN_TASK_NAME)
if (!$task.Enabled -or !$task.Definition.Settings.AllowDemandStart -or
    ($task.Definition.Principal.RunLevel -ne 1 -and $task.Definition.Principal.UserId -notin @('SYSTEM','S-1-5-18'))) { throw 'The registered task is unavailable.' }
if ($task.State -in @(2,4)) { throw 'The registered task is already queued or running.' }
$instance = $task.Run($null)
if (!$instance) { throw 'Task Scheduler did not return a running instance.' }
@{ instanceId = $instance.InstanceGuid } | ConvertTo-Json -Compress
`;

const failure = (message, status) => Object.assign(new Error(message), { status });

export function createWindowsAdmin({
  platform = process.platform,
  systemRoot = process.env.SystemRoot,
  taskNames = process.env.HEXIGRID_WINDOWS_ADMIN_TASKS,
  execute = promisify(execFile)
} = {}) {
  const allowed = new Set(String(taskNames || '').split(',').map(name => name.trim()).filter(name => namePattern.test(name)));
  const supported = platform === 'win32' && Boolean(systemRoot && path.win32.isAbsolute(systemRoot));
  const pending = new Set();
  const query = async (operation, name = '') => {
    const powershell = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    try {
      const { stdout } = await execute(powershell, ['-NoProfile', '-NonInteractive', '-Command', schedulerScript], {
        timeout: 8000, maxBuffer: 64 * 1024, windowsHide: true,
        env: { ...process.env, HEXIGRID_ADMIN_TASK_OPERATION: operation, HEXIGRID_ADMIN_TASK_NAME: name }
      });
      return JSON.parse(stdout.trim());
    } catch {
      throw failure('Windows Task Scheduler could not complete the request. Check the task registration and its Windows permissions.', 409);
    }
  };

  return {
    async status() {
      if (!supported || !allowed.size) return { supported, tasks: [] };
      const result = await query('list');
      return { supported, tasks: Array.isArray(result) ? result.filter(name => allowed.has(name)).sort() : [] };
    },
    async start(name, authorize) {
      if (!supported || !allowed.has(name)) throw failure('Choose an owner-configured Windows Admin task.', 403);
      if (pending.has(name)) throw failure('This Admin task already has a pending start request.', 409);
      pending.add(name);
      try {
        authorize();
        const result = await query('run', name);
        if (typeof result?.instanceId !== 'string' || !result.instanceId) throw failure('Windows did not confirm the task was queued.', 502);
        return { task: name, instanceId: result.instanceId, status: 'submitted' };
      } finally { pending.delete(name); }
    }
  };
}
