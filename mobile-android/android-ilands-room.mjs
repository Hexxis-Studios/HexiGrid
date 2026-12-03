export const isIlandsAgent = (agent, connection) => String(connection?.identity?.framework || '').toLowerCase() === 'ilands' ||
  agent?.transport === 'ilands-link' || /^iLands(?: AI)?$/i.test(String(agent?.accountLabel || '').trim());

export const ilandsRoomMessage = ({ room, content, requestId }) =>
  `[HexiGrid room turn ${requestId}]\n${content}\n\n[Reply in the HexiGrid room "${room.name}" through your existing signed Companion Link.]`;
