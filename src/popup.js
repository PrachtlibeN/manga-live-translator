(function () {
  'use strict';

  const S = globalThis.MangaTranslatorShared;

  const els = {
    siteToggleBtn: document.getElementById('siteToggleBtn'),
    siteToggleText: document.getElementById('siteToggleText'),
    translateNowBtn: document.getElementById('translateNowBtn'),
    toggleOverlayBtn: document.getElementById('toggleOverlayBtn'),
    apiKeyInput: document.getElementById('apiKeyInput'),
    toggleKeyBtn: document.getElementById('toggleKeyBtn'),
    testKeyBtn: document.getElementById('testKeyBtn'),
    testResult: document.getElementById('testResult'),
    modelSelect: document.getElementById('modelSelect'),
    refreshModelsBtn: document.getElementById('refreshModelsBtn'),
    customModelField: document.getElementById('customModelField'),
    customModelInput: document.getElementById('customModelInput'),
    sourceLangSelect: document.getElementById('sourceLangSelect'),
    styleSelect: document.getElementById('styleSelect'),
    autoTranslateCheck: document.getElementById('autoTranslateCheck'),
    includeSfxCheck: document.getElementById('includeSfxCheck'),
    fastModeCheck: document.getElementById('fastModeCheck'),
    showFloatingBarCheck: document.getElementById('showFloatingBarCheck'),
    hoverOriginalCheck: document.getElementById('hoverOriginalCheck'),
    opacityRange: document.getElementById('opacityRange'),
    opacityVal: document.getElementById('opacityVal'),
    fontScaleRange: document.getElementById('fontScaleRange'),
    fontScaleVal: document.getElementById('fontScaleVal'),
    cacheInfo: document.getElementById('cacheInfo'),
    clearCacheBtn: document.getElementById('clearCacheBtn')
  };

  let currentSettings = { ...S.DEFAULT_SETTINGS };
  let activeTab = null;
  let activeHostname = '';

  function populateModels(dynamicModels) {
    const selectedBefore = currentSettings.model || S.DEFAULT_SETTINGS.model;
    const list =
      Array.isArray(dynamicModels) && dynamicModels.length > 0
        ? [...dynamicModels, { id: 'custom', label: 'Tùy chỉnh tên model...' }]
        : S.MODEL_OPTIONS;

    els.modelSelect.textContent = '';
    for (const opt of list) {
      const optionEl = document.createElement('option');
      optionEl.value = opt.id;
      optionEl.textContent = opt.label;
      els.modelSelect.appendChild(optionEl);
    }

    const exists = list.some((o) => o.id === selectedBefore);
    if (exists) {
      els.modelSelect.value = selectedBefore;
    } else if (selectedBefore && selectedBefore !== 'custom') {
      els.modelSelect.value = list[0].id;
    } else {
      els.modelSelect.value = 'custom';
    }
    els.customModelField.hidden = els.modelSelect.value !== 'custom';
  }

  function showStatus(message, isOk) {
    els.testResult.hidden = false;
    els.testResult.textContent = message;
    els.testResult.className = `status-msg ${isOk ? 'ok' : 'err'}`;
  }

  function renderSettings() {
    populateModels(currentSettings.availableModels);
    els.apiKeyInput.value = currentSettings.apiKey || '';
    els.customModelInput.value = currentSettings.customModel || '';
    els.customModelField.hidden = els.modelSelect.value !== 'custom';
    els.sourceLangSelect.value = currentSettings.sourceLang || 'auto';
    els.styleSelect.value = currentSettings.style || 'natural';
    els.autoTranslateCheck.checked = Boolean(currentSettings.autoTranslate);
    els.includeSfxCheck.checked = Boolean(currentSettings.includeSfx);
    els.fastModeCheck.checked = Boolean(currentSettings.fastMode);
    els.showFloatingBarCheck.checked = Boolean(currentSettings.showFloatingBar);
    els.hoverOriginalCheck.checked = Boolean(currentSettings.showOriginalOnHover);

    const opacityPct = Math.round((Number(currentSettings.overlayOpacity) || 0.96) * 100);
    els.opacityRange.value = String(opacityPct);
    els.opacityVal.textContent = `${opacityPct}%`;

    const fontPct = Math.round((Number(currentSettings.fontScale) || 1.0) * 100);
    els.fontScaleRange.value = String(fontPct);
    els.fontScaleVal.textContent = `${fontPct}%`;

    renderSiteToggle();
  }

  function renderSiteToggle() {
    if (!activeHostname) {
      els.siteToggleBtn.disabled = true;
      els.siteToggleBtn.classList.add('off');
      els.siteToggleText.textContent = 'Trang hệ thống';
      return;
    }
    const disabled = S.isHostDisabled(activeHostname, currentSettings);
    els.siteToggleBtn.disabled = false;
    els.siteToggleBtn.classList.toggle('off', disabled);
    els.siteToggleText.textContent = disabled ? 'Đang tắt' : 'Đang bật';
    els.siteToggleBtn.title = disabled
      ? `Nhấn để bật lại trên ${activeHostname}`
      : `Nhấn để tạm tắt trên ${activeHostname}`;
  }

  function savePatch(patch) {
    currentSettings = { ...currentSettings, ...patch };
    chrome.storage.local.set({ settings: currentSettings });
  }

  async function refreshStats() {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'get-stats' });
      if (res && res.ok) {
        const busy = res.activeRequests > 0 ? ` · ${res.activeRequests} đang dịch` : '';
        els.cacheInfo.textContent = `Cache: ${res.cacheSize} ảnh${busy}`;
      }
    } catch (_err) {
      // Ignore if worker is waking up
    }
  }

  async function sendToActiveTab(action) {
    if (!activeTab || !activeTab.id) return;
    try {
      await chrome.tabs.sendMessage(activeTab.id, { type: 'popup-action', action });
    } catch (_err) {
      showStatus('Hãy tải lại (F5) tab truyện rồi thử lại.', false);
    }
  }

  function bindEvents() {
    els.apiKeyInput.addEventListener('change', () => {
      savePatch({ apiKey: els.apiKeyInput.value.trim() });
    });
    els.apiKeyInput.addEventListener('blur', () => {
      savePatch({ apiKey: els.apiKeyInput.value.trim() });
    });

    els.toggleKeyBtn.addEventListener('click', () => {
      const isPwd = els.apiKeyInput.type === 'password';
      els.apiKeyInput.type = isPwd ? 'text' : 'password';
    });

    els.testKeyBtn.addEventListener('click', async () => {
      const apiKey = els.apiKeyInput.value.trim();
      savePatch({
        apiKey,
        model: els.modelSelect.value,
        customModel: els.customModelInput.value.trim()
      });

      els.testKeyBtn.disabled = true;
      els.testKeyBtn.textContent = 'Đang thử...';
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'test-api-key',
          apiKey,
          model: els.modelSelect.value,
          customModel: els.customModelInput.value.trim()
        });
        if (res && res.ok) {
          if (Array.isArray(res.availableModels) && res.availableModels.length > 0) {
            currentSettings.availableModels = res.availableModels;
          }
          currentSettings.model = res.model;
          currentSettings.customModel = '';
          populateModels(currentSettings.availableModels);
          els.modelSelect.value = res.model;
          const note = res.autoSwitched
            ? ` (đã tự chuyển sang model khả dụng trên key của bạn)`
            : '';
          showStatus(`Kết nối thành công với ${res.model}!${note}`, true);
        } else {
          showStatus((res && res.error) || 'Không thể kết nối tới Gemini API.', false);
        }
      } catch (err) {
        showStatus(err.message || 'Lỗi kiểm tra API key.', false);
      } finally {
        els.testKeyBtn.disabled = false;
        els.testKeyBtn.textContent = 'Kiểm tra';
      }
    });

    els.refreshModelsBtn.addEventListener('click', async () => {
      const apiKey = els.apiKeyInput.value.trim();
      if (!apiKey) {
        showStatus('Hãy nhập Gemini API key trước khi tải danh sách model.', false);
        els.apiKeyInput.focus();
        return;
      }
      savePatch({ apiKey });
      els.refreshModelsBtn.disabled = true;
      els.refreshModelsBtn.textContent = 'Đang tải...';
      try {
        const res = await chrome.runtime.sendMessage({ type: 'list-models', apiKey });
        if (res && res.ok) {
          currentSettings.availableModels = res.models;
          currentSettings.model = res.model;
          currentSettings.customModel = '';
          populateModels(res.models);
          els.modelSelect.value = res.model;
          showStatus(`Đã tải ${res.models.length} model khả dụng. Đang chọn: ${res.model}`, true);
        } else {
          showStatus((res && res.error) || 'Không tải được danh sách model.', false);
        }
      } catch (err) {
        showStatus(err.message || 'Lỗi tải danh sách model.', false);
      } finally {
        els.refreshModelsBtn.disabled = false;
        els.refreshModelsBtn.textContent = '↻ Tải từ key';
      }
    });

    els.modelSelect.addEventListener('change', () => {
      els.customModelField.hidden = els.modelSelect.value !== 'custom';
      savePatch({ model: els.modelSelect.value });
    });

    els.customModelInput.addEventListener('change', () => {
      savePatch({ customModel: els.customModelInput.value.trim() });
    });

    els.sourceLangSelect.addEventListener('change', () => {
      savePatch({ sourceLang: els.sourceLangSelect.value });
    });

    els.styleSelect.addEventListener('change', () => {
      savePatch({ style: els.styleSelect.value });
    });

    els.autoTranslateCheck.addEventListener('change', () => {
      savePatch({ autoTranslate: els.autoTranslateCheck.checked });
    });

    els.includeSfxCheck.addEventListener('change', () => {
      savePatch({ includeSfx: els.includeSfxCheck.checked });
    });

    els.fastModeCheck.addEventListener('change', () => {
      savePatch({ fastMode: els.fastModeCheck.checked });
    });

    els.showFloatingBarCheck.addEventListener('change', () => {
      savePatch({ showFloatingBar: els.showFloatingBarCheck.checked });
    });

    els.hoverOriginalCheck.addEventListener('change', () => {
      savePatch({ showOriginalOnHover: els.hoverOriginalCheck.checked });
    });

    els.opacityRange.addEventListener('input', () => {
      const pct = Number(els.opacityRange.value);
      els.opacityVal.textContent = `${pct}%`;
      savePatch({ overlayOpacity: pct / 100 });
    });

    els.fontScaleRange.addEventListener('input', () => {
      const pct = Number(els.fontScaleRange.value);
      els.fontScaleVal.textContent = `${pct}%`;
      savePatch({ fontScale: pct / 100 });
    });

    els.siteToggleBtn.addEventListener('click', () => {
      if (!activeHostname) return;
      const list = Array.isArray(currentSettings.disabledHosts)
        ? [...currentSettings.disabledHosts]
        : [];
      const lower = activeHostname.toLowerCase();
      const idx = list.findIndex((h) => h.toLowerCase() === lower);
      if (idx === -1) {
        list.push(lower);
      } else {
        list.splice(idx, 1);
      }
      savePatch({ disabledHosts: list });
      renderSiteToggle();
    });

    els.translateNowBtn.addEventListener('click', () => {
      if (!els.apiKeyInput.value.trim()) {
        showStatus('Hãy nhập Gemini API key trước khi dịch.', false);
        els.apiKeyInput.focus();
        return;
      }
      savePatch({ apiKey: els.apiKeyInput.value.trim() });
      sendToActiveTab('translate-visible');
    });

    els.toggleOverlayBtn.addEventListener('click', () => {
      sendToActiveTab('toggle-overlay');
    });

    els.clearCacheBtn.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'clear-cache' });
      await sendToActiveTab('reset-page');
      await refreshStats();
      showStatus('Đã xóa cache bản dịch.', true);
    });
  }

  async function init() {
    populateModels();

    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tabs && tabs[0]) {
      activeTab = tabs[0];
      try {
        const u = new URL(activeTab.url || '');
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          activeHostname = u.hostname;
        }
      } catch (_err) {
        activeHostname = '';
      }
    }

    await new Promise((resolve) => {
      chrome.storage.local.get(['settings'], (res) => {
        currentSettings = { ...S.DEFAULT_SETTINGS, ...(res && res.settings ? res.settings : {}) };
        if (currentSettings.model && S.DEPRECATED_MODELS.has(currentSettings.model.toLowerCase())) {
          const best = S.pickBestFallbackModel(currentSettings.availableModels, currentSettings.model);
          currentSettings.model = best || S.DEFAULT_SETTINGS.model;
          chrome.storage.local.set({ settings: currentSettings });
        }
        resolve();
      });
    });

    renderSettings();
    bindEvents();
    refreshStats();
  }

  init();
})();
