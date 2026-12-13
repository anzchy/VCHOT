// 英文版用的行业词：类别、标签、主题和公司的英文名。键是 taxonomy.ts、topics.json 里的中文写法或 key；
// 换行业时和它们一起改。网页英文页和英文的公开接口都读这里，没写到的词照原样显示；tests/industry-english.standalone.test.ts 检查都写到了。
import type { CATEGORIES } from "./taxonomy.ts";

type CategoryKey = (typeof CATEGORIES)[number]["key"];

/** 类别：筛选标签、分类 RSS 标题、日报栏目。 */
export const CATEGORY_EN: Record<CategoryKey, { label: string; feedLabel: string; section: string }> = {
  funding: { label: "Funding", feedLabel: "Funding", section: "Funding" },
  "ma-ipo": { label: "M&A & IPO", feedLabel: "M&A and IPO", section: "M&A and IPO" },
  fund: { label: "Fund-raising", feedLabel: "Fund-raising", section: "Fund-raising" },
  policy: { label: "Policy", feedLabel: "Policy", section: "Policy & industry" },
  industry: { label: "Industry", feedLabel: "Industry News", section: "Policy & industry" },
  opinion: { label: "Opinion", feedLabel: "Opinion & Research", section: "Opinion & research" },
};

/** 标签（含 TAG_DISPLAY 里给读者看的短词）。 */
export const TAG_EN: Record<string, string> = {
  融资: "Funding", 并购: "M&A", IPO: "IPO", 募资: "Fund-raising", 政策: "Policy", 技术突破: "Breakthroughs", 量产与交付: "Production & delivery",
  订单与合作: "Orders & partnerships", 研报观点: "Research & views", 其他: "Other",
  半导体: "Semiconductors", 芯片设计: "Chip design", 晶圆制造: "Wafer fabrication", 先进封装: "Advanced packaging", 半导体设备: "Semiconductor equipment",
  半导体材料: "Semiconductor materials", 半导体零部件: "Semiconductor components", "EDA/IP": "EDA & IP", AI芯片: "AI chips",
  人工智能: "AI", 大模型: "Foundation models", "AI Infra": "AI infrastructure", AI应用: "AI applications",
  航空航天: "Aerospace", 商业航天: "Commercial space", 卫星互联网: "Satellite internet", 航空发动机: "Aero engines",
  具身智能: "Embodied AI", 人形机器人: "Humanoid robots", 机器人核心部件: "Robot components",
  量子科技: "Quantum", 核聚变: "Fusion", 氢能与储能: "Hydrogen & storage", 低空经济: "Low-altitude economy", 智能制造: "Smart manufacturing",
  脑机接口: "Brain-computer interfaces", 生物制造: "Biomanufacturing", "6G": "6G", 新材料: "Advanced materials",
  "种子/天使": "Seed / Angel", "Pre-A": "Pre-A", A轮: "Series A", B轮: "Series B", C轮及以后: "Series C and later", "Pre-IPO": "Pre-IPO", 战略融资: "Strategic round",
};

