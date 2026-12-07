import { randomUUID } from 'node:crypto';
import { handoffFingerprint, ownerQuotedRoomHandoff, parseNaturalRoomHandoff, parseRoomHandoff, removeDuplicateHandoffQuestion } from './room-handoff.mjs';
import { roomTurnContext } from './room-turn-context.mjs';
import { LINKED_ROOM_DISCUSSION_WAIT_MS, MAX_ROOM_DISCUSSION_ROUNDS, parseRoomDiscussionDecision } from './room-discussion.mjs';

// The encrypted room owns its continuation; an HTTP connection does not.
export const ongoingRoomReply = room => ['ready','waiting','running'].includes(room?.replyChain?.status);
const unavailableDiscussionPeer = (chain, id) => ['failed', 'timed-out'].includes(chain.responseOutcomes?.[id]);
const discussionPeers = (room, chain) => (chain.discussionParticipants || chain.agentIds || [])
  .filter(id => room.agentIds.includes(id) && !unavailableDiscussionPeer(chain, id));
const openHandoffReview = (room, chain) => room.messages.some(item => item.messageType === 'agent-handoff' &&
  item.turnRequestId === chain.requestId && item.handoffReview && item.handoffReview.state !== 'verified');

export function cancelRestoredRoomWork(room) {
  const pendingIds = new Set((Array.isArray(room.pendingHandoffs) ? room.pendingHandoffs : []).map(item => item?.messageId));
  if (ongoingRoomReply(room) && room.replyChain?.handoff) pendingIds.add(room.replyChain.ownerMessageId);
  return {
    ...room,
    messages: Array.isArray(room.messages) ? room.messages.map(message => pendingIds.has(message?.id) && message.messageType === 'agent-handoff' && message.handoffStatus === 'pending'
      ? { ...message, handoffStatus: 'cancelled', handoffDispatchStatus: 'cancelled' } : message) : room.messages,
    pendingHandoffs: [],
    replyChain: room.replyChain ? { ...room.replyChain, status: 'cancelled', error: 'Paused after backup restore. Send a new message to continue.' } : undefined
  };
}

