/** 提示词库的通用大类。来源自带分类会在导入/迁移时归一化到这些大类，避免出现过细分类。 */
export const BROAD_PROMPT_CATEGORIES = [
  '人像摄影',
  '插画动漫',
  '海报设计',
  '电商产品',
  '信息图表',
  '界面设计',
  '场景建筑',
  '3D 潮玩',
  '创意综合',
] as const;

export type BroadPromptCategory = (typeof BROAD_PROMPT_CATEGORIES)[number];

type Rule = { category: BroadPromptCategory; pattern: RegExp };

/** 分类字段本身的映射规则：按优先级匹配来源分类原文。 */
const CATEGORY_RULES: Rule[] = [
  { category: '界面设计', pattern: /(?:^|[^a-z])(?:ui|ux|app)(?:[^a-z]|$)|界面|交互|原型|网页设计|应用设计/i },
  { category: '信息图表', pattern: /信息图|infographic|chart|图表|流程图|思维导图|知识地图|关系图|科普|剖面图|解题|ppt|演示文稿|数据可视化|文档|document|education|学习/i },
  { category: '3D 潮玩', pattern: /3d|手办|潮玩|微缩|盲盒|玩具|figurine|材质|材质渲染/i },
  { category: '电商产品', pattern: /产品|product|电商|e-?commerce|商拍|商品|食物摄影|美食|食物|产品展示|包装设计/i },
  { category: '海报设计', pattern: /海报|poster|typography|排版|logo|品牌|brand|广告|封面|文字渲染|文字|字体|名片|标志/i },
  { category: '场景建筑', pattern: /建筑|architecture|spaces?|空间|场景|scene|storytelling|叙事|影视|奇幻|视频|video|animation|动画|game|游戏|历史|history|classical|古风/i },
  { category: '插画动漫', pattern: /插画|illustration|动漫|二次元|漫画|anime|anima|art|艺术|character|角色|绘本|卡通|手绘|c4d|concept art/i },
  { category: '人像摄影', pattern: /人像|写真|摄影|photo|realism|portrait|people|person|街拍|自拍|头像|肖像|角色肖像|coser|cosplay|nsfw/i },
];

/** 明确的输出形式优先于画面主体；普通道具、背景和风格词不作为设计意图。 */
const INTENT_RULES: Rule[] = [
  { category: '界面设计', pattern: /(?:^|[^a-z])(?:ui|ux)(?:[^a-z]|$)|界面设计|产品界面|应用界面|网页设计|网页原型|小程序设计|仪表盘|dashboard|登录页|个人主页|个人资料卡|资料页|截图生成|高保真原型/i },
  { category: '信息图表', pattern: /信息图|infographic|chart|图表|流程图|思维导图|知识地图|关系图|科普|原理图|剖面图| exploded|解题|演示文稿|数据可视化|时间线|结构图|说明图|diagram/i },
  { category: '3D 潮玩', pattern: /手办|潮玩|微缩模型|盲盒|figurine|blind box|黏土|粘土|立体书|雪景球|雕塑|纸雕|浮雕|\bsculpture\b/i },
  { category: '电商产品', pattern: /产品展示|产品摄影|产品图|产品海报|商品展示|商品摄影|电商|包装设计|包装展示|商拍|product\s+(?:photo|shot|display|design)|packaging|e-?commerce|mockup/i },
  { category: '海报设计', pattern: /海报|poster|排版|typography|logo design|(?:design|create|generate)\s+(?:a\s+)?logo|徽标设计|品牌设计|品牌广告|封面设计|杂志封面|书籍封面|album cover|book cover|magazine cover|字体设计|名片|横幅设计|banner|广告设计|宣传画|画册设计|装帧|书签设计|日历设计|卡牌设计|钞票设计|邮票设计/i },
];

const ILLUSTRATION = /插画|插图|动漫|二次元|漫画|动画|卡通|绘本|q版|手绘|水彩|线稿|角色设计|\b(?:anime|manga|illustration|chibi|cartoon|pixel art|watercolor)\b/i;
const PORTRAIT = /人像|写真|自拍|街拍|少女|女性|美女|女子|女人|女孩|男生|男性|男子|男人|男孩|人物|肖像|证件照|婚纱|穿搭|coser|cosplay|自画像|全家福|合影|\b(?:portrait|people|person|woman|women|man|men|girl|boy|lady|couple|family|selfie)\b/i;
const SCENERY = /建筑|室内|空间设计|景观|园林|街道|城市|房间|卧室|客厅|咖啡馆|书店|办公室|庭院|风景|山海|森林|夜景|宿舍|公寓|走廊|教堂|宫殿|废墟|全景|天际线|\b(?:architecture|architectural|interior|landscape|building|cityscape|street|room|bedroom|living room|forest|church|palace|ruins|museum|panorama|skyline|mountains|seascape)\b/i;
const PRODUCT_SUBJECT = /商品|产品|饮品|美食|食物|化妆品|香水|球鞋|手表|零食|瓶子|罐装|礼盒|\b(?:product|perfume|watch|sneakers|food|beverage|bottle)\b/i;
const PHOTO = /摄影|照片|\b(?:photo|photography|photographic|photorealistic)\b/i;

