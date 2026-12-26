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

test('architecture and scenery override an incorrect photography source category', () => {
  assert.equal(normalizePromptCategory('Photography & Realism', '现代建筑摄影', 'Photorealistic architectural photograph of a museum.'), '场景建筑');
  assert.equal(normalizePromptCategory('人像摄影', '城市夜景', 'A photograph of a neon cityscape with tiny people in the distance.'), '场景建筑');
  assert.equal(normalizePromptCategory('人像摄影', 'Untitled', 'A photorealistic interior of a spacious living room.'), '场景建筑');
  assert.equal(normalizePromptCategory('3D 潮玩', '3D 建筑渲染', 'Render a modern building with realistic materials.'), '场景建筑');
  assert.equal(normalizePromptCategory('Photography & Realism', 'Untitled', 'A photorealistic architectural photograph of a museum, no people.'), '场景建筑');
});

test('portraits override an incorrect scene category without treating backgrounds as the subject', () => {
  assert.equal(normalizePromptCategory('场景建筑', '咖啡馆少女写真', '女子坐在咖啡馆，背景是室内空间和街道，电影感光线。'), '人像摄影');
  assert.equal(normalizePromptCategory('Architecture & Spaces', '杂志写真风高马尾少女', '人物身穿时装坐在卧室，衣服上的文字清晰，皮肤材质真实。'), '人像摄影');
  assert.equal(normalizePromptCategory('场景建筑', '', 'Cinematic photo of a woman in a city street, architectural buildings in the background.'), '人像摄影');
  assert.equal(normalizePromptCategory('生活', 'A portrait of a man', 'He holds a perfume bottle in a forest.'), '人像摄影');
});

test('explicit design formats and illustration style survive mixed portrait and scenery content', () => {
  assert.equal(normalizePromptCategory('场景建筑', '人物海报设计', '女人站在城市街道上。'), '海报设计');
  assert.equal(normalizePromptCategory('人像摄影', '香水产品海报', 'A woman holds a perfume bottle in an architectural setting.'), '电商产品');
  assert.equal(normalizePromptCategory('人像摄影', '个人资料卡 UI 设计', 'Portrait of a woman.'), '界面设计');
  assert.equal(normalizePromptCategory('人像摄影', '人物关系信息图', '展示人物及城市关系。'), '信息图表');
  assert.equal(normalizePromptCategory('场景建筑', '动漫少女', 'A girl in a city street.'), '插画动漫');
  assert.equal(normalizePromptCategory('场景建筑', '女孩手办', 'A 3D girl figurine on a shelf in a room.'), '3D 潮玩');
  assert.equal(normalizePromptCategory('人像摄影', '城市夜景', 'Create a travel poster of a city at night, bold typography and a headline.'), '海报设计');
  assert.equal(normalizePromptCategory('人像摄影', 'Portrait of a woman', 'An anime illustration of a woman in a city street.'), '插画动漫');
});

test('generic photography and cinematic style words do not outweigh a known subject', () => {
  assert.equal(normalizePromptCategory('Photography & Realism', '', 'Cinematic landscape photo of a forest.'), '场景建筑');
  assert.equal(normalizePromptCategory('Photography & Realism', '香水摄影', 'A perfume bottle on a stone pedestal.'), '电商产品');
  assert.equal(normalizePromptCategory('其他', '电影感', 'Soft lighting and dramatic color grading.'), '创意综合');
  assert.equal(normalizePromptCategory('其他', '', 'A cinematic scene with dramatic lighting.'), '创意综合');
});

test('local library examples use the described subject instead of style and incidental props', () => {
  assert.equal(normalizePromptCategory('场景建筑', "'自己画自己'的自画像", '一张专业的、电影般的照片，捕捉到一位艺术家，背景是工作室。'), '人像摄影');
  assert.equal(normalizePromptCategory('场景建筑', '1920年代童话插图', 'Use muted watercolor tones and intricate ink linework. A fantasy forest.'), '插画动漫');
  assert.equal(normalizePromptCategory('人像摄影', 'candy sculpture', 'A candy sculpture version of this portrait, held by a hand.'), '3D 潮玩');
  assert.equal(normalizePromptCategory('场景建筑', 'Girl', 'A cinematic room, a girl wearing sneakers, skin texture, a magazine on the desk, a logo on her shirt.'), '人像摄影');
  assert.equal(normalizePromptCategory('场景建筑', 'Untitled', 'Portrait of a woman in a street. No logo, no poster, no typography.'), '人像摄影');
  assert.equal(normalizePromptCategory('其他', 'Acme Logo', 'A logo with geometric shapes.'), '海报设计');
  assert.equal(normalizePromptCategory('人像摄影', 'Convenience Store Night Scene', 'Create an ultra-realistic urban street group photo. Young people are chatting. Environment includes promotional posters and drink bottles.'), '人像摄影');
});

test('explicit output directives after a preamble still override the subject', () => {
  assert.equal(normalizePromptCategory('生活', 'Untitled', 'Generate an image. Create a poster with bold typography and a headline.'), '海报设计');
  assert.equal(normalizePromptCategory('生活', 'Untitled', 'Prompt:\nDesign a minimalist travel poster of the city.'), '海报设计');
  assert.equal(normalizePromptCategory('人像摄影', 'Portrait of a woman', 'Use the reference portrait. Create a poster with a bold headline.'), '海报设计');
  assert.equal(normalizePromptCategory('场景建筑', '城市夜景', '参考照片：\n生成一张旅游海报，使用大标题。'), '海报设计');
  assert.equal(normalizePromptCategory('人像摄影', '女生写真', '请使用参考图。设计个人资料 UI 界面。'), '界面设计');
  assert.equal(normalizePromptCategory('人像摄影', '人物', 'Follow the reference. Create an anime illustration of the person.'), '插画动漫');
  assert.equal(normalizePromptCategory('生活', 'Untitled', 'Create an image. Create a woman standing beside a poster in a street.'), '人像摄影');
  assert.equal(normalizePromptCategory('生活', 'Untitled', '先创建图片。生成人物站在墙上海报旁边的照片。'), '人像摄影');
});
