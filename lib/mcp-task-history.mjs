const DIGEST = /^[a-f0-9]{64}$/i;
const RECORD_ID = /^mcp-task-[a-z0-9-]{8,140}$/i;
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
const TASK_ID = /^[^\0\r\n]{1,256}$/;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_RECORDS = 500;

function validReference(reference) {
  if (!reference || typeof reference !== 'object' || Array.isArray(reference)) return false;
  if (Object.keys(reference).some((key) => !['endpointId', 'generation', 'originalOperation', 'taskId'].includes(key))) return false;
  if (reference.generation !== 'v2' || reference.originalOperation !== 'tools/call' ||
      typeof reference.endpointId !== 'string' || reference.endpointId.length > 256 ||
      typeof reference.taskId !== 'string' || !TASK_ID.test(reference.taskId)) return false;
  try { return Buffer.byteLength(JSON.stringify(reference)) <= 8192; } catch { return false; }
}

export function normalizeMcpTaskHistory(records, { timestamp = Date.now() } = {}) {
  if (!Array.isArray(records)) return [];
  return records.filter((record) => record &&
    RECORD_ID.test(String(record.id || '')) && /^[a-zA-Z0-9-]{2,120}$/.test(String(record.serverId || '')) &&
    DIGEST.test(String(record.serverIdentity || '')) && DIGEST.test(String(record.toolSetDigest || '')) &&
    DIGEST.test(String(record.toolDigest || '')) && TOOL_NAME.test(String(record.toolName || '')) &&
    validReference(record.reference) && Number.isFinite(Date.parse(record.createdAt)) &&
    Number.isFinite(Date.parse(record.updatedAt || record.createdAt)) &&
    Date.parse(record.updatedAt || record.createdAt) >= timestamp - MAX_AGE_MS
  ).slice(-MAX_RECORDS).map((record) => ({
    id: record.id,
    serverId: record.serverId,
    serverIdentity: record.serverIdentity,
    toolSetDigest: record.toolSetDigest,
    toolDigest: record.toolDigest,
    toolName: record.toolName,
    reference: { endpointId: record.reference.endpointId, generation: 'v2', originalOperation: 'tools/call', taskId: record.reference.taskId },
    status: ['working', 'input_required', 'cancel_requested', 'completed', 'failed', 'cancelled'].includes(record.status) ? record.status : 'working',
    createdAt: new Date(Date.parse(record.createdAt)).toISOString(),
    updatedAt: new Date(Date.parse(record.updatedAt || record.createdAt)).toISOString()
  }));
}

// The protocol reference is a remote task handle; never return it to ordinary UI state.
export function publicMcpTaskRecord(record) {
  if (!record) return null;
  return {
    id: record.id,
    serverId: record.serverId,
    toolName: record.toolName,
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt
  };
}

export function updateMcpTaskHistory(records, task, { timestamp = new Date().toISOString() } = {}) {
  const clock = { timestamp: Date.parse(timestamp) };
  const next = normalizeMcpTaskHistory(records, clock);
  const normalized = normalizeMcpTaskHistory([{ ...task, updatedAt: timestamp }], clock);
  if (!normalized.length) throw new Error('The remote task reference could not be saved safely.');
  const index = next.findIndex((item) => item.id === normalized[0].id);
  if (index >= 0) next[index] = normalized[0]; else next.push(normalized[0]);
  return next.slice(-MAX_RECORDS);
}

export function publicMcpTaskSnapshot(record, remote = null) {
  const requests = remote?.task?.raw?.inputRequests;
  const inputRequests = requests && typeof requests === 'object' && !Array.isArray(requests)
    ? Object.entries(requests).slice(0, 5).map(([requestId, request]) => ({
      id: requestId.slice(0, 160),
      method: request?.method === 'sampling/createMessage' ? request.method : 'unsupported',
      messages: Array.isArray(request?.params?.messages) ? request.params.messages.slice(-8).map((message) => ({
        role: ['user', 'assistant'].includes(message?.role) ? message.role : 'unknown',
        text: (Array.isArray(message?.content) ? message.content : [message?.content]).filter((part) => part?.type === 'text').map((part) => String(part.text || '').slice(0, 1000)).join('\n').slice(0, 1000)
      })) : []
    })) : [];
  return {
    task: publicMcpTaskRecord(record),
    remote: remote ? {
      status: remote.task.status,
      statusMessage: String(remote.task.statusMessage || '').slice(0, 500),
      createdAt: remote.task.createdAt || null,
      lastUpdatedAt: remote.task.lastUpdatedAt || null,
      inputRequests
    } : null,
    ...(remote?.result !== undefined ? { result: remote.result } : {})
  };
}