function matched(rules: Rule[], text: string): BroadPromptCategory | null {
  for (const rule of rules) if (rule.pattern.test(text)) return rule.category;
  return null;
}

/** 前言之后仍可声明输出形式，但只识别明确的创作指令，避免把背景道具当成任务。 */
function directedIntent(text: string): BroadPromptCategory | null {
  const directives = text.match(/\b(?:create|design|generate|draw|make|render)\s+(?:(?:an?|the|new)\s+)?(?:(?!with\b|in\b|holding\b|standing\b|wearing\b|beside\b|against\b|on\b)[a-z-]+\s+){0,5}(?:poster|infographic|diagram|dashboard|ui|logo|figurine|illustration|product\s+(?:photo|shot|display|design)|packaging)\b|(?:绘制|生成|设计|制作|创作)(?:(?!背景|旁边|手持|身穿|拿着|穿着|墙上)[^。！？\n]){0,24}(?:海报|界面|UI|信息图|图表|产品展示|产品摄影|包装设计|手办|插画|漫画)/gi) ?? [];
  for (const directive of directives) {
    const intent = matched(INTENT_RULES, directive);
    if (intent) return intent;
    if (ILLUSTRATION.test(directive)) return '插画动漫';
    if (/\blogo\b/i.test(directive)) return '海报设计';
    if (/界面/i.test(directive)) return '界面设计';
  }
  return null;
}

function subject(text: string): BroadPromptCategory | null {
  if (ILLUSTRATION.test(text)) return '插画动漫';
  // 人物的街道、室内、电影感等背景不会把人像归入场景。
  if (PORTRAIT.test(text)) return '人像摄影';
  if (SCENERY.test(text)) return '场景建筑';
  if (PRODUCT_SUBJECT.test(text)) return '电商产品';
  if (/\b3d\b|三维|立体模型|isometric|等距/i.test(text)) return '3D 潮玩';
  return null;
}

const GENERIC_CATEGORY = /^(?:|默认|其他|其它|未分类|生活|有趣|工作|学习|生活\s*\/.*|有趣\s*\/.*|工作\s*\/.*|学习\s*\/.*|other use cases|available prompts|nsfw|nsfw\s*\/.*|general|other|misc|uncategorized|krea2|comfyui|z-image|anima aesthetic|anima|moss image|moss|flux1|flux|seedream|gpt-image|nano banana.*)$/i;

/**
 * 将来源分类（中英文、模型名、生活/工作等泛分类）归一化为通用大类。
 * 无法可靠判断时归入「创意综合」，不再保留过细的来源分类。
 */
export function normalizePromptCategory(raw: string | null | undefined, title = '', content = ''): BroadPromptCategory {
  const category = String(raw ?? '').replace(/\s+/g, ' ').trim();
  const titleIntent = matched(INTENT_RULES, title);
  if (titleIntent) return titleIntent;
  if (/\blogo\b|徽标/i.test(title)) return '海报设计';
  // 禁止项不表达主体或输出形式，例如建筑中的「no people」、人像中的「no poster」。
  const positiveContent = content.replace(/\b(?:no|without|not)\s+(?:an?\s+|any\s+)?(?:logos?|posters?|banners?|typography|people|persons?|humans?|women|woman|men|man|girls?|boys?|portraits?|anime|illustrations?)\b|(?:不要|禁止|没有|无|不是)(?:海报|徽标|标志|排版|人物|人像|动漫|插画)/gi, '');
  // 正文开头表达创作目标；后面的道具清单（例如便利店墙上的海报）只补充画面细节。
  const contentLead = positiveContent.trim().split(/[.!?。！？\n]/, 1)[0] ?? '';
  const contentIntent = matched(INTENT_RULES, contentLead) ?? directedIntent(positiveContent);
  if (contentIntent) return contentIntent;
  if (ILLUSTRATION.test(contentLead)) return '插画动漫';
  // 正文明确形式之后，标题主体优先于正文中偶然出现的人物、道具和背景。
  const titleSubject = subject(title);
  if (titleSubject) return titleSubject;
  const contentSubject = subject(positiveContent);
  if (contentSubject) return contentSubject;
  if (category && !GENERIC_CATEGORY.test(category)) {
    const fromCategory = matched(CATEGORY_RULES, category);
    if (fromCategory) return fromCategory;
  }
  // 泛分类（如「工作 / 海报」「NSFW / 漫画」「生活 / 美食」）优先看子分类。
  const subcategory = category.includes('/') ? category.slice(category.indexOf('/') + 1).trim() : '';
  if (subcategory) {
    const fromSubcategory = matched(CATEGORY_RULES, subcategory);
    if (fromSubcategory) return fromSubcategory;
  }
  if (PHOTO.test(`${title}\n${content}`)) return '人像摄影';
  if (category) {
    const fromCategory = matched(CATEGORY_RULES, category);
    if (fromCategory) return fromCategory;
  }
  return '创意综合';
}

export function isBroadPromptCategory(value: string): boolean {
  return (BROAD_PROMPT_CATEGORIES as readonly string[]).includes(value);
}
