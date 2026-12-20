// 准备手势识别所需的 MediaPipe 资源：
// - wasm 文件直接来自 npm 依赖 @mediapipe/tasks-vision
// - hand_landmarker.task 模型从 Google 官方存储下载（首次需要联网）
// 这样仓库无需提交约 40MB 的二进制资源，构建/本地开发时会自动补齐。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targetDir = path.join(root, 'public', 'mediapipe');
const wasmDir = path.join(targetDir, 'wasm');
const sourceWasmDir = path.join(
  root,
  'node_modules',
  '@mediapipe',
  'tasks-vision',
  'wasm',
);
const modelPath = path.join(targetDir, 'hand_landmarker.task');
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const MODEL_BYTES = 7_819_105;

fs.mkdirSync(wasmDir, { recursive: true });

let copied = 0;
if (fs.existsSync(sourceWasmDir)) {
  for (const name of fs.readdirSync(sourceWasmDir)) {
    const src = path.join(sourceWasmDir, name);
    if (!fs.statSync(src).isFile()) continue;
    fs.copyFileSync(src, path.join(wasmDir, name));
    copied++;
  }
}
if (copied === 0) {
  console.warn('[mediapipe] 未在 node_modules 找到 @mediapipe/tasks-vision 的 wasm 文件，跳过复制');
} else {
  console.log(`[mediapipe] 已复制 ${copied} 个 wasm 文件`);
}

const hasModel =
  fs.existsSync(modelPath) && fs.statSync(modelPath).size >= MODEL_BYTES * 0.99;

if (hasModel) {
  console.log('[mediapipe] hand_landmarker.task 已存在');
} else {
  console.log('[mediapipe] 正在下载 hand_landmarker.task（约 7.8MB）…');
  let downloaded = 0;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 180_000);
      try {
        const response = await fetch(MODEL_URL, { signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = new Uint8Array(await response.arrayBuffer());
        if (data.byteLength < MODEL_BYTES * 0.99) {
          throw new Error(`模型文件不完整（${data.byteLength} 字节）`);
        }
        const tmp = modelPath + '.tmp';
        fs.writeFileSync(tmp, data);
        fs.renameSync(tmp, modelPath);
        downloaded = data.byteLength;
        break;
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      console.warn(`[mediapipe] 第 ${attempt} 次下载失败：${error?.message || error}`);
    }
  }
  if (!downloaded) {
    console.error('[mediapipe] 模型下载失败，手势识别将不可用；请检查网络后重试构建。');
    process.exit(1);
  }
  console.log(`[mediapipe] 模型下载完成（${downloaded} 字节）`);
}
