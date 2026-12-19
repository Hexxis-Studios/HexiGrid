export function dotSetupProgress(link) {
  if (!link?.dotRelay || link.authorizationStatus !== 'connected') return '';
  const steps = [link.lastHeartbeatAt ? 'Link verified' : 'Waiting for first check-in'];
  if (link.capabilities?.includes('own-profile-sync')) {
    const received = link.dotSetup?.received;
    if (!received) steps.push(link.dotSetup?.profileSynced ? 'Profile details received. File and record counts unavailable.' : 'Profile sync unconfirmed');
    else {
      const parts = [];
      for (const [field,label] of [['personality','bio'],['instructions','instructions'],['avatarImage','profile picture']]) {
        if (received[field]) parts.push(label);
      }
      for (const [kind, label, plural = label + 's'] of [
        ['memory','memory','memories'], ['rule','rule'], ['goal','goal'], ['skill','skill'],
        ['project','project'], ['projectFiles','project file'], ['image','image'], ['audio','audio file'],
        ['video','video'], ['file','other file'], ['reference','media link']
      ]) {
        const count = received[kind];
        if (count) parts.push(count + ' ' + (count === 1 ? label : plural));
      }
      steps.push('Received ' + parts.join(', '));
    }
  }
  if (link.capabilities?.includes('messages')) {
    steps.push(link.dotSetup?.signedReply ? 'Signed reply received' : 'No signed reply yet');
  }
  return steps.join(' · ');
}

// Never replay an invitation or a send on network failure.
export async function requestDotRelay(request, current) {
  if (!current()) throw Error('The selection changed. Return to your Dot to continue.');
  const result = await request();
  if (!current()) throw Error('The selection changed. Return to your Dot to continue.');
  return result;
}

// Only an explicit inbox selection opts a Dot into wake mail. An account
// already connected on this PC does not imply consent to use it for a Dot.
export function dotInviteMail(accounts, selection, inbox) {
  const recipient = (inbox || '').trim().toLowerCase();
  const choice = (selection || '').trim();
  if (!recipient && (accounts.length || !choice)) return null;
  if (!recipient || !choice) throw Error('Enter both email addresses or leave both blank to pair without Gmail.');
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(recipient) || recipient.length > 254 || /@(?:.*\.)?dotmail\.com$/.test(recipient)) {
    throw Error('Enter the Gmail inbox connected in ChatGPT → Plugins → Gmail.');
  }
  if (!accounts.length) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(choice) || choice.length > 254) throw Error('Enter a Gmail sending address.');
    return {email:choice.toLowerCase(), recipient};
  }
  const saved = accounts.find(a => a.account === choice);
  if (!saved) throw Error('Choose a connected Gmail sender.');
  return {account:saved.account, sender:saved.sender, recipient};
}
