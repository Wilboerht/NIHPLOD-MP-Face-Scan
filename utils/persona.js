// 肌智派派系文案与角色图（与 H5 src/lib/result-content.json / ShareCardPage 对齐）
var config = require('../config.js');

var FACTIONS = {
  sensitive: {
    key: 'sensitive',
    name: '敏敏派',
    persona: '敏敏派并非天生固定肤质，而是一类阶段性的肌肤应激状态。',
    intro: '敏敏派并非天生固定肤质，而是一类阶段性的肌肤应激状态。该状态可由刷酸、光电等高浓度功效护理后产生；也可表现为角质层先天偏薄，肌肤对外界刺激反应强烈。该状态属于阶段性表现，通过合理护理可以得到改善。',
    accent: '#E4A6B5',
  },
  minimalist: {
    key: 'minimalist',
    name: '极简派',
    persona: '极简派代表一类护肤理念，不等同于护肤懒惰。',
    intro: '极简派代表一类护肤理念，不等同于护肤懒惰。该类人群追求高效护肤，拒绝繁琐流程，更看重护肤实际效果，而非复杂步骤堆砌。',
    accent: '#A9A29A',
  },
  luxury: {
    key: 'luxury',
    name: '奢华派',
    persona: '奢华派不以产品价格作为唯一标签，代表一类对护肤体验有较高标准的人群。',
    intro: '奢华派不以产品价格作为唯一标签，代表一类对护肤体验有较高标准的人群。护肤对该类人群，不只是涂抹护理，也是自我犒赏的仪式体验，兼顾功效、肤感、香气、包装综合感受。',
    accent: '#C9A86C',
  },
  ageless: {
    key: 'ageless',
    name: '冻龄派',
    persona: '冻龄派代表重视长期抗老投入的护肤理念，并非执着于年龄数字。',
    intro: '冻龄派代表重视长期抗老投入的护肤理念，并非执着于年龄数字。该类人群愿意研究护肤机理，看重成分、数据逻辑，不容易被营销概念误导，追求有理有据的护肤方案。',
    accent: '#A8C6DF',
  },
  desert: {
    key: 'desert',
    name: '沙漠派',
    persona: '沙漠派描述一类锁水能力偏弱的肌肤状态。',
    intro: '沙漠派描述一类锁水能力偏弱的肌肤状态。成因包含先天皮脂分泌少，也可来自环境、年龄、过度清洁造成屏障受损，肌肤水分流失速率显著高于普通肤质，单纯补水无法解决根本问题。',
    accent: '#D9B98C',
  },
  oily: {
    key: 'oily',
    name: '油条派',
    persona: '油条派用来描述皮脂腺活跃度高的肌肤状态。',
    intro: '油条派用来描述皮脂腺活跃度高的肌肤状态。出油旺盛不等于肌肤不缺水，很多该类肌肤属于外油内干，表面油光明显，角质层内部存在缺水紧绷。',
    accent: '#E0A75E',
  },
  combination: {
    key: 'combination',
    name: '混合派',
    persona: '混合派是亚洲人群十分普遍的肌肤状态。',
    intro: '混合派是亚洲人群十分普遍的肌肤状态。T 区额头鼻子下巴油脂活跃，两颊皮脂分泌偏弱；同一张面部，不同区域护肤需求不一样。',
    accent: '#C98B98',
  },
  guardian: {
    key: 'guardian',
    name: '守护派',
    persona: '守护派代表肌肤底子整体稳定的一类状态。',
    intro: '守护派代表肌肤底子整体稳定的一类状态。该类人群更加看重预防维稳，认为维持肌肤好状态，比出现问题之后补救更加重要，不喜欢营销制造的肌肤焦虑。',
    accent: '#A8C4A1',
  },
};

// 票券主按钮配色（同 H5 ShareCardPage TICKET_ACCENT_STYLES）
var TICKET_ACCENT_STYLES = {
  sensitive: { bg: '#9B5A68', shadow: '0 6px 16px rgba(155,90,104,0.28)' },
  minimalist: { bg: '#496A7C', shadow: '0 6px 16px rgba(73,106,124,0.28)' },
  luxury: { bg: '#7E3F55', shadow: '0 6px 16px rgba(126,63,85,0.28)' },
  ageless: { bg: '#3E7A6E', shadow: '0 6px 16px rgba(62,122,110,0.28)' },
  desert: { bg: '#9A6044', shadow: '0 6px 16px rgba(154,96,68,0.28)' },
  oily: { bg: '#2F747D', shadow: '0 6px 16px rgba(47,116,125,0.28)' },
  combination: { bg: '#6E5B85', shadow: '0 6px 16px rgba(110,91,133,0.28)' },
  guardian: { bg: '#416B54', shadow: '0 6px 16px rgba(65,107,84,0.28)' },
};

function normalizeKey(key) {
  return FACTIONS[key] ? key : 'guardian';
}

function getFaction(key) {
  return FACTIONS[normalizeKey(key)];
}

function getFactionName(key) {
  return FACTIONS[normalizeKey(key)].name;
}

function getCharacterImage(key, gender) {
  var safeKey = normalizeKey(key);
  var safeGender = gender === 'male' ? 'male' : 'female';
  return config.ADVISORY_BASE_URL + '/images/character/' + safeKey + '/' + safeKey + '_' + safeGender + '.webp';
}

function getTicketAccent(key) {
  return TICKET_ACCENT_STYLES[normalizeKey(key)] || TICKET_ACCENT_STYLES.sensitive;
}

function firstSentence(text) {
  var trimmed = String(text || '').trim();
  if (!trimmed) return '';
  var match = trimmed.match(/^[^。！？!?]+[。！？!?]?/);
  return (match ? match[0] : trimmed).trim();
}

