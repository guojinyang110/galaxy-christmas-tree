import './style.css';
import { Experience } from './scene/Experience.js';
import { HandController } from './interaction/HandController.js';
import { Controls } from './ui/Controls.js';
import { setupMobileLandscape } from './ui/MobileLandscape.js';
import { SoundEngine } from './audio/SoundEngine.js';
import { PhotoStore } from './storage/PhotoStore.js';
import { readTreeShare, treeShareUrl } from './storage/TreeShare.js';
import { openPrivatePhotos, openPrivateTree, parsePrivateLinkKey } from './storage/PrivateTree.js';

const canvas = document.getElementById('scene');
const errorOverlay = document.getElementById('webgl-error');
const errorTitle = document.getElementById('webgl-error-title');
const errorText = document.getElementById('webgl-error-text');
const params = new URL(location.href).searchParams;
const sharedId = params.get('s');
const editMode = params.get('edit') === '1';
const privateTreeMode = document.querySelector('meta[name="galaxy-private-tree"]')?.content === '1';
let sharedTree;

async function readDefaultTreeShare() {
  try {
    const response = await fetch('./default-share.json', { cache: 'no-store' });
    if (!response.ok) return null;
    const data = await response.json();
    if (!data || typeof data !== 'object') return null;
    if (!Array.isArray(data.photos) || data.photos.some((photo) => !photo || typeof photo.url !== 'string')) {
      return null;
    }
    if (data.blessing && data.blessing.lines && (
      !Array.isArray(data.blessing.lines) ||
      data.blessing.lines.some((line) => typeof line !== 'string')
    )) {
      return null;
    }
    return { ...data, baked: true };
  } catch {
    return null;
  }
}

const gate = document.getElementById('private-gate');
const gateForm = document.getElementById('private-gate-form');
const gatePassword = document.getElementById('private-gate-password');
const gateSubmit = document.getElementById('private-gate-submit');
const gateDesc = document.getElementById('private-gate-desc');
const gateStatus = document.getElementById('private-gate-status');
let gatePasswordResolver = null;
let gateBusy = false;

gateForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (gateBusy || !gatePasswordResolver) return;
  const password = gatePassword.value;
  if (!password) {
    gateStatus.textContent = '请输入访问密码';
    gatePassword.focus();
    return;
  }
  const resolve = gatePasswordResolver;
  gatePasswordResolver = null;
  gateBusy = true;
  gatePassword.value = '';
  gatePassword.disabled = true;
  gateSubmit.disabled = true;
  resolve(password);
});

function showGateNeedLink(message) {
  gate.classList.remove('hidden');
  gateForm.classList.add('hidden');
  gateDesc.textContent = '请使用分享者发给你的专属链接或二维码打开这棵圣诞树。';
  gateStatus.textContent = message || '';
}

function askPassword(message = '') {
  return new Promise((resolve) => {
    gatePasswordResolver = resolve;
    gateBusy = false;
    gate.classList.remove('hidden');
    gateForm.classList.remove('hidden');
    gateDesc.textContent = '请输入分享者给你的访问密码';
    gateStatus.textContent = message;
    gatePassword.value = '';
    gatePassword.disabled = false;
    gateSubmit.disabled = false;
    requestAnimationFrame(() => gatePassword.focus());
  });
}

function hideGate() {
  gate.classList.add('hidden');
  gatePasswordResolver = null;
}

async function fetchPrivateEnvelope(path) {
  let response;
  try {
    // 使用协商缓存：内容没变时 GitHub Pages 会返回 304，避免每次重新下载整包照片。
    response = await fetch(path, { cache: 'no-cache' });
  } catch {
    throw new Error('网络连接失败，请刷新页面后重试');
  }
  if (!response.ok) {
    throw new Error('读取专属内容失败，请刷新页面后重试');
  }
  const envelope = await response.json().catch(() => null);
  if (!envelope) throw new Error('专属内容读取失败，请刷新页面后重试');
  return envelope;
}

