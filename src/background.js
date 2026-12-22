importScripts('shared.js');

const S = globalThis.MangaTranslatorShared;

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const MAX_CACHE_ENTRIES = 240;
const MAX_UPLOAD_WIDTH = 1600;
const MAX_UPLOAD_HEIGHT_SINGLE = 2200;
const JPEG_QUALITY = 0.88;

const translationCache = new Map();
const inFlightRequests = new Map();

// Simple async semaphore for Gemini API rate-limit friendliness
class ConcurrencyLimiter {
  constructor(maxConcurrent) {
    this.maxConcurrent = Math.max(1, maxConcurrent || 2);
    this.active = 0;
    this.queue = [];
  }

  setLimit(maxConcurrent) {
    this.maxConcurrent = Math.max(1, Math.min(6, Number(maxConcurrent) || 2));
    this._drain();
  }

  run(fn) {
    return new Promise((resolve, reject) => {
      this.queue.push({ fn, resolve, reject });
      this._drain();
    });
  }

  _drain() {
    while (this.active < this.maxConcurrent && this.queue.length > 0) {
      const task = this.queue.shift();
      this.active += 1;
      Promise.resolve()
        .then(task.fn)
        .then(task.resolve, task.reject)
        .finally(() => {
          this.active -= 1;
          this._drain();
        });
    }
  }
}

const limiter = new ConcurrencyLimiter(S.DEFAULT_SETTINGS.maxConcurrency);

function getSettings() {
  return new Promise((resolve) => {
    chrome.storage.local.get(['settings'], (res) => {
      const merged = { ...S.DEFAULT_SETTINGS, ...(res && res.settings ? res.settings : {}) };
      if (merged.model && S.DEPRECATED_MODELS.has(merged.model.toLowerCase())) {
        const best = S.pickBestFallbackModel(merged.availableModels, merged.model);
        merged.model = best || S.DEFAULT_SETTINGS.model;
      }
      resolve(merged);
    });
  });
}

function saveSettings(settings) {
  return new Promise((resolve) => {
    chrome.storage.local.set({ settings }, () => resolve());
  });
}

async function fetchAvailableModels(apiKey) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);
  let response;
  try {
    response = await fetch(`${GEMINI_API_BASE}?pageSize=100`, {
      method: 'GET',
      headers: {
        'x-goog-api-key': apiKey
      },
      signal: controller.signal
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('Quá thời gian tải danh sách model từ Google AI Studio.');
    }
    throw new Error(`Lỗi kết nối mạng: ${err.message || err}`);
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '');
    throw new Error(formatGeminiError(response.status, bodyText, 'models'));
  }

  const json = await response.json();
  const models = S.filterVisionModels(json && json.models ? json.models : []);
  if (models.length === 0) {
    throw new Error('API key hợp lệ nhưng không tìm thấy model Gemini hỗ trợ generateContent.');
  }
  return models;
}

function setCache(key, value) {
  if (translationCache.has(key)) {
    translationCache.delete(key);
  }
  translationCache.set(key, value);
  while (translationCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = translationCache.keys().next().value;
    translationCache.delete(oldestKey);
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, chunk);
  }
  return btoa(binary);
}

function dataUrlToBlob(dataUrl) {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) {
    throw new Error('Dữ liệu ảnh base64 không hợp lệ.');
  }
  const header = dataUrl.slice(0, commaIdx);
  const mimeMatch = header.match(/data:([^;]+);base64/i);
  const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
  const binary = atob(dataUrl.slice(commaIdx + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

async function fetchImageBlob(url) {
  if (url.startsWith('data:')) {
    return dataUrlToBlob(url);
  }
  const attempts = [
    { credentials: 'include' },
    { credentials: 'omit' }
  ];
  let lastErr = null;
  for (const opts of attempts) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 18000);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        credentials: opts.credentials
      });
      if (!response.ok) {
        lastErr = new Error(`Không tải được ảnh (HTTP ${response.status}).`);
        continue;
      }
      const blob = await response.blob();
      if (!blob.type.startsWith('image/') && blob.size < 100) {
        lastErr = new Error('Tài nguyên trả về không phải là ảnh hợp lệ.');
        continue;
      }
      return blob;
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timeoutId);
    }
  }
  const reason = lastErr && lastErr.message ? lastErr.message : 'Không rõ nguyên nhân';
  throw new Error(`Không tải được ảnh gốc (${reason}).`);
}

