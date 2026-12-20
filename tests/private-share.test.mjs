import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import {
  decryptPrivatePayload,
  openPrivatePhotos,
  openPrivateTree,
  parsePrivatePayload,
  parsePrivateLinkKey,
} from '../src/storage/PrivateTree.js';

const { subtle } = webcrypto;
const encoder = new TextEncoder();

function buildPayload(manifest, photos) {
  const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32LE(manifestBytes.byteLength, 0);
  return Buffer.concat([length, manifestBytes, ...photos.map((p) => Buffer.from(p))]);
}

async function makeFixture({ password = 'test-password', iterations = 10_000, photos } = {}) {
  const linkKey = webcrypto.getRandomValues(new Uint8Array(32));
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const manifest = {
    format: 'galaxy-private-tree',
    version: 1,
    greeting: 'Happy Holidays',
    blessing: { to: 'TO: Test', lines: ['First line', 'Second line'], sender: 'Test Sender', fireworkText: 'Test Firework' },
    themeId: 'pinkGold',
    photos: (photos || [[1, 2, 3], [4, 5, 6, 7]]).map((bytes, index) => ({
      id: `photo-${index + 1}`,
      type: 'image/jpeg',
      bytes: bytes.length,
    })),
  };
  const payload = buildPayload(manifest, photos || [[1, 2, 3], [4, 5, 6, 7]]);
  const baseKey = await subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const passwordKey = new Uint8Array(
    await subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, baseKey, 256),
  );
  const aesKeyBytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) aesKeyBytes[i] = passwordKey[i] ^ linkKey[i];
  const aesKey = await subtle.importKey('raw', aesKeyBytes, { name: 'AES-GCM' }, false, ['encrypt']);
  const ciphertext = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, payload));
  const envelope = {
    v: 1,
    kdf: 'pbkdf2-xor-linkkey',
    iterations,
    salt: Buffer.from(salt).toString('base64'),
    iv: Buffer.from(iv).toString('base64'),
    data: Buffer.from(ciphertext).toString('base64'),
  };
  return { envelope, linkKey, linkKeyText: Buffer.from(linkKey).toString('base64url'), manifest, payload };
}

test('parsePrivateLinkKey extracts the 32-byte link key from the URL fragment', async () => {
  const { linkKey, linkKeyText } = await makeFixture();
  const parsed = parsePrivateLinkKey(`#k=${linkKeyText}`);
  assert.deepEqual(parsed, linkKey);
  assert.equal(parsePrivateLinkKey(''), null);
  assert.equal(parsePrivateLinkKey('#other=1'), null);
  assert.throws(() => parsePrivateLinkKey('#k=abc'), /密钥无效/);
});

test('parsePrivatePayload returns manifest and raw photo slices', async () => {
  const { payload } = await makeFixture();
  const buffer = payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength);
  const { manifest, photos } = parsePrivatePayload(buffer);
  assert.equal(manifest.greeting, 'Happy Holidays');
  assert.equal(manifest.blessing.to, 'TO: Test');
  assert.equal(photos.length, 2);
  assert.deepEqual([...photos[0].bytes], [1, 2, 3]);
  assert.deepEqual([...photos[1].bytes], [4, 5, 6, 7]);
});

test('decryptPrivatePayload requires both the link key and the password', async () => {
  const { envelope, linkKey, payload } = await makeFixture();
  const result = await decryptPrivatePayload({ envelope, password: 'test-password', linkKey, subtle });
  assert.equal(result.photos.length, 2);
  assert.deepEqual([...result.photos[0].bytes], [1, 2, 3]);

  await assert.rejects(
    () => decryptPrivatePayload({ envelope, password: 'wrong', linkKey, subtle }),
    (error) => error.name === 'OperationError',
  );
  await assert.rejects(
    () => decryptPrivatePayload({ envelope, password: 'test-password', linkKey: new Uint8Array(32), subtle }),
    (error) => error.name === 'OperationError',
  );
  await assert.rejects(
    () => decryptPrivatePayload({ envelope, password: 'test-password', linkKey: null, subtle }),
    /缺少专属链接密钥/,
  );
});

test('openPrivateTree builds a baked snapshot with object URLs', async () => {
  const { envelope, linkKey } = await makeFixture();
  const urls = [];
  const snapshot = await openPrivateTree({
    envelope,
    password: 'test-password',
    linkKey,
    subtle,
    createObjectURL: (blob) => {
      const url = `blob:test/${urls.length + 1}/${blob.type}/${blob.size}`;
      urls.push(url);
      return url;
    },
  });
  assert.equal(snapshot.greeting, 'Happy Holidays');
  assert.equal(snapshot.blessing.sender, 'Test Sender');
  assert.equal(snapshot.blessing.fireworkText, 'Test Firework');
  assert.equal(snapshot.themeId, 'pinkGold');
  assert.equal(snapshot.baked, true);
  assert.equal(snapshot.private, true);
  assert.equal(snapshot.photos.length, 2);
  assert.equal(snapshot.photos[0].id, 'photo-1');
  assert.match(snapshot.photos[0].url, /^blob:test\/1\/image\/jpeg\/3$/);
});

test('openPrivatePhotos returns blob URLs from a photo envelope', async () => {
  const { envelope, linkKey } = await makeFixture();
  const urls = [];
  const photos = await openPrivatePhotos({
    envelope,
    password: 'test-password',
    linkKey,
    subtle,
    createObjectURL: (blob) => {
      const url = `blob:test/${urls.length + 1}/${blob.type}/${blob.size}`;
      urls.push(url);
      return url;
    },
  });
  assert.equal(photos.length, 2);
  assert.equal(photos[0].id, 'photo-1');
  assert.equal(photos[1].id, 'photo-2');
  assert.match(photos[0].url, /^blob:test\/1\/image\/jpeg\/3$/);
  assert.match(photos[1].url, /^blob:test\/2\/image\/jpeg\/4$/);
});

test('payload parsing rejects truncated or wrong-format content', async () => {
  const { payload } = await makeFixture();
  const buffer = payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength);
  assert.throws(() => parsePrivatePayload(buffer.slice(0, 5)), /格式无效/);

  const manifest = {
    format: 'galaxy-private-tree',
    version: 1,
    greeting: 'Merry Christmas',
    blessing: { to: '', lines: [] },
    themeId: 'pinkGold',
    photos: [{ id: 'photo-1', type: 'image/jpeg', bytes: 99 }],
  };
  const bad = buildPayload(manifest, [[1, 2, 3]]);
  const badBuffer = bad.buffer.slice(bad.byteOffset, bad.byteOffset + bad.byteLength);
  assert.throws(() => parsePrivatePayload(badBuffer), /照片格式无效/);
});
