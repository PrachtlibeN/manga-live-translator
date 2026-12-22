(function (global) {
  'use strict';

  const DEFAULT_SETTINGS = {
    apiKey: '',
    model: 'gemini-3.5-flash-lite',
    customModel: '',
    availableModels: [], // Dynamically fetched from GET /v1beta/models
    sourceLang: 'auto', // 'auto' | 'ja' | 'ko' | 'en'
    style: 'natural', // 'natural' | 'concise' | 'faithful'
    autoTranslate: true,
    includeSfx: false,
    fastMode: true,
    showFloatingBar: true,
    showOriginalOnHover: true,
    overlayOpacity: 0.96,
    fontScale: 1.0,
    minImageWidth: 280,
    minImageHeight: 280,
    maxConcurrency: 2,
    disabledHosts: [], // array of hostnames where extension is paused
    enabledHostsOnly: false, // optional allowlist mode (future-proof)
    cacheEnabled: true,
    useSiteCaptureFallback: true
  };

  const MODEL_OPTIONS = [
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite (Khuyên dùng - ~1s)' },
    { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite (Nhanh / Ổn định - ~1s)' },
    { id: 'gemini-3.1-flash-lite-preview', label: 'Gemini 3.1 Flash Lite Preview' },
    { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash' },
    { id: 'gemini-flash-lite-latest', label: 'Gemini Flash-Lite Latest' },
    { id: 'gemini-flash-latest', label: 'Gemini Flash Latest' },
    { id: 'gemini-pro-latest', label: 'Gemini Pro Latest (Dịch sâu)' },
    { id: 'custom', label: 'Tùy chỉnh tên model...' }
  ];

  // Preferred automatic failover order when a model hits 404, 503 overload, or timeout
  const FALLBACK_MODEL_ORDER = [
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-3.1-flash-lite-preview',
    'gemini-3.6-flash',
    'gemini-flash-lite-latest',
    'gemini-flash-latest'
  ];

  const DEPRECATED_MODELS = new Set([
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.5-pro',
    'gemini-2.0-flash',
    'gemini-2.0-flash-lite',
    'gemini-1.5-flash',
    'gemini-1.5-pro'
  ]);

  const SOURCE_LANG_LABELS = {
    auto: 'Tự động (Nhật / Hàn / Anh)',
    ja: 'Tiếng Nhật (Manga)',
    ko: 'Tiếng Hàn (Manhwa / Webtoon)',
    en: 'Tiếng Anh (Comics / Manga Eng)'
  };

  const STYLE_PROMPTS = {
    natural: 'Dịch tự nhiên, trôi chảy, đúng giọng điệu nhân vật trong truyện tranh (xưng hô phù hợp ngữ cảnh như tôi/cậu, anh/em, tao/mày, ta/ngươi nếu cần).',
    concise: 'Dịch ngắn gọn, súc tích nhất có thể để chữ vừa đẹp trong khung thoại nhỏ, vẫn giữ đúng ý chính.',
    faithful: 'Dịch sát nghĩa với bản gốc, hạn chế thêm bớt từ ngữ.'
  };

  const BLOCK_RESPONSE_SCHEMA = {
    type: 'ARRAY',
    description: 'Danh sách các vùng chữ/bong bóng thoại cần dịch trong ảnh.',
    items: {
      type: 'OBJECT',
      properties: {
        box_2d: {
          type: 'ARRAY',
          description: 'Tọa độ vùng chữ [ymin, xmin, ymax, xmax] chuẩn hóa trong khoảng 0 đến 1000.',
          items: { type: 'INTEGER' }
        },
        text: {
          type: 'STRING',
          description: 'Bản dịch tiếng Việt hoàn chỉnh cho vùng chữ này.'
        },
        kind: {
          type: 'STRING',
          enum: ['dialogue', 'narration', 'sfx', 'sign'],
          description: 'Loại chữ: dialogue (bong bóng thoại), narration (hộp dẫn chuyện/suy nghĩ), sfx (hiệu ứng âm thanh), sign (biển báo/chú thích).'
        },
        bg_color: {
          type: 'STRING',
          description: 'Mã màu hex nền của khung thoại để che chữ gốc tự nhiên, ví dụ #FFFFFF hoặc #111111.'
        },
        text_color: {
          type: 'STRING',
          description: 'Mã màu hex chữ tương phản dễ đọc với bg_color, ví dụ #111111 hoặc #FFFFFF.'
        }
      },
      required: ['box_2d', 'text', 'kind', 'bg_color', 'text_color']
    }
  };

  function getActiveModel(settings) {
    const s = settings || DEFAULT_SETTINGS;
    if (s.model === 'custom') {
      const custom = (s.customModel || '').trim();
      return custom || DEFAULT_SETTINGS.model;
    }
    return (s.model || DEFAULT_SETTINGS.model).trim();
  }

  function buildPrompt(settings) {
    const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
    const langHint =
      s.sourceLang === 'ja'
        ? 'Ngôn ngữ gốc chủ yếu là tiếng Nhật (manga, có thể viết dọc từ phải sang trái).'
        : s.sourceLang === 'ko'
        ? 'Ngôn ngữ gốc chủ yếu là tiếng Hàn (manhwa/webtoon, viết ngang hoặc theo cụm thoại).'
        : s.sourceLang === 'en'
        ? 'Ngôn ngữ gốc chủ yếu là tiếng Anh (comics/manga bản tiếng Anh).'
        : 'Tự nhận diện ngôn ngữ gốc (chủ yếu là tiếng Nhật, tiếng Hàn hoặc tiếng Anh).';

    const sfxInstruction = s.includeSfx
      ? 'BAO GỒM cả các hiệu ứng âm thanh (SFX) nổi bật có thể dịch gọn.'
      : 'BỎ QUA các hiệu ứng âm thanh vẽ trang trí (SFX) không cần thiết, chữ watermark, logo website, số trang và chữ ký tác giả.';

    const styleInstruction = STYLE_PROMPTS[s.style] || STYLE_PROMPTS.natural;

    return [
      'Bạn là chuyên gia OCR và biên dịch truyện tranh (manga/manhwa/comics) sang tiếng Việt.',
      langHint,
      'Hãy tìm TẤT CẢ các bong bóng thoại, hộp dẫn chuyện, lời suy nghĩ và biển chữ quan trọng trong ảnh này rồi dịch sang tiếng Việt.',
      styleInstruction,
      sfxInstruction,
      'Quy tắc bắt buộc:',
      '1. Gom toàn bộ chữ trong CÙNG một bong bóng thoại hoặc CÙNG một hộp dẫn chuyện thành MỘT phần tử duy nhất (đọc đúng thứ tự: tiếng Nhật dọc từ trên xuống dưới, phải sang trái; tiếng Hàn/Anh từ trái sang phải, trên xuống dưới).',
      '2. Viết bản dịch thành câu bình thường, dùng chữ hoa đầu câu (không viết IN HOA toàn bộ vì dấu tiếng Việt khó đọc), TUYỆT ĐỐI không chèn ký tự "\\n" hoặc dấu gạch nối ngắt từ.',
      '3. Tọa độ box_2d theo thứ tự [ymin, xmin, ymax, xmax] chuẩn hóa từ 0 đến 1000, ôm gọn phần VÙNG CHỮ bên trong bong bóng thoại (không tràn ra nét viền ngoài hoặc nhân vật).',
      '4. bg_color là màu nền chủ đạo bên trong bong bóng (ví dụ bong bóng trắng là #FFFFFF, hộp đen là #111111). text_color phải có độ tương phản cao với bg_color.',
      '5. Nếu chữ đã là tiếng Việt hoặc ảnh không có chữ nào cần dịch, trả về mảng rỗng [].',
      '6. Không thêm giải thích hay markdown ngoài JSON theo schema.'
    ].join('\n');
  }

  function clamp(num, min, max) {
    if (!Number.isFinite(num)) return min;
    return Math.min(max, Math.max(min, num));
  }

  const NAMED_COLORS = {
    white: '#FFFFFF',
    black: '#111111',
    red: '#DC2626',
    blue: '#2563EB',
    yellow: '#FACC15',
    green: '#16A34A',
    gray: '#6B7280',
    grey: '#6B7280'
  };

  function normalizeHexColor(color, fallback) {
    if (typeof color !== 'string') return fallback;
    const trimmed = color.trim();
    const named = NAMED_COLORS[trimmed.toLowerCase()];
    if (named) return named;
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toUpperCase();
    if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
      const r = trimmed[1];
      const g = trimmed[2];
      const b = trimmed[3];
      return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
    }
    return fallback;
  }

  function getRelativeLuminance(hex) {
    const safe = normalizeHexColor(hex, '#FFFFFF');
    const r = parseInt(safe.slice(1, 3), 16) / 255;
    const g = parseInt(safe.slice(3, 5), 16) / 255;
    const b = parseInt(safe.slice(5, 7), 16) / 255;
    const toLinear = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  }

  function ensureReadableColors(bgColor, textColor) {
    const bg = normalizeHexColor(bgColor, '#FFFFFF');
    let fg = normalizeHexColor(textColor, '#111111');
    const bgLum = getRelativeLuminance(bg);
    const fgLum = getRelativeLuminance(fg);
    const contrast = (Math.max(bgLum, fgLum) + 0.05) / (Math.min(bgLum, fgLum) + 0.05);
    if (contrast < 4.0) {
      fg = bgLum > 0.45 ? '#111111' : '#FFFFFF';
    }
    return { bgColor: bg, textColor: fg };
  }

  function sanitizeBox(rawBox) {
    if (!Array.isArray(rawBox) || rawBox.length !== 4) return null;
    const nums = rawBox.map((n) => Number(n));
    if (nums.some((n) => !Number.isFinite(n))) return null;

    let [ymin, xmin, ymax, xmax] = nums;
    if (ymin > ymax) [ymin, ymax] = [ymax, ymin];
    if (xmin > xmax) [xmin, xmax] = [xmax, xmin];

    ymin = clamp(Math.round(ymin), 0, 1000);
    xmin = clamp(Math.round(xmin), 0, 1000);
    ymax = clamp(Math.round(ymax), 0, 1000);
    xmax = clamp(Math.round(xmax), 0, 1000);

    if (ymax - ymin < 6 || xmax - xmin < 6) return null;
    return [ymin, xmin, ymax, xmax];
  }

  function normalizeTranslatedText(rawText) {
    if (typeof rawText !== 'string') return '';
    return rawText
      // Decode double-escaped literal sequences models occasionally emit inside JSON strings
      .replace(/\\+r\\+n/g, ' ')
      .replace(/\\+n/g, ' ')
      .replace(/\\+r/g, ' ')
      .replace(/\\+t/g, ' ')
      .replace(/\r\n|\r|\n|\t/g, ' ')
      // Fix stray backslashes before punctuation/spaces
      .replace(/\\(?=\s|$)/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  function sanitizeBlock(raw, includeSfx) {
    if (!raw || typeof raw !== 'object') return null;
    const box = sanitizeBox(raw.box_2d);
    const text = normalizeTranslatedText(raw.text);
    if (!box || !text) return null;

    const validKinds = ['dialogue', 'narration', 'sfx', 'sign'];
    const kind = validKinds.includes(raw.kind) ? raw.kind : 'dialogue';
    if (!includeSfx && kind === 'sfx') return null;

    const { bgColor, textColor } = ensureReadableColors(raw.bg_color, raw.text_color);
    return {
      box_2d: box,
      text,
      kind,
      bg_color: bgColor,
      text_color: textColor
    };
  }

  function extractJsonArray(rawText) {
    if (typeof rawText !== 'string') return [];
    let trimmed = rawText.trim();
    if (!trimmed) return [];

    // Strip markdown code fences if a model ignores MIME type slightly
    const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch && fenceMatch[1]) {
      trimmed = fenceMatch[1].trim();
    }

    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && Array.isArray(parsed.blocks)) return parsed.blocks;
      return [];
    } catch (_err) {
      const start = trimmed.indexOf('[');
      const end = trimmed.lastIndexOf(']');
      if (start !== -1 && end > start) {
        try {
          const parsed = JSON.parse(trimmed.slice(start, end + 1));
          if (Array.isArray(parsed)) return parsed;
        } catch (_err2) {
          return [];
        }
      }
      return [];
    }
  }

  function computeIoU(boxA, boxB) {
    const [ay1, ax1, ay2, ax2] = boxA;
    const [by1, bx1, by2, bx2] = boxB;
    const iy1 = Math.max(ay1, by1);
    const ix1 = Math.max(ax1, bx1);
    const iy2 = Math.min(ay2, by2);
    const ix2 = Math.min(ax2, bx2);
    const interH = Math.max(0, iy2 - iy1);
    const interW = Math.max(0, ix2 - ix1);
    const inter = interH * interW;
    if (inter <= 0) return 0;
    const areaA = Math.max(1, (ay2 - ay1) * (ax2 - ax1));
    const areaB = Math.max(1, (by2 - by1) * (bx2 - bx1));
    return inter / (areaA + areaB - inter);
  }

  function computeContainment(boxA, boxB) {
    const [ay1, ax1, ay2, ax2] = boxA;
    const [by1, bx1, by2, bx2] = boxB;
    const iy1 = Math.max(ay1, by1);
    const ix1 = Math.max(ax1, bx1);
    const iy2 = Math.min(ay2, by2);
    const ix2 = Math.min(ax2, bx2);
    const inter = Math.max(0, iy2 - iy1) * Math.max(0, ix2 - ix1);
    if (inter <= 0) return 0;
    const minArea = Math.min(
      Math.max(1, (ay2 - ay1) * (ax2 - ax1)),
      Math.max(1, (by2 - by1) * (bx2 - bx1))
    );
    return inter / minArea;
  }

  function deduplicateBlocks(blocks) {
    if (!Array.isArray(blocks) || blocks.length <= 1) return blocks || [];
    const sorted = [...blocks].sort((a, b) => {
      const areaA = (a.box_2d[2] - a.box_2d[0]) * (a.box_2d[3] - a.box_2d[1]);
      const areaB = (b.box_2d[2] - b.box_2d[0]) * (b.box_2d[3] - b.box_2d[1]);
      return areaB - areaA;
    });

    const kept = [];
    for (const candidate of sorted) {
      let duplicate = false;
      for (const existing of kept) {
        const iou = computeIoU(candidate.box_2d, existing.box_2d);
        const containment = computeContainment(candidate.box_2d, existing.box_2d);
        if (iou >= 0.45 || containment >= 0.72) {
          duplicate = true;
          break;
        }
      }
      if (!duplicate) {
        kept.push(candidate);
      }
    }

    // Sort top-to-bottom for predictable display order
    kept.sort((a, b) => a.box_2d[0] - b.box_2d[0] || a.box_2d[1] - b.box_2d[1]);
    return kept;
  }

  /**
   * Computes vertical slices for tall webtoon/manhwa strips so text stays crisp
   * and Gemini returns accurate bounding boxes.
   */
  function planVerticalSlices(width, height, options) {
    const opts = {
      maxSliceHeight: 1800,
      overlap: 220,
      tallRatioThreshold: 2.1,
      ...options
    };

    const safeW = Math.max(1, Math.round(width));
    const safeH = Math.max(1, Math.round(height));

    const isTall = safeH > opts.maxSliceHeight * 1.15 || safeH / safeW > opts.tallRatioThreshold;
    if (!isTall || safeH <= opts.maxSliceHeight) {
      return [{ y: 0, height: safeH }];
    }

    const sliceH = Math.min(safeH, Math.max(opts.maxSliceHeight, Math.round(safeW * 1.65)));
    const overlap = Math.min(opts.overlap, Math.round(sliceH * 0.2));
    const step = Math.max(1, sliceH - overlap);

    const slices = [];
    let y = 0;
    while (y < safeH) {
      let h = Math.min(sliceH, safeH - y);
      // Avoid a tiny final sliver by merging it into the previous slice
      if (slices.length > 0 && h < sliceH * 0.35) {
        const prev = slices[slices.length - 1];
        prev.height = safeH - prev.y;
        break;
      }
      slices.push({ y, height: h });
      if (y + h >= safeH) break;
      y += step;
    }
    return slices;
  }

  function mapSliceBlockToFullImage(block, slice, totalHeight) {
    const safeTotalH = Math.max(1, totalHeight);
    const [ymin, xmin, ymax, xmax] = block.box_2d;
    const fullYmin = ((slice.y + (ymin / 1000) * slice.height) / safeTotalH) * 1000;
    const fullYmax = ((slice.y + (ymax / 1000) * slice.height) / safeTotalH) * 1000;
    return {
      ...block,
      box_2d: [
        clamp(Math.round(fullYmin), 0, 1000),
        xmin,
        clamp(Math.round(fullYmax), 0, 1000),
        xmax
      ]
    };
  }

  function buildCacheKey(src, settings) {
    const s = settings || DEFAULT_SETTINGS;
    const model = getActiveModel(s);
    const lang = s.sourceLang || 'auto';
    const style = s.style || 'natural';
    const sfx = s.includeSfx ? 'sfx1' : 'sfx0';
    return `${model}|${lang}|${style}|${sfx}|${src}`;
  }

  function isHostDisabled(hostname, settings) {
    if (!hostname || !settings) return false;
    const list = Array.isArray(settings.disabledHosts) ? settings.disabledHosts : [];
    const normalized = hostname.toLowerCase();
    return list.some((h) => h && normalized === h.toLowerCase());
  }

  function isUnsupportedImageUrl(url) {
    if (!url || typeof url !== 'string') return true;
    const lower = url.toLowerCase().trim();
    if (lower.startsWith('data:image/svg')) return true;
    if (/\.svg(\?|#|$)/i.test(lower)) return true;
    if (/\.ico(\?|#|$)/i.test(lower)) return true;
    return false;
  }

  function supportsThinkingBudgetZero(model) {
    // Only legacy 2.5-flash reliably accepts thinkingBudget: 0; 3.5+/4.x reject it with HTTP 400
    const m = (model || '').toLowerCase();
    return m === 'gemini-2.5-flash' || m === 'gemini-2.5-flash-lite';
  }

  function filterVisionModels(apiModels) {
    if (!Array.isArray(apiModels)) return [];
    const excluded = /(embedding|imagen|veo|lyria|tts|audio|live|transcribe|aqa|robotics|computer-use|learnlm|banana|image-generation|image-preview|-image$|antigravity|deep-research|omni-)/i;
    const result = [];
    const seen = new Set();

    for (const item of apiModels) {
      if (!item || typeof item.name !== 'string') continue;
      const methods = Array.isArray(item.supportedGenerationMethods)
        ? item.supportedGenerationMethods
        : [];
      if (methods.length > 0 && !methods.includes('generateContent')) continue;

      const id = item.name.replace(/^models\//, '').trim();
      if (!id || seen.has(id)) continue;
      if (!id.toLowerCase().startsWith('gemini-')) continue;
      if (excluded.test(id)) continue;
      if (DEPRECATED_MODELS.has(id.toLowerCase())) continue;

      seen.add(id);
      const display = (item.displayName || id).trim();
      result.push({ id, label: display === id ? id : `${display} (${id})` });
    }

    const scoreModel = (m) => {
      const id = m.id.toLowerCase();
      if (id === 'gemini-3.5-flash-lite') return 110;
      if (id === 'gemini-3.1-flash-lite') return 108;
      if (id === 'gemini-3.1-flash-lite-preview') return 104;
      if (id === 'gemini-3.6-flash') return 98;
      if (id === 'gemini-3-flash-preview') return 95;
      if (id === 'gemini-flash-lite-latest') return 92;
      if (id === 'gemini-flash-latest') return 90;
      if (id.includes('flash-lite')) return 86;
      if (id.includes('flash') && !id.includes('preview') && !id.includes('exp')) return 84;
      if (id.includes('flash')) return 78;
      if (id === 'gemini-pro-latest') return 70;
      if (id.includes('pro')) return 66;
      return 50;
    };

    result.sort((a, b) => scoreModel(b) - scoreModel(a) || a.id.localeCompare(b.id));
    return result;
  }

  function pickBestFallbackModel(models, excludeId) {
    const exclSet =
      excludeId && typeof excludeId.has === 'function'
        ? excludeId
        : new Set(excludeId ? [String(excludeId).toLowerCase()] : []);
    if (Array.isArray(models) && models.length > 0) {
      const candidates = models.filter((m) => m && m.id && !exclSet.has(m.id.toLowerCase()));
      if (candidates.length > 0) return candidates[0].id;
    }
    for (const id of FALLBACK_MODEL_ORDER) {
      if (!exclSet.has(id.toLowerCase())) return id;
    }
    return null;
  }

  function isModelNotFoundError(message) {
    const m = (message || '').toLowerCase();
    return (
      m.includes('không tìm thấy model') ||
      m.includes('is not found') ||
      m.includes('no longer available') ||
      m.includes('not supported for generatecontent') ||
      m.includes('deprecated') ||
      m.includes('404')
    );
  }

  function isModelFailoverError(message) {
    const m = (message || '').toLowerCase();
    return (
      isModelNotFoundError(m) ||
      m.includes('503') ||
      m.includes('high demand') ||
      m.includes('unavailable') ||
      m.includes('đang bận') ||
      m.includes('timeout') ||
      m.includes('quá thời gian')
    );
  }

  global.MangaTranslatorShared = {
    DEFAULT_SETTINGS,
    MODEL_OPTIONS,
    FALLBACK_MODEL_ORDER,
    DEPRECATED_MODELS,
    SOURCE_LANG_LABELS,
    STYLE_PROMPTS,
    BLOCK_RESPONSE_SCHEMA,
    getActiveModel,
    buildPrompt,
    clamp,
    normalizeHexColor,
    getRelativeLuminance,
    ensureReadableColors,
    sanitizeBox,
    normalizeTranslatedText,
    sanitizeBlock,
    extractJsonArray,
    computeIoU,
    computeContainment,
    deduplicateBlocks,
    planVerticalSlices,
    mapSliceBlockToFullImage,
    buildCacheKey,
    isHostDisabled,
    isUnsupportedImageUrl,
    supportsThinkingBudgetZero,
    filterVisionModels,
    pickBestFallbackModel,
    isModelNotFoundError,
    isModelFailoverError
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
