import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CACHE_NAME,
  MODEL_URL,
  WASM_BASE_URL,
  createMediaPipeAssetLoader,
} from '../src/interaction/MediaPipeAssetLoader.js';

function createMockCacheStorage(initialEntries = {}) {
  const stores = new Map();
  for (const [name, entries] of Object.entries(initialEntries)) {
    stores.set(name, new Map(Object.entries(entries)));
  }
  return {
    stores,
    async keys() {
      return Array.from(stores.keys());
    },
    async delete(name) {
      return stores.delete(name);
    },
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        async match(key) {
          const entry = store.get(key);
          return entry ? entry.clone() : undefined;
        },
        async put(key, response) {
          store.set(key, response.clone());
        },
      };
    },
  };
}

function makeStreamResponse(chunks, { status = 200, contentType = 'application/octet-stream', totalBytes } = {}) {
  const resolvedTotal = totalBytes ?? chunks.reduce((s, c) => s + c.byteLength, 0);
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: {
      'content-type': contentType,
      'content-length': String(resolvedTotal),
    },
  });
}

test('rejects 404, text/html fallback responses, and undersized payloads', async () => {
  const loader404 = createMediaPipeAssetLoader({
    fetchFn: async () => new Response('missing', { status: 404, headers: { 'content-type': 'text/plain' } }),
    cacheStorage: null,
  });
  await assert.rejects(
    () =>
      loader404.loadAsset({
        cacheKey: 'missing.bin',
        url: './mediapipe/missing.bin',
        minBytes: 4,
      }),
    /无效资源响应 \(404\)/
  );

  const loaderHtml = createMediaPipeAssetLoader({
    fetchFn: async () =>
      new Response('<html>fallback</html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
    cacheStorage: null,
  });
  await assert.rejects(
    () =>
      loaderHtml.loadAsset({
        cacheKey: 'html.bin',
        url: './mediapipe/html.bin',
        minBytes: 4,
      }),
    /无效资源响应 \(200\)/
  );

  const loaderSmall = createMediaPipeAssetLoader({
    fetchFn: async () => makeStreamResponse([new Uint8Array([1, 2])]),
    cacheStorage: null,
  });
  await assert.rejects(
    () =>
      loaderSmall.loadAsset({
        cacheKey: 'tiny.bin',
        url: './mediapipe/tiny.bin',
        minBytes: 16,
      }),
    /模型文件大小异常 \(2\)/
  );
});

test('persists downloaded bytes in v0.10.35 Cache API, deletes legacy v0.10.18 cache, and reuses warm cache', async () => {
  const cacheStorage = createMockCacheStorage({
    'galaxy-tree-mediapipe-v0.10.18': {
      './mediapipe-cache/cached.wasm': new Response(new Uint8Array([9, 9, 9, 9])),
    },
    'unrelated-cache': {},
  });
  let networkCalls = 0;
  const payload = new Uint8Array([10, 20, 30, 40, 50]);

  const loader1 = createMediaPipeAssetLoader({
    fetchFn: async (url) => {
      networkCalls++;
      assert.equal(url, './mediapipe/wasm/cached.wasm');
      return makeStreamResponse([payload]);
    },
    cacheStorage,
  });

  const first = await loader1.loadAsset({
    cacheKey: 'cached.wasm',
    url: './mediapipe/wasm/cached.wasm',
    expectedBytes: payload.byteLength,
    minBytes: 4,
    contentType: 'application/wasm',
  });
  assert.deepEqual(first, payload);
  assert.equal(networkCalls, 1);
  assert.equal(cacheStorage.stores.has('galaxy-tree-mediapipe-v0.10.18'), false);
  assert.equal(cacheStorage.stores.has(CACHE_NAME), true);
  assert.equal(cacheStorage.stores.has('unrelated-cache'), true);

  const loader2 = createMediaPipeAssetLoader({
    fetchFn: async () => {
      networkCalls++;
      throw new Error('should not hit network when cached');
    },
    cacheStorage,
  });

  const second = await loader2.loadAsset({
    cacheKey: 'cached.wasm',
    url: './mediapipe/wasm/cached.wasm',
    expectedBytes: payload.byteLength,
    minBytes: 4,
    contentType: 'application/wasm',
  });
  assert.deepEqual(second, payload);
  assert.equal(networkCalls, 1);
});

test('deduplicates concurrent loadBundle calls to one local request per asset and emits monotonic 0..100 progress', async () => {
  const requestedUrls = [];
  const callsByKey = new Map();
  const makeSized = (len, fill) => new Uint8Array(len).fill(fill);
  const loaderBytes = makeSized(60_000, 1);
  const wasmBytes = makeSized(1_200_000, 2);
  const modelBytes = makeSized(1_100_000, 3);

  const fetchFn = async (url) => {
    requestedUrls.push(url);
    const key = url.endsWith('.js') ? 'js' : url.endsWith('.wasm') ? 'wasm' : 'model';
    callsByKey.set(key, (callsByKey.get(key) || 0) + 1);
    const data = key === 'js' ? loaderBytes : key === 'wasm' ? wasmBytes : modelBytes;
    const half = Math.floor(data.byteLength / 2);
    return new Promise((resolve) =>
      setTimeout(
        () => resolve(makeStreamResponse([data.subarray(0, half), data.subarray(half)])),
        15
      )
    );
  };

  const loader = createMediaPipeAssetLoader({ fetchFn, cacheStorage: createMockCacheStorage() });
  const progressEvents = [];

  const preloadPromise = loader.loadBundle({
    loaderFile: 'vision_wasm_internal.js',
    wasmFile: 'vision_wasm_internal.wasm',
  });
  const interactivePromise = loader.loadBundle({
    loaderFile: 'vision_wasm_internal.js',
    wasmFile: 'vision_wasm_internal.wasm',
    onProgress: (pct) => progressEvents.push(pct),
  });

  const [a, b] = await Promise.all([preloadPromise, interactivePromise]);
  assert.equal(a.loaderBytes.byteLength, loaderBytes.byteLength);
  assert.equal(b.wasmBytes.byteLength, wasmBytes.byteLength);
  assert.equal(b.modelBytes.byteLength, modelBytes.byteLength);

  assert.deepEqual(requestedUrls.sort(), [
    `${WASM_BASE_URL}/vision_wasm_internal.js`,
    `${WASM_BASE_URL}/vision_wasm_internal.wasm`,
    MODEL_URL,
  ].sort());
  for (const key of ['js', 'wasm', 'model']) {
    assert.equal(callsByKey.get(key), 1);
  }

  assert.ok(progressEvents.length >= 2);
  assert.equal(progressEvents.at(-1), 100);
  for (let i = 1; i < progressEvents.length; i++) {
    assert.ok(progressEvents[i] > progressEvents[i - 1]);
  }
});
