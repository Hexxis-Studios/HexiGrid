import { beginCreation, saveCreation } from './creation-lifecycle.mjs';
import { randomUUID } from 'node:crypto';
import { codexImageSession } from './codex-image.mjs';
import { generateCreation } from './creative-providers.mjs';
import { chatWorkMode } from '../public/chat-work-mode.mjs';
import '../public/model-cost-policy.js';

const reject = (status, message) => { throw Object.assign(new Error(message), {status}); };

export async function createMedia(req, res, body, services) {
  const { json, getState, authenticatedMemoryOwner, assertCurrentMemoryOwner, isHostRequest,
    requestActionDecision, withChatPolicy, modelProviderSecret, mediaDir, ownerRoomMessage,
    addReceipt, addActivity, saveState, createUsage, activeRoomTurns, assertUsageBudgetRouteSupported } = services;
  const workspace = getState();
  const owner = authenticatedMemoryOwner(req);
  if (!owner || !isHostRequest(req)) return json(res,403,{error:'Create media from the signed-in desktop.'});
  const {imageForm} = services;
  if (imageForm) {
    const {providerId,model,prompt,size,approved,requestId} = body;
    body = {providerId,model,prompt,size,approved,requestId,kind:'image'};
  }
  const {providerId, model, kind, roomId, agentId} = body;
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!prompt || prompt.length > 12000) return json(res,400,{error:'Enter a description up to 12,000 characters.'});
  const native = providerId === 'native-codex-image';
  const provider = native ? {id:providerId,name:'Codex CLI'} : workspace.providers.find(p => p.id === providerId);
  // The picker and engine share the same rules for keyed OpenAI models and custom image providers.
  if (imageForm && globalThis.HexiGridCreationRoutes.route(provider,model,kind) !== 'images')
    return json(res,400,{error:'Choose an enabled image provider and model.'});
  if (body.size !== undefined && (kind !== 'image' || !globalThis.HexiGridCreationRoutes.imageSizes(provider,model).includes(body.size)))
    return json(res,400,{error:'Choose a size offered by this image model.'});
  const room = workspace.rooms.find(r => r.id === roomId);
  const agent = workspace.agents.find(a => a.id === agentId);
  const chat = Boolean(roomId || agentId);
  const binding = agent?.model;
  const risk = provider?.local ? 'low' : imageForm ? 'medium' : 'high';
  const cost = native ? 'plan' : provider?.local ? 'local' : 'api';
  const key = chat ? roomId : providerId;
  const receipt = {action:'generate_' + kind, capability:'generate_media', risk, source:'provider', ...(chat && {agentId,roomId})};
  let job;
  function check(beforeDispatch = true) {
    job?.signal.throwIfAborted();
    assertCurrentMemoryOwner(req,owner,workspace);
    assertUsageBudgetRouteSupported('media generation');
    if (native) {
      const route = services.allowedModel(body.routeId || '');
      if (kind !== 'image' || !workspace.harnessConnections.some(c=>c.id==='codex' && c.enabled!==false) ||
          route?.harnessId !== 'codex' || !route.planAccess || route.remoteModel !== model ||
          agent?.codexPoolAccountId || agent?.codexPoolWorkspaceRef || !body.accountRef)
        reject(403,'Choose an active unpooled Codex CLI ChatGPT model allowed by your settings.');
    } else if (!provider || !workspace.providers.includes(provider) ||
        !globalThis.HexiGridCreationRoutes.route(provider,model,kind)) reject(400,'This connection does not offer the selected tool.');
    if (!native && !globalThis.HexiGridModelCostPolicy.providerAllowed(workspace.settings.modelPolicy,provider))
      reject(403,'Models to allow blocks this connection. Review your model settings.');
    if (!imageForm && (body.cost !== cost || body.approved !== true)) reject(403,'Confirm the selected connection and its cost before generating.');
    const policy = () => requestActionDecision(req,'generate_media',risk);
    if (chat) {
      if (!room || !agent || room.archived || !workspace.rooms.includes(room) || !workspace.agents.includes(agent) ||
          !room.agentIds.includes(agent.id) || agent.model !== binding || body.assignment !== binding ||
          (room.memoryProjectId || null) !== body.projectId) reject(409,'The chat, agent or project changed. Review the request.');
      if (beforeDispatch && activeRoomTurns.has(room.id)) reject(409,'Wait for the current reply to finish.');
      if (withChatPolicy(room,agent.id,policy).decision === 'deny') reject(403,chatWorkMode(room) + ' mode cannot generate media. Choose Sketch or Build in Chat actions.');
    } else {
      const decision = policy();
      if (decision.decision === 'deny') reject(403,decision.reason || 'Media generation is disabled.');
      if (imageForm && decision.decision === 'ask' && body.approved !== true)
        throw Object.assign(new Error(decision.reason),{status:409,approvalRequired:true,policy:decision});
    }
  }
  try { check(); } catch (error) {
    if (error.approvalRequired) return json(res,409,{error:error.message,approvalRequired:true,policy:error.policy});
    throw error;
  }
  if (body.requestId !== undefined && (typeof body.requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(body.requestId)))
    return json(res,400,{error:'Invalid creation request ID.'});
  let dispatched = false;
  try {
    job = beginCreation(workspace,owner.sessionId,key,body.requestId);
    const secret = native ? null : await modelProviderSecret(provider);
    check();
    if (provider.hasKey && !secret) reject(403,'Reconnect this account on the desktop.');
    dispatched = true;
    const output = native ? await codexImageSession({model,prompt,size:body.size,accountRef:body.accountRef,authorize:check,signal:job.signal}) : await generateCreation(provider, secret, {kind,model,prompt,size:body.size,signal:job.signal});
    check(false);
    const id = 'media-' + randomUUID();
    const filename = id + '.' + output.extension;
    const messages = [];
    const createdAt = new Date().toISOString();
    const item = {id, type:kind, filename, mimeType:output.mimeType, size:output.bytes.length,
      prompt, revisedPrompt:output.revisedPrompt || '', model, providerId, createdAt};
    if (chat) {
      const parent = ownerRoomMessage(room,prompt);
      const reply = {id:'msg-' + randomUUID(), role:'agent', agentId, author:agent.name, parentMessageId:parent.id,
        memoryProjectId:room.memoryProjectId || null, content:'Created ' + (kind === 'music' ? 'music' : kind === 'image' ? 'an image' : 'a video') + ' with ' + model + '.', createdAt};
      Object.assign(item,{creatorId:agentId,roomId,messageId:reply.id,project:room.memoryProjectId || ''});
      if (typeof body.dimension === 'string' && /^[a-z0-9][a-z0-9_-]{0,79}(?:\/[a-z0-9][a-z0-9_-]{0,79}){0,11}$/.test(body.dimension)) item.dimension = body.dimension;
      messages.push(parent,reply);
    }
    const usage = Number.isSafeInteger(output.inputTokens) && Number.isSafeInteger(output.outputTokens)
      ? createUsage({agentId,roomId,model:'provider:' + providerId + ':' + model,inputTokens:output.inputTokens,outputTokens:output.outputTokens,source:'media'}) : null;
    const staged = {};
    await saveCreation({workspace,mediaDir,bytes:output.bytes,item,messages,usage,job,saveState,check:()=>check(false),
      receipt:addReceipt({...receipt,status:'completed',detail:provider.name + ' generated ' + filename + ' using ' + model + '.'},staged),
      activity:addActivity('media','Saved ' + kind + ' from ' + provider.name + '.',staged)});
    if (imageForm) return json(res,201,{media:{...item,url:'/api/media/'+id},receipt:staged.receipts[0]});
    return json(res,201,{id, messageId:item.messageId});
  } catch (error) {
    if (job?.signal.aborted) error = job.signal.reason;
    if (getState() === workspace && dispatched) {
      addReceipt({...receipt,status:'failed',detail:job?.signal.aborted ? 'Creation stopped by the owner. Provider usage may still apply.' : 'Generation or local save failed. No fallback request was sent.'});
      await saveState();
    }
    const detail = error instanceof SyntaxError || error.code && !error.status ? 'Could not process or save the provider response.' : error.message;
    return json(res,error.status >= 400 && error.status <= 599 ? error.status : 502,{error:detail});
  } finally { job?.finish(); }
}