async function blobToJpegBase64(canvas) {
  const outBlob = await canvas.convertToBlob({
    type: 'image/jpeg',
    quality: JPEG_QUALITY
  });
  const buf = await outBlob.arrayBuffer();
  return {
    base64: arrayBufferToBase64(buf),
    mimeType: 'image/jpeg'
  };
}

/**
 * Decodes an image blob into one or more JPEG slices ready for Gemini Vision.
 * Tall webtoon strips are sliced vertically with overlap so text stays sharp.
 */
async function prepareImageSlices(blob) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch (err) {
    // Fallback: send original blob directly if decoding isn't supported (e.g. exotic format)
    const buf = await blob.arrayBuffer();
    const mimeType = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/jpeg';
    return {
      width: 0,
      height: 0,
      slices: [
        {
          y: 0,
          height: 1000,
          base64: arrayBufferToBase64(buf),
          mimeType
        }
      ],
      totalHeight: 1000
    };
  }

  try {
    const origW = bitmap.width;
    const origH = bitmap.height;
    const slicePlans = S.planVerticalSlices(origW, origH, {
      maxSliceHeight: 1800,
      overlap: 220,
      tallRatioThreshold: 2.1
    });

    const prepared = [];
    for (const slice of slicePlans) {
      let targetW = origW;
      let targetH = slice.height;
      const scaleW = targetW > MAX_UPLOAD_WIDTH ? MAX_UPLOAD_WIDTH / targetW : 1;
      const scaleH =
        slicePlans.length === 1 && targetH > MAX_UPLOAD_HEIGHT_SINGLE
          ? MAX_UPLOAD_HEIGHT_SINGLE / targetH
          : 1;
      const scale = Math.min(scaleW, scaleH, 1);

      targetW = Math.max(1, Math.round(targetW * scale));
      targetH = Math.max(1, Math.round(targetH * scale));

      const canvas = new OffscreenCanvas(targetW, targetH);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.drawImage(bitmap, 0, slice.y, origW, slice.height, 0, 0, targetW, targetH);

      const { base64, mimeType } = await blobToJpegBase64(canvas);
      prepared.push({
        y: slice.y,
        height: slice.height,
        base64,
        mimeType
      });
    }

    return {
      width: origW,
      height: origH,
      totalHeight: origH,
      slices: prepared
    };
  } finally {
    bitmap.close();
  }
}

function formatGeminiError(status, bodyText, model) {
  let detail = '';
  try {
    const parsed = JSON.parse(bodyText);
    detail = parsed && parsed.error && parsed.error.message ? parsed.error.message : '';
  } catch (_err) {
    detail = (bodyText || '').slice(0, 180);
  }

  if (status === 400) {
    if (/api[_ ]?key/i.test(detail)) {
      return 'API key Gemini không hợp lệ. Vui lòng kiểm tra lại trong cài đặt.';
    }
    return `Yêu cầu không hợp lệ (${model}): ${detail || 'HTTP 400'}`;
  }
  if (status === 401 || status === 403) {
    return 'API key bị từ chối quyền truy cập. Kiểm tra lại key hoặc giới hạn dự án Google AI Studio.';
  }
  if (status === 404) {
    return `Không tìm thấy model "${model}". Hãy bấm "Kiểm tra" hoặc "Tải model" để tự động chọn model khả dụng trên API key của bạn.`;
  }
  if (status === 429) {
    return 'Đã chạm giới hạn tốc độ / quota của Gemini API (429). Đợi vài giây rồi thử lại.';
  }
  if (status >= 500) {
    return `Máy chủ Gemini đang bận (HTTP ${status}). Thử lại sau giây lát.`;
  }
  return `Lỗi Gemini API (HTTP ${status}): ${detail || 'Không rõ nguyên nhân'}`;
}

