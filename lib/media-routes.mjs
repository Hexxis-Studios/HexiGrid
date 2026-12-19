import { readLinkedCreation } from './linked-creations.mjs';
import { downloadMetadataArtwork, lookupMediaMetadata } from '../public/media-metadata.mjs';

export async function handleMediaRequest(req, res, {
  pathname, method, url, state, json, readBody, authenticatedMemoryOwner, findAgent,
  currentActiveMemoryLineage, vmHostOwner, requestSecurityHeaders, workspaceRoot
}) {
  const match = /^\/api\/media\/linked-output\/(msg-[a-z0-9-]+)$/.exec(pathname);
  if (method==='GET' && match) {
    if (!authenticatedMemoryOwner(req)) return json(res,403,{error:'Sign in to view agent media.'});
    const room = state.rooms.find(r=>r.messages?.some(m=>m.id===match[1]));
    const msg = room?.messages.find(m=>m.id===match[1]);
    try {
      if (msg?.role!=='agent' || !msg.linkedCreation) throw Error();
      const agent=findAgent(msg.agentId);
      const output=await readLinkedCreation(workspaceRoot,agent,msg.linkedCreation.file);
      if (!authenticatedMemoryOwner(req) || !currentActiveMemoryLineage(agent) || !room.messages.includes(msg) ||
          output.kind!==msg.linkedCreation.kind) throw Error();
      res.writeHead(200,{'content-type':output.mimeType,'content-length':output.bytes.length,
        'x-content-type-options':'nosniff','cache-control':'private, no-store','content-security-policy':"default-src 'none'; sandbox"});
      return res.end(output.bytes);
    } catch { return json(res,404,{error:'This agent attachment is unavailable.'}); }
  }
  if (method === 'GET' && pathname === '/api/media/linked') {
    if (!authenticatedMemoryOwner(req)) return json(res, 403, { error:'Sign in to view agent media.' });
    const agent = findAgent(url.searchParams.get('agentId'));
    if (!agent) return json(res, 404, { error:'Agent profile not found.' });
    return json(res, 200, { items:(state.linkedAgentMedia || []).filter(item =>
      item.agentId === agent.id && item.lineageId === currentActiveMemoryLineage(agent)) });
  }
  if (method === 'POST' && ['/api/media/metadata', '/api/media/artwork'].includes(pathname)) {
    if (!vmHostOwner(req)) return json(res, 403, { error: 'Sign in as the workspace owner to use online metadata.' });
    const body = await readBody(req, 8 * 1024);
    try {
      if (pathname === '/api/media/metadata') return json(res, 200, await lookupMediaMetadata(body, { host: true }));
      const image = await downloadMetadataArtwork(body.image, { host: true });
      const bytes = Buffer.from(await image.arrayBuffer());
      res.writeHead(200, { ...requestSecurityHeaders(image.type), 'content-type': image.type, 'content-length': bytes.length, 'cache-control': 'no-store' });
      return res.end(bytes);
    } catch (error) {
      return json(res, error.status || 502, { error: error.status ? error.message : 'The metadata provider did not respond. Try again or choose a different provider.' });
    }
  }
}
