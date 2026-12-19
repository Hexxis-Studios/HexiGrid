import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { dotInitiativeAllowed, dotDirectRoomId, dotLink, dotOwnerId } from './dot-room-mail.mjs';

// The relay key identifies an address. This separate key only attests to
// actions taken by an authenticated owner in this desktop workspace.
export async function loadDotAuthor(vault, deviceId, pinned) {
  if (!vault?.isAvailable() || !/^device-[a-f0-9-]{36}$/i.test(deviceId)) {
    throw Error('Unlock the credential vault on this PC to verify Dot messages.');
  }
  const ref = 'dot-author-' + deviceId;
  let pem = await vault.get(ref);
  if (!pem && !pinned && vault.isAvailable()) {
    const {privateKey} = generateKeyPairSync('ed25519');
    const value = privateKey.export({type:'pkcs8',format:'pem'});
    await vault.set(ref,value);
    pem = await vault.get(ref);
    if (pem?.trim() !== value.trim()) throw Error('Could not verify the saved Dot signing key.');
  }
  if (!pem) throw Error('The saved Dot signing key is missing. Restore this PC’s vault.');
  return dotAuthor(createPrivateKey(pem),pinned);
}

export function dotAuthor(key, pinned) {
  if (key?.type !== 'private' || key.asymmetricKeyType !== 'ed25519') throw Error('Invalid Dot signing key.');
  const publicKey = createPublicKey(key).export({format:'jwk'}).x;
  if (pinned && pinned !== publicKey) throw Error('The saved Dot signing key changed. Check this PC’s vault.');
  const signFields = fields => sign(null,Buffer.from(JSON.stringify(['HG-Dot-v1',...fields])),key).toString('base64url');
  // A durable room entry, transcript, agent turn or imported "user" role
  // cannot be turned into a new signed command. Only the original send is
  // eligible, once per selected Link. Nothing private goes into the state.
  const sends = new WeakMap();
  return {
    publicKey,
    remember(room, message, links) {
      if (message?.role !== 'user' || !room.messages.includes(message) || room.archived) return;
      const intended = new Set(links.filter(link => link.dotRelay && dotLink(link) && room.agentIds.includes(link.agentId)));
      if (intended.size) sends.set(message,{room,roomId:room.id,id:message.id,text:message.content,intended,at:Date.now()});
    },
    attach(origin, link, room, turn) {
      if (!origin || !link?.dotRelay || !dotLink(link) || room.archived || !room.agentIds.includes(link.agentId) ||
          turn?.status !== 'queued' || turn.linkId !== link.id || !turn.eventId || turn.initiativeTaskId ||
          turn.dotOwnerId !== dotOwnerId(link) || turn.dotOwnerProof) return;
      const message = room.messages.find(m => m.id === turn.ownerMessageId && m.role === 'user');
      const send = sends.get(message);
      const issued = Date.now();
      const expires = Math.min(Date.parse(turn.expiresAt),issued + 15*60_000);
      if (!send || send.room !== room || send.roomId !== room.id || send.id !== message.id ||
          send.text !== message.content || typeof send.text !== 'string' || send.text.length > 12000 ||
          issued - send.at > 15*60_000 || !(expires > issued) || !send.intended.delete(link)) return;
      const digest = createHash('sha256').update(send.text).digest('base64url');
      turn.dotOwnerProof = {issued,expires,signature:signFields(
        ['message',origin,link.id,turn.dotOwnerId,room.id,turn.eventId,issued,expires,digest])};
    },
    initiative(origin, workspace, link, room, turn, event) {
      if (!origin || !dotInitiativeAllowed(workspace,link,room,turn) || !workspace.rooms.includes(room) ||
          !workspace.agentLinks.includes(link) || event.id !== turn.eventId || event.metadata.roomId !== room.id ||
          !room.messages.some(m=>m.linkedTurn===turn && m.agentId===link.agentId)) return;
      const issued = Date.now(), expires = Math.min(Date.parse(turn.expiresAt),issued+900000);
      const digest = createHash('sha256').update(event.text).digest('base64url');
      return {issued,expires,signature:signFields(['initiative',origin,link.id,dotOwnerId(link),room.id,event.id,issued,expires,digest])};
    },
    challenge(origin, link, rooms, nonce) {
      const roomId = dotDirectRoomId(link,rooms);
      const ownerId = dotOwnerId(link);
      if (!origin || !roomId || !ownerId || typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{22,96}$/.test(nonce)) return;
      return signFields(['challenge',origin,link.id,ownerId,roomId,nonce]);
    }
  };
}
