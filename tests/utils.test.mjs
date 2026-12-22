import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sharedCode = fs.readFileSync(path.join(__dirname, '..', 'src', 'shared.js'), 'utf8');

const sandbox = { globalThis: {} };
sandbox.self = sandbox.globalThis;
vm.runInNewContext(sharedCode, sandbox);
const S = sandbox.globalThis.MangaTranslatorShared;

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const clone = (x) => JSON.parse(JSON.stringify(x));

test('planVerticalSlices keeps standard manga page as single slice', () => {
  const slices = S.planVerticalSlices(1000, 1450);
  assert.deepStrictEqual(clone(slices), [{ y: 0, height: 1450 }]);
});

test('planVerticalSlices splits tall webtoon strip with overlap and covers full height', () => {
  const slices = S.planVerticalSlices(800, 7200, {
    maxSliceHeight: 1800,
    overlap: 220,
    tallRatioThreshold: 2.1
  });
  assert.ok(slices.length >= 4, `expected >= 4 slices, got ${slices.length}`);
  assert.equal(slices[0].y, 0);
  const last = slices[slices.length - 1];
  assert.equal(last.y + last.height, 7200);
  for (let i = 1; i < slices.length; i += 1) {
    assert.ok(slices[i].y < slices[i - 1].y + slices[i - 1].height, 'slices must overlap');
  }
});

test('planVerticalSlices avoids tiny final sliver', () => {
  const slices = S.planVerticalSlices(800, 3550, {
    maxSliceHeight: 1800,
    overlap: 200,
    tallRatioThreshold: 2.1
  });
  const last = slices[slices.length - 1];
  assert.equal(last.y + last.height, 3550);
  assert.ok(last.height >= 600);
});

test('mapSliceBlockToFullImage remaps y coordinates accurately', () => {
  const block = {
    box_2d: [500, 100, 750, 400],
    text: 'Xin chào',
    kind: 'dialogue',
    bg_color: '#FFFFFF',
    text_color: '#111111'
  };
  const mapped = S.mapSliceBlockToFullImage(block, { y: 2000, height: 2000 }, 8000);
  assert.deepStrictEqual(clone(mapped.box_2d), [375, 100, 438, 400]);
});

test('deduplicateBlocks removes overlapping boxes from webtoon slice overlap', () => {
  const blocks = [
    { box_2d: [240, 120, 320, 340], text: 'Cái gì?!', kind: 'dialogue', bg_color: '#FFFFFF', text_color: '#111111' },
    { box_2d: [244, 124, 318, 336], text: 'Cái gì?!', kind: 'dialogue', bg_color: '#FFFFFF', text_color: '#111111' },
    { box_2d: [600, 450, 700, 720], text: 'Đi thôi!', kind: 'dialogue', bg_color: '#FFFFFF', text_color: '#111111' }
  ];
  const deduped = S.deduplicateBlocks(blocks);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].text, 'Cái gì?!');
  assert.equal(deduped[1].text, 'Đi thôi!');
});

test('sanitizeBlock normalizes reversed/out-of-range boxes and fixes low contrast', () => {
  const clean = S.sanitizeBlock(
    {
      box_2d: [400, 300, 150, -10],
      text: '  Thật sao?  ',
      kind: 'dialogue',
      bg_color: '#000',
      text_color: '#111111'
    },
    false
  );
  assert.ok(clean);
  assert.deepStrictEqual(clone(clean.box_2d), [150, 0, 400, 300]);
  assert.equal(clean.text, 'Thật sao?');
  assert.equal(clean.bg_color, '#000000');
  assert.equal(clean.text_color, '#FFFFFF');
});

test('sanitizeBlock filters sfx when includeSfx is false', () => {
  const raw = {
    box_2d: [100, 100, 200, 200],
    text: 'RẦM!',
    kind: 'sfx',
    bg_color: '#FFFFFF',
    text_color: '#000000'
  };
  assert.equal(S.sanitizeBlock(raw, false), null);
  assert.ok(S.sanitizeBlock(raw, true));
});

test('extractJsonArray handles fenced JSON and plain arrays', () => {
  const fenced = '```json\n[{"box_2d":[10,10,50,50],"text":"OK"}]\n```';
  const parsed = S.extractJsonArray(fenced);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].text, 'OK');
  assert.deepStrictEqual(clone(S.extractJsonArray('not json')), []);
});