async function callGeminiWithRetry(model, apiKey, body, attempt = 0, allowThinkingFallback = true, timeoutMs = 25000) {
  const url = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error(`Quá thời gian chờ phản hồi từ ${model} (timeout).`);
    }
    throw new Error(`Lỗi kết nối mạng tới Gemini API: ${err.message || err}`);
  } finally {
    clearTimeout(timeoutId);
  }

  if (response.ok) {
    return response.json();
  }

  const bodyText = await response.text().catch(() => '');

  // Retry once without thinkingConfig whenever a model rejects it with HTTP 400
  if (
    allowThinkingFallback &&
    response.status === 400 &&
    body.generationConfig &&
    body.generationConfig.thinkingConfig
  ) {
    const fallbackBody = {
      ...body,
      generationConfig: { ...body.generationConfig }
    };
    delete fallbackBody.generationConfig.thinkingConfig;
    return callGeminiWithRetry(model, apiKey, fallbackBody, attempt, false, timeoutMs);
  }

  // Only retry briefly on 429; for 503/500 let model failover try another fast model immediately
  if (response.status === 429 && attempt < 1) {
    const delayMs = 1500 + Math.floor(Math.random() * 400);
    await new Promise((r) => setTimeout(r, delayMs));
    return callGeminiWithRetry(model, apiKey, body, attempt + 1, allowThinkingFallback, timeoutMs);
  }

  throw new Error(formatGeminiError(response.status, bodyText, model));
}

async function translateSlice(slice, settings, model, prompt) {
  const generationConfig = {
    temperature: 0.2,
    responseMimeType: 'application/json',
    responseSchema: S.BLOCK_RESPONSE_SCHEMA
  };

  if (settings.fastMode && S.supportsThinkingBudgetZero(model)) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }

  const payload = {
    contents: [
      {
        parts: [
          {
            inlineData: {
              mimeType: slice.mimeType,
              data: slice.base64
            }
          },
          { text: prompt }
        ]
      }
    ],
    generationConfig
  };

  const json = await callGeminiWithRetry(model, settings.apiKey, payload);
  const candidate = json && Array.isArray(json.candidates) ? json.candidates[0] : null;
  if (!candidate) {
    const blockReason = json && json.promptFeedback && json.promptFeedback.blockReason;
    if (blockReason) {
      throw new Error(`Gemini từ chối xử lý ảnh này (${blockReason}).`);
    }
    return [];
  }

  const parts = candidate.content && Array.isArray(candidate.content.parts) ? candidate.content.parts : [];
  const rawText = parts
    .filter((p) => p && typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('\n');

  const rawItems = S.extractJsonArray(rawText);
  const blocks = [];
  for (const item of rawItems) {
    const clean = S.sanitizeBlock(item, settings.includeSfx);
    if (clean) {
      blocks.push(clean);
    }
  }
  return blocks;
}

