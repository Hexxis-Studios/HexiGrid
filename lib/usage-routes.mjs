import { usageBudgetFeedback } from './budget-feedback.mjs';
import { commitUsageBudget } from './usage-report.mjs';

export async function handleUsageRequest(req, res, {
  pathname, method, json, readBody, getState, findRoom, findAgent, safeTraceId,
  browserPromptBindings, assertBrowserPromptContext, reserveBrowserUsage, isHostRequest,
  authenticatedMemoryOwner, assertCurrentMemoryOwner, ownerPolicy, saveState, addReceipt,
  allowedModel, cleanString, abandonBrowserUsage, settleBrowserUsage, recordUsage, addActivity
}) {
  const state = getState();
  if (pathname === '/api/usage/budget' && method === 'GET') {
    return json(res, 200, { budget: usageBudgetFeedback(state.settings.tokenBudget7d, state.usage), enforcement: 'reserved-direct-provider-browser-webllm-and-fail-closed-unmetered-routes', note: 'Local recorded-token target. Direct API and browser WebLLM routes reserve when output limits are enforceable. Unmetered local harness, tool, and media routes are refused while a limit is configured. Estimates are not exact provider billing.' });
  }
  if (pathname === '/api/usage/reserve' && method === 'POST') {
    const body = await readBody(req);
    const room = body?.roomId ? findRoom(safeTraceId(body.roomId)) : null;
    const agent = body?.agentId ? findAgent(safeTraceId(body.agentId)) : null;
    const parentId = safeTraceId(body?.parentMessageId);
    const parent = room?.messages.findLast(item => item.role === 'user' && (!parentId || item.id === parentId));
    const guarded = body?.workspaceContextTag !== undefined || browserPromptBindings.get(parent)?.has(agent?.id);
    const authorize = guarded ? () => assertBrowserPromptContext(req, room, agent, parent, body.workspaceContextTag, 'generation began', body.model) : undefined;
    try { return json(res, 200, await reserveBrowserUsage(body, authorize)); }
    catch (error) { return json(res, error.status || 400, { error: error.message, ...(error.code ? { code: error.code } : {}) }); }
  }
  if (pathname === '/api/usage/budget' && method === 'PUT') {
    const owner = isHostRequest(req) && authenticatedMemoryOwner(req);
    if (!owner) return json(res, 403, { error: 'Only the local owner can change the token budget.' });
    const workspace = state;
    const body = await readBody(req);
    const authorize = () => {
      assertCurrentMemoryOwner(req, owner, workspace);
      const denied = ownerPolicy('write_workspace', 'high', body.approved);
      if (denied) throw Object.assign(new Error(denied.error || 'Current policy does not allow budget changes.'), { status: denied.denied ? 403 : 409 });
    };
    try { return json(res, 200, await commitUsageBudget(workspace, body, { authorize, saveState, addReceipt })); }
    catch (error) { return json(res, error.status || 500, { error: error.message }); }
  }
  if (pathname === '/api/usage/browser' && method === 'POST') {
    const body = await readBody(req);
    const route = allowedModel(cleanString(body.model));
    if (!route?.browser) return json(res, 400, { error: 'Choose an on-device browser model.' });
    if (body.failed === true) {
      abandonBrowserUsage(cleanString(body.reservationId));
      return json(res, 200, { ok: true, metering: 'unconfirmed-estimate-retained' });
    }
    if (getState().settings.tokenBudget7d != null && !body.reservationId) {
      return json(res, 409, { error: 'Reserve the 7-day token allowance before on-device inference.', code: 'USAGE_RESERVATION_REQUIRED' });
    }
    const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
    try {
      if (body.reservationId) settleBrowserUsage({ reservationId: body.reservationId, model: route.id, agentId: null,
        inputTokens: count(body.inputTokens), outputTokens: count(body.outputTokens), inputText: body.inputText, outputText: body.outputText });
      else recordUsage({
        model: route.id, inputTokens: count(body.inputTokens), outputTokens: count(body.outputTokens),
        inputText: body.inputText, outputText: body.outputText, source: 'browser-webllm'
      });
    } catch (error) { return json(res, error.status || 409, { error: error.message, ...(error.code ? { code: error.code } : {}) }); }
    addActivity('model', 'The local control assistant used a model running in this browser.');
    await saveState();
    return json(res, 200, { ok: true });
  }
}