/** 主题（topics.json 的 slug）：名字和一句话介绍；有 `entry` 的主题，入口的英文名。 */
export const TOPIC_EN: Record<string, { name: string; definition: string; entry?: string }> = {
  "big-fund": { name: "China Big Fund", definition: "Investments, sub-funds and portfolio companies of the national IC industry fund, the key capital signal for semiconductors." },
  "sequoia-china": { name: "HongShan (Sequoia China)", definition: "Rounds HongShan invests in or leads, plus its fund-raising and organisational changes." },
  hillhouse: { name: "Hillhouse", definition: "Rounds Hillhouse Capital and Hillhouse Ventures invest in or lead, plus its fund-raising." },
  szvc: { name: "SZVC", definition: "SZVC investments and notices about guidance-fund sub-funds." },
  smic: { name: "SMIC", definition: "SMIC capacity, financing, M&A and portfolio news." },
  huawei: { name: "Huawei", definition: "Huawei and its investment arms' investments and partnerships in semiconductors, AI and hard tech." },
  cambricon: { name: "Cambricon", definition: "Cambricon financing, placements, products and customers." },
  deepseek: { name: "DeepSeek", definition: "DeepSeek model releases, funding reports and industry impact." },
  kimi: { name: "Moonshot AI / Kimi", definition: "Moonshot AI funding, valuation, models and products." },
  minimax: { name: "MiniMax", definition: "MiniMax funding, listing progress, models and products." },
  zhipu: { name: "Zhipu", definition: "Zhipu funding, listing progress, models and products." },
  openai: { name: "OpenAI", definition: "OpenAI funding, valuation and capital moves, as a benchmark for Chinese foundation-model rounds." },
  anthropic: { name: "Anthropic", definition: "Anthropic funding, valuation and capital moves, as a benchmark for Chinese foundation-model rounds." },
  nvidia: { name: "NVIDIA", definition: "NVIDIA investments, supply and export-control news that directly affect compute and AI chips." },
  unitree: { name: "Unitree", definition: "Unitree funding, listing progress and products." },
  agibot: { name: "AgiBot", definition: "AgiBot funding, mass production and partnerships." },
  landspace: { name: "LandSpace", definition: "LandSpace funding, listing progress and launch missions." },
  semiconductor: { name: "Semiconductors", definition: "Funding, M&A and IPOs, and capacity progress across chip design, fabrication, packaging and EDA/IP." },
  "semi-equipment-materials": { name: "Semiconductor Equipment & Materials", definition: "Funding and import-substitution progress for semiconductor equipment, materials and components." },
  "ai-chips": { name: "AI Chips", definition: "Funding, tape-outs and mass production for AI training and inference chips." },
  "foundation-models": { name: "Foundation Models", definition: "Funding, valuations, listing progress and model releases from foundation-model companies." },
  "ai-infra": { name: "AI Infrastructure", definition: "Funding and build-out of compute, data centres, cloud and inference infrastructure." },
  "ai-applications": { name: "AI Applications", definition: "Funding, commercialisation and growth of AI application companies." },
  aerospace: { name: "Aerospace", definition: "Funding and mission progress for commercial space, launch vehicles, satellite internet and aero engines." },
  "embodied-ai": { name: "Embodied AI", definition: "Funding and mass production for humanoid robots, embodied brains and core components such as hands, joints and reducers." },
  quantum: { name: "Quantum", definition: "Funding and technical progress in quantum computing, communication and sensing." },
  fusion: { name: "Fusion", definition: "Funding and device milestones of controlled-fusion companies." },
  "hydrogen-storage": { name: "Hydrogen & Storage", definition: "Funding, projects and industrial policy for hydrogen and energy storage." },
  "low-altitude": { name: "Low-altitude Economy", definition: "Funding and airworthiness progress for eVTOL, drones and low-altitude infrastructure." },
  "smart-manufacturing": { name: "Smart Manufacturing", definition: "Funding and deployment of industrial software, industrial robots and digital factories." },
  "frontier-others": { name: "Other Frontier Sectors", definition: "Funding and progress in brain-computer interfaces, biomanufacturing, 6G and advanced materials." },
  funding: { name: "Funding", definition: "Funding rounds completed or disclosed by companies across the sectors.", entry: "Funding rounds table" },
  ma: { name: "M&A", definition: "Mergers, acquisitions, disposals and changes of control." },
  ipo: { name: "IPO", definition: "IPO tutoring, filing, review, approval, registration and listing." },
  fundraising: { name: "Fund-raising", definition: "Fund formation, first and final closes, government guidance funds and sub-fund selection." },
  policy: { name: "Policy", definition: "Industrial policy, plans, subsidies, approvals and regulatory actions." },
  milestones: { name: "Breakthroughs & Production", definition: "Verifiable milestones such as tape-outs, first flights, ignition, mass production and delivery." },
  orders: { name: "Orders & Partnerships", definition: "Orders, tenders won, contracts and strategic partnerships." },
  views: { name: "Research & Views", definition: "Research reports, judgements and interviews about sectors and capital flows." },
};

/** 主题分组（topics.json 的 groups）。 */
export const TOPIC_GROUP_EN: Record<string, { name: string; blurb: string }> = {
  company: { name: "Companies & Investors", blurb: "Follow key companies and investors: funding, M&A, listings and moves" },
  field: { name: "Sectors", blurb: "Funding by sector: semiconductors, AI, aerospace, embodied AI…" },
  genre: { name: "Event Types", blurb: "Browse by event type: funding, M&A and IPO, fund-raising, policy, industry news…" },
};

/** 日报报头“N 笔新融资”。 */
export const RELEASE_UNIT_EN = { one: "new funding round", many: "new funding rounds" };
