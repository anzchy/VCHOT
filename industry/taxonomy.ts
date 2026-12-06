// 这个行业的分类体系：类别、标签词表、公司（主体）名录，以及防止张冠李戴的身份词典。
// 模型按这里的词表打标签，主题页（topics.json）按标签归类，筛选栏按类别分组。
// 换行业时：类别的 key 会出现在网址里（/all?category=…），上线后就不要再改；标签和名录可以随时增减。
// 本站的类别按“事件类型”分，赛道（半导体、AI、航空航天、具身智能……）用标签和主题页表达。
// 六个类别的取舍、并列时的优先级见 docs/adr/0001-six-event-type-categories.md。

/**
 * 网页上的类别（筛选栏、卡片角标、RSS 分类订阅）。key 是网址和接口里的身份，上线后不要改。
 * section 是日报里的分节标题（几个类别可以共用一节，按这里的顺序排）；guide 告诉结构抽取模型这一类收什么、
 * 和相邻类别的边界在哪（总的归类原则写在 prompts/structure.md 里）。
 * commentary 标出评论类（观点）：日报写过的事又有评论类的后续报道，只占一行快讯（报道它的信源够多时除外）。
 * 没归上类的资料在日报里放进第一个 key 为 industry 的类别所在的节（没有就放最后一节）。
 * tagColor 是飞书推送卡片里跟在标题后面的这一类小标签的颜色（飞书 text_tag 的颜色名）。
 * feedLabel 是分类 RSS 标题里的名字（不写就用 label）。公开接口、RSS 和 MCP 里要把一类并进另一类发布，写在站点设置里（site/site.ts 的 PUBLIC_CATEGORIES）。
 *
 * 一篇资料同时符合几类时按这个顺序取靠前的：funding > ma-ipo > fund > policy > industry > opinion。
 * 区分几类“钱”的问题是“谁在募资”：运营公司融资归 funding，基金向出资人募资归 fund，政府的规则和措施归 policy。
 */
export const CATEGORIES = [
  { key: "funding", tagColor: "orange", label: "融资", feedLabel: "融资", section: "融资", guide: "一家运营公司完成或披露的一轮融资：天使、种子、Pre-A、A 到 C 轮及以后、战略融资、Pre-IPO，也包括基金或机构对一家公司的出资，以及“据悉、洽谈中”这类尚未完成的融资信号。判断标准是谁在募资：公司融资归此类，基金自己的募资归基金募资。同一篇稿件里既有融资又有新品发布、合作时，归融资。" },
  { key: "ma-ipo", tagColor: "indigo", label: "并购上市", feedLabel: "并购与上市", section: "并购与上市", guide: "并购、收购、出售、控制权变更，以及 IPO 各阶段：辅导、申报受理、问询、过会、注册、发行、上市；上市公司的定增、可转债等再融资也归此类。少数股权的投资是融资，不是并购。" },
  { key: "fund", tagColor: "turquoise", label: "基金募资", feedLabel: "基金募资", section: "基金募资", guide: "基金（GP）向出资人（LP）募集资金：设立、首关、终关、规模、出资方，包括政府引导基金、产业基金、母基金的设立与子基金遴选。基金对某一家公司的出资归融资；政府出台的基金政策归政策。" },
  { key: "policy", tagColor: "violet", label: "政策", feedLabel: "政策", section: "政策与产业", guide: "政府和监管机构的规划、规则、措施、补贴、审批与监管动作，包括对某个赛道的产业政策。政策文本里提到的专项资金规模仍归政策；资金真正设立成基金归基金募资。" },
  { key: "industry", tagColor: "green", label: "产业动态", feedLabel: "产业动态", section: "政策与产业", guide: "不涉及资本动作的公司和技术动态：产品发布、流片、首飞、点火、量产、交付、订单、合同、合作、人事变动和技术突破。资料不属于其他任何一类时归此类。" },
  { key: "opinion", tagColor: "purple", label: "观点", feedLabel: "观点与研报", section: "观点与研报", guide: "重点是作者的解释、判断、主张、预测、评论、研报观点或访谈观点，没有新增的事实。讨论市场或赛道不自动归观点；稿件里有新的融资、并购或政策事实时，归那一类。", commentary: true },
] as const satisfies ReadonlyArray<{ key: string; tagColor: string; label: string; feedLabel?: string; section: string; guide: string; commentary?: true }>;

/**
 * 这个行业最受关注的一类发布：日报报头的“N 笔新融资”、改分类后修订已出的报告都按它数。
 * category 是类别，tag 是标签，两者都对上才算；unit 接在数字后面。
 * 没有这样一类的行业设成 null，报头就不显示这个数。
 */
