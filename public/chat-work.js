/* Shared by desktop and browser chat. Only owner gestures change authority. */
window.HexiGridChatWork = (() => {
  let changing = false;
  async function change(room, mode) {
    if (changing || room.archived || activeRoom()?.id !== room.id) return false;
    if (state.chatTurn) { notify('Wait for the current reply to finish before switching modes.'); return false; }
    changing = true;
    try {
      const expectedMode = window.HexiGridChatWorkMode.chatWorkMode(room);
      const result = await api('/api/rooms/' + encodeURIComponent(room.id) + '/work-mode', {
        method: 'PATCH', body: JSON.stringify({ mode, expectedMode })
      });
      const current = activeRoom();
      if (current?.id !== room.id || result.workMode !== mode) return false;
      current.workMode = room.workMode = result.workMode;
      renderChatPolicyControls();
      window.dispatchEvent(new CustomEvent('hexigrid:rooms-synced'));
      notify('Chat mode changed to ' + workMode(mode).label + '.');
      return true;
    } catch (error) {
      notify(error.message, true);
      return false;
    } finally { changing = false; }
  }
  async function prepare(room, text, input) {
    if (changing) return false;
    const modes = window.HexiGridChatWorkMode;
    if (!modes) return true;
    const current = modes.chatWorkMode(room);
    const mode = modes.ownerModeIntent(text, current);
    if (!mode || mode === current) return true;
    if (!await change(room, mode)) return false;
    return !state.chatTurn && activeRoom()?.id === room.id && activeRoom().workMode === mode && input.value.trim() === text;
  }
  function proposal(room, messages) {
    const last = messages.findLast(m => m.role === 'user' || m.role === 'agent');
    const request = last?.modeRequest;
    if (!request || last.role !== 'agent' || !room.agentIds.includes(last.agentId) ||
        request.from !== window.HexiGridChatWorkMode.chatWorkMode(room) || !workMode(request.to)) return;
    return last;
  }
  function controls(room, messages) {
    if (room.archived || !window.HexiGridChatWorkMode) return '';
    const last = proposal(room, messages);
    const mode = last && workMode(last.modeRequest.to);
    let html = mode ? '<div class="room-delivery-actions"><div class="chat-approval-details">' +
      escapeHtml(mode.description) + '</div><button type="button" class="secondary-button" data-request-mode="' +
      escapeHtml(last.id) + '">Switch to ' + escapeHtml(mode.label) + '</button>' +
      (room.agentIds.length === 1 ? '<button type="button" class="ghost-button" data-continue-mode="yes" data-request-mode="' +
        escapeHtml(last.id) + '">Switch and continue</button>' : '') + '</div>' : '';
    for (const task of state.data.tasks || []) {
      if (task.deliveryRoomId !== room.id && task.originRoomId !== room.id) continue;
      if (task.agentId && !room.agentIds.includes(task.agentId)) continue;
      const pending = task.actionApprovals?.filter(item => item.status === 'pending' && Date.parse(item.expiresAt) > Date.now()) || [];
      const waiting = task.status === 'waiting_approval';
      if (!pending.length && !waiting) continue;
      const id = escapeHtml(task.id);
      html += '<section class="task-action-approval"><strong>' + escapeHtml(task.name) + '</strong>' +
        (pending.length ? renderTaskActionApprovals({ ...task, actionApprovals: pending }) : '') +
        (waiting ? '<p>' + escapeHtml(taskAgentName(task.agentId)) + ' · ' + escapeHtml(task.prompt) +
          '</p><button type="button" class="secondary-button" data-task-run="' + id + '">Review and run once</button>' +
          (task.kind === 'automation' ? ' <button type="button" class="ghost-button" data-task-toggle="' + id + '" data-task-status="paused">Pause task</button>' : '') : '') + '</section>';
    }
    return html;
  }
  async function accept(button) {
    const room = activeRoom();
    if (!room) return;
    const last = proposal(room, room.messages);
    if (!last || last.id !== button.dataset.requestMode) return;
    const resume = button.dataset.continueMode === 'yes';
    const input = document.querySelector('#chatInput');
    const canContinue = () => !input.value && !input.disabled && !roomComposerFiles.has(room.id) &&
      activeRoom()?.id === room.id && activeRoom().agentIds.length === 1 && activeRoom().agentIds[0] === last.agentId;
    if (resume && !canContinue()) {
      notify('Finish your draft or switch mode without continuing.');
      return;
    }
    if (await change(room, last.modeRequest.to)) {
      renderRooms();
      input.focus();
      if (resume && canContinue() && !state.chatTurn &&
          activeRoom().messages.findLast(m => ['agent','user'].includes(m.role))?.id === last.id) {
        input.value = 'Please continue.';
        input.form.requestSubmit();
      }
    }
  }
  return Object.freeze({ prepare, controls, accept });
})();
