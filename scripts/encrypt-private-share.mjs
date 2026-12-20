// 把祝福文字和照片拆成两个加密包：
// - public/private-text.json：很小的文字包，用于尽快显示密码框并启动圣诞树
// - public/private-share.json：照片包，圣诞树启动后在后台加载
//
// 用法：
//   PRIVATE_TREE_PASSWORD=你的密码 node scripts/encrypt-private-share.mjs \
//     --content .private-build/content.json \
//     --photos .private-build/photos \
//     --out public/private-share.json \
//     --text-out public/private-text.json \
//     --key-out .private-build/link-key.txt
//
// 可选：加 --link-key-file .private-build/link-key.txt 复用已有的专属链接密钥，
// 这样更新内容后原来的二维码和链接仍然有效。
//
// 内容密钥由「密码的 PBKDF2 结果」与「专属链接中的随机密钥」异或得到：
// 只有同时拥有专属链接和密码才能解密。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const FORMAT = 'galaxy-private-tree';
const VERSION = 1;
const ITERATIONS = 310_000;

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (!key.startsWith('--')) continue;
    args[key.slice(2)] = argv[++i];
  }
  return args;
}

function fail(message) {
  console.error('[encrypt] ' + message);
  process.exit(1);
}

function buildPayload(manifest, buffers) {
  const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
  const lengthPrefix = Buffer.alloc(4);
  lengthPrefix.writeUInt32LE(manifestBytes.byteLength, 0);
  return Buffer.concat([lengthPrefix, manifestBytes, ...buffers]);
}

const args = parseArgs(process.argv.slice(2));
const contentPath = args.content;
const photosDir = args.photos;
const outPath = args.out || 'public/private-share.json';
const textOutPath = args['text-out'] || 'public/private-text.json';
const keyOutPath = args['key-out'] || '.private-build/link-key.txt';
const keyFile = args['link-key-file'];
const password = process.env[args['password-env'] || 'PRIVATE_TREE_PASSWORD'];

if (!contentPath || !photosDir) fail('缺少 --content 或 --photos');
if (!password) fail('缺少密码环境变量 PRIVATE_TREE_PASSWORD');

const content = JSON.parse(fs.readFileSync(contentPath, 'utf8'));
if (typeof content.greeting !== 'string') fail('content.greeting 必须是字符串');
if (!content.blessing || typeof content.blessing !== 'object') fail('content.blessing 缺失');
if (!Array.isArray(content.blessing.lines)) fail('content.blessing.lines 必须是数组');

const photoFiles = fs
  .readdirSync(photosDir)
  .filter((name) => /\.(jpe?g|webp)$/i.test(name))
  .sort();
if (photoFiles.length === 0) fail('没有找到处理后的照片');
if (photoFiles.length > 25) fail('照片数量超过 25 张');

const photoBuffers = [];
const photoEntries = [];
const photoTypes = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
for (const [index, name] of photoFiles.entries()) {
  const bytes = fs.readFileSync(path.join(photosDir, name));
  const ext = path.extname(name).toLowerCase();
  photoBuffers.push(bytes);
  photoEntries.push({
    id: `photo-${index + 1}`,
    type: photoTypes[ext] || 'image/jpeg',
    bytes: bytes.byteLength,
  });
}

let linkKey;
if (keyFile) {
  const stored = fs.readFileSync(keyFile, 'utf8').trim();
  linkKey = Buffer.from(stored, 'base64url');
  if (linkKey.byteLength !== 32) fail('link key 文件内容无效');
} else {
  linkKey = crypto.randomBytes(32);
}

function makeEnvelope(payload) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const passwordKey = crypto.pbkdf2Sync(password, salt, ITERATIONS, 32, 'sha256');
  const aesKey = Buffer.alloc(32);
  for (let i = 0; i < 32; i++) aesKey[i] = passwordKey[i] ^ linkKey[i];
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    v: 1,
    kdf: 'pbkdf2-xor-linkkey',
    iterations: ITERATIONS,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    data: Buffer.concat([ciphertext, authTag]).toString('base64'),
  };
}

const baseManifest = {
  format: FORMAT,
  version: VERSION,
  greeting: content.greeting,
  blessing: content.blessing,
  themeId: content.themeId || 'pinkGold',
};
const textPayload = buildPayload({ ...baseManifest, photos: [] }, []);
const photoPayload = buildPayload({ ...baseManifest, photos: photoEntries }, photoBuffers);
const textEnvelope = makeEnvelope(textPayload);
const photoEnvelope = makeEnvelope(photoPayload);

fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(photoEnvelope, null, 2) + '\n');
fs.mkdirSync(path.dirname(path.resolve(textOutPath)), { recursive: true });
fs.writeFileSync(textOutPath, JSON.stringify(textEnvelope, null, 2) + '\n');
fs.mkdirSync(path.dirname(path.resolve(keyOutPath)), { recursive: true });
fs.writeFileSync(keyOutPath, linkKey.toString('base64url') + '\n', { mode: 0o600 });

console.log(`[encrypt] 照片 ${photoFiles.length} 张`);
console.log(`[encrypt] 文字载荷 ${textPayload.byteLength} 字节 → 文字包 ${fs.statSync(textOutPath).size} 字节（${textOutPath}）`);
console.log(`[encrypt] 照片载荷 ${photoPayload.byteLength} 字节 → 照片包 ${fs.statSync(outPath).size} 字节（${outPath}）`);
console.log(`[encrypt] 专属链接密钥已写入 ${keyOutPath}（不要提交到仓库）`);
