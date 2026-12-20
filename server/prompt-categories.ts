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

/** 标题/正文关键词补全：用于“生活/有趣/工作/模型名/未分类”等泛分类，或未识别的分类。 */
const TEXT_RULES: Rule[] = [
  { category: '界面设计', pattern: /(?:^|[^a-z])(?:ui|ux|app)(?:[^a-z]|$)|界面|原型|网页|小程序|仪表盘|dashboard|登录页|个人主页|个人资料卡|资料页|社媒|截图生成|产品界面/i },
  { category: '信息图表', pattern: /信息图|infographic|chart|图表|流程图|思维导图|知识地图|关系图|科普|原理图|剖面图| exploded|解题|演示文稿|数据可视化|时间线|结构图|说明图|diagram/i },
  { category: '3D 潮玩', pattern: /3d|三维|手办|潮玩|微缩|盲盒|figurine|blind box|isometric|等距|黏土|粘土|材质|立体模型|立体书|雪景球/i },
  { category: '电商产品', pattern: /产品|商品|电商|包装|商拍|产品图|产品海报|饮品|美食|食物|化妆品|香水|球鞋|手表|零食|product|packaging|e-?commerce|mockup|瓶子|罐装|礼盒/i },
  { category: '海报设计', pattern: /海报|poster|排版|typography|logo|标志|徽标|品牌|brand|封面|cover|字体|文字|标题|名片|横幅|banner|广告|宣传|杂志|画册|装帧|书签|日历|卡牌|钞票|邮票/i },
  { category: '场景建筑', pattern: /建筑|室内|空间|景观|园林|街道|城市|房间|卧室|客厅|咖啡|书店|办公室|庭院|风景|山海|森林|夜景|场景|电影|影视|分镜|短片|视频|叙事|architecture|interior|landscape|scene|storyboard|cinematic|宿舍|公寓|走廊|教堂|宫殿|废墟/i },
  { category: '插画动漫', pattern: /插画|动漫|二次元|漫画|动画|卡通|绘本|q版|手绘|水彩|线稿|角色设计|anime|manga|illustration|chibi|cartoon|像素|古风|国风|玄幻|仙侠|神话|童话/i },
  { category: '人像摄影', pattern: /人像|写真|摄影|自拍|街拍|少女|女性|美女|女子|男生|男性|肖像|证件照|婚纱|穿搭|coser|cosplay|portrait|photo|自画|全家福|同学|合影|照片/i },
];

const GENERIC_CATEGORY = /^(?:|默认|其他|其它|未分类|生活|有趣|工作|学习|生活\s*\/.*|有趣\s*\/.*|工作\s*\/.*|学习\s*\/.*|other use cases|available prompts|nsfw|nsfw\s*\/.*|general|other|misc|uncategorized|krea2|comfyui|z-image|anima aesthetic|anima|moss image|moss|flux1|flux|seedream|gpt-image|nano banana.*)$/i;

function textual(category: string): BroadPromptCategory | null {
  for (const rule of TEXT_RULES) if (rule.pattern.test(category)) return rule.category;
  return null;
}

/**
 * 将来源分类（中英文、模型名、生活/工作等泛分类）归一化为通用大类。
 * 无法可靠判断时归入「创意综合」，不再保留过细的来源分类。
 */
export function normalizePromptCategory(raw: string | null | undefined, title = '', content = ''): BroadPromptCategory {
  const category = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (category && !GENERIC_CATEGORY.test(category)) {
    for (const rule of CATEGORY_RULES) if (rule.pattern.test(category)) return rule.category;
  }
  // 泛分类（如「工作 / 海报」「NSFW / 漫画」「生活 / 美食」）优先看子分类。
  const subcategory = category.includes('/') ? category.slice(category.indexOf('/') + 1).trim() : '';
  if (subcategory) {
    for (const rule of CATEGORY_RULES) if (rule.pattern.test(subcategory)) return rule.category;
  }
  const fromTitle = textual(`${title}\n${content}`);
  if (fromTitle) return fromTitle;
  if (category) {
    for (const rule of CATEGORY_RULES) if (rule.pattern.test(category)) return rule.category;
  }
  return '创意综合';
}

export function isBroadPromptCategory(value: string): boolean {
  return (BROAD_PROMPT_CATEGORIES as readonly string[]).includes(value);
}