export const RELEASE: { category: string; tag: string; unit: string } | null = { category: "funding", tag: "融资", unit: "笔新融资" };

/** 周报月报的总述可以直接写、不必在报道里找到出处的行业通用词（小写）。站名会自动算进去。 */
export const PLAIN_TERMS: readonly string[] = ["vc", "pe", "lp", "gp", "ipo", "ai", "gpu", "ceo", "cfo", "ic", "eda", "a股", "科创板", "创业板", "北交所", "港股"];

/**
 * 内容理解一步给每篇资料判的“内容类型”（写在 prompts/content-understanding.md 里，改了类型要同步改那份提示词）。
 * 评分提示词（prompts/selection-score.md）按类型给五个维度不同的权重。
 */
export const ITEM_TYPES = ["funding_round", "ma_ipo", "fund_raise", "policy_event", "industry_milestone", "opinion_analysis"] as const;

// ── 标签词表 ────────────────────────────────────────────────────────────────────────────

/** 每篇资料的第一个标签必须是这些“分类标签”之一。 */
export const CATEGORY_TAGS = [
  "融资", "并购", "IPO", "募资", "政策", "技术突破", "量产与交付", "订单与合作", "研报观点", "其他",
] as const;

/**
 * 可选的主题标签：赛道（一级在前，二级在后）和融资轮次。
 * 半导体、人工智能、航空航天、具身智能是优先赛道；预算不足时只保它们（见预算决策记录）。
 */
export const TOPIC_TAGS = [
  "半导体", "芯片设计", "晶圆制造", "先进封装", "半导体设备", "半导体材料", "半导体零部件", "EDA/IP", "AI芯片",
  "人工智能", "大模型", "AI Infra", "AI应用",
  "航空航天", "商业航天", "卫星互联网", "航空发动机",
  "具身智能", "人形机器人", "机器人核心部件",
  "量子科技", "核聚变", "氢能与储能", "低空经济", "智能制造", "脑机接口", "生物制造", "6G", "新材料",
  "种子/天使", "Pre-A", "A轮", "B轮", "C轮及以后", "Pre-IPO", "战略融资",
] as const;

/** 可选的实体标签（投资机构和公司）。投资机构标在它出资或募资的报道上。 */
export const ENTITY_TAGS = [
  "国家大基金", "红杉中国", "高瓴", "深创投", "中金资本", "IDG资本", "经纬创投", "君联资本", "腾讯投资",
  "中芯国际", "华为", "寒武纪", "宇树科技", "智元机器人", "蓝箭航天", "OpenAI", "Anthropic", "DeepSeek", "NVIDIA",
] as const;

/** 模型常写的近义词，统一成词表里的写法（英文键写小写）。 */
export const TAG_SYNONYMS: Readonly<Record<string, string>> = {
  // 分类标签
  融资轮: "融资", 完成融资: "融资", 获投: "融资", 投资: "融资", 入股: "融资", "融资/收购": "融资",
  收购: "并购", 重组: "并购", 控制权变更: "并购",
  上市: "IPO", 辅导: "IPO", 过会: "IPO", 申报: "IPO", 港股上市: "IPO", 科创板: "IPO", ipo: "IPO",
  基金募资: "募资", 基金设立: "募资", 基金: "募资", 首关: "募资", 母基金: "募资", 引导基金: "募资",
  监管: "政策", 法规: "政策", 规划: "政策", 补贴: "政策", "政策/监管": "政策",
  突破: "技术突破", 研发突破: "技术突破", 流片: "技术突破", 首飞: "技术突破", 点火: "技术突破",
  量产: "量产与交付", 交付: "量产与交付", 投产: "量产与交付",
  订单: "订单与合作", 合作: "订单与合作", 中标: "订单与合作", 合同: "订单与合作",
  研报: "研报观点", 观点: "研报观点", 分析: "研报观点", 趋势: "研报观点", 行业: "其他", 动态: "其他",
  // 赛道
  芯片: "半导体", 集成电路: "半导体", ic: "半导体", 晶圆代工: "晶圆制造", 封测: "先进封装", 光刻机: "半导体设备", eda: "EDA/IP",
  算力: "AI Infra", 智算: "AI Infra", 智算中心: "AI Infra", 大语言模型: "大模型", llm: "大模型", ai: "人工智能",
  具身: "具身智能", 机器人: "具身智能", 灵巧手: "机器人核心部件", 减速器: "机器人核心部件",
  火箭: "商业航天", 航天: "航空航天", 航空: "航空航天", 卫星: "卫星互联网",
  量子计算: "量子科技", 量子: "量子科技", 聚变: "核聚变", 可控核聚变: "核聚变", 储能: "氢能与储能", 氢能: "氢能与储能",
  evtol: "低空经济", 无人机: "低空经济", 工业软件: "智能制造", bci: "脑机接口",
  // 轮次
  天使轮: "种子/天使", 种子轮: "种子/天使", 天使: "种子/天使", "pre-a轮": "Pre-A", "a+轮": "A轮", "b+轮": "B轮",
  c轮: "C轮及以后", d轮: "C轮及以后", "pre-ipo轮": "Pre-IPO",
};

