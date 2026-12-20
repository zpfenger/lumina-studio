import assert from 'node:assert/strict';
import test from 'node:test';
import { BROAD_PROMPT_CATEGORIES, normalizePromptCategory } from './prompt-categories.ts';

test('fine-grained source categories collapse into the broad category set', () => {
  assert.equal(normalizePromptCategory('Photography & Realism'), '人像摄影');
  assert.equal(normalizePromptCategory('写真实人像'), '人像摄影');
  assert.equal(normalizePromptCategory('Posters & Typography'), '海报设计');
  assert.equal(normalizePromptCategory('📰 Typography & Poster Design'), '海报设计');
  assert.equal(normalizePromptCategory('Products & E-commerce'), '电商产品');
  assert.equal(normalizePromptCategory('图像模板 - 产品海报'), '电商产品');
  assert.equal(normalizePromptCategory('Charts & Infographics'), '信息图表');
  assert.equal(normalizePromptCategory('信息图设计'), '信息图表');
  assert.equal(normalizePromptCategory('UI & Interfaces'), '界面设计');
  assert.equal(normalizePromptCategory('UI与界面'), '界面设计');
  assert.equal(normalizePromptCategory('图像模板 - 游戏截图/UI'), '界面设计');
  assert.equal(normalizePromptCategory('Architecture & Spaces'), '场景建筑');
  assert.equal(normalizePromptCategory('视频模板 - 电影叙事'), '场景建筑');
  assert.equal(normalizePromptCategory('3D/手办/潮玩'), '3D 潮玩');
  assert.equal(normalizePromptCategory('Illustration & Art'), '插画动漫');
  assert.equal(normalizePromptCategory('二次元动漫'), '插画动漫');
});

test('generic buckets use subcategory and title/content hints, otherwise fall back to 创意综合', () => {
  assert.equal(normalizePromptCategory('工作 / 海报', '任意标题'), '海报设计');
  assert.equal(normalizePromptCategory('NSFW / 漫画', '任意标题'), '插画动漫');
  assert.equal(normalizePromptCategory('生活', '一张2x2的四格审美生活方式照片拼贴', ''), '人像摄影');
  assert.equal(normalizePromptCategory('有趣', '手绘信息图卡片', ''), '信息图表');
  assert.equal(normalizePromptCategory('工作', 'UI 手绘稿转高保真原型', ''), '界面设计');
  assert.equal(normalizePromptCategory('其他', '随便写点什么', '没有可识别关键词'), '创意综合');
  assert.equal(normalizePromptCategory('', '', ''), '创意综合');
  assert.ok(BROAD_PROMPT_CATEGORIES.length <= 10);
});

test('normalized results are always one of the broadcast categories', () => {
  const inputs = ['', 'Krea2', 'ComfyUI', 'Z-Image', 'Anima aesthetic', 'moss image', '生活 / 旅游', 'Available Prompts', 'NSFW', '其他', '图像模板 - 头像肖像'];
  for (const input of inputs) {
    const result = normalizePromptCategory(input, '咖啡馆少女写真', '');
    assert.ok((BROAD_PROMPT_CATEGORIES as readonly string[]).includes(result), `${input} -> ${result}`);
  }
});