async function runImageTranslation(msg, sender) {
  let settings = await getSettings();
  const apiKey = (settings.apiKey || '').trim();
  if (!apiKey) {
    throw new Error('Chưa nhập Gemini API key. Hãy mở icon extension để thêm API key.');
  }

  limiter.setLimit(settings.maxConcurrency);
  let model = S.getActiveModel(settings);
  const force = Boolean(msg.force);
  const cacheIdentity = msg.cacheKeyId || msg.imageUrl || '';
  const cacheKey = S.buildCacheKey(cacheIdentity, settings);

  if (!force && settings.cacheEnabled && cacheIdentity && translationCache.has(cacheKey)) {
    return {
      blocks: translationCache.get(cacheKey),
      cached: true,
      model
    };
  }

  if (!force && cacheIdentity && inFlightRequests.has(cacheKey)) {
    return inFlightRequests.get(cacheKey);
  }

  const taskPromise = limiter.run(async () => {
    let blob;
    let captureCropInfo = null;
    if (msg.imageDataUrl) {
      blob = dataUrlToBlob(msg.imageDataUrl);
    } else if (msg.imageUrl) {
      try {
        blob = await fetchImageBlob(msg.imageUrl);
      } catch (fetchErr) {
        // Tier 3: visible-tab capture fallback for hotlink/CORS-protected pages
        if (settings.useSiteCaptureFallback && msg.captureRect && sender && sender.tab) {
          blob = await captureElementRect(sender.tab.windowId, msg.captureRect);
          captureCropInfo = msg.captureRect;
        } else {
          throw fetchErr;
        }
      }
    } else if (settings.useSiteCaptureFallback && msg.captureRect && sender && sender.tab) {
      // Tier 3 fallback for revoked blob: URLs or unreadable local images
      blob = await captureElementRect(sender.tab.windowId, msg.captureRect);
      captureCropInfo = msg.captureRect;
    } else {
      throw new Error('Không tìm thấy URL hoặc dữ liệu ảnh để dịch.');
    }

    const prepared = await prepareImageSlices(blob);
    const prompt = S.buildPrompt(settings);

    const remapFromCaptureCrop = (blocks) => {
      if (!captureCropInfo || !captureCropInfo.fullWidth || !captureCropInfo.fullHeight) {
        return blocks;
      }
      const { left, top, width, height, fullLeft, fullTop, fullWidth, fullHeight } = captureCropInfo;
      return blocks.map((b) => {
        const [ymin, xmin, ymax, xmax] = b.box_2d;
        const absY1 = top + (ymin / 1000) * height;
        const absX1 = left + (xmin / 1000) * width;
        const absY2 = top + (ymax / 1000) * height;
        const absX2 = left + (xmax / 1000) * width;
        return {
          ...b,
          box_2d: [
            S.clamp(Math.round(((absY1 - fullTop) / fullHeight) * 1000), 0, 1000),
            S.clamp(Math.round(((absX1 - fullLeft) / fullWidth) * 1000), 0, 1000),
            S.clamp(Math.round(((absY2 - fullTop) / fullHeight) * 1000), 0, 1000),
            S.clamp(Math.round(((absX2 - fullLeft) / fullWidth) * 1000), 0, 1000)
          ]
        };
      });
    };

    const runWithModel = async (activeModel) => {
      let resultBlocks = [];
      for (const slice of prepared.slices) {
        const sliceBlocks = await translateSlice(slice, settings, activeModel, prompt);
        const mapped =
          prepared.slices.length > 1
            ? sliceBlocks.map((b) => S.mapSliceBlockToFullImage(b, slice, prepared.totalHeight))
            : sliceBlocks;
        resultBlocks.push(...mapped);
      }
      return S.deduplicateBlocks(remapFromCaptureCrop(resultBlocks));
    };

    let allBlocks;
    const tried = new Set([model.toLowerCase()]);
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        allBlocks = await runWithModel(model);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        // Auto-failover on 404/deprecated, 503 overload, or timeout
        if (!S.isModelFailoverError(err && err.message)) {
          throw err;
        }
        let availableModels = settings.availableModels;
        if (S.isModelNotFoundError(err && err.message) || !Array.isArray(availableModels) || availableModels.length === 0) {
          try {
            availableModels = await fetchAvailableModels(apiKey);
          } catch (_ignore) {
            // Keep existing list / hardcoded fallback order
          }
        }
        const nextModel = S.pickBestFallbackModel(availableModels, tried);
        if (!nextModel) {
          throw err;
        }
        tried.add(nextModel.toLowerCase());
        model = nextModel;
        settings = { ...settings, model: nextModel, customModel: '', availableModels: availableModels || [] };
        await saveSettings(settings);
      }
    }
    if (lastErr) throw lastErr;

    if (settings.cacheEnabled && cacheIdentity) {
      setCache(cacheKey, allBlocks);
      const newKey = S.buildCacheKey(cacheIdentity, settings);
      if (newKey !== cacheKey) setCache(newKey, allBlocks);
    }

    return {
      blocks: allBlocks,
      cached: false,
      slices: prepared.slices.length,
      model
    };
  });

  if (cacheIdentity) {
    inFlightRequests.set(cacheKey, taskPromise);
  }

  try {
    return await taskPromise;
  } finally {
    if (cacheIdentity) {
      inFlightRequests.delete(cacheKey);
    }
  }
}

async function captureElementRect(windowId, rect) {
  const screenshotUrl = await chrome.tabs.captureVisibleTab(windowId, {
    format: 'png'
  });
  const fullBlob = dataUrlToBlob(screenshotUrl);
  const bitmap = await createImageBitmap(fullBlob);
  try {
    const dpr = Math.max(1, Number(rect.dpr) || 1);
    const sx = S.clamp(Math.round(rect.left * dpr), 0, bitmap.width - 1);
    const sy = S.clamp(Math.round(rect.top * dpr), 0, bitmap.height - 1);
    const sw = S.clamp(Math.round(rect.width * dpr), 1, bitmap.width - sx);
    const sh = S.clamp(Math.round(rect.height * dpr), 1, bitmap.height - sy);

    const canvas = new OffscreenCanvas(sw, sh);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
    return await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY });
  } finally {
    bitmap.close();
  }
}

