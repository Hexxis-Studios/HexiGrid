import { createHash } from 'node:crypto';

// Keep a single page of file metadata per worker. Only the child folder names,
// the cover motif and the running digest survive a continuation.
async function inspectFolder(catalog, coverFile, project, scope) {
  const folders = new Set();
  const hash = createHash('sha256');
  const coverFiles = [];
  let files = 0, landing = false, cover, after, metadata, hasAttachment = false;
  do {
    const listing = await catalog(project, scope, true, after);
    metadata = listing.project;
    for (const item of listing.entries) {
      if (item.type === 'directory') {
        if (folders.has(item.name)) continue;
        folders.add(item.name);
      } else {
        files++;
        if (item.name === 'index.html') landing = true;
        if (!cover && coverFile.test(item.name)) cover = item.name;
        if (coverFiles.length < 24) coverFiles.push(item.name);
      }
      // Synced attachment paths are content-addressed. The virtual index.html
      // alias can omit its path, but its backing HTML file is also in the list.
      if (item.attachment) hasAttachment = true;
      hash.update(JSON.stringify([item.name, item.type, item.size, item.revision, item.attachment]));
    }
    after = listing.nextAfter;
  } while (after);
  const card = project && (files || metadata) && {
    project, ...metadata, landing, cover, files, ...(!landing && { coverFiles })
  };
  return { folders, card, hash: !metadata || hasAttachment ? hash : null };
}

export async function dimensionShelf(catalog, coverFile, scope) {
  const projects = [];
  const revisions = new Map();
  const pending = [''];
  for (let offset = 0; offset < pending.length;) {
    const folders = pending.slice(offset, offset + 8);
    offset += folders.length;
    const listings = await Promise.all(folders.map(async project => {
      try { return await inspectFolder(catalog, coverFile, project, scope); }
      catch (error) {
        if (error.status === 404 || error.code === 'ENOENT') return null;
        throw error;
      }
    }));
    listings.forEach((listing, i) => {
      if (!listing) return;
      const project = folders[i];
      if (listing.hash) revisions.set(project, listing.hash);
      if (listing.card) projects.push(listing.card);
      if (project.split('/').length < 12) {
        for (const folder of listing.folders) pending.push(project ? project + '/' + folder : folder);
      }
    });
  }
  // Parents precede children in the breadth-first walk. Fold asset subtrees back up.
  const keys = new Map();
  for (const [folder, hash] of [...revisions].reverse()) {
    const key = hash.digest('hex').slice(0, 24);
    keys.set(folder, key);
    const split = folder.lastIndexOf('/');
    if (split > 0) revisions.get(folder.slice(0, split))?.update(key);
  }
  for (const item of projects) {
    const key = keys.get(item.project);
    if (key) item.previewRevision = key;
    if (!item.landing) item.coverRevision = key || item.project;
  }
  return projects;
}
