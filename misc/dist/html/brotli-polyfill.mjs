
// The .wasm files are stored brotli-compressed. Hosts that can't send
// `Content-Encoding: br` (e.g. GitHub Pages) serve the raw brotli bytes, so decode them here
// and hand the engine a normal WASM response. Responses that arrive already decoded
// (e.g. from serve.py, which sends the header) are passed through untouched.

const nativeFetch = window.fetch.bind(window);
const isWasm = (b) => b.length > 3 && b[0] === 0x00 && b[1] === 0x61 && b[2] === 0x73 && b[3] === 0x6d;

// Native brotli streams: the constructor throws where the format isn't supported.
const hasNativeBrotli = (() => {
  try {
    new DecompressionStream('brotli');
    return true;
  } catch (e) {
    return false;
  }
})();

let fallbackPromise = null;

function loadFallbackDecoder() {
  if (!fallbackPromise) {
    fallbackPromise = import('./brotli-decode.min.js').then(function (mod) {
      return mod.BrotliDecode || mod.default;
    });
  }
  return fallbackPromise;
}

async function brotliDecode(raw) {
  if (hasNativeBrotli) {
    const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('brotli'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const decode = await loadFallbackDecoder();
  const out = decode(new Int8Array(raw.buffer, raw.byteOffset, raw.byteLength));
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

function concat(chunks, length) {
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

window.fetch = async function (input, init) {
  const response = await nativeFetch(input, init);
  const url = typeof input === 'string' ? input : (input.url || String(input));
  if (!response.ok || !response.body || !url.split('?')[0].endsWith('.wasm')) {
    return response;
  }
  // Sniff the first bytes instead of trusting Content-Encoding: headers don't reliably tell
  // whether the body is still brotli (a proxy or cache may add, strip or re-encode).
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  while (length < 4) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
    length += value.length;
  }
  const head = concat(chunks, length);
  if (isWasm(head)) {
    // Already plain WASM: stream it through so the engine's download progress keeps working.
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(head);
      },
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
        } else {
          controller.enqueue(value);
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    }), { status: response.status, statusText: response.statusText, headers: response.headers });
  }
  chunks.length = 0;
  chunks.push(head);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
    length += value.length;
  }
  const bytes = await brotliDecode(concat(chunks, length));
  if (!isWasm(bytes)) {
    throw new Error('Decoded ' + url + ' is not a WebAssembly module');
  }
  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': 'application/wasm',
      'Content-Length': String(bytes.length),
    },
  });
};