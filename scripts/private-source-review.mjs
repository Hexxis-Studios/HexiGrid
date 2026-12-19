import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

// Keep owner-specific checks outside the files they protect.
export async function checkPrivateReferences(root, files) {
  for (const file of files) {
    if (!/\.(?:md|js|cjs|mjs|html|json|py|ps1|css|nsh)$/i.test(file)) continue;
    let text = await readFile(path.join(root, file), 'utf8');
    if (['public/chat-emoji-data.mjs', 'public/vendor/firebase-google.js'].includes(file)) {
      text = text.replaceAll(/meditation peace (?:person )?position relax serenity (?:woman )?yoga yogi zen|hinduism peace purity serenity/g, '');
    }
    const legal = ['LICENSE.md', 'COMMERCIAL-LICENSE-TEMPLATE.md'].includes(file);
    const blocked = new Set(["e872162a672694eaef80e6e556d4472f6c0b112a1d77dde56bc04fb30b8e5dee","c6c2307ac025abfed680cb646bc38ca3c3d6e02662a0f2faa143dcff22268a49","75a03be8b7de53a919806d575651a7c181dbb309119e5f7bed2e85f8e73f2674"]);
    if (!legal) blocked.add('d48016772eaa2e7d2572fcefde54e1ed0fa22d41b6107b44fa30746abb04b2b2');
    const tokens = new Set(text.toLowerCase().match(/\b[a-z0-9_]{6,8}\b|[a-f0-9]{8}/g) || []);
    if ([...tokens].some(token => blocked.has(createHash('sha256').update(token).digest('hex')))) {
      throw new Error('Personal setup reference in ' + file);
    }
  }
}
