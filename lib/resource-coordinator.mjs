// Queue only callers targeting the same resource. First dispatch stays synchronous.
export function resourceCoordinator() {
  const lanes = new Map();
  return function exclusive(key, operation) {
    const lane = lanes.get(key);
    if (lane) {
      if (lane.length >= 32) throw Error('Resource busy. Wait for queued actions to finish.');
      return new Promise((resolve,reject) => lane.push({operation,resolve,reject}));
    }
    const queue = [];
    lanes.set(key,queue);
    function release() {
      const next = queue.shift();
      if (!next) return lanes.delete(key);
      Promise.resolve().then(next.operation).finally(release).then(next.resolve,next.reject);
    }
    try { return Promise.resolve(operation()).finally(release); }
    catch (error) { release(); throw error; }
  };
}