/** 网页前端展示的标签名：把内部写法换成自然短词，null 表示不对读者展示（存储、接口与后台仍保留原标签）。“其他”只是兜底的分类标签，对读者没有信息。 */
export const TAG_DISPLAY: Readonly<Record<string, string | null>> = {
  其他: null,
};

// ── 公司与主体 ──────────────────────────────────────────────────────────────────────────

/**
 * 公司主题：id → 显示名、卡片上显示的标签（null 表示只用 entity:<id> 归类）、别名。
 * aliases 给结构抽取模型看；orgNames 是这家公司发消息时开头用的组织名（公司、实验室、团队），
 * 在它自己的主题页上读者知道说的是谁，可以省去；otherNames 是公司的其他称呼（官方账号名、子品牌）。
 * 所有这些名字都用来认出说的是哪家公司，比如把事实的主体对到发布方。
 */
export const ENTITIES: Record<string, { name: string; displayTag: string | null; aliases: string[]; orgNames?: string[]; otherNames?: string[] }> = {
  "world-labs": { name: "World Labs", displayTag: null, aliases: ["World Labs"] },
  "thinking-machines": { name: "Thinking Machines Lab", displayTag: null, aliases: ["Thinking Machines"] },
  amd: { name: "AMD", displayTag: null, aliases: ["AMD", "Advanced Micro Devices"] },
  openai: { name: "OpenAI", displayTag: "OpenAI", aliases: ["OpenAI", "ChatGPT", "Sora", "Codex", "GPT"], orgNames: ["OpenAI"], otherNames: ["OpenAI Developers"] },
  anthropic: { name: "Anthropic", displayTag: "Anthropic", aliases: ["Anthropic", "Claude"], orgNames: ["Anthropic"], otherNames: ["Claude Code"] },
  google: { name: "Google", displayTag: null, aliases: ["Google", "DeepMind", "Gemini", "谷歌"], orgNames: ["Google DeepMind", "Google Research", "Google", "DeepMind", "谷歌"], otherNames: ["Google AI", "Google Labs", "Google Cloud"] },
  deepseek: { name: "DeepSeek", displayTag: "DeepSeek", aliases: ["DeepSeek", "深度求索"], orgNames: ["DeepSeek", "深度求索"] },
  qwen: { name: "千问 Qwen", displayTag: null, aliases: ["Qwen", "通义", "阿里"], orgNames: ["通义千问", "通义实验室", "阿里巴巴", "阿里云", "阿里", "Qwen Team", "Qwen", "Alibaba"], otherNames: ["千问", "千问APP", "Alibaba Cloud"] },
  kimi: { name: "月之暗面 / Kimi", displayTag: null, aliases: ["Kimi", "月之暗面", "Moonshot", "Kimi / 月之暗面"], orgNames: ["Moonshot AI", "月之暗面", "Kimi"] },
  minimax: { name: "MiniMax", displayTag: null, aliases: ["MiniMax", "海螺"], orgNames: ["MiniMax", "稀宇科技"] },
  zhipu: { name: "智谱 GLM", displayTag: null, aliases: ["智谱", "GLM", "Z.ai"], orgNames: ["智谱AI", "智谱", "Zhipu AI", "Z.ai"], otherNames: ["Zhipu"] },
  xai: { name: "xAI", displayTag: null, aliases: ["xAI", "Grok"], orgNames: ["SpaceX Super Intelligence", "SpaceXAI", "SpaceXSI", "xAI"], otherNames: ["Grok Bot"] },
  meta: { name: "Meta", displayTag: null, aliases: ["Meta", "Llama"], orgNames: ["Meta Superintelligence Labs", "Meta AI", "Meta"], otherNames: ["AI at Meta", "Muse"] },
  microsoft: { name: "Microsoft", displayTag: null, aliases: ["Microsoft", "微软", "Copilot"], orgNames: ["Microsoft Research", "Microsoft AI", "Microsoft", "微软"] },
  nvidia: { name: "NVIDIA", displayTag: "NVIDIA", aliases: ["NVIDIA", "英伟达"], orgNames: ["NVIDIA", "英伟达"] },
  "hugging-face": { name: "Hugging Face", displayTag: null, aliases: ["Hugging Face"], orgNames: ["Hugging Face", "HuggingFace"] },
  cursor: { name: "Cursor", displayTag: null, aliases: ["Cursor", "Anysphere"], orgNames: ["Cursor"] },
  openrouter: { name: "OpenRouter", displayTag: null, aliases: ["OpenRouter"], orgNames: ["OpenRouter"] },
  "big-fund": { name: "国家大基金", displayTag: "国家大基金", aliases: ["国家大基金", "大基金", "国家集成电路产业投资基金"], orgNames: ["国家集成电路产业投资基金", "国家大基金"], otherNames: ["大基金三期", "国家集成电路产业投资基金三期"] },
  "sequoia-china": { name: "红杉中国", displayTag: "红杉中国", aliases: ["红杉中国", "红杉", "红杉资本中国", "HongShan"], orgNames: ["红杉中国", "红杉"] },
  hillhouse: { name: "高瓴", displayTag: "高瓴", aliases: ["高瓴", "高瓴资本", "高瓴创投", "Hillhouse"], orgNames: ["高瓴资本", "高瓴创投", "高瓴"] },
  szvc: { name: "深创投", displayTag: "深创投", aliases: ["深创投", "深圳市创新投资集团"], orgNames: ["深创投", "深圳市创新投资集团"] },
  smic: { name: "中芯国际", displayTag: "中芯国际", aliases: ["中芯国际", "SMIC"], orgNames: ["中芯国际", "SMIC"] },
  huawei: { name: "华为", displayTag: "华为", aliases: ["华为", "Huawei"], orgNames: ["华为", "Huawei"] },
  cambricon: { name: "寒武纪", displayTag: "寒武纪", aliases: ["寒武纪", "Cambricon"], orgNames: ["寒武纪", "Cambricon"] },
  unitree: { name: "宇树科技", displayTag: "宇树科技", aliases: ["宇树科技", "宇树", "Unitree"], orgNames: ["宇树科技", "Unitree"] },
  agibot: { name: "智元机器人", displayTag: "智元机器人", aliases: ["智元机器人", "智元", "AgiBot"], orgNames: ["智元机器人", "智元", "AgiBot"] },
  landspace: { name: "蓝箭航天", displayTag: "蓝箭航天", aliases: ["蓝箭航天", "LandSpace"], orgNames: ["蓝箭航天", "LandSpace"] },
};

