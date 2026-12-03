// Retry only an explicit abstention before any workspace action has run.
export async function respondToDirectRoomRequest(respond, context, options, { addressed, signal } = {}) {
  let response = await respond(context, options);
  if (addressed && !signal?.aborted && response.ok && !response.waitingForChatApproval &&
      response.content?.trim() === '[NO_REPLY]' && response.retryWithoutSideEffects === true) {
    response = await respond(`${context}\n\n[HexiGrid: the owner directly addressed you. Respond to their request, or explain what prevents you from doing so. Do not return [NO_REPLY].]`, options);
  }
  if (addressed && response.ok && !response.waitingForChatApproval && response.content?.trim() === '[NO_REPLY]') {
    return { ok: false, error: 'The agent finished without answering your direct request.' };
  }
  return response;
}
