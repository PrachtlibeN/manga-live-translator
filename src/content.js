(function () {
  'use strict';

  if (window.__MANGA_LIVE_TRANSLATOR_LOADED__) return;
  window.__MANGA_LIVE_TRANSLATOR_LOADED__ = true;

  const S = globalThis.MangaTranslatorShared;
  if (!S) return;

  const STATE = {
    settings: { ...S.DEFAULT_SETTINGS },
    overlaysHidden: false,
    barCollapsed: false,
    hostDisabled: false,
    images: new Map(), // HTMLImageElement -> ImageEntry
    activeCount: 0,
    translatedCount: 0,
    hoveredImg: null,
    syncScheduled: false,
    toastTimer: null
  };

  // Shadow DOM host elements
  let shadowHost = null;
  let shadowRoot = null;
  let overlayLayer = null;
  let floatingBar = null;
  let toastEl = null;

  // Observers
  let intersectionObserver = null;
  let mutationObserver = null;
  let resizeObserver = null;

  function loadSettings() {
    return new Promise((resolve) => {
      chrome.storage.local.get(['settings'], (res) => {
        STATE.settings = { ...S.DEFAULT_SETTINGS, ...(res && res.settings ? res.settings : {}) };
        STATE.hostDisabled = S.isHostDisabled(window.location.hostname, STATE.settings);
        resolve(STATE.settings);
      });
    });
  }

  function saveSettingsPatch(patch) {
    STATE.settings = { ...STATE.settings, ...patch };
    STATE.hostDisabled = S.isHostDisabled(window.location.hostname, STATE.settings);
    chrome.storage.local.set({ settings: STATE.settings });
  }

  function buildStyles() {
    return `
      :host {
        all: initial;
        position: fixed;
        inset: 0;
        pointer-events: none;
        z-index: 2147483640;
        font-family: "Segoe UI", "Roboto", "Noto Sans", system-ui, -apple-system, sans-serif;
      }

      * {
        box-sizing: border-box;
      }

      .mlt-layer {
        position: fixed;
        inset: 0;
        pointer-events: none;
        overflow: hidden;
      }

      .mlt-img-overlay {
        position: fixed;
        top: 0;
        left: 0;
        pointer-events: none;
        transform-origin: top left;
        will-change: transform;
      }

      .mlt-bubbles {
        position: absolute;
        inset: 0;
        pointer-events: none;
        transition: opacity 0.16s ease;
      }

      .mlt-bubbles.mlt-hidden {
        opacity: 0 !important;
        visibility: hidden;
      }

      .mlt-bubble {
        position: absolute;
        display: flex;
        align-items: center;
        justify-content: center;
        text-align: center;
        padding: 3px 5px;
        line-height: 1.24;
        font-family: "Segoe UI", "Roboto", "Noto Sans", "Arial", system-ui, sans-serif;
        font-weight: 600;
        word-break: normal;
        overflow-wrap: normal;
        hyphens: none;
        pointer-events: auto;
        user-select: text;
        transition: opacity 0.14s ease, box-shadow 0.14s ease;
      }

      .mlt-bubble[data-kind="dialogue"] {
        border-radius: 12px;
      }

      .mlt-bubble[data-kind="narration"] {
        border-radius: 4px;
      }

      .mlt-bubble[data-kind="sign"],
      .mlt-bubble[data-kind="sfx"] {
        border-radius: 6px;
        font-weight: 700;
        letter-spacing: 0.01em;
      }

      .mlt-bubble.mlt-peek-hover:hover {
        opacity: 0.08 !important;
      }

      .mlt-bubble-text {
        display: block;
        width: 100%;
        white-space: normal;
        word-break: normal;
        overflow-wrap: normal;
        hyphens: none;
        line-height: 1.24;
        text-wrap: balance;
      }

      .mlt-img-badge {
        position: absolute;
        top: 8px;
        right: 8px;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 4px 7px;
        border-radius: 999px;
        background: rgba(17, 24, 39, 0.88);
        color: #F9FAFB;
        font-size: 11px;
        font-weight: 600;
        line-height: 1;
        border: 1px solid rgba(255, 255, 255, 0.14);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
        backdrop-filter: blur(8px);
        pointer-events: auto;
        opacity: 0;
        transition: opacity 0.16s ease, transform 0.16s ease;
        white-space: nowrap;
        max-width: calc(100% - 16px);
      }

      .mlt-img-badge.mlt-visible {
        opacity: 1;
      }

      .mlt-img-badge.mlt-error {
        background: rgba(153, 27, 27, 0.94);
        border-color: rgba(252, 165, 165, 0.35);
        white-space: normal;
        max-width: 280px;
        line-height: 1.3;
        border-radius: 10px;
        padding: 6px 9px;
      }

      .mlt-badge-btn {
        appearance: none;
        border: none;
        background: rgba(255, 255, 255, 0.12);
        color: #FFFFFF;
        font-family: inherit;
        font-size: 11px;
        font-weight: 600;
        padding: 3px 6px;
        border-radius: 999px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 3px;
        transition: background 0.14s ease;
      }

      .mlt-badge-btn:hover {
        background: rgba(99, 102, 241, 0.85);
      }

      .mlt-spinner {
        width: 11px;
        height: 11px;
        border: 2px solid rgba(255, 255, 255, 0.25);
        border-top-color: #818CF8;
        border-radius: 50%;
        animation: mlt-spin 0.75s linear infinite;
        flex-shrink: 0;
      }

      @keyframes mlt-spin {
        to { transform: rotate(360deg); }
      }

      .mlt-bar {
        position: fixed;
        right: 18px;
        bottom: 18px;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 7px 9px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.9);
        color: #F8FAFC;
        border: 1px solid rgba(148, 163, 184, 0.25);
        box-shadow: 0 8px 28px rgba(0, 0, 0, 0.42);
        backdrop-filter: blur(12px);
        pointer-events: auto;
        font-size: 12px;
        user-select: none;
        transition: transform 0.18s ease, opacity 0.18s ease;
      }

      .mlt-bar.mlt-bar-hidden {
        display: none;
      }

      .mlt-bar-btn {
        appearance: none;
        border: 1px solid transparent;
        background: rgba(255, 255, 255, 0.08);
        color: #E2E8F0;
        font-family: inherit;
        font-size: 12px;
        font-weight: 600;
        padding: 5px 10px;
        border-radius: 999px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
        white-space: nowrap;
      }

      .mlt-bar-btn:hover {
        background: rgba(255, 255, 255, 0.16);
      }

      .mlt-bar-btn.mlt-active {
        background: rgba(99, 102, 241, 0.92);
        border-color: rgba(165, 180, 252, 0.45);
        color: #FFFFFF;
      }

      .mlt-bar-btn.mlt-warn {
        background: rgba(217, 119, 6, 0.9);
        color: #FFFFFF;
      }

      .mlt-bar-icon {
        width: 28px;
        height: 28px;
        padding: 0;
        justify-content: center;
        font-size: 13px;
      }

      .mlt-bar-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #94A3B8;
        flex-shrink: 0;
      }

      .mlt-bar-dot.on {
        background: #34D399;
        box-shadow: 0 0 8px rgba(52, 211, 153, 0.8);
      }

      .mlt-bar-dot.busy {
        background: #818CF8;
        box-shadow: 0 0 8px rgba(129, 140, 248, 0.9);
      }

      .mlt-bar-status {
        font-size: 11px;
        color: #CBD5E1;
        padding: 0 4px;
        display: inline-flex;
        align-items: center;
        gap: 5px;
      }

      .mlt-toast {
        position: fixed;
        top: 18px;
        left: 50%;
        transform: translateX(-50%) translateY(-10px);
        background: rgba(15, 23, 42, 0.94);
        color: #F8FAFC;
        border: 1px solid rgba(148, 163, 184, 0.25);
        padding: 8px 15px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 600;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
        backdrop-filter: blur(10px);
        opacity: 0;
        pointer-events: none;
        transition: opacity 0.2s ease, transform 0.2s ease;
        max-width: 85vw;
        text-align: center;
      }

      .mlt-toast.mlt-show {
        opacity: 1;
        transform: translateX(-50%) translateY(0);
      }
    `;
  }

  function ensureShadowUI() {
    if (shadowHost && shadowHost.isConnected) return;

    shadowHost = document.createElement('div');
    shadowHost.id = 'mlt-shadow-host';
    shadowRoot = shadowHost.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = buildStyles();
    shadowRoot.appendChild(styleEl);

    overlayLayer = document.createElement('div');
    overlayLayer.className = 'mlt-layer';
    shadowRoot.appendChild(overlayLayer);

    floatingBar = document.createElement('div');
    floatingBar.className = 'mlt-bar';
    shadowRoot.appendChild(floatingBar);

    toastEl = document.createElement('div');
    toastEl.className = 'mlt-toast';
    shadowRoot.appendChild(toastEl);

    (document.body || document.documentElement).appendChild(shadowHost);
    renderFloatingBar();
  }

  function showToast(message, durationMs = 2200) {
    ensureShadowUI();
    toastEl.textContent = message;
    toastEl.classList.add('mlt-show');
    if (STATE.toastTimer) clearTimeout(STATE.toastTimer);
    STATE.toastTimer = setTimeout(() => {
      toastEl.classList.remove('mlt-show');
    }, durationMs);
  }

  function renderFloatingBar() {
    if (!floatingBar) return;
    if (STATE.hostDisabled || !STATE.settings.showFloatingBar) {
      floatingBar.classList.add('mlt-bar-hidden');
      return;
    }
    floatingBar.classList.remove('mlt-bar-hidden');
    floatingBar.textContent = '';

    if (STATE.barCollapsed) {
      const expandBtn = document.createElement('button');
      expandBtn.className = 'mlt-bar-btn mlt-bar-icon';
      expandBtn.title = 'Mở thanh Manga Live Translator';
      expandBtn.textContent = '文';
      expandBtn.addEventListener('click', () => {
        STATE.barCollapsed = false;
        renderFloatingBar();
      });
      floatingBar.appendChild(expandBtn);
      return;
    }

    const hasKey = Boolean((STATE.settings.apiKey || '').trim());

    const autoBtn = document.createElement('button');
    autoBtn.className = `mlt-bar-btn${STATE.settings.autoTranslate ? ' mlt-active' : ''}`;
    autoBtn.title = 'Bật/tắt tự động dịch khi cuộn (Alt+A)';
    const dot = document.createElement('span');
    dot.className = `mlt-bar-dot${STATE.activeCount > 0 ? ' busy' : STATE.settings.autoTranslate ? ' on' : ''}`;
    autoBtn.appendChild(dot);
    autoBtn.appendChild(document.createTextNode(STATE.settings.autoTranslate ? 'Tự động' : 'Thủ công'));
    autoBtn.addEventListener('click', toggleAutoTranslate);
    floatingBar.appendChild(autoBtn);

    const translateBtn = document.createElement('button');
    translateBtn.className = `mlt-bar-btn${!hasKey ? ' mlt-warn' : ''}`;
    translateBtn.title = 'Dịch tất cả ảnh đang hiển thị (Alt+T)';
    translateBtn.textContent = hasKey ? 'Dịch trang' : 'Thiếu API Key';
    translateBtn.addEventListener('click', () => {
      if (!hasKey) {
        showToast('Hãy bấm icon Manga Live Translator trên thanh trình duyệt để nhập Gemini API key.', 3500);
        return;
      }
      translateVisibleImages(true);
    });
    floatingBar.appendChild(translateBtn);

    const eyeBtn = document.createElement('button');
    eyeBtn.className = `mlt-bar-btn mlt-bar-icon${STATE.overlaysHidden ? ' mlt-active' : ''}`;
    eyeBtn.title = STATE.overlaysHidden ? 'Hiện bản dịch (Alt+H)' : 'Ẩn bản dịch / Xem ảnh gốc (Alt+H)';
    eyeBtn.textContent = STATE.overlaysHidden ? '🙈' : '👁';
    eyeBtn.addEventListener('click', toggleOverlaysVisibility);
    floatingBar.appendChild(eyeBtn);

    if (STATE.activeCount > 0) {
      const status = document.createElement('span');
      status.className = 'mlt-bar-status';
      const spinner = document.createElement('span');
      spinner.className = 'mlt-spinner';
      status.appendChild(spinner);
      status.appendChild(document.createTextNode(`${STATE.activeCount}`));
      floatingBar.appendChild(status);
    }

    const collapseBtn = document.createElement('button');
    collapseBtn.className = 'mlt-bar-btn mlt-bar-icon';
    collapseBtn.title = 'Thu gọn thanh điều khiển';
    collapseBtn.textContent = '–';
    collapseBtn.addEventListener('click', () => {
      STATE.barCollapsed = true;
      renderFloatingBar();
    });
    floatingBar.appendChild(collapseBtn);
  }

  function getImageSrc(img) {
    return img.currentSrc || img.src || '';
  }

  function computeSimpleHash(str) {
    let hash = 2166136261;
    const len = str.length;
    const step = Math.max(1, Math.floor(len / 4096));
    for (let i = 0; i < len; i += step) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `d${len}_${(hash >>> 0).toString(16)}`;
  }

  function getImageContentRect(img) {
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    if (!nw || !nh) return rect;

    const style = window.getComputedStyle(img);
    const objectFit = style.objectFit;
    if (objectFit === 'contain' || objectFit === 'scale-down') {
      const imgRatio = nw / nh;
      const boxRatio = rect.width / rect.height;
      let renderW = rect.width;
      let renderH = rect.height;
      if (objectFit === 'scale-down' && nw <= rect.width && nh <= rect.height) {
        renderW = nw;
        renderH = nh;
      } else if (imgRatio > boxRatio) {
        renderH = rect.width / imgRatio;
      } else {
        renderW = rect.height * imgRatio;
      }
      const left = rect.left + (rect.width - renderW) / 2;
      const top = rect.top + (rect.height - renderH) / 2;
      return {
        left,
        top,
        right: left + renderW,
        bottom: top + renderH,
        width: renderW,
        height: renderH
      };
    }

    return rect;
  }

  function isCandidateImage(img) {
    if (!img || img.tagName !== 'IMG') return false;
    const src = getImageSrc(img);
    if (!src || S.isUnsupportedImageUrl(src)) return false;

    const rect = img.getBoundingClientRect();
    const minW = Number(STATE.settings.minImageWidth) || 280;
    const minH = Number(STATE.settings.minImageHeight) || 280;

    if (rect.width < minW || rect.height < minH) {
      // Allow tall images that are still partially styled/constrained? No, skip thumbnails/icons.
      return false;
    }

    // Skip ultra-wide banner ads
    if (rect.width / rect.height > 4.2) return false;

    // Require loaded natural image
    if (!img.complete || img.naturalWidth < 180 || img.naturalHeight < 180) {
      return false;
    }

    return true;
  }

  function isRectNearViewport(rect, marginY = 0) {
    const vh = window.innerHeight || document.documentElement.clientHeight;
    const vw = window.innerWidth || document.documentElement.clientWidth;
    return (
      rect.bottom >= -marginY &&
      rect.top <= vh + marginY &&
      rect.right >= 0 &&
      rect.left <= vw
    );
  }

  function measureFits(textEl, availW, availH, fontSize) {
    textEl.style.fontSize = `${fontSize}px`;
    return textEl.scrollWidth <= availW + 1 && textEl.scrollHeight <= availH + 1;
  }

  function findBestFontSize(bubbleEl, textEl, boxW, boxH, maxAllowedPx) {
    const padX = Math.max(4, Math.min(9, Math.round(boxW * 0.06)));
    const padY = Math.max(3, Math.min(7, Math.round(boxH * 0.06)));
    bubbleEl.style.padding = `${padY}px ${padX}px`;

    const availW = Math.max(14, boxW - padX * 2);
    const availH = Math.max(14, boxH - padY * 2);

    const minPx = 9;
    let low = minPx;
    let high = Math.max(minPx, Math.round(maxAllowedPx));
    let best = minPx;

    for (let i = 0; i < 9; i += 1) {
      const mid = Math.floor((low + high) / 2);
      if (measureFits(textEl, availW, availH, mid)) {
        best = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    const fitsAtBest = measureFits(textEl, availW, availH, best);
    return { fontSize: best, fits: fitsAtBest, padX, padY };
  }

  function positionBubbleCentered(bubbleEl, cx, cy, w, h, containerW, containerH) {
    const clampedW = Math.min(containerW, Math.max(28, w));
    const clampedH = Math.min(containerH, Math.max(22, h));
    const left = S.clamp(cx - clampedW / 2, 0, Math.max(0, containerW - clampedW));
    const top = S.clamp(cy - clampedH / 2, 0, Math.max(0, containerH - clampedH));
    bubbleEl.style.left = `${Math.round(left)}px`;
    bubbleEl.style.top = `${Math.round(top)}px`;
    bubbleEl.style.width = `${Math.round(clampedW)}px`;
    bubbleEl.style.height = `${Math.round(clampedH)}px`;
    return { width: clampedW, height: clampedH };
  }

  function renderEntryBubbles(entry) {
    const { bubblesEl, blocks, lastWidth, lastHeight } = entry;
    bubblesEl.textContent = '';

    if (!blocks || blocks.length === 0 || !lastWidth || !lastHeight) {
      return;
    }

    const userOpacity = S.clamp(Number(STATE.settings.overlayOpacity) || 0.96, 0.45, 1.0);
    const fontScale = S.clamp(Number(STATE.settings.fontScale) || 1.0, 0.75, 1.45);
    const peekHover = Boolean(STATE.settings.showOriginalOnHover);

    // Base readable manga cap scaled by rendered image width (keeps pages harmonious)
    const basePageCap = S.clamp(Math.round((lastWidth / 52) * fontScale), 12, 24);

    const renderedItems = [];

    for (const block of blocks) {
      const cleanText = S.normalizeTranslatedText(block.text);
      if (!cleanText) continue;

      const [ymin, xmin, ymax, xmax] = block.box_2d;
      const rawX = (xmin / 1000) * lastWidth;
      const rawY = (ymin / 1000) * lastHeight;
      const rawW = ((xmax - xmin) / 1000) * lastWidth;
      const rawH = ((ymax - ymin) / 1000) * lastHeight;
      const cx = rawX + rawW / 2;
      const cy = rawY + rawH / 2;

      // Give dialogue/narration boxes comfortable masking margin to fully hide original letters
      const expandX = block.kind === 'sfx' ? 3 : Math.min(12, Math.max(6, rawW * 0.08));
      const expandY = block.kind === 'sfx' ? 3 : Math.min(10, Math.max(5, rawH * 0.08));
      let boxW = Math.max(block.kind === 'sfx' ? 30 : 48, rawW + expandX * 2);
      let boxH = Math.max(block.kind === 'sfx' ? 24 : 30, rawH + expandY * 2);

      const bubble = document.createElement('div');
      bubble.className = `mlt-bubble${peekHover ? ' mlt-peek-hover' : ''}`;
      bubble.dataset.kind = block.kind;

      // Solid fill for dialogue/narration masks original ink completely; soft shadow feathers edges
      const isOpaqueBubble = block.kind === 'dialogue' || block.kind === 'narration';
      const effectiveOpacity = isOpaqueBubble
        ? Math.max(userOpacity, userOpacity >= 0.9 ? 1.0 : userOpacity)
        : Math.min(userOpacity, 0.92);
      const fillRgba = hexToRgba(block.bg_color, effectiveOpacity);
      bubble.style.backgroundColor = fillRgba;
      bubble.style.color = block.text_color;
      bubble.style.boxShadow = isOpaqueBubble
        ? `0 0 6px 3px ${hexToRgba(block.bg_color, effectiveOpacity)}`
        : '0 1px 4px rgba(0, 0, 0, 0.18)';
      bubble.title = cleanText;

      const textEl = document.createElement('span');
      textEl.className = 'mlt-bubble-text';
      textEl.textContent = cleanText;
      bubble.appendChild(textEl);
      bubblesEl.appendChild(bubble);

      const placed = positionBubbleCentered(bubble, cx, cy, boxW, boxH, lastWidth, lastHeight);
      boxW = placed.width;
      boxH = placed.height;

      const maxPx = block.kind === 'sfx' || block.kind === 'sign' ? basePageCap + 6 : basePageCap;
      let fit = findBestFontSize(bubble, textEl, boxW, boxH, maxPx);

      // If text still cannot fit cleanly at >= 9px without breaking words or clipping, gently expand box around center
      if (!fit.fits) {
        const growthSteps = [
          [1.22, 1.28],
          [1.42, 1.5],
          [1.62, 1.75]
        ];
        for (const [gw, gh] of growthSteps) {
          const next = positionBubbleCentered(bubble, cx, cy, boxW * gw, boxH * gh, lastWidth, lastHeight);
          fit = findBestFontSize(bubble, textEl, next.width, next.height, maxPx);
          if (fit.fits) {
            boxW = next.width;
            boxH = next.height;
            break;
          }
        }
        // Final fallback: measure actual overflow and grow just enough so nothing gets clipped
        if (!fit.fits) {
          textEl.style.fontSize = '10px';
          const neededW = Math.max(boxW, textEl.scrollWidth + fit.padX * 2 + 6);
          const neededH = Math.max(boxH, textEl.scrollHeight + fit.padY * 2 + 6);
          positionBubbleCentered(bubble, cx, cy, neededW, neededH, lastWidth, lastHeight);
          if (textEl.scrollWidth > neededW) {
            textEl.style.overflowWrap = 'break-word';
          }
          fit.fontSize = 10;
        }
      }

      textEl.style.fontSize = `${fit.fontSize}px`;
      renderedItems.push({ block, bubble, textEl, fontSize: fit.fontSize });
    }

    // Harmonize dialogue font sizes across the same page so no single bubble looks wildly oversized
    const dialogueSizes = renderedItems
      .filter((it) => it.block.kind === 'dialogue' || it.block.kind === 'narration')
      .map((it) => it.fontSize)
      .sort((a, b) => a - b);

    if (dialogueSizes.length >= 2) {
      const median = dialogueSizes[Math.floor(dialogueSizes.length / 2)];
      const softCeiling = Math.max(12, Math.round(median * 1.28));
      for (const it of renderedItems) {
        if ((it.block.kind === 'dialogue' || it.block.kind === 'narration') && it.fontSize > softCeiling) {
          it.fontSize = softCeiling;
          it.textEl.style.fontSize = `${softCeiling}px`;
        }
      }
    }

    updateBubblesVisibility(entry);
  }

  function hexToRgba(hex, alpha) {
    const safe = S.normalizeHexColor(hex, '#FFFFFF');
    const r = parseInt(safe.slice(1, 3), 16);
    const g = parseInt(safe.slice(3, 5), 16);
    const b = parseInt(safe.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function updateBubblesVisibility(entry) {
    const hide = STATE.hostDisabled || STATE.overlaysHidden || entry.hidden;
    entry.bubblesEl.classList.toggle('mlt-hidden', hide);
  }

  function renderEntryBadge(entry) {
    const { badgeEl, img, status } = entry;
    badgeEl.textContent = '';
    badgeEl.className = 'mlt-img-badge';

    if (STATE.hostDisabled) return;

    const isHovered = STATE.hoveredImg === img || entry.badgeHovered;

    if (status === 'loading') {
      badgeEl.classList.add('mlt-visible');
      const sp = document.createElement('span');
      sp.className = 'mlt-spinner';
      badgeEl.appendChild(sp);
      badgeEl.appendChild(document.createTextNode('Đang dịch...'));
      return;
    }

    if (status === 'error') {
      badgeEl.classList.add('mlt-visible', 'mlt-error');
      const msg = document.createElement('span');
      msg.textContent = entry.errorMsg || 'Lỗi dịch ảnh';
      badgeEl.appendChild(msg);
      const retry = document.createElement('button');
      retry.className = 'mlt-badge-btn';
      retry.textContent = 'Thử lại';
      retry.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        translateImageEntry(entry, true);
      });
      badgeEl.appendChild(retry);
      return;
    }

    if (status === 'done') {
      if (isHovered) {
        badgeEl.classList.add('mlt-visible');
        const label = document.createElement('span');
        label.textContent = entry.blocks.length > 0 ? `${entry.blocks.length} thoại` : 'Không có chữ';
        badgeEl.appendChild(label);

        if (entry.blocks.length > 0) {
          const eyeBtn = document.createElement('button');
          eyeBtn.className = 'mlt-badge-btn';
          eyeBtn.textContent = entry.hidden ? 'Hiện' : 'Gốc';
          eyeBtn.title = entry.hidden ? 'Hiện bản dịch' : 'Xem ảnh gốc';
          eyeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            e.preventDefault();
            entry.hidden = !entry.hidden;
            updateBubblesVisibility(entry);
            renderEntryBadge(entry);
          });
          badgeEl.appendChild(eyeBtn);
        }

        const redoBtn = document.createElement('button');
        redoBtn.className = 'mlt-badge-btn';
        redoBtn.textContent = '↻';
        redoBtn.title = 'Dịch lại ảnh này';
        redoBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          e.preventDefault();
          translateImageEntry(entry, true);
        });
        badgeEl.appendChild(redoBtn);
      }
      return;
    }

    // Idle state: show subtle translate button when hovering image
    if (isHovered) {
      badgeEl.classList.add('mlt-visible');
      const btn = document.createElement('button');
      btn.className = 'mlt-badge-btn';
      btn.textContent = 'Dịch ảnh này';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        translateImageEntry(entry, false);
      });
      badgeEl.appendChild(btn);
    }
  }

  function ensureEntry(img) {
    let entry = STATE.images.get(img);
    if (entry) return entry;

    ensureShadowUI();

    const containerEl = document.createElement('div');
    containerEl.className = 'mlt-img-overlay';

    const bubblesEl = document.createElement('div');
    bubblesEl.className = 'mlt-bubbles';
    containerEl.appendChild(bubblesEl);

    const badgeEl = document.createElement('div');
    badgeEl.className = 'mlt-img-badge';
    containerEl.appendChild(badgeEl);

    overlayLayer.appendChild(containerEl);

    entry = {
      img,
      src: getImageSrc(img),
      containerEl,
      bubblesEl,
      badgeEl,
      status: 'idle', // 'idle' | 'loading' | 'done' | 'error'
      blocks: [],
      errorMsg: '',
      hidden: false,
      badgeHovered: false,
      lastWidth: 0,
      lastHeight: 0,
      autoAttempted: false
    };

    badgeEl.addEventListener('mouseenter', () => {
      entry.badgeHovered = true;
      renderEntryBadge(entry);
    });
    badgeEl.addEventListener('mouseleave', () => {
      entry.badgeHovered = false;
      renderEntryBadge(entry);
    });

    img.addEventListener('mouseenter', () => {
      STATE.hoveredImg = img;
      renderEntryBadge(entry);
    });
    img.addEventListener('mouseleave', () => {
      if (STATE.hoveredImg === img) {
        STATE.hoveredImg = null;
        setTimeout(() => {
          if (!entry.badgeHovered) renderEntryBadge(entry);
        }, 120);
      }
    });

    STATE.images.set(img, entry);
    if (resizeObserver) resizeObserver.observe(img);
    return entry;
  }

  function removeEntry(img) {
    const entry = STATE.images.get(img);
    if (!entry) return;
    if (resizeObserver) resizeObserver.unobserve(img);
    if (intersectionObserver) intersectionObserver.unobserve(img);
    entry.containerEl.remove();
    STATE.images.delete(img);
  }

  function syncAllPositions() {
    STATE.syncScheduled = false;
    if (STATE.hostDisabled) {
      for (const entry of STATE.images.values()) {
        entry.containerEl.style.display = 'none';
      }
      return;
    }

    for (const [img, entry] of STATE.images.entries()) {
      if (!img.isConnected) {
        removeEntry(img);
        continue;
      }

      // Check if lazy-loaded image changed its src
      const currentSrc = getImageSrc(img);
      if (currentSrc && currentSrc !== entry.src) {
        entry.src = currentSrc;
        entry.status = 'idle';
        entry.blocks = [];
        entry.errorMsg = '';
        entry.autoAttempted = false;
        entry.bubblesEl.textContent = '';
        renderEntryBadge(entry);
      }

      const rect = getImageContentRect(img);
      if (!rect || rect.width < 40 || rect.height < 40 || !isRectNearViewport(rect, 320)) {
        entry.containerEl.style.display = 'none';
        continue;
      }

      entry.containerEl.style.display = 'block';
      entry.containerEl.style.transform = `translate3d(${Math.round(rect.left)}px, ${Math.round(rect.top)}px, 0)`;
      entry.containerEl.style.width = `${Math.round(rect.width)}px`;
      entry.containerEl.style.height = `${Math.round(rect.height)}px`;

      // Keep badge visible inside viewport even on very tall webtoon strips
      const badgeTopOffset = rect.top < 0 ? Math.min(rect.height - 40, Math.abs(rect.top) + 10) : 8;
      entry.badgeEl.style.top = `${Math.max(8, Math.round(badgeTopOffset))}px`;

      const sizeChanged =
        Math.abs(rect.width - entry.lastWidth) > 2 || Math.abs(rect.height - entry.lastHeight) > 2;
      if (sizeChanged) {
        entry.lastWidth = rect.width;
        entry.lastHeight = rect.height;
        if (entry.status === 'done' && entry.blocks.length > 0) {
          renderEntryBubbles(entry);
        }
      }
    }
  }

  function scheduleSync() {
    if (STATE.syncScheduled) return;
    STATE.syncScheduled = true;
    requestAnimationFrame(syncAllPositions);
  }

  function extractImageViaCanvas(img) {
    try {
      const nw = img.naturalWidth;
      const nh = img.naturalHeight;
      if (!nw || !nh) return null;

      // Avoid huge canvas allocations on ultra-tall strips; let background fetch handle those
      const maxDim = 14000;
      const maxWidth = 1600;
      let targetW = nw;
      let targetH = nh;
      if (targetW > maxWidth) {
        const s = maxWidth / targetW;
        targetW = Math.round(targetW * s);
        targetH = Math.round(targetH * s);
      }
      if (targetH > maxDim) {
        return null;
      }

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, targetW);
      canvas.height = Math.max(1, targetH);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.9);
    } catch (_err) {
      // SecurityError (tainted cross-origin canvas) or decoding limit -> fall back to Tier 2/3
      return null;
    }
  }

  async function blobUrlToDataUrl(blobUrl) {
    const resp = await fetch(blobUrl);
    const blob = await resp.blob();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Không đọc được dữ liệu blob ảnh.'));
      reader.readAsDataURL(blob);
    });
  }

  function getCaptureRectIfVisible(img) {
    const rect = getImageContentRect(img);
    if (!rect) return null;
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    const left = Math.max(0, rect.left);
    const top = Math.max(0, rect.top);
    const right = Math.min(vw, rect.right);
    const bottom = Math.min(vh, rect.bottom);
    if (right - left < 120 || bottom - top < 120) return null;
    // Allow fallback capture when at least 40% of the image is visible inside viewport
    if ((right - left) * (bottom - top) < rect.width * rect.height * 0.4) return null;
    return {
      left,
      top,
      width: right - left,
      height: bottom - top,
      fullLeft: rect.left,
      fullTop: rect.top,
      fullWidth: rect.width,
      fullHeight: rect.height,
      dpr: window.devicePixelRatio || 1
    };
  }

  async function translateImageEntry(entry, force) {
    const { img } = entry;
    if (STATE.hostDisabled) return;
    if (!isCandidateImage(img) && !force) return;
    if (entry.status === 'loading') return;
    if (entry.status === 'done' && !force) return;

    if (!(STATE.settings.apiKey || '').trim()) {
      entry.status = 'error';
      entry.errorMsg = 'Chưa có Gemini API key.';
      renderEntryBadge(entry);
      return;
    }

    const src = getImageSrc(img);
    entry.src = src;
    entry.status = 'loading';
    entry.errorMsg = '';
    STATE.activeCount += 1;
    renderEntryBadge(entry);
    renderFloatingBar();
    scheduleSync();

    try {
      const msg = {
        type: 'translate-image',
        force: Boolean(force)
      };

      const captureRect = getCaptureRectIfVisible(img);
      if (captureRect) {
        msg.captureRect = captureRect;
      }

      if (src.startsWith('data:')) {
        msg.imageDataUrl = src;
        msg.cacheKeyId = computeSimpleHash(src);
      } else {
        // Tier 1: Read decoded pixels directly from <img> via canvas (instant, works on revoked blob: URLs)
        const canvasDataUrl = extractImageViaCanvas(img);
        if (canvasDataUrl) {
          msg.imageDataUrl = canvasDataUrl;
          msg.cacheKeyId = src.startsWith('blob:') ? computeSimpleHash(canvasDataUrl) : src;
        } else if (src.startsWith('blob:')) {
          // Tier 2 for blob: try fetching blob URL, else fall back to visible-tab capture
          try {
            const dataUrl = await blobUrlToDataUrl(src);
            msg.imageDataUrl = dataUrl;
            msg.cacheKeyId = computeSimpleHash(dataUrl);
          } catch (_blobErr) {
            if (!captureRect) {
              throw new Error('Không đọc được ảnh blob. Hãy cuộn ảnh hiển thị đầy đủ trên màn hình rồi bấm Thử lại.');
            }
            msg.cacheKeyId = src;
            // Temporarily hide badge during screenshot capture
            entry.badgeEl.style.visibility = 'hidden';
          }
        } else {
          // Tier 2/3 for http(s): background fetch with optional captureVisibleTab fallback
          msg.imageUrl = src;
          msg.cacheKeyId = src;
        }
      }

      let response;
      try {
        response = await chrome.runtime.sendMessage(msg);
      } catch (sendErr) {
        const em = sendErr && sendErr.message ? sendErr.message : String(sendErr);
        if (/context invalidated/i.test(em)) {
          throw new Error('Extension vừa cập nhật — hãy bấm F5 tải lại tab này.');
        }
        throw new Error(`Lỗi gửi yêu cầu sang extension: ${em}`);
      } finally {
        entry.badgeEl.style.visibility = '';
      }

      if (!response || !response.ok) {
        throw new Error((response && response.error) || 'Không thể dịch ảnh này.');
      }

      // Guard against src changing mid-flight
      if (getImageSrc(img) !== src) {
        entry.status = 'idle';
        return;
      }

      entry.status = 'done';
      entry.blocks = Array.isArray(response.blocks) ? response.blocks : [];
      STATE.translatedCount += 1;

      const rect = getImageContentRect(img);
      if (rect) {
        entry.lastWidth = rect.width;
        entry.lastHeight = rect.height;
      }
      renderEntryBubbles(entry);
      renderEntryBadge(entry);
    } catch (err) {
      entry.status = 'error';
      const rawMsg = err && err.message ? err.message : 'Lỗi không xác định.';
      const proto = src.startsWith('blob:') ? 'blob' : src.startsWith('data:') ? 'data' : 'http';
      entry.errorMsg = rawMsg === 'Failed to fetch' ? `Failed to fetch (${proto})` : rawMsg;
      renderEntryBadge(entry);
    } finally {
      STATE.activeCount = Math.max(0, STATE.activeCount - 1);
      renderFloatingBar();
      scheduleSync();
    }
  }

  function translateVisibleImages(showNotification) {
    if (STATE.hostDisabled) return;
    scanImages();
    const targets = [];
    for (const [img, entry] of STATE.images.entries()) {
      if (!isCandidateImage(img)) continue;
      const rect = getImageContentRect(img);
      if (!rect || !isRectNearViewport(rect, 250)) continue;
      if (entry.status !== 'done' && entry.status !== 'loading') {
        targets.push(entry);
      }
    }

    if (showNotification) {
      if (targets.length === 0) {
        showToast('Không có ảnh mới nào đang hiển thị cần dịch.');
      } else {
        showToast(`Đang dịch ${targets.length} ảnh trên màn hình...`);
      }
    }

    for (const entry of targets) {
      entry.autoAttempted = true;
      translateImageEntry(entry, false);
    }
  }

  function toggleAutoTranslate() {
    const next = !STATE.settings.autoTranslate;
    saveSettingsPatch({ autoTranslate: next });
    renderFloatingBar();
    showToast(next ? 'Tự động dịch khi cuộn: BẬT' : 'Tự động dịch khi cuộn: TẮT');
    if (next && (STATE.settings.apiKey || '').trim()) {
      translateVisibleImages(false);
    }
  }

  function toggleOverlaysVisibility() {
    STATE.overlaysHidden = !STATE.overlaysHidden;
    for (const entry of STATE.images.values()) {
      updateBubblesVisibility(entry);
    }
    renderFloatingBar();
    showToast(STATE.overlaysHidden ? 'Đã ẩn chữ dịch (xem ảnh gốc)' : 'Đã hiện lớp chữ tiếng Việt');
  }

  function observeImage(img) {
    if (!img || img.tagName !== 'IMG') return;

    if (!img.complete) {
      if (!img.dataset.mltLoadBound) {
        img.dataset.mltLoadBound = '1';
        img.addEventListener(
          'load',
          () => {
            if (isCandidateImage(img)) {
              const entry = ensureEntry(img);
              if (intersectionObserver) intersectionObserver.observe(img);
              scheduleSync();
              if (
                STATE.settings.autoTranslate &&
                !STATE.hostDisabled &&
                (STATE.settings.apiKey || '').trim()
              ) {
                const rect = img.getBoundingClientRect();
                if (isRectNearViewport(rect, 400) && !entry.autoAttempted) {
                  entry.autoAttempted = true;
                  translateImageEntry(entry, false);
                }
              }
            }
          },
          { passive: true }
        );
      }
      return;
    }

    if (!isCandidateImage(img)) return;
    ensureEntry(img);
    if (intersectionObserver) intersectionObserver.observe(img);
    scheduleSync();
  }

  function scanImages() {
    if (STATE.hostDisabled) return;
    const imgs = document.querySelectorAll('img');
    for (const img of imgs) {
      observeImage(img);
    }
  }

  function setupObservers() {
    intersectionObserver = new IntersectionObserver(
      (entries) => {
        if (STATE.hostDisabled) return;
        for (const obs of entries) {
          if (!obs.isIntersecting) continue;
          const img = obs.target;
          if (!isCandidateImage(img)) continue;
          const entry = ensureEntry(img);
          scheduleSync();
          if (
            STATE.settings.autoTranslate &&
            !entry.autoAttempted &&
            entry.status === 'idle' &&
            (STATE.settings.apiKey || '').trim()
          ) {
            entry.autoAttempted = true;
            translateImageEntry(entry, false);
          }
        }
      },
      {
        rootMargin: '420px 0px 420px 0px',
        threshold: 0.01
      }
    );

    resizeObserver = new ResizeObserver(() => {
      scheduleSync();
    });

    mutationObserver = new MutationObserver((mutations) => {
      if (STATE.hostDisabled) return;
      let shouldScan = false;
      for (const m of mutations) {
        if (m.type === 'attributes' && m.target && m.target.tagName === 'IMG') {
          observeImage(m.target);
        } else if (m.addedNodes && m.addedNodes.length > 0) {
          for (const node of m.addedNodes) {
            if (node.nodeType !== 1) continue;
            if (node.id === 'mlt-shadow-host') continue;
            if (node.tagName === 'IMG') {
              observeImage(node);
            } else if (node.querySelectorAll) {
              shouldScan = true;
            }
          }
        }
      }
      if (shouldScan) {
        scanImages();
      }
    });

    mutationObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src', 'srcset']
    });

    window.addEventListener('scroll', scheduleSync, { capture: true, passive: true });
    window.addEventListener('resize', scheduleSync, { passive: true });
  }

  function applySettingsUpdate() {
    STATE.hostDisabled = S.isHostDisabled(window.location.hostname, STATE.settings);
    renderFloatingBar();
    for (const entry of STATE.images.values()) {
      updateBubblesVisibility(entry);
      if (entry.status === 'done' && entry.blocks.length > 0) {
        renderEntryBubbles(entry);
      }
      renderEntryBadge(entry);
    }
    if (!STATE.hostDisabled) {
      scanImages();
    }
    scheduleSync();
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes.settings) return;
    const prev = STATE.settings;
    STATE.settings = { ...S.DEFAULT_SETTINGS, ...(changes.settings.newValue || {}) };
    applySettingsUpdate();

    // If auto-translate was just turned on, check visible images
    if (!prev.autoTranslate && STATE.settings.autoTranslate && !STATE.hostDisabled) {
      translateVisibleImages(false);
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return false;

    if (msg.type === 'command') {
      if (STATE.hostDisabled) {
        showToast('Extension đang tạm tắt trên trang web này.');
        return false;
      }
      if (msg.command === 'translate-visible') {
        translateVisibleImages(true);
      } else if (msg.command === 'toggle-auto') {
        toggleAutoTranslate();
      } else if (msg.command === 'toggle-overlay') {
        toggleOverlaysVisibility();
      }
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'popup-action') {
      if (msg.action === 'translate-visible') {
        translateVisibleImages(true);
      } else if (msg.action === 'toggle-overlay') {
        toggleOverlaysVisibility();
      } else if (msg.action === 'reset-page') {
        for (const entry of STATE.images.values()) {
          entry.status = 'idle';
          entry.blocks = [];
          entry.errorMsg = '';
          entry.autoAttempted = false;
          entry.bubblesEl.textContent = '';
          renderEntryBadge(entry);
        }
        showToast('Đã xóa lớp dịch trên trang hiện tại.');
      }
      sendResponse({ ok: true, translatedCount: STATE.translatedCount });
      return false;
    }

    return false;
  });

  async function init() {
    await loadSettings();
    ensureShadowUI();
    setupObservers();
    if (!STATE.hostDisabled) {
      scanImages();
      scheduleSync();
    }
  }

  init();
})();