/**
 * 身份词典：摘要和标题里出现的公司，必须在原文里也出现过，否则退回原标题、丢掉摘要（防止模型张冠李戴）。
 * 行业没有这个问题时可以留空数组。
 */
export const IDENTITY_LEXICON: ReadonlyArray<{ id: string; name: string; patterns: RegExp[] }> = [
  { id: "openai", name: "OpenAI", patterns: [/openai|chatgpt|\bgpt-?[o\d]|\bsora\b|\bcodex\b/i] },
  { id: "anthropic", name: "Anthropic", patterns: [/anthropic|\bclaude\b/i, /\b(?:opus|sonnet|haiku)\s*\d+(?:[.\-]\d+)*\b/i, /\bfable\s*\d+(?:[.\-]\d+)*\b|\bmythos\b/i] },
  { id: "google", name: "Google / Gemini", patterns: [/google|deepmind|\bgemini\b|notebooklm|\bveo\s?\d|\bAlphaFold\b|\bAMIE\b/i] },
  { id: "deepseek", name: "DeepSeek", patterns: [/deepseek|深度求索/i] },
  { id: "xai", name: "xAI / Grok", patterns: [/\bxai\b|\bgrok\b/i] },
  { id: "meta", name: "Meta / Llama", patterns: [/\bMeta\b/, /\bmeta\s?ai\b|\bllama\b/i] },
  { id: "microsoft", name: "Microsoft / Copilot", patterns: [/microsoft|copilot|微软/i] },
  { id: "nvidia", name: "NVIDIA", patterns: [/nvidia|英伟达|\bnemotron\b|\bnemo\b|\bblackwell\b|\brubin(?:\s+ultra)?\b|\bcuda\b/i] },
  { id: "qwen", name: "千问 Qwen", patterns: [/\bqwen|通义|千问/i] },
  { id: "hugging-face", name: "Hugging Face", patterns: [/hugging\s?face/i] },
  { id: "cursor", name: "Cursor", patterns: [/\bCursor\b/] },
  { id: "kimi", name: "月之暗面 / Kimi", patterns: [/\bkimi\b|月之暗面|\bmoonshot\s?ai\b/i] },
  { id: "openrouter", name: "OpenRouter", patterns: [/openrouter/i] },
  { id: "minimax", name: "MiniMax", patterns: [/minimax/i] },
  { id: "zhipu", name: "智谱 GLM", patterns: [/智谱|\bglm-?[4-9]/i] },
  { id: "hunyuan", name: "腾讯混元", patterns: [/混元|hunyuan/i] },
  { id: "doubao", name: "字节豆包", patterns: [/豆包|doubao|字节跳动|bytedance/i] },
  { id: "mistral", name: "Mistral", patterns: [/mistral/i] },
  { id: "perplexity", name: "Perplexity", patterns: [/\bPerplexity\b/] },
  { id: "runway", name: "Runway", patterns: [/\brunway\b/i] },
  { id: "suno", name: "Suno", patterns: [/\bsuno\b/i] },
  { id: "midjourney", name: "Midjourney", patterns: [/midjourney/i] },
  { id: "stability-ai", name: "Stability AI", patterns: [/stability\s?ai/i] },
  { id: "elevenlabs", name: "ElevenLabs", patterns: [/eleven\s?labs/i] },
  { id: "vllm", name: "vLLM", patterns: [/\bvllm\b/i] },
  { id: "ollama", name: "Ollama", patterns: [/\bollama\b/i] },
  { id: "windsurf", name: "Windsurf", patterns: [/windsurf/i] },
  { id: "devin", name: "Devin", patterns: [/\bdevin\b/i] },
  { id: "manus", name: "Manus", patterns: [/\bmanus\b/i] },
  { id: "apple", name: "Apple AI", patterns: [/\bapple\s?(intelligence|silicon|ai)\b|苹果(智能|\s?AI)/i] },
  { id: "amazon", name: "Amazon / AWS", patterns: [/amazon|\baws\b|亚马逊/i] },
  { id: "baidu", name: "百度文心", patterns: [/百度|baidu|文心|\bernie\s?bot\b/i] },
  { id: "big-fund", name: "国家大基金", patterns: [/大基金|国家集成电路产业投资基金/] },
  { id: "sequoia-china", name: "红杉中国", patterns: [/红杉|hongshan|sequoia/i] },
  { id: "hillhouse", name: "高瓴", patterns: [/高瓴|hillhouse/i] },
  { id: "szvc", name: "深创投", patterns: [/深创投|深圳市创新投资集团/] },
  { id: "smic", name: "中芯国际", patterns: [/中芯国际|\bsmic\b/i] },
  { id: "huawei", name: "华为", patterns: [/华为|huawei/i] },
  { id: "cambricon", name: "寒武纪", patterns: [/寒武纪|cambricon/i] },
  { id: "unitree", name: "宇树科技", patterns: [/宇树|unitree/i] },
  { id: "agibot", name: "智元机器人", patterns: [/智元|agibot/i] },
  { id: "landspace", name: "蓝箭航天", patterns: [/蓝箭航天|landspace/i] },
];