export function createRoomContinuations({rooms, save, publish, turns, findAgent, isBrowser, isLinked, queue, wait, respond, message, validate, releaseTransfer, prepareCompleted, completed, resumed}) {
  const workers = new Map();
  const linkedAgent = agent => typeof isLinked === 'function'
    ? isLinked(agent)
    : ['agent-link','ilands-link'].includes(agent?.transport);
  async function persist() { await save(); publish(); }
  async function drainPendingHandoff(room) {
    if (!room || room.archived || !Array.isArray(room.pendingHandoffs) || !room.pendingHandoffs.length || workers.has(room.id) || turns.has(room.id) || ongoingRoomReply(room)) return false;
    if (room.replyChain && (room.replyChain.status !== 'completed' || room.replyChain.approvalPending || room.replyChain.needsOwnerInput)) return false;
    let source;
    while (room.pendingHandoffs.length) {
      const next=room.pendingHandoffs.shift();
      const candidate=room.messages.find(item=>item.id===next.messageId&&item.messageType==='agent-handoff');
      if (candidate && room.agentIds.includes(candidate.handoffFromAgentId) && room.agentIds.includes(candidate.handoffToAgentId)) {
        source=candidate;
        break;
      }
      if (candidate) candidate.handoffStatus='failed';
    }
    if (!source) { await persist(); return false; }
    const path=[...new Set([...(Array.isArray(source.handoffPath)?source.handoffPath:[]),source.handoffFromAgentId,source.handoffToAgentId])];
    room.replyChain={requestId:randomUUID(),ownerMessageId:source.id,agentIds:[source.handoffToAgentId],index:0,status:'ready',
      progressVersion:1,createdAt:new Date().toISOString(),handoff:true,handoffFromAgentId:source.handoffFromAgentId,
      handoffPath:path,handoffSources:[source.handoffFromAgentId], handoffHistory:source.handoffHistory || []};
    await persist();
    kick(room);
    return true;
  }
  async function handoff(room, source) {
    if (!room || room.archived || source?.messageType!=='agent-handoff' || !room.messages.some(item=>item.id===source.id) ||
        !room.agentIds.includes(source.handoffFromAgentId) || !room.agentIds.includes(source.handoffToAgentId) || source.handoffFromAgentId===source.handoffToAgentId) {
      throw Object.assign(new Error('This directed room handoff is no longer valid.'),{status:409});
    }
    room.pendingHandoffs ||= [];
    const chain = room.replyChain;
    if (room.pendingHandoffs.some(item=>item.messageId===source.id) || chain?.ownerMessageId===source.id ||
        (source.turnRequestId && source.turnRequestId === chain?.requestId)) return {accepted:true,duplicate:true,started:false};
    const parent = room.messages.find(item=>item.id===source.inReplyTo)?.linkedTurn;
    if (chain?.discussion && chain.status === 'waiting' && parent?.requestId === chain.currentLinkedRequestId &&
        parent?.eventId === chain.currentLinkedEventId && chain.agentIds.indexOf(source.handoffToAgentId, chain.index + 1) >= 0) {
      source.turnRequestId = chain.requestId;
      source.handoffStatus = 'pending';
      await persist();
      return {accepted:true,duplicate:false,started:true};
    }
    source.handoffStatus='pending';
    room.pendingHandoffs.push({messageId:source.id});
    await persist();
    const started=await drainPendingHandoff(room);
    return {accepted:true,duplicate:false,started};
  }
  function kick(room) {
    if (workers.has(room.id) || !ongoingRoomReply(room)) return;
    const chain = room.replyChain;
    chain.controlId ||= chain.requestId;
    chain.controlVersion ||= 1;
    if (chain.status === 'ready' && chain.progressVersion === undefined) chain.progressVersion = 1;
    const turn = {requestId:chain.requestId,controller:new AbortController()};
    if (turns.has(room.id)) return;
    turns.set(room.id,turn);
    const work = (async () => {
      try {
        // Paired agents are listeners in a group room, not a serial chain of
        // blocking responders. Deliver the same saved snapshot to every
        // selected Link before any local model can delay the room turn.
        if (!chain.discussion && !chain.linkBroadcastComplete) {
          const roomTurnTranscript = roomTurnContext(room, { parentId: chain.ownerMessageId, linked: true });
          chain.linkEvents ||= {};
          for (const agentId of chain.agentIds || []) {
            if (Object.hasOwn(chain.linkEvents, agentId)) continue;
            const agent = findAgent(agentId);
            if (!agent || !room.agentIds.includes(agentId)) {
              chain.linkEvents[agentId] = { failed: true };
              room.messages.push({ id:'msg-' + randomUUID(), role:'system', agentId, author:'System', content:'This participant is no longer available for this room message.', createdAt:new Date().toISOString() });
              continue;
            }
            try {
              validate(agent, chain);
              const queued = queue(room, agent, chain, roomTurnTranscript);
              if (queued) chain.linkEvents[agentId] = queued.linkedTurn.eventId;
            } catch (error) {
              // One disconnected or disallowed Link must not hide the message
              // from the other room participants.
              chain.linkEvents[agentId] = { failed: true };
              const failedHandoff=room.messages.find(item=>item.id===chain.ownerMessageId&&item.messageType==='agent-handoff');
              if (failedHandoff) failedHandoff.handoffStatus='failed';
              room.messages.push({ id:'msg-' + randomUUID(), role:'system', agentId, author:'System', content:`${agent.name} could not receive this room message: ${error.message}`, createdAt:new Date().toISOString() });
            }
          }
          chain.linkBroadcastComplete = true;
          await persist();
        }
        if (turn.controller.signal.aborted) return;
        if (room.archived) throw new Error('Room archived. Remaining responders were not run.');
        const ownerMessage=room.messages.find(item=>item.id===chain.ownerMessageId);
        const validOrigin=ownerMessage?.role==='user'||ownerMessage?.messageType==='agent-handoff'&&ownerMessage.handoffToAgentId===chain.agentIds?.[0];
        if (!Array.isArray(chain.agentIds) || !chain.agentIds.length || !Number.isSafeInteger(chain.index) || chain.index<0 || chain.index>chain.agentIds.length || !validOrigin) throw new Error('The saved continuation is incomplete. Send a new message to continue.');

        // Persist the complete dispatch intent before any model is contacted.
        // If the host stops mid-conversation, recovery marks it interrupted
        // instead of silently re-sending prompts that may already have run.
        chain.status='running';
        chain.runningAgentIds=[];
        delete chain.eventId;
        await persist();
        if (turn.controller.signal.aborted || room.replyChain!==chain || room.archived) return;
        if (chain.discussion) {
          chain.discussionParticipants ||= [...new Set(chain.agentIds)];
          chain.discussionRound ||= 1;
        }
        const reviewable = handoff => chain.discussion && handoff?.turnRequestId === chain.requestId &&
          handoff.handoffOrigin !== 'owner' && /\?\s*$/.test(handoff.content || '') &&
          chain.discussionParticipants.includes(handoff.handoffFromAgentId);
        const reviews = () => room.messages.filter(item => item.messageType === 'agent-handoff' &&
          item.turnRequestId === chain.requestId && item.handoffReview);
        const currentReview = index => reviews().find(item => item.handoffReview.index === index);
        function saveCandidate(handoff, content) {
          if (!reviewable(handoff)) return;
          if (!content) {
            handoff.handoffReview = { state:'open' };
            return;
          }
          handoff.handoffReview ||= {};
          Object.assign(handoff.handoffReview, { state:'check', answer:content.slice(0, 4000) });
          delete handoff.handoffReview.index;
        }
        function recordReview(handoff, decision, content) {
          const review = handoff.handoffReview;
          if (decision === 'AGREE' && content) review.state = 'verified';
          else if (decision === 'CONTINUE' && content && !review.clarification) {
            review.state = 'clarify';
            review.clarification = content.slice(0, 1200);
          } else review.state = 'open';
          delete review.index;
        }
        function reviewContext(handoff) {
          if (!handoff) return '';
          const review = handoff.handoffReview;
          const task = review.state === 'clarify'
            ? 'Answer the specific missing condition below in your reply. Add [INPUT] only if only the owner can provide an essential fact. Otherwise give the corrected answer.'
            : 'Check whether the peer answer addresses the exact question, including every condition. Give the conclusion with [AGREE] if it does or if you can supply the missing answer yourself. Use [CONTINUE] with one concrete missing point if the same peer needs to clarify. Use [INPUT] with the exact question only if owner input is essential. Do not call tools for this check.';
          return `\n\n[HexiGrid: focused handoff check. ${task}]\nExact question: ${handoff.content}\nPeer answer: ${review.answer}${review.clarification ? `\nMissing point: ${review.clarification}` : ''}`;
        }
        function finishRound(index) {
          if (!chain.discussion || index + 1 !== chain.agentIds.length) return;
          if (!chain.approvalPending && !chain.needsOwnerInput) {
            for (const pending of reviews().filter(item => ['check','clarify'].includes(item.handoffReview.state))) {
              const review = pending.handoffReview;
              const next = review.state === 'check' ? pending.handoffFromAgentId : pending.handoffToAgentId;
              if (!room.agentIds.includes(next) || unavailableDiscussionPeer(chain, next) || review.index === index) {
                review.state = 'open';
                delete review.index;
              } else {
                review.index = chain.agentIds.length;
                chain.agentIds.push(next);
                return;
              }
            }
          }
          if (chain.followUpRequested && !chain.approvalPending && !chain.needsOwnerInput) {
            const peers = discussionPeers(room, chain);
            if (peers.length < 2) chain.stopReason='responders-unavailable';
            else if ((chain.discussionRound || 1) >= MAX_ROOM_DISCUSSION_ROUNDS) {
              chain.stopReason='round-limit';
              room.messages.push({id:'msg-' + randomUUID(),role:'system',author:'System',content:`The team paused after ${MAX_ROOM_DISCUSSION_ROUNDS} discussion rounds so it would not keep looping. The discussion and its replies are saved.`,createdAt:new Date().toISOString()});
            } else {
              chain.discussionRound=(chain.discussionRound || 1) + 1;
              chain.agentIds.push(...peers);
            }
          }
          if (!chain.approvalPending) chain.followUpRequested = false;
        }
        function incomingHandoffFor(agentId) {
          return [...room.messages].reverse().find(item => item.messageType === 'agent-handoff' && item.handoffToAgentId === agentId &&
            !['answered', 'declined', 'failed', 'cancelled'].includes(item.handoffStatus) &&
            (item.id === chain.ownerMessageId || (item.turnRequestId === chain.requestId && !room.pendingHandoffs?.some(pending => pending.messageId === item.id))));
        }
        for (let index=chain.index; index<chain.agentIds.length; index++) {
          if (turn.controller.signal.aborted || room.replyChain!==chain || room.archived) return;
          if (chain.needsOwnerInput) break;
          if (releaseTransfer?.(room, chain)) { await persist(); return; }
          const agentId=chain.agentIds[index];
          if (!chain.discussion && chain.linkEvents?.[agentId]) { finishRound(index); continue; }
          const agent=findAgent(agentId);
          chain.index=index;
          chain.currentAgentId=agentId;
          delete chain.currentActivity;
          chain.runningAgentIds=[agentId];
          await persist();
          if (turn.controller.signal.aborted || room.replyChain!==chain || room.archived) return;
          if (chain.needsOwnerInput) break;
          const reviewedHandoff = currentReview(index);
          const focusedContext = reviewContext(reviewedHandoff);
          const ownerHandoff = chain.discussion && chain.discussionRound === 1 && ownerMessage.role === 'user' &&
            !reviewedHandoff &&
            ownerQuotedRoomHandoff(ownerMessage.content, { senderId:agentId,
              participants:room.agentIds.map(findAgent).filter(Boolean), upcomingIds:chain.agentIds.slice(index+1) });
          if (chain.discussion && linkedAgent(agent) && !ownerHandoff) {
            try {
              if (!agent || !room.agentIds.includes(agentId)) throw new Error('This participant is no longer available for this room message.');
              validate(agent,chain);
              const incomingHandoff=reviewedHandoff ? null : incomingHandoffFor(agentId);
              const round=chain.discussionRound || 1;
              chain.discussionRoundRequests ||= {};
              const roundKey=reviewedHandoff ? `review:${index}:${agentId}` : `${round}:${agentId}`;
              chain.discussionRoundRequests[roundKey] ||= randomUUID();
              const linkRequestId=chain.discussionRoundRequests[roundKey];
              chain.status='waiting';
              chain.currentActivity=`Waiting for ${agent.name} to take a turn`;
              chain.currentLinkedRequestId=linkRequestId;
              await persist();
              if (turn.controller.signal.aborted || room.replyChain!==chain || room.archived) return;
              if (chain.needsOwnerInput) break;
              const queued=queue(room,agent,{...chain,requestId:linkRequestId,
                handoff:Boolean(incomingHandoff),handoffFromAgentId:incomingHandoff?.handoffFromAgentId,
                reviewingHandoff:Boolean(reviewedHandoff)},
                roomTurnContext(room,{parentId:chain.ownerMessageId,linked:true}) + focusedContext);
              if (!queued) throw new Error('This participant is not connected through a message Link.');
              chain.currentLinkedEventId=queued.linkedTurn.eventId;
              await persist();
              const result=await wait({room,eventId:queued.linkedTurn.eventId,requestId:linkRequestId,signal:turn.controller.signal,timeoutMs:LINKED_ROOM_DISCUSSION_WAIT_MS});
              if (turn.controller.signal.aborted || room.replyChain!==chain || room.archived) return;
              if (result.timedOut) {
                if (queued.linkedTurn.status === 'queued') {
                  queued.linkedTurn.discussionWaitEnded = true;
                  queued.content = 'The discussion moved on. This linked reply can still arrive.';
                }
                (chain.responseOutcomes ||= {})[agentId]='timed-out';
                if (incomingHandoff) incomingHandoff.handoffStatus='failed';
                room.messages.push({id:'msg-' + randomUUID(),role:'system',agentId,author:'System',content:`${agent.name} hasn’t replied yet. The team can continue, and a late reply can still appear in this chat.`,createdAt:new Date().toISOString()});
              } else if (result.abstained) {
                (chain.responseOutcomes ||= {})[agentId]='skipped';
                if (incomingHandoff) {
                  incomingHandoff.handoffStatus='declined';
                  if (reviewable(incomingHandoff)) incomingHandoff.handoffReview={state:'open'};
                }
              } else {
                const decision=queued.linkedTurn.discussionDecision || '';
                const content=String(result.message?.content || '').trim();
                if (incomingHandoff) {
                  incomingHandoff.handoffStatus='answered';
                  if (decision !== 'INPUT') saveCandidate(incomingHandoff, content);
                }
                if (reviewedHandoff) {
                  if (reviewedHandoff.handoffReview.state === 'clarify' && decision !== 'INPUT' && content) {
                    saveCandidate(reviewedHandoff, content);
                  } else recordReview(reviewedHandoff, decision, content);
                }
                (chain.responseOutcomes ||= {})[agentId]='completed';
                if (decision === 'INPUT') {
                  chain.agentIds.length=index + 1;
                  chain.needsOwnerInput=true;
                  chain.stopReason='owner-input';
                } else if (decision === 'CONTINUE' && !reviewedHandoff && !reviewable(incomingHandoff)) {
                  chain.agreements=[];
                  chain.discussionReplies ||= {};
                  const normalized=content.toLowerCase().replace(/\s+/g,' ').trim();
                  if (normalized && normalized !== chain.discussionReplies[agentId]) chain.followUpRequested=true;
                  chain.discussionReplies[agentId]=normalized;
                } else if (decision === 'AGREE') {
                  chain.agreements=[...new Set([...(chain.agreements || []),agentId])];
                }
              }
            } catch (error) {
              if (turn.controller.signal.aborted) return;
              (chain.responseOutcomes ||= {})[agentId]='failed';
              room.messages.push({id:'msg-' + randomUUID(),role:'system',agentId,author:'System',content:`${agent?.name || 'A participant'} could not take this discussion turn: ${error.message}`,createdAt:new Date().toISOString()});
            }
            if (turn.controller.signal.aborted || room.replyChain!==chain || room.archived) return;
            if (reviewedHandoff?.handoffReview.index === index) recordReview(reviewedHandoff, '', '');
            finishRound(index);
            chain.index=index+1;
            delete chain.currentAgentId;
            delete chain.currentActivity;
            delete chain.currentLinkedEventId;
            delete chain.currentLinkedRequestId;
            delete chain.runningAgentIds;
            chain.status='running';
            await persist();
            continue;
          }
          try {
            if (!agent || !room.agentIds.includes(agentId)) throw new Error('This participant is no longer available for this room message.');
            if (!ownerHandoff && isBrowser(agent)) throw new Error('This responder needs an open browser. Send a new message with its browser model selected.');
            validate(agent,chain);
            const response=ownerHandoff ? { ok:true, content:ownerHandoff.visibleContent }
              : await respond(agent,roomTurnContext(room, { parentId: chain.ownerMessageId }) + focusedContext,chain,turn.controller.signal,
                { reviewingHandoff: Boolean(reviewedHandoff) });
            if (turn.controller.signal.aborted || room.replyChain !== chain || room.archived) return;
            if (!response.ok) throw new Error(response.error || 'The responder could not answer.');
            if (findAgent(agentId)!==agent || !room.agentIds.includes(agentId)) throw new Error('This participant changed while responding.');
            validate(agent,chain);
            let content=String(response.content || '').trim();
            const parsedDiscussion = chain.discussion ? parseRoomDiscussionDecision(content) : null;
            let decision=parsedDiscussion?.decision || '';
            if (parsedDiscussion) content=decision === 'NO_REPLY' ? '[NO_REPLY]' : parsedDiscussion.text;
            if (decision && decision !== 'NO_REPLY' && !content) throw new Error('The discussion responder returned an empty reply.');
            const incomingHandoff=reviewedHandoff ? null : incomingHandoffFor(agentId);
            const previousDiscussionReply = chain.discussion && chain.transferredModels ? room.messages.findLast(item =>
              item.agentId === agentId && item.role === 'agent' && item.turnRequestId === chain.requestId)?.content : undefined;
            if (response.waitingForChatApproval) {
              (chain.responseOutcomes ||= {})[agentId] = 'approval';
              chain.pendingApprovalAgentIds ||= [];
              if (!chain.pendingApprovalAgentIds.includes(agentId)) chain.pendingApprovalAgentIds.push(agentId);
              // The approved action resumes separately, so this worker never blocks its peers.
              if (chain.discussion) {
                chain.agreements = [];
                chain.approvalPending = true;
              }
              delete chain.canTransfer;
            } else if (content === '[NO_REPLY]') {
              (chain.responseOutcomes ||= {})[agentId] = 'skipped';
              if (incomingHandoff) {
                incomingHandoff.handoffStatus='declined';
                if (reviewable(incomingHandoff)) incomingHandoff.handoffReview={state:'open'};
                room.messages.push({id:'msg-' + randomUUID(),role:'system',agentId,author:'System',content:`${agent.name} declined the directed handoff.`,createdAt:new Date().toISOString()});
              }
            } else {
              if (incomingHandoff) {
                incomingHandoff.handoffStatus='answered';
                if (decision !== 'INPUT') saveCandidate(incomingHandoff, content);
              }
              if (reviewedHandoff) {
                if (reviewedHandoff.handoffReview.state === 'clarify' && decision !== 'INPUT') saveCandidate(reviewedHandoff, content);
                else recordReview(reviewedHandoff, decision, content);
              }
              const directed = !reviewedHandoff && (ownerHandoff || parseRoomHandoff(content,{senderId:agentId,participantIds:room.agentIds}) ||
                parseNaturalRoomHandoff(content,{senderId:agentId,participants:room.agentIds.map(findAgent).filter(Boolean),
                  allowPreamble:chain.discussion && decision !== 'AGREE'}));
              const peerInput = directed && decision === 'INPUT';
              if (peerInput) decision = '';
              if (directed && decision === 'CONTINUE') decision = '';
              const handoff = !chain.needsOwnerInput && directed &&
                !(peerInput && unavailableDiscussionPeer(chain, directed.recipientId)) && directed;
              const fingerprint=handoff && handoffFingerprint(agentId,handoff.recipientId,handoff.question);
              const handoffReply=handoff && removeDuplicateHandoffQuestion(handoff.reply,handoff.question);
              if (handoff && !(chain.handoffHistory || []).includes(fingerprint)) {
                delete chain.canTransfer;
                if (handoffReply) room.messages.push(message(agent,{...response,content:handoffReply},chain));
                const recipient=findAgent(handoff.recipientId);
                const handoffMessage={id:`msg-${randomUUID()}`,role:'agent',agentId,author:agent.name,
                  content:handoff.visibleContent || `@${recipient?.name || 'Agent'}: ${handoff.question}`,messageType:'agent-handoff',
                  handoffFromAgentId:agentId,handoffToAgentId:handoff.recipientId,
                  ...(ownerHandoff ? { handoffOrigin:'owner' } : {}),
                  handoffPath:[...new Set([...(chain.handoffPath || []),agentId,handoff.recipientId])],handoffStatus:'pending',
                  handoffHistory:[...(chain.handoffHistory || []),fingerprint].slice(-128),
                  turnRequestId:chain.requestId,createdAt:new Date().toISOString()};
                room.messages.push(handoffMessage);
                chain.handoffSources=[...(chain.handoffSources || []),agentId];
                chain.handoffPath=handoffMessage.handoffPath;
                chain.handoffHistory=handoffMessage.handoffHistory;
                if (!recipient || (chain.discussion && unavailableDiscussionPeer(chain, recipient.id))) {
                  handoffMessage.handoffStatus='failed';
                  room.messages.push({id:'msg-' + randomUUID(),role:'system',agentId:handoff.recipientId,author:'System',content:'The directed handoff recipient is no longer available in this room.',createdAt:new Date().toISOString()});
                } else if (linkedAgent(recipient)) {
                  const alreadyScheduled=chain.discussion && chain.agentIds.indexOf(recipient.id,index+1)>=0;
                  if (!alreadyScheduled) {
                    try {
                      validate(recipient,chain);
                      const handoffChain={...chain,requestId:randomUUID(),ownerMessageId:handoffMessage.id,handoff:true,handoffFromAgentId:agentId};
                      const queued=queue(room,recipient,handoffChain,roomTurnContext(room, { parentId: handoffMessage.id, linked: true }));
                      if (!queued) throw new Error('This recipient is not connected through a message Link.');
                    } catch (error) {
                      handoffMessage.handoffStatus='failed';
                      room.messages.push({id:'msg-' + randomUUID(),role:'system',agentId:recipient.id,author:'System',content:`${recipient.name} could not receive the directed handoff: ${error.message}`,createdAt:new Date().toISOString()});
                    }
                  }
                } else if (recipient) {
                  const alreadyQueuedAt=chain.agentIds.indexOf(recipient.id,index+1);
                  if (alreadyQueuedAt >= 0) chain.agentIds.splice(alreadyQueuedAt,1);
                  chain.agentIds.splice(index+1,0,recipient.id);
                }
              } else if (handoff) {
                if (handoffReply) room.messages.push(message(agent,{...response,content:handoffReply},chain));
                else room.messages.push({id:'msg-' + randomUUID(),role:'system',agentId,author:'System',content:`${agent.name} repeated a question already asked in this discussion.`,createdAt:new Date().toISOString()});
              } else {
                room.messages.push(message(agent,{...response,content},chain));
              }
            }
            if (chain.discussion && !response.waitingForChatApproval) {
              if (decision === 'INPUT') {
                chain.agentIds.length = index + 1;
                chain.needsOwnerInput = true;
                chain.stopReason='owner-input';
              } else if (decision === 'CONTINUE' && !reviewedHandoff && !reviewable(incomingHandoff)) {
                chain.agreements = [];
                chain.discussionReplies ||= {};
                const normalized = content.toLowerCase().replace(/\s+/g, ' ').trim();
                const previousReply = chain.discussionReplies[agentId] ?? previousDiscussionReply?.toLowerCase().replace(/\s+/g, ' ').trim();
                if (normalized !== previousReply) chain.followUpRequested = true;
                chain.discussionReplies[agentId] = normalized;
              } else if (decision === 'AGREE') {
                chain.agreements = [...new Set([...(chain.agreements || []), agentId])];
              }
            }
          } catch (error) {
            if (turn.controller.signal.aborted) return;
            (chain.responseOutcomes ||= {})[agentId] = 'failed';
            const failedHandoff=incomingHandoffFor(agentId);
            if (failedHandoff) failedHandoff.handoffStatus='failed';
            room.messages.push({id:'msg-' + randomUUID(),role:'system',agentId,author:'System',content:`${agent?.name || 'A participant'} could not respond to this room message: ${error.message}`,delivery:'failed',createdAt:new Date().toISOString()});
          }
          if (turn.controller.signal.aborted || room.replyChain!==chain || room.archived) return;
          if (reviewedHandoff?.handoffReview.index === index) recordReview(reviewedHandoff, '', '');
          finishRound(index);
          chain.index=index+1;
          delete chain.currentAgentId;
          delete chain.currentActivity;
          delete chain.runningAgentIds;
          await persist();
        }
        chain.index=chain.agentIds.length;
        chain.status='completed';
        if (chain.needsOwnerInput) {
          chain.stopReason='owner-input';
          room.messages.push({id:'msg-' + randomUUID(),role:'system',author:'System',content:'The team paused because it needs an answer from you before continuing.',createdAt:new Date().toISOString()});
        } else if (chain.approvalPending) chain.stopReason='approval';
        else if (!chain.stopReason) {
          const incomplete = chain.discussion && Object.values(chain.responseOutcomes || {}).some(outcome =>
            outcome === 'timed-out' || outcome === 'failed');
          chain.stopReason = incomplete ? 'responders-unavailable' : openHandoffReview(room, chain)
            ? 'unresolved-handoff' : 'resolved';
        }
        delete chain.currentAgentId;
        delete chain.runningAgentIds;
        if (typeof prepareCompleted === 'function') {
          try { prepareCompleted(room, chain); } catch { /* Optional post-completion work cannot block the room reply. */ }
        }
        await persist();
        if (typeof completed === 'function') {
          // Queueing is reference-only and detached from the settled room response.
          // Source references live on the room so a following replyChain cannot replace them.
          void Promise.resolve().then(async () => {
            try { await completed(room, chain); }
            catch { /* Room-level source references remain for startup recovery. */ }
          });
        }
      } catch(error) {
        if (!turn.controller.signal.aborted && room.replyChain === chain) {
          chain.status='blocked'; chain.error=error.message;
          try { await persist(); } catch { /* The saved pre-dispatch state stays conservative. */ }
        }
      } finally {
        if (turns.get(room.id) === turn) turns.delete(room.id);
        workers.delete(room.id);
        if (room.replyChain===chain && chain.status==='completed') await drainPendingHandoff(room);
      }
    })();
    workers.set(room.id,work);
    return work;
  }
  async function recover() {
    for (const room of rooms()) {
      if (room.replyChain?.status === 'running') {
        const chain = room.replyChain;
        const currentAgentId = typeof chain.currentAgentId === 'string' && chain.agentIds?.includes(chain.currentAgentId)
          ? chain.currentAgentId
          : chain.progressVersion === 1 && Array.isArray(chain.runningAgentIds) && chain.runningAgentIds.length === 1 && chain.agentIds?.includes(chain.runningAgentIds[0])
            ? chain.runningAgentIds[0] : null;
        room.replyChain.status='interrupted';
        chain.interruptedAgentId=currentAgentId;
        chain.error=currentAgentId
          ? `HexiGrid restarted while ${findAgent(currentAgentId)?.name || 'an agent'} was responding. The outcome is uncertain; choose whether to retry that agent or continue past it.`
          : 'HexiGrid restarted between responders. Continue to resume the remaining saved sequence.';
        delete chain.currentAgentId;
        delete chain.runningAgentIds;
        await persist();
      } else kick(room);
      if (typeof completed === 'function') {
        try { await completed(room, room.replyChain); }
        catch { /* Room-level source references are retried on the next launch. */ }
      }
      if (!ongoingRoomReply(room)) await drainPendingHandoff(room);
    }
  }
  async function stop(room,reason='The owner stopped this reply. Saved messages are retained.') {
    if (!ongoingRoomReply(room)) return false;
    const requestId = room.replyChain.requestId;
    room.replyChain.status='cancelled'; room.replyChain.error=reason;
    turns.get(room.id)?.controller.abort('owner-stop');
    const activeHandoff = room.messages.find(item => item.id === room.replyChain.ownerMessageId && item.messageType === 'agent-handoff' && item.handoffStatus === 'pending');
    if (activeHandoff) {
      activeHandoff.handoffStatus = 'cancelled';
      activeHandoff.handoffDispatchStatus = 'cancelled';
    }
    if (Array.isArray(room.pendingHandoffs)) {
      room.pendingHandoffs = room.pendingHandoffs.filter(pending => {
        const source = room.messages.find(item => item.id === pending.messageId && item.messageType === 'agent-handoff');
        const parent = source && room.messages.find(item => item.id === source.inReplyTo);
        if (!source || (source.turnRequestId !== requestId && parent?.linkedTurn?.requestId !== requestId)) return true;
        source.handoffStatus = 'cancelled';
        source.handoffDispatchStatus = 'cancelled';
        return false;
      });
    }
    await persist();
    return true;
  }
  async function resume(room,{requestId,choice}={}) {
    const chain=room?.replyChain;
    const fail=(message,status=409)=>{throw Object.assign(new Error(message),{status});};
    if (!room || room.archived || chain?.status!=='interrupted' || chain.requestId!==requestId || workers.has(room.id) || turns.has(room.id)) fail('This saved reply is no longer available to resume.');
    if (chain.progressVersion!==1) fail('This reply was started before safe checkpoints were available. Start a new message to avoid replaying an uncertain response.');
    if (!['continue','retry'].includes(choice)) fail('Choose whether to continue past or retry the uncertain agent.',400);
    const uncertainAgentId=chain.interruptedAgentId;
    if (uncertainAgentId && chain.agentIds[chain.index]!==uncertainAgentId) fail('The saved checkpoint does not match its uncertain responder. Start a new message to avoid replaying work.');
    if (choice==='retry' && (!uncertainAgentId || !chain.agentIds.includes(uncertainAgentId) || chain.agentIds[chain.index]!==uncertainAgentId)) {
      fail('There is no single uncertain agent that can safely be retried.');
    }
    if (choice==='continue' && uncertainAgentId) {
      const review = room.messages.find(item => item.turnRequestId === chain.requestId &&
        item.handoffReview?.index === chain.index)?.handoffReview;
      if (review) {
        review.state='open';
        delete review.index;
      }
      chain.index++;
    }
    const agentName=findAgent(uncertainAgentId)?.name || 'the current agent';
    room.messages.push({id:`msg-${randomUUID()}`,role:'system',author:'System',content:choice==='retry'
      ? `The owner chose to retry ${agentName}; the earlier model request may already have completed.`
      : uncertainAgentId ? `The owner continued past ${agentName} because the earlier result could not be confirmed.` : 'The owner resumed the saved responder sequence.',createdAt:new Date().toISOString()});
    chain.status='ready';
    chain.controlId=randomUUID();
    chain.controlVersion=(chain.controlVersion || 0) + 1;
    delete chain.error;
    delete chain.interruptedAgentId;
    delete chain.currentAgentId;
    delete chain.runningAgentIds;
    if (typeof resumed==='function') resumed({room,requestId,choice,agentId:uncertainAgentId});
    await persist();
    kick(room);
    return {room,requestId,choice,uncertainAgentId};
  }
  async function continueAfterApproval(room,{requestId,agentId,decision='',content='',failed=false}={}) {
    const chain=room?.replyChain;
    if (!room || room.archived || !['ready','waiting','running','completed'].includes(chain?.status) || chain.requestId!==requestId ||
        !chain.pendingApprovalAgentIds?.includes(agentId)) return false;
    chain.pendingApprovalAgentIds=chain.pendingApprovalAgentIds.filter(id=>id!==agentId);
    chain.approvalPending=chain.pendingApprovalAgentIds.length>0;
    (chain.responseOutcomes ||= {})[agentId]=failed ? 'failed' : decision === 'NO_REPLY' ? 'skipped' : 'completed';
    if (chain.discussion && decision==='INPUT') {
      if (!chain.needsOwnerInput && chain.status==='completed') {
        room.messages.push({id:'msg-' + randomUUID(),role:'system',author:'System',content:'The team paused because it needs an answer from you before continuing.',createdAt:new Date().toISOString()});
      }
      chain.needsOwnerInput=true;
      chain.stopReason='owner-input';
    } else if (chain.discussion && decision==='CONTINUE') {
      chain.discussionReplies ||= {};
      const normalized=String(content || '').toLowerCase().replace(/\s+/g,' ').trim();
      if (normalized && normalized!==chain.discussionReplies[agentId]) chain.followUpRequested=true;
      chain.discussionReplies[agentId]=normalized;
    } else if (chain.discussion && decision==='AGREE') {
      chain.agreements=[...new Set([...(chain.agreements || []),agentId])];
    }
    if (chain.status!=='completed' || chain.approvalPending) { await persist(); return false; }
    const peers=discussionPeers(room, chain);
    if (!chain.discussion || chain.needsOwnerInput || !chain.followUpRequested || peers.length<2) {
      chain.stopReason=chain.needsOwnerInput?'owner-input':chain.followUpRequested&&peers.length<2?'responders-unavailable'
        :openHandoffReview(room,chain)?'unresolved-handoff':'resolved';
      chain.followUpRequested=false;
      await persist();
      if (chain.stopReason==='resolved') await drainPendingHandoff(room);
      return false;
    }
    if ((chain.discussionRound || 1)>=MAX_ROOM_DISCUSSION_ROUNDS) {
      chain.stopReason='round-limit';
      chain.followUpRequested=false;
      room.messages.push({id:'msg-' + randomUUID(),role:'system',author:'System',content:`The team paused after ${MAX_ROOM_DISCUSSION_ROUNDS} discussion rounds so it would not keep looping. The discussion and its replies are saved.`,createdAt:new Date().toISOString()});
      await persist();
      return false;
    }
    chain.controlId=randomUUID();
    chain.controlVersion=(chain.controlVersion || 1) + 1;
    chain.agentIds=peers;
    chain.index=0;
    chain.discussionRound=(chain.discussionRound || 1)+1;
    chain.pendingApprovalAgentIds=[];
    chain.approvalPending=false;
    chain.followUpRequested=false;
    chain.status='ready';
    chain.progressVersion=1;
    delete chain.currentAgentId;
    delete chain.currentActivity;
    delete chain.currentLinkedEventId;
    delete chain.currentLinkedRequestId;
    delete chain.runningAgentIds;
    delete chain.stopReason;
    const previousWorker=workers.get(room.id);
    await persist();
    if (previousWorker) await previousWorker;
    if (room.replyChain===chain) kick(room);
    return true;
  }
  return {kick,recover,resume,stop,handoff,continueAfterApproval,settled:room => workers.get(room.id)};
}