test('isUnsupportedImageUrl filters svg and ico while keeping manga images', () => {
  assert.equal(S.isUnsupportedImageUrl('https://cdn.example.com/icon.svg?v=1'), true);
  assert.equal(S.isUnsupportedImageUrl('data:image/svg+xml;base64,abc'), true);
  assert.equal(S.isUnsupportedImageUrl('https://cdn.example.com/ch01/page01.webp'), false);
  assert.equal(S.isUnsupportedImageUrl('https://cdn.example.com/ch01/page02.jpg?token=xyz'), false);
});

test('isHostDisabled matches case-insensitively', () => {
  const settings = { disabledHosts: ['Example.com'] };
  assert.equal(S.isHostDisabled('example.com', settings), true);
  assert.equal(S.isHostDisabled('mangadex.org', settings), false);
});

test('supportsThinkingBudgetZero handles legacy 2.5 vs 3.x/4.x safely', () => {
  assert.equal(S.supportsThinkingBudgetZero('gemini-2.5-flash'), true);
  assert.equal(S.supportsThinkingBudgetZero('gemini-2.5-flash-lite'), true);
  assert.equal(S.supportsThinkingBudgetZero('gemini-3.5-flash-lite'), false);
  assert.equal(S.supportsThinkingBudgetZero('gemini-3.1-flash-lite'), false);
  assert.equal(S.supportsThinkingBudgetZero('gemini-pro-latest'), false);
});

test('filterVisionModels excludes deprecated and non-vision models and puts 3.5/3.1 flash-lite first', () => {
  const apiModels = [
    { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-embedding-2', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
    { name: 'models/gemini-3.8-live', displayName: 'Live', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-2.5-flash-image', displayName: 'Image', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-omni-1.2-flash', displayName: 'Omni', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-pro-latest', displayName: 'Pro Latest', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-flash-latest', displayName: 'Gemini Flash Latest', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.1-flash-lite', displayName: 'Gemini 3.1 Flash Lite', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash Lite', supportedGenerationMethods: ['generateContent'] }
  ];
  const filtered = S.filterVisionModels(apiModels);
  assert.deepStrictEqual(
    clone(filtered.map((m) => m.id)),
    ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-flash-latest', 'gemini-pro-latest']
  );
  assert.equal(S.pickBestFallbackModel(filtered, 'gemini-2.5-flash'), 'gemini-3.5-flash-lite');
  assert.equal(
    S.pickBestFallbackModel(filtered, new Set(['gemini-3.5-flash-lite'])),
    'gemini-3.1-flash-lite'
  );
});

test('isModelNotFoundError and isModelFailoverError detect 404/503/timeout accurately', () => {
  assert.equal(S.isModelNotFoundError('Không tìm thấy model "gemini-2.5-flash".'), true);
  assert.equal(S.isModelNotFoundError('models/gemini-2.5-flash is no longer available to new users'), true);
  assert.equal(S.isModelNotFoundError('API key invalid'), false);
  assert.equal(S.isModelFailoverError('Máy chủ Gemini đang bận (HTTP 503).'), true);
  assert.equal(S.isModelFailoverError('Quá thời gian chờ phản hồi từ gemini-3.8-flash (timeout).'), true);
  assert.equal(S.isModelFailoverError('API key bị từ chối quyền truy cập.'), false);
});

test('normalizeHexColor supports named colors like white and black', () => {
  assert.equal(S.normalizeHexColor('white', '#000000'), '#FFFFFF');
  assert.equal(S.normalizeHexColor('black', '#FFFFFF'), '#111111');
});

test('normalizeTranslatedText strips literal escaped newlines and stray backslashes', () => {
  assert.equal(S.normalizeTranslatedText('ỔN CẢ RỒI.\\nAN TOÀN RỒI.'), 'ỔN CẢ RỒI. AN TOÀN RỒI.');
  assert.equal(S.normalizeTranslatedText('Okay.\\\\nĐược rồi\\r\\n đi thôi!'), 'Okay. Được rồi đi thôi!');
  assert.equal(S.normalizeTranslatedText('Xin chào\n\n  bạn\tnhé\\'), 'Xin chào bạn nhé');
});

console.log(`\nAll ${passed} tests passed.`);
