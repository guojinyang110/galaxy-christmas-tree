// 加密的私人圣诞树内容：照片与祝福文字只以密文形式放在公开站点上。
// 解密需要「专属链接中的密钥」+「访问密码」两者同时正确。

const PAYLOAD_FORMAT = 'galaxy-private-tree';
const PAYLOAD_VERSION = 1;
const KEY_BYTES = 32;
const IV_BYTES = 12;
const SALT_BYTES = 16;

function decodeBase64(value) {
  if (typeof value !== 'string' || !value) throw new Error('加密内容格式无效');
  let binary;
  try {
    binary = atob(value);
  } catch {
    throw new Error('加密内容格式无效');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function decodeBase64Url(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error('专属链接密钥无效');
  }
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  return decodeBase64(padded);
}

export function parsePrivateLinkKey(hash) {
  if (typeof hash !== 'string' || hash.length < 2) return null;
  const body = hash.startsWith('#') ? hash.slice(1) : hash;
  const params = new URLSearchParams(body);
  const value = params.get('k');
  if (!value) return null;
  const key = decodeBase64Url(value);
  if (key.byteLength !== KEY_BYTES) throw new Error('专属链接密钥无效');
  return key;
}

function xorBytes(a, b) {
  if (a.byteLength !== b.byteLength) throw new Error('密钥长度无效');
  const out = new Uint8Array(a.byteLength);
  for (let i = 0; i < a.byteLength; i++) out[i] = a[i] ^ b[i];
  return out;
}

function validateEnvelope(envelope) {
  if (!envelope || typeof envelope !== 'object') throw new Error('专属内容格式无效');
  if (envelope.v !== 1 || envelope.kdf !== 'pbkdf2-xor-linkkey') {
    throw new Error('专属内容版本不受支持');
  }
  if (!Number.isInteger(envelope.iterations) || envelope.iterations < 10_000 || envelope.iterations > 2_000_000) {
    throw new Error('专属内容参数无效');
  }
  const salt = decodeBase64(envelope.salt);
  if (salt.byteLength !== SALT_BYTES) throw new Error('专属内容参数无效');
  const iv = decodeBase64(envelope.iv);
  if (iv.byteLength !== IV_BYTES) throw new Error('专属内容参数无效');
  if (typeof envelope.data !== 'string' || !envelope.data) throw new Error('专属内容格式无效');
  return { salt, iv };
}

async function deriveAesKey({ password, envelope, linkKey, salt, subtle }) {
  const baseKey = await subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const passwordBytes = new Uint8Array(
    await subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations: envelope.iterations, hash: 'SHA-256' },
      baseKey,
      256,
    ),
  );
  const keyBytes = xorBytes(passwordBytes, linkKey);
  return subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['decrypt']);
}

export async function decryptPrivatePayload({ envelope, password, linkKey, subtle = globalThis.crypto?.subtle }) {
  if (!subtle) throw new Error('当前浏览器不支持安全解密');
  if (!linkKey || linkKey.byteLength !== KEY_BYTES) throw new Error('缺少专属链接密钥');
  if (typeof password !== 'string' || !password) throw new Error('请输入访问密码');
  const { salt, iv } = validateEnvelope(envelope);
  const key = await deriveAesKey({ password, envelope, linkKey, salt, subtle });
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv }, key, decodeBase64(envelope.data));
  return parsePrivatePayload(plain);
}

export function parsePrivatePayload(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 4) {
    throw new Error('专属内容格式无效');
  }
  const view = new DataView(buffer);
  const manifestLength = view.getUint32(0, true);
  if (manifestLength <= 0 || manifestLength > buffer.byteLength - 4) {
    throw new Error('专属内容格式无效');
  }
  let manifest;
  try {
    manifest = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, manifestLength)));
  } catch {
    throw new Error('专属内容格式无效');
  }
  if (
    !manifest ||
    manifest.format !== PAYLOAD_FORMAT ||
    manifest.version !== PAYLOAD_VERSION ||
    typeof manifest.greeting !== 'string' ||
    !manifest.blessing ||
    !Array.isArray(manifest.blessing.lines) ||
    manifest.blessing.lines.some((line) => typeof line !== 'string') ||
    !Array.isArray(manifest.photos)
  ) {
    throw new Error('专属内容格式无效');
  }

  let offset = 4 + manifestLength;
  const photos = manifest.photos.map((photo, index) => {
    if (
      !photo ||
      typeof photo.id !== 'string' ||
      typeof photo.type !== 'string' ||
      !Number.isInteger(photo.bytes) ||
      photo.bytes < 0 ||
      offset + photo.bytes > buffer.byteLength
    ) {
      throw new Error('专属照片格式无效');
    }
    const bytes = new Uint8Array(buffer, offset, photo.bytes);
    offset += photo.bytes;
    return { id: photo.id || `photo-${index + 1}`, type: photo.type, bytes };
  });
  if (offset !== buffer.byteLength) throw new Error('专属照片格式无效');

  return { manifest, photos };
}

function createPhotoUrls(photos, createObjectURL) {
  return photos.map((photo) => ({
    id: photo.id,
    url: createObjectURL(new Blob([photo.bytes], { type: photo.type })),
  }));
}

export async function openPrivateTree({
  envelope,
  password,
  linkKey,
  subtle = globalThis.crypto?.subtle,
  createObjectURL = (blob) => URL.createObjectURL(blob),
}) {
  const { manifest, photos } = await decryptPrivatePayload({ envelope, password, linkKey, subtle });
  return {
    version: 1,
    greeting: manifest.greeting || 'Merry Christmas',
    blessing: manifest.blessing,
    themeId: manifest.themeId || 'pinkGold',
    photos: createPhotoUrls(photos, createObjectURL),
    baked: true,
    private: true,
  };
}

export async function openPrivatePhotos({
  envelope,
  password,
  linkKey,
  subtle = globalThis.crypto?.subtle,
  createObjectURL = (blob) => URL.createObjectURL(blob),
}) {
  const { photos } = await decryptPrivatePayload({ envelope, password, linkKey, subtle });
  return createPhotoUrls(photos, createObjectURL);
}
