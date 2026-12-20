/**
 * 回归测试：备份恢复不得绕过 preferences 校验。
 * 覆盖：数组/非对象 preferences 不恢复（preferencesRestored=false）、
 * 越界数值回退默认值、旧 fontStyle 'serif' 迁移为现行值、正常值保留、
 * 以及 loadPreferences 与 importBackupData 共用 normalizePreferences。
 * 通过 esbuild 打包真实 src/services/db.ts + storage.ts，并用内存假库 stub 掉 'idb'，
 * 以便在 Node 下真实调用 importBackupData。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

const STUB_IDB_CONTENTS = `
const stores = {
  documents: new Map(),
  notes: new Map(),
  flashcards: new Map(),
  chatThreads: new Map(),
  docGuides: new Map(),
};
function keyOf(v) { return v && (v.id ?? v.docId); }
function makeStore(name) {
  const map = stores[name];
  return {
    async get(k) { return map.get(k); },
    async put(v) { const k = keyOf(v); if (k !== undefined) map.set(k, v); return k; },
    async delete(k) { map.delete(k); },
    async count(q) { return map.size; },
    async getAll() { return [...map.values()]; },
    async getAllKeys() { return [...map.keys()]; },
    index() {
      return {
        async count() { return map.size; },
        async getAllKeys() { return []; },
        async getAll() { return []; },
        async openCursor() { return null; },
      };
    },
  };
}
export async function openDB() {
  return {
    objectStoreNames: { contains: () => true },
    createObjectStore() { return { createIndex() {} }; },
    transaction(names) {
      return {
        objectStore(n) { return makeStore(n); },
        done: Promise.resolve(),
      };
    },
    async put(store, v) { return makeStore(store).put(v); },
    async get(store, k) { return makeStore(store).get(k); },
    async getAll(store) { return makeStore(store).getAll(); },
    async delete(store, k) { return makeStore(store).delete(k); },
    async getAllFromIndex() { return []; },
  };
}
`;

async function loadModules() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-backup-prefs-test-'));
  const entryPath = path.join(tmpDir, 'entry.ts');
  const outPath = path.join(tmpDir, 'bundle.mjs');
  const dbPath = path.join(projectRoot, 'src/services/db.ts').replace(/\\/g, '/');
  const storagePath = path.join(projectRoot, 'src/services/storage.ts').replace(/\\/g, '/');
  fs.writeFileSync(
    entryPath,
    [
      `export { importBackupData } from '${dbPath}';`,
      `export { normalizePreferences, DEFAULT_PREFERENCES, loadPreferences, PREFERENCES_STORAGE_KEY } from '${storagePath}';`,
    ].join('\n'),
    'utf-8',
  );
  const stubIdbPlugin = {
    name: 'stub-idb',
    setup(build) {
      build.onResolve({ filter: /^idb$/ }, (args) => ({ path: args.path, namespace: 'stub-idb' }));
      build.onLoad({ filter: /.*/, namespace: 'stub-idb' }, () => ({
        contents: STUB_IDB_CONTENTS,
        loader: 'js',
      }));
    },
  };
  await esbuild.build({
    entryPoints: [entryPath],
    outfile: outPath,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    plugins: [stubIdbPlugin],
    logLevel: 'silent',
  });
  const mod = await import(pathToFileURL(outPath).href);
  return { mod, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) };
}

function makePayload(preferences) {
  return {
    schema: 'lumina-reader-backup',
    version: 1,
    exportedAt: Date.now(),
    preferences,
    documents: [],
    notes: [],
    flashcards: [],
    chatThreads: [],
    docGuides: [],
  };
}

