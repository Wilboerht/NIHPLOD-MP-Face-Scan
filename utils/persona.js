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

module.exports = {
  FACTIONS: FACTIONS,
  getFaction: getFaction,
  getFactionName: getFactionName,
  getCharacterImage: getCharacterImage,
  getTicketAccent: getTicketAccent,
  firstSentence: firstSentence,
};
