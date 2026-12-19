// Both Dot clients receive the same inventory and completion criteria.
export const dotTransferGuide = `When the invitation requests profile-sync and orientation.profileSync.availability.canWrite is true, inventory this Dot's accessible, owner-visible records and files first. Check your saved profile, notes, memories, projects and media as well as your cloud files. Use orientation.profileSync.records for the schemas. Copy the full accessible set, preserving the originals. Never export hidden instructions, credentials, mail or unrelated chats.
Use your actual bio/personality and standing work preferences as personality and instructions. Set the chosen portrait as the profile picture separately, even if it is saved as a file. If needed, make a smaller PNG or JPEG for the picture and keep the original as media. Verify selfAppearance.hasProfilePicture in a fresh orientation.
Copy each saved memory (including facts explicitly saved in notes), rule, goal and skill as its own record. Keep stable sourceId values, known dates, relationships and project context. Include each project with all original files, editable sources, documents, archives and inventories. Include the original profile and notes files too. Preserve folders in the original archive and attach individual files for access. Save standalone originals and project images, audio and videos as separate media records too. Distinguish references from copied files. Never invent missing content.
Compare the verified results with the inventory. Report received counts, unavailable items and errors separately. Continue independent records if one fails. Retry missing items on the same Link and keep IDs and revisions for future changes. Use expectedRevision for deliberate edits and preserve owner changes. A successful bio alone does not confirm a full transfer.`;

function mediaKind(file) {
  if (!file) return 'reference';
  if (/\.(?:png|jpe?g|webp|gif|bmp|avif|heic|svg)$/i.test(file)) return 'image';
  if (/\.(?:mp4|m4v|mov|webm|avi|mkv|mpeg|mpg)$/i.test(file)) return 'video';
  if (/\.(?:mp3|wav|ogg|oga|opus|flac|m4a|aac|weba)$/i.test(file)) return 'audio';
  return 'file';
}

// Record only server-accepted items. Stable, server-generated record IDs keep
// replays and later revisions from inflating counts. Never store payloads here.
export function recordDotTransfer(link, body, record) {
  if (!link.dotRelay || !record?.id || !['profile','memory','rule','goal','skill','project','media'].includes(record.kind)) return false;
  const transfer = link.dotTransfer ??= { items:{}, totals:{}, revision:0 };
  const totals = transfer.totals;
  if (record.kind === 'profile') {
    const added = ['personality','instructions','avatarImage'].filter(key => body[key] && !totals[key]);
    if (!added.length) return false;
    for (const key of added) totals[key] = 1;
  } else {
    const kind = record.kind === 'media' ? mediaKind(record.file) : record.kind;
    const count = kind === 'project' ? (record.files?.length || (record.file ? 1 : 0)) : 0;
    const previous = transfer.items[record.id];
    if (previous?.kind === kind && previous.count === count) return false;
    if (previous) {
      totals[previous.kind]--;
      if (!totals[previous.kind]) delete totals[previous.kind];
      if (previous.count) totals.projectFiles -= previous.count;
    }
    transfer.items[record.id] = {kind, count};
    totals[kind] = (totals[kind] || 0) + 1;
    if (count) totals.projectFiles = (totals.projectFiles || 0) + count;
  }
  transfer.revision++;
  return true;
}