async function main() {
  const { mod, cleanup } = await loadModules();
  try {
    const { importBackupData, normalizePreferences, DEFAULT_PREFERENCES, loadPreferences, PREFERENCES_STORAGE_KEY } = mod;

    // --- 数组 / 非对象 preferences 不恢复（真实 importBackupData 路径） ---
    for (const [label, prefs] of [
      ['数组 preferences', [{ fontSize: 20 }]],
      ['空数组 preferences', []],
      ['字符串 preferences', 'dark'],
      ['数值 preferences', 42],
      ['布尔 preferences', true],
    ]) {
      const { stats, preferences } = await importBackupData(makePayload(prefs));
      assert.equal(stats.preferencesRestored, false, `${label} 不应恢复`);
      assert.equal(preferences, undefined, `${label} 不应返回偏好`);
      console.log(`OK   ${label} 不恢复`);
    }

    // 无 preferences 字段同样不恢复
    {
      const payload = makePayload(undefined);
      delete payload.preferences;
      const { stats, preferences } = await importBackupData(payload);
      assert.equal(stats.preferencesRestored, false, '缺失 preferences 不应恢复');
      assert.equal(preferences, undefined, '缺失 preferences 不应返回偏好');
      console.log('OK   缺失 preferences 不恢复');
    }

    // --- 越界数值回退默认值（真实导入路径 + normalizePreferences 直调一致） ---
    const outOfBounds = {
      theme: 'neon',
      fontSize: 999,
      lineHeight: 5.0,
      maxWidth: 100,
      fontStyle: 'serif',
      pdfZoom: 10,
      pdfDarkMode: 'rainbow',
    };
    {
      const { stats, preferences } = await importBackupData(makePayload(outOfBounds));
      assert.equal(stats.preferencesRestored, true, '合法对象偏好应恢复（归一化后）');
      assert.deepEqual(preferences, DEFAULT_PREFERENCES, '越界偏好应全部回退默认值（serif 迁移为默认值一致）');
      console.log('OK   越界数值/非法枚举回退默认值（导入恢复）');
    }
    assert.deepEqual(normalizePreferences(outOfBounds), DEFAULT_PREFERENCES, 'normalizePreferences 越界应回退默认值');
    console.log('OK   越界数值/非法枚举回退默认值（normalizePreferences）');

    // 另一侧越界同样回退
    assert.deepEqual(
      normalizePreferences({ fontSize: 1, lineHeight: 0.1, maxWidth: 5000, pdfZoom: 0.1 }),
      DEFAULT_PREFERENCES,
      '下界/上界另一侧越界应回退默认值',
    );
    console.log('OK   越界另一侧回退默认值');

    // --- 旧 fontStyle 'serif' 迁移为现行值 ---
    assert.equal(normalizePreferences({ fontStyle: 'serif' }).fontStyle, 'claude-serif', "'serif' 应迁移为 'claude-serif'");
    {
      const { preferences } = await importBackupData(makePayload({ fontStyle: 'serif', theme: 'dark' }));
      assert.equal(preferences.fontStyle, 'claude-serif', '导入恢复时 serif 应迁移为 claude-serif');
      assert.equal(preferences.theme, 'dark', '迁移时其余合法字段保留');
      console.log('OK   旧 fontStyle serif 迁移为 claude-serif（导入恢复）');
    }

    // --- 正常值保留 ---
    const normal = {
      theme: 'dark',
      fontSize: 20,
      lineHeight: 2.0,
      maxWidth: 800,
      fontStyle: 'sans',
      pdfZoom: 1.3,
      pdfDarkMode: 'dim',
    };
    assert.deepEqual(normalizePreferences(normal), normal, '正常值应原样保留（normalizePreferences）');
    {
      const { stats, preferences } = await importBackupData(makePayload({ ...normal }));
      assert.equal(stats.preferencesRestored, true, '正常偏好应恢复');
      assert.deepEqual(preferences, normal, '正常值应原样保留（导入恢复）');
      console.log('OK   正常值保留（导入恢复与 normalizePreferences）');
    }

    // 边界合法值保留
    for (const bounds of [
      { fontSize: 14 },
      { fontSize: 24 },
      { lineHeight: 1.4 },
      { lineHeight: 2.2 },
      { maxWidth: 560 },
      { maxWidth: 960 },
      { pdfZoom: 0.7 },
      { pdfZoom: 1.6 },
    ]) {
      const [key, value] = Object.entries(bounds)[0];
      assert.equal(normalizePreferences({ [key]: value })[key], value, `边界值 ${key}=${value} 应保留`);
    }
    console.log('OK   边界合法值保留');

    // --- normalizePreferences 对数组/非对象回退默认值 ---
    for (const input of [[], [1, 2], null, undefined, 'dark', 42, true]) {
      assert.deepEqual(normalizePreferences(input), DEFAULT_PREFERENCES, `非对象输入 ${JSON.stringify(input)} 应回退默认值`);
    }
    assert.deepEqual(normalizePreferences({}), DEFAULT_PREFERENCES, '空对象应回退默认值');
    console.log('OK   数组/非对象 normalizePreferences 回退默认值');

    // --- loadPreferences 共用同一归一化（localStorage 路径） ---
    const store = new Map();
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    };
    store.set(PREFERENCES_STORAGE_KEY, JSON.stringify({ ...normal, fontSize: 999, fontStyle: 'serif' }));
    const loaded = loadPreferences();
    assert.equal(loaded.fontSize, DEFAULT_PREFERENCES.fontSize, 'loadPreferences 越界字号应回退');
    assert.equal(loaded.fontStyle, 'claude-serif', 'loadPreferences serif 应迁移');
    assert.equal(loaded.theme, 'dark', 'loadPreferences 正常主题应保留');
    assert.deepEqual(loaded, normalizePreferences({ ...normal, fontSize: 999, fontStyle: 'serif' }), 'loadPreferences 应与 normalizePreferences 一致');
    console.log('OK   loadPreferences 复用 normalizePreferences');

    console.log('\nAll backup preferences normalization regression tests passed.');
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