async function readPrivateTreeShare() {
  let linkKey;
  try {
    linkKey = parsePrivateLinkKey(location.hash);
  } catch {
    showGateNeedLink('这个专属链接已经失效，请向分享者重新获取。');
    return { tree: null };
  }
  if (!linkKey) {
    showGateNeedLink();
    return { tree: null };
  }

  // 文字包很小，先取它；照片包留到文字包到达后再后台预取，
  // 这样输入密码后不用等整包照片下载完就能点亮圣诞树。
  const textEnvelopePromise = fetchPrivateEnvelope('./private-text.json');
  textEnvelopePromise.catch(() => {});
  let photoEnvelopePromise = null;
  const getPhotoEnvelope = () => {
    if (!photoEnvelopePromise) {
      photoEnvelopePromise = fetchPrivateEnvelope('./private-share.json');
      photoEnvelopePromise.catch(() => {});
    }
    return photoEnvelopePromise;
  };
  textEnvelopePromise.then(() => {
    getPhotoEnvelope();
  }, () => {});

  let passwordMessage = '';
  for (;;) {
    const password = await askPassword(passwordMessage);
    gateStatus.textContent = '正在解锁…';
    gateDesc.textContent = '';
    let textEnvelope;
    try {
      textEnvelope = await textEnvelopePromise;
    } catch (error) {
      hideGate();
      throw error;
    }
    try {
      const tree = await openPrivateTree({ envelope: textEnvelope, password, linkKey });
      hideGate();
      return {
        tree,
        loadPhotos: async () => {
          let lastError;
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              const photoEnvelope = await getPhotoEnvelope();
              return await openPrivatePhotos({ envelope: photoEnvelope, password, linkKey });
            } catch (error) {
              lastError = error;
              photoEnvelopePromise = null;
              if (attempt < 2) {
                await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)));
              }
            }
          }
          throw lastError;
        },
      };
    } catch (error) {
      if (error?.name === 'OperationError') {
        passwordMessage = '密码不正确，请再试一次';
        continue;
      }
      hideGate();
      throw new Error('专属内容读取失败，请刷新页面后重试');
    }
  }
}

async function resolveInitialTree() {
  if (sharedId !== null) {
    errorTitle.textContent = '正在打开圣诞树分享';
    errorText.textContent = '正在读取照片和祝福…';
    errorOverlay.classList.remove('hidden');
    try {
      const tree = await readTreeShare(sharedId);
      errorOverlay.classList.add('hidden');
      return { proceed: true, tree };
    } catch (error) {
      showFatalError(error?.message || '无法打开圣诞树分享');
      return { proceed: false, tree: null };
    }
  }
  if (editMode) return { proceed: true, tree: null };
  if (privateTreeMode) {
    try {
      const result = await readPrivateTreeShare();
      return {
        proceed: Boolean(result.tree),
        tree: result.tree || null,
        loadPhotos: result.loadPhotos || null,
      };
    } catch (error) {
      showFatalError(error?.message || '读取专属内容失败');
      return { proceed: false, tree: null, loadPhotos: null };
    }
  }
  return { proceed: true, tree: await readDefaultTreeShare() };
}

function showFatalError(msg) {
  errorText.textContent = msg;
  errorOverlay.classList.remove('hidden');
  if (!sharedTree) return;

  const fallback = document.getElementById('share-fallback');
  fallback.classList.remove('hidden');
  errorTitle.textContent = sharedTree.greeting || '无法打开圣诞树分享';
  fallback.replaceChildren();
  const blessing = document.createElement('p');
  blessing.textContent = [sharedTree.blessing?.to, ...(sharedTree.blessing?.lines || [])].filter(Boolean).join('\n');
  const grid = document.createElement('div');
  grid.className = 'photo-grid';
  for (const photo of sharedTree.photos || []) {
    const original = document.createElement('a');
    original.className = 'photo-thumb-card';
    original.href = photo.url;
    const img = document.createElement('img');
    img.src = photo.url;
    img.alt = '查看分享照片';
    img.loading = 'lazy';
    original.append(img);
    grid.append(original);
  }
  fallback.append(blessing, grid);
  if (!sharedTree.baked) {
    const makeTree = document.createElement('a');
    makeTree.href = treeShareUrl();
    makeTree.className = 'tool-btn';
    makeTree.textContent = '制作我的圣诞树';
    fallback.append(makeTree);
  }
}

