const SHAKE_THRESHOLD = 21;
const SHAKE_COOLDOWN_MS = 1600;
const DEFAULT_FLAKES = 36;
const REDUCED_FLAKES = 12;
const GLYPHS = ['❄', '❅', '❆', '✦'];

export class SnowEffect {
  constructor(layer) {
    this.layer = layer;
    this._shakeBound = false;
    this._permissionState = 'unknown';
    this._lastShake = 0;
    this._reducedMotion =
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches || false;
    this._onDeviceMotion = this._handleDeviceMotion.bind(this);
  }

  trigger(count = this._reducedMotion ? REDUCED_FLAKES : DEFAULT_FLAKES) {
    if (!this.layer) return;
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < count; i++) {
      const flake = document.createElement('span');
      flake.className = 'snowflake';
      flake.textContent = GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
      flake.style.left = `${Math.random() * 100}%`;
      flake.style.fontSize = `${10 + Math.random() * 20}px`;
      flake.style.opacity = '0';
      flake.style.setProperty('--drift', `${(Math.random() * 2 - 1) * 150}px`);
      flake.style.setProperty('--spin', `${(Math.random() * 2 - 1) * 280}deg`);
      flake.style.setProperty('--alpha', `${0.42 + Math.random() * 0.5}`);
      flake.style.animationDuration = `${3.8 + Math.random() * 2.6}s`;
      flake.style.animationDelay = `${Math.random() * 0.9}s`;
      flake.addEventListener('animationend', () => flake.remove(), { once: true });
      fragment.appendChild(flake);
    }
    this.layer.appendChild(fragment);
  }

  async enableShake() {
    if (this._shakeBound) return 'enabled';
    if (this._permissionState === 'denied') return 'denied';
    if (typeof DeviceMotionEvent === 'undefined') {
      this._permissionState = 'unsupported';
      return 'unsupported';
    }
    if (typeof DeviceMotionEvent.requestPermission === 'function') {
      try {
        const result = await DeviceMotionEvent.requestPermission();
        if (result !== 'granted') {
          this._permissionState = 'denied';
          return 'denied';
        }
      } catch {
        this._permissionState = 'denied';
        return 'denied';
      }
    }
    window.addEventListener('devicemotion', this._onDeviceMotion, { passive: true });
    this._shakeBound = true;
    this._permissionState = 'granted';
    return 'enabled';
  }

  _handleDeviceMotion(event) {
    const acc = event.accelerationIncludingGravity || event.acceleration;
    if (!acc) return;
    const magnitude = Math.hypot(acc.x || 0, acc.y || 0, acc.z || 0);
    const now = performance.now();
    if (magnitude > SHAKE_THRESHOLD && now - this._lastShake > SHAKE_COOLDOWN_MS) {
      this._lastShake = now;
      this.trigger(48);
    }
  }
}