/** 这些域名上的文章，发布方就是对应的公司（托管平台如 GitHub、arXiv 不算）。 */
export const PUBLISHER_DOMAINS: ReadonlyArray<{ entityId: string; domains: readonly string[] }> = [
  { entityId: "openai", domains: ["openai.com"] },
  { entityId: "anthropic", domains: ["anthropic.com", "claude.com"] },
  { entityId: "google", domains: ["deepmind.google", "ai.google", "blog.google"] },
  { entityId: "deepseek", domains: ["deepseek.com"] },
  { entityId: "xai", domains: ["x.ai"] },
  { entityId: "meta", domains: ["ai.meta.com"] },
  { entityId: "microsoft", domains: ["microsoft.com"] },
  { entityId: "nvidia", domains: ["nvidia.com"] },
  { entityId: "qwen", domains: ["qwen.ai"] },
  { entityId: "cursor", domains: ["cursor.com"] },
  { entityId: "openrouter", domains: ["openrouter.ai"] },
];

/** 原文里的这些写法也算提到了对应公司。 */
export const IDENTITY_CONTEXT_ALIASES: ReadonlyArray<{ entityId: string; pattern: RegExp }> = [
  { entityId: "meta", pattern: /@AIatMeta\b/i },
  { entityId: "zhipu", pattern: /\bZhipu(?:\s+AI\b|['’]s\b)/i },
];