async function start() {
  const sound = new SoundEngine({ deferStart: true });
  const tryUnlockAudio = (e) => {
    if (e.target?.closest?.('#btn-sound, #btn-music-next')) return;
    sound.unlock({ fromGesture: true });
  };
  for (const evt of ['pointerdown', 'mousedown', 'touchstart', 'touchend', 'click', 'keydown']) {
    window.addEventListener(evt, tryUnlockAudio, { capture: true, passive: true });
  }
  const unlockInWeChat = () => sound.unlock({ fromGesture: true });
  if (typeof window.WeixinJSBridge?.invoke === 'function') {
    window.WeixinJSBridge.invoke('getNetworkType', {}, unlockInWeChat);
  } else {
    document.addEventListener('WeixinJSBridgeReady', unlockInWeChat, { once: true });
  }
  document.addEventListener('visibilitychange', () => sound.setPageHidden(document.hidden));

  let controls = null;
  let landscape;
  const syncPlayback = () => landscape?.setPlaying(
    !experience.introCompleted || Boolean(controls?.openingPlaying) || experience.photoFireworks.playing
  );

  const photoStore = sharedTree ? null : new PhotoStore();

  const experience = new Experience(canvas, {
    onStatus: (info) => controls?.updateStatus(info),
    onError: (msg) => showFatalError(msg),
    onSpark: () => sound.playSpark((experience._ndc?.x || 0) * 0.65),
    onFireworkSound: (type, detail) => sound.playFireworkEvent(type, detail),
    onFirstFrame: () => {
      sound.markSceneReady();
      setTimeout(() => {
        if (sound.isPendingUnlock) controls?.showAutoplayHint();
      }, 180);
    },
    onIntroStart: () => {
      document.body.classList.add('intro-pending');
      controls?.cancelIntroPoetry();
      syncPlayback();
    },
    onIntroReveal: () => document.body.classList.remove('intro-pending'),
    onIntroComplete: () => {
      controls?.playIntroPoetry();
      syncPlayback();
      handController.schedulePreload();
    },
    onFocusChange: (photoId) => {
      controls?.syncModeUI();
      if (photoId) sound.playSfx('flip');
    },
    onReticleUpdate: (st) => controls?.updateReticle(st),
    onCanvasTap: () => landscape?.toggleControls(),
    onPhotoFireworksChange: (playing, failed) => {
      controls?.syncPhotoFireworksUI(playing, failed);
      syncPlayback();
    },
    playFireworksWithoutPhotos: (complete) => controls.playFireworksWithoutPhotos(complete),
  });

  const handController = new HandController({
    video: document.getElementById('webcam-video'),
    previewCanvas: document.getElementById('webcam-canvas'),
    onStateChange: (st) => controls?.handleCamState(st),
    onGestureLabel: (text, active) => controls?.handleGestureLabel(text, active),
    onFireworksGesture: () => controls?.startFireworks(),
    onModeCommand: (mode) => {
      if (experience.photoFireworks.playing) return;
      if (mode === 'SCATTER' && experience.mode === 'FOCUS') return;
      if (experience.mode !== mode) {
        experience.setMode(mode);
        controls?.syncModeUI();
        sound.playSfx(mode === 'SCATTER' ? 'explode' : 'gather');
      }
    },
    hasPhotos: () =>
      experience.photoWall.hasVisiblePhotos() &&
      (experience.mode === 'SCATTER' || experience.mode === 'FOCUS'),
    onPinchGrab: (ndcX, ndcY) => {
      experience.grabNearestPhoto(ndcX, ndcY, true);
    },
    onPinchRelease: () => experience.releasePinchedPhoto(),
    onPinchSpark: (ndcX, ndcY) => {
      experience.triggerSparkAtNDC(ndcX, ndcY);
    },
    onFrame: (handState, dt) => {
      experience.applyHandInput(handState, dt);
    },
  });

  controls = new Controls({
    experience,
    handController,
    photoStore,
    sharedTree,
    sound,
    onOpeningPlaybackChange: syncPlayback,
  });

  landscape = setupMobileLandscape(
    document.getElementById('btn-landscape'),
    document.getElementById('btn-toolbar-landscape'),
    experience.mobile,
    () => controls.setToolbarHidden(true)
  );
  syncPlayback();
  controls.updateStatus({
    count: experience.treeParticles.particleCount,
    mode: experience.mode,
    theme: experience.targetTheme.name,
  });
  return controls;
}

async function bootstrap() {
  const { proceed, tree, loadPhotos } = await resolveInitialTree();
  if (!proceed) return;
  sharedTree = tree;
  const controls = await start();
  if (loadPhotos) {
    loadPhotos().then((photos) => {
      sharedTree.photos = photos;
      controls.addSharedPhotos(photos);
    }).catch((error) => {
      console.warn('专属照片加载失败', error);
      controls._showToast?.('照片加载失败，请刷新页面重试', 4200);
    });
  }
}

bootstrap().catch((err) => {
  console.error(err);
  showFatalError(err?.message || '初始化 WebGL 渲染环境失败，请检查浏览器硬件加速设置。');
});
