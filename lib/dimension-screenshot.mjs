import { AsyncLocalStorage } from 'node:async_hooks';

// The ticket never leaves the host. Only the authenticated caller gets the pixels.
export function createDimensionScreenshot(dimensions, { origin, captureDimension }) {
  return async function screenshot(actor, { project, width = 1024, height = 720, waitMs = 400 }, authorize) {
    authorize();
    if (!actor?.id) throw new Error('The acting profile is unavailable.');
    // Asset GETs arrive in separate request contexts. Recheck with the initiating
    // agent's policy and chat mode, including any changes since dispatch.
    let current = AsyncLocalStorage.bind(authorize);
    const active = () => {
      if (!current) return false;
      try { current(); return true; } catch { return false; }
    };
    try {
      let ticket;
      try {
        ticket = await dimensions.preview(project, origin, active, { agentId: actor.id, thumbnail: true });
      } catch (error) {
        if (error.status === 429) throw error;
        // Filesystem failures may contain an absolute workspace path.
        throw Object.assign(new Error('This Dimension has no accessible index.html to render.'), { status: 404 });
      }
      authorize();
      const frame = await captureDimension({ url: ticket.url, width, height, waitMs }, authorize);
      return { project, width, height, mimeType: 'image/jpeg', data: frame.data };
    } finally {
      current = null;
      authorize();
    }
  };
}
