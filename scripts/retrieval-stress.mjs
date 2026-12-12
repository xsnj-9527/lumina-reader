import assert from 'node:assert/strict';

// 把证据放在视窗以外。所有命中均按最终上下文中的正文判定。
const intro = '## 前言\n' + '沿岸观测手册，供值班人员交接使用。'.repeat(130);
const stations = Array.from({ length: 8 }, (_, i) =>
  `## 采样记录 ${'甲乙丙丁戊己庚辛'[i]}\n第 ${i + 1} 组样本的盐度为 ${31 + i} 克每升。`);
const glossary = '## 名词表\n日照计（又称光照记录仪）用于测量日照时数。';
const years = Array.from({ length: 8 }, (_, i) =>
  `## 年报 ${2017 + i}\n${2017 + i} 年的平均流量为 ${41 + i} 立方米每秒。`);
const operations = ['接线', '调平', '开机', '自检', '采集', '关机'].map(
  title => `## ${title}\n光照记录仪操作前必须核对设备状态。`);
const longLog = Array.from({ length: 210 }, (_, i) =>
  `## 日志 ${i + 1}\n${'记录潮汐变化，检查仪表运行状态。'.repeat(32)}`);

const cases = [
  ['单数字组号', stations, '第 7 组样本的盐度是多少？', ['第 7 组样本的盐度为 37 克每升']],
  ['年份消歧', years, '2023 年的平均流量是多少？', ['2023 年的平均流量为 47 立方米每秒']],
  ['同名章节干扰', [
    ...Array(6).fill('## 测量规范\n' + '潮位测量误差待复核。'.repeat(36)),
    '## 测量规范\n激光潮位测量误差不得超过 4 毫米。',
  ], '激光潮位测量误差上限是多少？', ['激光潮位测量误差不得超过 4 毫米']],
  ['文内别名', [
    glossary, ...operations,
    '## 维护\n日照计每隔九十天送检一次。',
  ], '光照记录仪多久送检？', ['日照计每隔九十天送检一次']],
  ['别名跨章', [
    glossary, ...operations,
    '## 附表\n日照计：负责人邹岚。',
  ], '光照记录仪的联系人是谁？', ['日照计：负责人邹岚']],
  ['跨章节', [
    '## 初测\n青湾初测浊度为 18 NTU。', ...years, '## 复测\n青湾复测浊度为 11 NTU。',
  ], '青湾初测与复测的浊度分别是多少？', ['初测浊度为 18 NTU', '复测浊度为 11 NTU']],
  ['中文句子跨块', [
    '## 校准\n' + '逐日检查。'.repeat(130) + '北岸探头的复位口令为琥珀松林。' + '保持干燥。'.repeat(50),
  ], '北岸探头的复位口令是什么？', ['北岸探头的复位口令为琥珀松林']],
  ['十万字远端', [...longLog, '## 勘误\n白鹭岛浮标编号更正为 QX-902。'],
    '白鹭岛浮标编号是什么？', ['白鹭岛浮标编号更正为 QX-902']],
];

export async function runRetrievalStress({
  buildMarkdownContextIndex, retrieveContextForQuery, getCitedSources,
  buildChatSystemPrompt, getOrBuildPdfContextIndex, clearPdfIndexCache,
}) {
  const failures = [];
  for (const maxChars of [2800, 5000]) {
    let hits = 0;
    for (const [name, sections, query, evidence] of cases) {
      const index = buildMarkdownContextIndex(name, [intro, ...sections].join('\n\n'));
      const { contextText, sources, matchedCount, windowCount } =
        retrieveContextForQuery(index, { query, maxChars, progressRatio: 0 });
      assert.ok(contextText.length <= maxChars, name);
      assert.equal(sources.length, matchedCount + windowCount);
      assert.equal(new Set(sources.map(s => s.id)).size, sources.length);
      for (const source of sources) {
        assert.ok(contextText.includes(`【${source.id}】[${source.title}] ${source.text}`), name);
      }
      if (evidence.every(text => contextText.includes(text))) hits++;
      else failures.push(`${maxChars}/${name}`);
    }
    // 无词项命中的问题应保留视窗，但不应生成全书命中。这里不测试模型是否拒答。
    const index = buildMarkdownContextIndex('negative', [intro, ...years].join('\n\n'));
    const miss = retrieveContextForQuery(index, { query: 'quasar redshift', maxChars });
    assert.ok(miss.contextText.length <= maxChars && miss.windowCount > 0);
    assert.equal(miss.matchedCount, 0);
    console.log(`压力测试（${maxChars} 字符）正文证据 ${hits}/${cases.length}，无匹配对照 PASS`);
  }
  assert.deepEqual(failures, [], '缺失证据：' + failures.join('、'));

  const short = retrieveContextForQuery(buildMarkdownContextIndex('clip', intro), { query: '', maxChars: 90 });
  assert.ok(short.contextText.length <= 90 && short.sources.length === 1);
  assert.ok(short.contextText.endsWith(short.sources[0].text));
  assert.deepEqual(getCitedSources('未引用或编号错误【S999】', short.sources), []);
  assert.deepEqual(getCitedSources('同一来源【S1】【S1】', short.sources), short.sources);
  assert.ok(buildChatSystemPrompt({ docTitle: '手册', citeSources: true }).includes('本轮片段编号'));
  assert.ok(!buildChatSystemPrompt({ docTitle: '手册' }).includes('本轮片段编号'));

  const pdf = await getOrBuildPdfContextIndex('sample-pdf', {
    numPages: 2,
    getPage: async page => ({ getTextContent: async () => ({ items: [{ str: page === 1 ? '扉页' : '白鹭岛编号 QX-902' }] }) }),
  });
  const result = retrieveContextForQuery(pdf, { query: '白鹭岛编号', currentPage: 2, maxChars: 2800 });
  assert.equal(getCitedSources('见【S2】', result.sources)[0]?.pageNumber, 2);
  clearPdfIndexCache('sample-pdf');
  console.log('引用校验：编号、截断、重复、无效引用、提示词与 PDF 页码 PASS');
}