// 派系优势（与 H5 result-content.json m5.advantages 对齐，用于诊断页优势兜底）
var FACTION_STRENGTHS = {
  sensitive: [
    { title: '防御屏障受损', content: '角质层砖墙结构稳定性下降，锁水能力变差，容易出现紧绷干燥，外界刺激更容易侵入，引发泛红、发烫表现。' },
    { title: '肌肤神经敏感度升高', content: '皮肤感知神经反应阈值变低，部分普通护肤品也可能带来刺痛、灼热、瘙痒感受，属于肌肤发出的应激预警。' },
    { title: '应激反应明显', content: '换季、作息波动、更换护肤品时，容易快速出现泛红发热，属于炎症信号，并非网上所说“皮肤排毒”，不建议硬扛。' },
    { title: '肌肤修护潜力尚存', content: '角质层变薄的同时活性成分更容易渗透；只要停止刺激源、补充对应护肤养分，肌肤修护速度可观。' },
  ],
  minimalist: [
    { title: '肌肤基础状态整体良好', content: '仅偶尔因为作息、压力出现局部缺水、暗沉等小波动。' },
    { title: '排斥繁杂护肤流程', content: '曾经尝试过多品类护肤品，步骤堆叠后不仅难以坚持，也没有获得预期护肤收益，护肤变成负担。' },
    { title: '偏好高效多效产品', content: '不希望每日执行多层叠加流程，期待产品兼顾多重作用，实现精简步骤即可完成护肤闭环。' },
  ],
  luxury: [
    { title: '护肤同时看重功效与感官体验', content: '不会单纯被低价、促销驱动；质地、香气、上脸感受与实际护肤效果同等重要。' },
    { title: '肌肤存在高阶滋养需求', content: '受年龄、外界环境压力影响，普通基础保湿已经无法满足，需要具备技术背书的高活性成分进行精准修护抗老。' },
    { title: '拒绝流水线爆款', content: '期待适配自身需求的护肤方案，追求专属的护肤体验。' },
  ],
  ageless: [
    { title: '存在胶原流失表现', content: '随时间推移，胶原蛋白、弹性纤维逐步损耗，细纹、松弛等问题显现，仅依靠补水无法改善，需要可作用真皮层的活性成分介入。' },
    { title: '重视护肤证据', content: '更关注成分机理、渗透技术、作用靶点，不满足于主观体感描述。' },
    { title: '愿意投入时间研究护肤', content: '拒绝无效科普，期待专业视角的护肤对话。' },
  ],
  desert: [
    { title: '皮脂分泌水平偏低', content: '缺少天然皮脂保护膜，水分蒸发速度快；洁面后不及时护肤，短时间内就会出现紧绷面具感。' },
    { title: '角质层干燥粗糙', content: '存在细微起皮；上妆粉底容易卡进皮肤纹路，妆服帖度差。' },
    { title: '单纯补水效果短暂', content: '保湿水、补水面膜仅带来临时水润感，没有油脂封层，水分会快速挥发。' },
    { title: '需要封闭型油脂构建锁水膜', content: '如同地膜，把补充的水分锁在角质内部。' },
  ],
  oily: [
    { title: '皮脂腺分泌旺盛', content: 'T 区甚至全脸容易泛油光，毛孔视觉上更明显。' },
    { title: '出油会造成水润假象', content: '只控油不保湿，肌肤会代偿性分泌更多油脂。' },
    { title: '多余油脂混合老废角质容易堵塞毛孔', content: '诱发闭口、粉刺，严重会发展炎性痘痘。' },
    { title: '普遍惧怕厚重护肤品', content: '担心闷肤闷痘；但轻薄适配的面霜、防晒依旧是护肤必需品。' },
  ],
  combination: [
    { title: '面部分区需求矛盾', content: 'T 区易出油毛孔明显，两颊易干燥紧绷；一套产品全脸厚涂，容易出现 T 区闷、两颊不够润的问题。' },
    { title: '可依靠涂抹方式调节', content: '不需要两套完全不同的护肤品；T 区薄涂、U 区两颊厚涂，就可以实现分区护理。' },
    { title: '偏好简单易懂的护肤逻辑', content: '排斥过于繁琐复杂操作。' },
  ],
  guardian: [
    { title: '肌肤先天基础条件较好', content: '水油相对均衡、毛孔细腻；但如果长期忽略防晒、保湿，好的肌肤状态也会被慢慢消耗。' },
    { title: '护肤习惯容易出现步骤省略', content: '经常跳过防晒，室内阴天也不做防护；皮肤感觉不干就省略保湿。短期看不出影响，长期会累积肌肤老化风险。' },
    { title: '没有突出痛点', content: '反感强行制造焦虑式推销，更接受温和的护肤提示。' },
  ],
};

var NEGATIVE_STRENGTH_PATTERN = /(受损|敏感|升高|明显|风险|较差|失衡|堵塞|泛红|干燥|痘|斑|纹|脆弱|炎症|应激|问题|不足)/;

function getFallbackStrength(key) {
  var list = FACTION_STRENGTHS[normalizeKey(key)] || [];
  for (var i = 0; i < list.length; i++) {
    if (!NEGATIVE_STRENGTH_PATTERN.test(list[i].title)) return list[i];
  }
  return list.length ? list[0] : null;
}

module.exports = {
  FACTIONS: FACTIONS,
  getFaction: getFaction,
  getFactionName: getFactionName,
  getCharacterImage: getCharacterImage,
  getTicketAccent: getTicketAccent,
  firstSentence: firstSentence,
  getFallbackStrength: getFallbackStrength,
};