async function probeModel(model, apiKey) {
  const payload = {
    contents: [{ parts: [{ text: 'Reply with OK' }] }],
    generationConfig: {
      temperature: 0,
      maxOutputTokens: 128
    }
  };
  if (S.supportsThinkingBudgetZero(model)) {
    payload.generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }

  const json = await callGeminiWithRetry(model, apiKey, payload, 0, true, 12000);
  return json &&
    json.candidates &&
    json.candidates[0] &&
    json.candidates[0].content &&
    json.candidates[0].content.parts
    ? json.candidates[0].content.parts
        .map((p) => p.text || '')
        .join('')
        .trim()
    : '';
}

async function testApiKey(msg) {
  let settings = await getSettings();
  const apiKey = (msg.apiKey !== undefined ? msg.apiKey : settings.apiKey || '').trim();
  const tempSettings = {
    ...settings,
    model: msg.model || settings.model,
    customModel: msg.customModel !== undefined ? msg.customModel : settings.customModel
  };
  let model = S.getActiveModel(tempSettings);

  if (!apiKey) {
    throw new Error('Vui lòng nhập API key trước khi kiểm tra.');
  }

  // Always fetch live models from the user's API key so deprecated names never block them
  let availableModels = [];
  try {
    availableModels = await fetchAvailableModels(apiKey);
  } catch (listErr) {
    if (/api key|401|403|400/i.test(listErr.message || '')) {
      throw listErr;
    }
  }

  let autoSwitched = false;
  if (
    availableModels.length > 0 &&
    !availableModels.some((m) => m.id.toLowerCase() === model.toLowerCase())
  ) {
    const best = S.pickBestFallbackModel(availableModels, model);
    if (best) {
      model = best;
      autoSwitched = true;
    }
  }

  let text;
  const tried = new Set([model.toLowerCase()]);
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      text = await probeModel(model, apiKey);
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (!S.isModelFailoverError(err && err.message)) {
        throw err;
      }
      const next = S.pickBestFallbackModel(availableModels, tried);
      if (!next) throw err;
      tried.add(next.toLowerCase());
      model = next;
      autoSwitched = true;
    }
  }
  if (lastErr) throw lastErr;

  // Persist discovered models and working model selection
  settings = {
    ...settings,
    apiKey,
    model,
    customModel: '',
    availableModels: availableModels.length > 0 ? availableModels : settings.availableModels
  };
  await saveSettings(settings);

  return {
    ok: true,
    model,
    reply: text || 'OK',
    autoSwitched,
    availableModels: settings.availableModels
  };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === 'translate-image') {
    runImageTranslation(msg, sender)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (msg.type === 'test-api-key') {
    testApiKey(msg)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (msg.type === 'list-models') {
    getSettings()
      .then(async (settings) => {
        const apiKey = (msg.apiKey !== undefined ? msg.apiKey : settings.apiKey || '').trim();
        if (!apiKey) throw new Error('Vui lòng nhập Gemini API key trước.');
        const models = await fetchAvailableModels(apiKey);
        const currentModel = S.getActiveModel(settings);
        const nextModel = models.some((m) => m.id.toLowerCase() === currentModel.toLowerCase())
          ? settings.model
          : models[0].id;
        await saveSettings({ ...settings, apiKey, availableModels: models, model: nextModel, customModel: '' });
        return { ok: true, models, model: nextModel };
      })
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (msg.type === 'clear-cache') {
    const count = translationCache.size;
    translationCache.clear();
    sendResponse({ ok: true, cleared: count });
    return false;
  }

  if (msg.type === 'get-stats') {
    sendResponse({
      ok: true,
      cacheSize: translationCache.size,
      activeRequests: limiter.active,
      queuedRequests: limiter.queue.length
    });
    return false;
  }

  return false;
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) return;
  chrome.tabs.sendMessage(tab.id, { type: 'command', command }).catch(() => {
    // Ignore tabs where content scripts cannot run (e.g. chrome:// pages)
  });
});

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await getSettings();
  chrome.storage.local.set({ settings: existing });
});
