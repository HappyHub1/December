// Only the configured media directory uses the replica reader. An arbitrary
// URL from chat is always fetched as data, never navigated to or executed.
export async function readAsset(source, { replicaLoader, signal }) {
  signal?.throwIfAborted();
  const url = new URL(source, document.baseURI);
  if (replicaLoader && url.protocol !== 'blob:' &&
      new URL('.', url).href === new URL('.', replicaLoader).href) {
    const filename = url.pathname.split('/').pop();
    if (!/\.(vrm|vmd)$/i.test(filename)) throw new Error('Expected a VRM or VMD filename');
    return readReplica(new URL(replicaLoader), filename, signal);
  }
  const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.arrayBuffer();
}

function readReplica(reader, filename, signal) {
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.hidden = true;
    frame.referrerPolicy = 'no-referrer';
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    reader.hash = filename;
    frame.src = reader.href;
    const timeout = setTimeout(() => finish(new Error('Companion file timed out')), 60000);

    function finish(error, bytes) {
      clearTimeout(timeout);
      window.removeEventListener('message', receive);
      signal?.removeEventListener('abort', abort);
      frame.remove();
      if (error) reject(error);
      else resolve(bytes);
    }
    function abort() {
      finish(signal.reason);
    }
    function receive(event) {
      if (event.source !== frame.contentWindow) return;
      const replica = reader.hostname === 'balancer.toradora-xmas-stream.com' &&
        /^https:\/\/[a-z0-9-]+\.toradora-xmas-stream\.com$/.test(event.origin);
      if (event.origin !== reader.origin && !replica) return;
      if (event.data?.bytes instanceof ArrayBuffer) finish(null, event.data.bytes);
      else if (typeof event.data?.error === 'string') finish(new Error(event.data.error));
    }
    window.addEventListener('message', receive);
    signal?.addEventListener('abort', abort, { once: true });
    document.body.append(frame);
  });
}
