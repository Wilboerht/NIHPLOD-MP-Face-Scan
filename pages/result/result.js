var config = require('../../config.js');
var auth = require('../../utils/auth.js');
var requestMod = require('../../utils/request.js');
var request = requestMod.request;
var util = require('../../utils/util.js');
var radar = require('../../utils/radar.js');
var ingredients = require('../../utils/ingredients.js');
var reportView = require('../../utils/report-view.js');
var analytics = require('../../utils/analytics.js');
var account = require('../../utils/account.js');
var scoreUtil = require('../../utils/score.js');
var personaUtil = require('../../utils/persona.js');
var subscribe = require('../../utils/subscribe.js');
var percentileUtil = require('../../utils/percentile.js');
var navMetrics = require('../../utils/nav-metrics.js');
var keyboardUtil = require('../../utils/keyboard.js');
var definePage = require('../../utils/page.js').definePage;

var KEYS = config.STORAGE_KEYS;
var RADAR_SIZE = 320;

// 校验海报响应确为 JPEG（FF D8 开头），避免把错误页/JSON 写成 .jpg 后保存失败
function isJpegArrayBuffer(value) {
  if (!value || typeof value.byteLength !== 'number' || value.byteLength < 2) return false;
  var bytes = new Uint8Array(value, 0, 2);
  return bytes[0] === 0xFF && bytes[1] === 0xD8;
}

var ZONE_NAMES = {
  forehead: '额头',
  tZone: 'T区',
  leftCheek: '左脸颊',
  rightCheek: '右脸颊',
  eyeArea: '眼周',
  jawline: '下颌',
};

var ZONE_TILE_LABELS = {
  oil: '水油',
  texture: '细腻',
  wrinkles: '无纹',
  spots: '无斑',
  redness: '无泛红',
  darkCircles: '眼周',
  firmness: '紧致',
  contour: '轮廓',
};

var TAB_DEFS = [
  { id: 'conclusion', label: '结论与评分', shortLabel: '结论' },
  { id: 'evidence', label: '检测数据', shortLabel: '检测' },
  { id: 'diagnosis', label: '问题诊断', shortLabel: '诊断' },
  { id: 'routine', label: '每日方案', shortLabel: '方案' },
  { id: 'products', label: '产品推荐', shortLabel: '产品' },
  { id: 'advisor', label: '顾问服务', shortLabel: '顾问' },
];

var GIFT_STEPS = [
  { num: '01', title: '登录完成测肤', desc: '获取您的肌智派测肤结果及所属派系形象海报' },
  { num: '02', title: '分享肌智派形象海报', desc: '发布海报并 @NIHPLOD' },
  { num: '03', title: '赢取好礼', desc: '参与活动即可获得抽奖机会' },
];

var STEP_LABELS = ['我看到的', '直接诱因', '间接诱因', '护理方案', '生活方案', '生活调整', '就医边界', '就医提示'];
var LABEL_SEPARATOR = /^[\s:：·、\-—。]+/;
var VALIDATION_DISMISS_PREFIX = 'mp_validation_dismissed_';

function stripConsultantStepLabels(text) {
  var out = String(text || '').trim();
  var changed = true;
  while (changed) {
    changed = false;
    for (var i = 0; i < STEP_LABELS.length; i++) {
      var label = STEP_LABELS[i];
      if (out.indexOf(label) !== 0) continue;
      var restRaw = out.slice(label.length);
      var sep = restRaw.match(LABEL_SEPARATOR);
      if (!sep) continue;
      var rest = restRaw.slice(sep[0].length).trim();
      if (rest.length > 0) {
        out = rest;
        changed = true;
        break;
      }
    }
  }
  return out;
}

function splitConsultantSentences(text, minLength) {
  var trimmed = String(text || '').trim();
  if (!trimmed) return [];
  var min = typeof minLength === 'number' ? minLength : 48;
  if (trimmed.length < min) return [trimmed];
  var parts = [];
  var current = '';
  for (var i = 0; i < trimmed.length; i++) {
    var ch = trimmed.charAt(i);
    current += ch;
    if (ch === '；' || ch === '。') {
      if (current.trim()) parts.push(current.trim());
      current = '';
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts.length >= 2 ? parts : [trimmed];
}

function buildTabs(computed) {
  return TAB_DEFS.filter(function (tab) {
    if (tab.id === 'diagnosis') return !computed.legacy;
    if (tab.id === 'products') return computed.products && computed.products.length > 0;
    return true;
  });
}

function tabLabelFor(tabs, id) {
  for (var i = 0; i < tabs.length; i++) {
    if (tabs[i].id === id) return tabs[i].label;
  }
  return '';
}

function weightedTextWidth(text) {
  var value = String(text || '');
  var width = 0;
  for (var i = 0; i < value.length; i++) {
    width += value.charCodeAt(i) > 0xff ? 1 : 0.55;
  }
  return width;
}

function estimateSummaryOverflow(computed, windowWidth) {
  // 可用文字宽度：页面左右 16px + 面板左右 20px + 卡片左右 16px ≈ 104px
  var cardInner = Math.max(180, (windowWidth || 375) - 104);
  var unitsPerLine = cardInner / 13.5;
  var overview = computed && computed.overviewText ? computed.overviewText : '';
  var topObservation = computed && computed.topIssue ? computed.topIssue.observation : '';
  var nextStep = computed && computed.nextStepText ? computed.nextStepText : '';
  return {
    overview: weightedTextWidth(overview) > unitsPerLine * 7 - 2,
    topIssue: weightedTextWidth(topObservation) > unitsPerLine * 5 - 2,
    nextStep: weightedTextWidth(nextStep) > unitsPerLine * 7 - 2,
  };
}

function rememberedTab(sessionId) {
  if (!sessionId) return '';
  try {
    var app = getApp();
    var store = app && app.globalData && app.globalData.reportActiveTabs;
    return store && store[sessionId] ? store[sessionId] : '';
  } catch (e) {
    return '';
  }
}

function rememberTab(sessionId, tabId) {
  if (!sessionId || !tabId) return;
  try {
    var app = getApp();
    if (!app || !app.globalData) return;
    if (!app.globalData.reportActiveTabs) app.globalData.reportActiveTabs = {};
    app.globalData.reportActiveTabs[sessionId] = tabId;
  } catch (e) {}
}

var VIP_LABELS = {
  REGULAR: '普通会员',
  SILVER: '银卡会员',
  GOLD: '金卡会员',
  DIAMOND: '钻石会员',
  ADVANCED: '金卡会员',
};

var ADVISOR_LEVELS = { SILVER: true, GOLD: true, DIAMOND: true };

function normalizeMembershipLevel(level) {
  return level === 'ADVANCED' ? 'GOLD' : level;
}
var ADVISOR_SERVICE = {
  SILVER: {
    title: '专属 AI 护肤顾问',
    desc: '帮你把报告里的问题弄明白，护理有问必答',
    perks: ['解读本次测肤报告', '日常护理与产品搭配答疑', '随时提问，快速响应'],
  },
  GOLD: {
    title: '专属顾问 · 优先响应',
    desc: '更细致的报告解读，护理建议更贴合你',
    perks: ['深度解读本次测肤报告', '一对一定制护理建议', '消息优先响应'],
  },
  DIAMOND: {
    title: '专属人工顾问 · 一对一深度服务',
    desc: '真人顾问全程跟进，方案随肌肤变化调整',
    perks: ['真人顾问解读本次测肤报告', '个性化护理方案定制', '长期陪伴，持续跟进肤况'],
  },
};

var REASON_OPTIONS = ['判断和实际不符', '描述看不懂', '建议不适合我', '其他'];
var FEEDBACK_OPTIONS = [
  { value: 'accurate', label: '准确' },
  { value: 'inaccurate', label: '不准确' },
  { value: 'unsure', label: '不确定' },
];

var plainText = util.plainText;

function formatPrice(value) {
  if (value === null || value === undefined || value === '') return '咨询价格';
  var raw = String(value).replace(/[¥,\s]/g, '').trim();
  if (!raw) return '咨询价格';
  var num = Number(raw);
  if (isNaN(num) || num < 0) return '咨询价格';
  var rounded = Math.round(num * 100) / 100;
  var parts = String(rounded).split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return '¥ ' + parts.join('.');
}

var PURCHASE_PLATFORM_LABELS = {
  'wechat-shop': '微信小店',
  tmall: '天猫国际',
  xiaohongshu: '小红书',
  douyin: '抖音',
};
var PURCHASE_PLATFORM_KEYS = ['wechat-shop', 'tmall', 'xiaohongshu', 'douyin'];

function trimPurchaseText(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function trimHttpUrl(value) {
  var trimmed = trimPurchaseText(value);
  return /^https?:\/\/[^\s]+$/i.test(trimmed) ? trimmed : '';
}

function normalizePurchaseLinks(product) {
  var result = [];
  var byPlatform = {};
  var raw = Array.isArray(product.purchaseLinks) ? product.purchaseLinks : null;

  if (raw) {
    raw.forEach(function (item) {
      if (!item || typeof item !== 'object') return;
      var key = item.platformKey;
      if (PURCHASE_PLATFORM_KEYS.indexOf(key) === -1 || byPlatform[key]) return;
      var link = {
        platformKey: key,
        platform: trimPurchaseText(item.platform) || PURCHASE_PLATFORM_LABELS[key],
        url: trimHttpUrl(item.url),
        miniProgramShortLink: trimPurchaseText(item.miniProgramShortLink),
        miniProgramPath: trimPurchaseText(item.miniProgramPath),
        storeProductId: trimPurchaseText(item.storeProductId),
      };
      byPlatform[key] = link;
      result.push(link);
    });
  }

  var legacy = product.affiliateLinks || {};
  var legacyMap = [
    { key: 'taobao', platformKey: 'tmall' },
    { key: 'xiaohongshu', platformKey: 'xiaohongshu' },
    { key: 'douyin', platformKey: 'douyin' },
  ];
  legacyMap.forEach(function (item) {
    var url = trimHttpUrl(legacy[item.key]);
    if (!url) return;
    var existing = byPlatform[item.platformKey];
    if (existing) {
      if (!existing.url) existing.url = url;
      return;
    }
    var link = {
      platformKey: item.platformKey,
      platform: PURCHASE_PLATFORM_LABELS[item.platformKey],
      url: url,
      miniProgramShortLink: '',
      miniProgramPath: '',
      storeProductId: '',
    };
    byPlatform[item.platformKey] = link;
    result.push(link);
  });
  return result;
}

function buildBuyOptions(links) {
  var options = [];
  links.forEach(function (link) {
    if (link.platformKey === 'wechat-shop') {
      if (link.miniProgramShortLink) {
        options.push({
          kind: 'shop-short-link',
          platformKey: link.platformKey,
          platform: link.platform,
          label: '微信小店购买',
          shortLink: link.miniProgramShortLink,
          primary: true,
        });
      }
      return;
    }
    if (link.miniProgramShortLink) {
      options.push({
        kind: 'mini-program-short-link',
        platformKey: link.platformKey,
        platform: link.platform,
        label: '打开' + link.platform,
        shortLink: link.miniProgramShortLink,
        primary: true,
      });
      return;
    }
    if (link.url) {
      options.push({
        kind: 'copy',
        platformKey: link.platformKey,
        platform: link.platform,
        label: '复制' + link.platform + '链接',
        url: link.url,
        primary: false,
      });
    }
  });
  return options;
}

function decorateProduct(p) {
  var purchaseLinks = normalizePurchaseLinks(p);
  var buyOptions = buildBuyOptions(purchaseLinks);
  var image = util.absUrl(p.image || '');
  var images = Array.isArray(p.images) ? p.images : [];
  var gallery = [];
  if (image) gallery.push(image);
  images.forEach(function (u) {
    var abs = util.absUrl(u || '');
    if (abs && gallery.indexOf(abs) === -1) gallery.push(abs);
  });
  var keyIngredients = (Array.isArray(p.keyIngredients) ? p.keyIngredients : []).map(function (name) {
    return plainText(ingredients.getIngredientTitle(name));
  });
  var socialProofText = '';
  if (p.socialProof && p.socialProof.label &&
      typeof p.socialProof.affinity === 'number' && p.socialProof.affinity >= 10) {
    socialProofText = p.socialProof.label + ' · ' + p.socialProof.affinity + '%';
  }
  var benefits = Array.isArray(p.benefits) ? p.benefits : [];
  var benefitsText = benefits.map(plainText).filter(Boolean).join('、');
  var descriptionText = plainText(p.description);
  var howToUse = plainText(p.howToUse);
  var ingredientsText = plainText(p.ingredients);
  if (!ingredientsText && keyIngredients.length > 0) ingredientsText = keyIngredients.join('、');
  var origin = plainText(p.origin);
  var capacity = plainText(p.capacity);
  var categoryText = plainText(p.category || '') || '护肤';
  var reasonText = plainText(p.reason);
  var introText = descriptionText;
  if (!introText) {
    var introParts = [p.name + '是一款' + categoryText + '类护肤产品'];
    if (benefitsText) introParts.push('主打' + benefitsText);
    if (keyIngredients.length > 0) introParts.push('核心成分包含' + keyIngredients.join('、'));
    introText = introParts.join('，') + '。';
  }
  var metaParts = [categoryText];
  if (origin) metaParts.push('产地 ' + origin);
  var detailSections = [];
  if (reasonText) detailSections.push({ key: 'reason', title: '推荐理由', text: reasonText });
  if (introText) detailSections.push({ key: 'intro', title: '产品简介', text: introText });
  if (benefitsText) detailSections.push({ key: 'benefits', title: '主要功效', text: benefitsText });
  if (ingredientsText) detailSections.push({ key: 'ingredients', title: '主要成分', text: ingredientsText });
  if (howToUse) detailSections.push({ key: 'usage', title: '使用方法', text: howToUse });
  return Object.assign({}, p, {
    purchaseLinks: purchaseLinks,
    buyOptions: buyOptions,
    origin: origin,
    capacity: capacity,
    displayImage: image,
    galleryImages: gallery,
    reason: reasonText,
    descriptionText: descriptionText,
    howToUse: howToUse,
    benefitsText: benefitsText,
    keyIngredients: keyIngredients,
    ingredientsText: ingredientsText,
    metaText: metaParts.join(' · '),
    detailSections: detailSections,
    socialProofText: socialProofText,
    priceText: formatPrice(p.price),
    searchKeyword: 'NIHPLOD ' + categoryText,
  });
}

function firstSentence(text) {
  var trimmed = String(text || '').trim();
  if (!trimmed) return '';
  var match = trimmed.match(/^[^。！？!?]{4,120}[。！？!?]?/);
  return (match ? match[0] : trimmed).slice(0, 150);
}

function _splitSentences(text) {
  var trimmed = String(text || '').trim();
  if (!trimmed) return [];
  var matches = trimmed.match(/[^。！？!?]+[。！？!?]?/g);
  return (matches || [trimmed]).map(function (line) { return line.trim(); }).filter(Boolean);
}

function formatDate(iso) {
  if (!iso) return '';
  var d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  var p = function (n) { return n < 10 ? '0' + n : '' + n; };
  return d.getFullYear() + '.' + p(d.getMonth() + 1) + '.' + p(d.getDate());
}

function clamp01(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function buildComputed(view, genderOverride) {
  var meta = view.meta || {};
  var overallScore = typeof meta.overallScore === 'number' ? meta.overallScore : null;
  var scoreBand = scoreUtil.getScoreBand(overallScore);
  var analyzedAt = meta.analyzedAt || '';
  var gender = (genderOverride === 'male' || genderOverride === 'female')
    ? genderOverride
    : (meta.gender === 'male' ? 'male' : 'female');
  var personaKey = meta.persona || 'guardian';
  var faction = personaUtil.getFaction(personaKey);
  var accent = personaUtil.getTicketAccent(personaKey);
  var dataSourceLabel = meta.dataSource === 'questionnaire' ? '仅问卷' : (meta.dataSource ? '面部影像 + 问卷' : '');
  var dateText = formatDate(analyzedAt);
  var skinAgeRange = Array.isArray(meta.skinAgeRange) && meta.skinAgeRange.length === 2
    ? meta.skinAgeRange[0] + '–' + meta.skinAgeRange[1] + ' 岁'
    : '';
  var coverage = meta.coverage;
  var coverageText = '';
  if (coverage && typeof coverage.scored === 'number' && typeof coverage.total === 'number') {
    coverageText = coverage.scored + '/' + coverage.total + ' 个有效维度';
  }
  var dimensions = Array.isArray(view.dimensions) ? view.dimensions : [];
  var findings = Array.isArray(view.findings) ? view.findings : [];
  var productsRaw = Array.isArray(view.products) ? view.products : [];
  var products = productsRaw.map(decorateProduct);

  var dimMap = {};
  var dimensionRowsAll = dimensions.map(function (d) {
    var score = typeof d.score === 'number' ? Math.round(d.score) : null;
    var band = scoreUtil.getScoreBand(score);
    var row = {
      key: d.key,
      label: d.label || util.DIMENSION_LABELS[d.key] || d.key,
      score: score,
      scoreText: score !== null ? String(score) : '—',
      bandLabel: band ? band.label : '',
      bandStyle: scoreUtil.bandStyle(band),
      details: plainText(d.details || '') || (util.DIMENSION_DESCRIPTIONS && util.DIMENSION_DESCRIPTIONS[d.key]) || '',
      blackheads: typeof d.blackheads === 'number' ? Math.round(d.blackheads) : null,
      pimples: typeof d.pimples === 'number' ? Math.round(d.pimples) : null,
      hasSub: typeof d.blackheads === 'number' || typeof d.pimples === 'number',
      lowConfidence: !!d.lowConfidence,
      notVisible: !!d.notVisible,
    };
    dimMap[d.key] = row;
    return row;
  });
  var scoreDirectionHint = scoreUtil.SCORE_DIRECTION_HINT;
  var dimensionRows = dimensionRowsAll.filter(function (row) { return !row.notVisible; });
  var radarData = dimensionRows.filter(function (row) { return typeof row.score === 'number'; })
    .map(function (row) { return { key: row.key, label: row.label, score: row.score }; });

  var categoryToDimension = {
    '精华露': 'radiance',
    '精华': 'radiance',
    '面霜': 'waterOil',
    '洁面': 'waterOil',
    '护理油': 'waterOil',
    '面膜': 'sensitivity',
    '防晒': 'uvDamage',
    '磨砂膏': 'waterOil',
  };
  products.forEach(function (product) {
    var dimKey = categoryToDimension[product.category || ''];
    if (!dimKey || !dimMap[dimKey] || typeof dimMap[dimKey].score !== 'number') return;
    product.dimensionKey = dimKey;
    product.dimensionLink = util.DIMENSION_LABELS[dimKey] || dimKey;
    product.dimensionScore = dimMap[dimKey].score;
  });

  var severityRank = { severe: 3, moderate: 2, mild: 1 };
  var sortedFindings = findings.slice().sort(function (a, b) {
    return (severityRank[b.severity] || 1) - (severityRank[a.severity] || 1);
  });
  var topFinding = sortedFindings[0] || null;
  var overviewText = plainText((view.summary && view.summary.overview) || '') || '本次报告已生成，请查看下方详细分析。';
  var topIssue = topFinding ? {
    title: plainText(topFinding.title || ''),
    severityLabel: scoreUtil.severityLabelSummary(topFinding.severity),
    severityClass: scoreUtil.severityClass(topFinding.severity),
    observation: firstSentence(plainText(topFinding.observation || '')),
  } : null;
  var nextStepRaw = (topFinding && topFinding.skincarePlan)
    ? firstSentence(plainText(topFinding.skincarePlan))
    : '';
  if (!nextStepRaw) nextStepRaw = plainText((view.summary && view.summary.nextStep) || '') || '先按下方每日方案完成基础清洁、保湿与防晒，4 周后复测对比。';
  var nextStepText = nextStepRaw;

  var planText = nextStepText + ' ' + plainText((topFinding && topFinding.skincarePlan) || '');
  var compactText = planText.replace(/\s+/g, '');
  var scoredProducts = products.filter(function (product) { return !!product.displayImage; }).map(function (product, index) {
    var score = 0;
    (Array.isArray(product.keyIngredients) ? product.keyIngredients : []).forEach(function (raw) {
      var compact = String(raw).replace(/\s+/g, '');
      if (compact.length >= 2 && compactText.indexOf(compact) !== -1) {
        score += 3;
        return;
      }
      var tokens = String(raw).split(/[\s/、,，;；()（）]+/).map(function (token) {
        return token.replace(/\s+/g, '');
      }).filter(function (token) { return token.length >= 2; });
      if (tokens.some(function (token) { return compactText.indexOf(token) !== -1; })) score += 2;
    });
    if (product.category && planText.indexOf(product.category) !== -1) score += 1;
    (Array.isArray(product.benefits) ? product.benefits : []).forEach(function (benefit) {
      var compact = String(benefit).replace(/\s+/g, '');
      if (compact.length >= 2 && compactText.indexOf(compact) !== -1) score += 1;
    });
    return { product: product, index: index, score: score };
  });
  var nextStepProducts = scoredProducts.filter(function (item) { return item.score > 0; })
    .sort(function (a, b) { return b.score - a.score || a.index - b.index; })
    .slice(0, 3)
    .map(function (item) {
      return {
        id: item.product.id,
        name: item.product.name,
        displayImage: item.product.displayImage,
      };
    });

  var issues = findings.map(function (f, index) {
    var evidence = (Array.isArray(f.evidence) ? f.evidence : []).map(function (e) {
      if (!e || e.type !== 'dimension') return null;
      var row = dimMap[e.key];
      if (!row || row.notVisible || typeof row.score !== 'number') return null;
      var band = scoreUtil.getScoreBand(row.score);
      return {
        key: e.key,
        label: row.label || util.DIMENSION_LABELS[e.key] || e.key,
        scoreText: row.score + ' 分',
        bandLabel: band ? band.label : '',
        bandStyle: scoreUtil.bandStyle(band),
        hasBand: !!band,
      };
    }).filter(Boolean);
    var observation = stripConsultantStepLabels(plainText(f.observation || ''));
    var directCauses = stripConsultantStepLabels(plainText(f.directCauses || ''));
    var indirectCauses = stripConsultantStepLabels(plainText(f.indirectCauses || ''));
    var medicalBoundary = stripConsultantStepLabels(plainText(f.medicalBoundary || ''));
    return {
      indexText: (index + 1) < 10 ? '0' + (index + 1) : String(index + 1),
      title: plainText(f.title || ''),
      severityLabel: scoreUtil.severityLabel(f.severity),
      severityClass: scoreUtil.severityClass(f.severity),
      observation: observation,
      evidence: evidence,
      directCauses: directCauses,
      directCauseLines: splitConsultantSentences(directCauses),
      indirectCauses: indirectCauses,
      skincarePlanLines: splitConsultantSentences(stripConsultantStepLabels(plainText(f.skincarePlan || ''))),
      lifestylePlanLines: splitConsultantSentences(stripConsultantStepLabels(plainText(f.lifestylePlan || ''))),
      medicalBoundary: medicalBoundary,
      hasMedicalBoundary: !!medicalBoundary,
    };
  });

  var routineRaw = view.routine || null;
  var routine = null;
  if (routineRaw) {
    var mapSteps = function (steps, prefix, tone) {
      return (Array.isArray(steps) ? steps : []).map(function (step, index) {
        var usage = plainText(step.howToUse || '');
        return {
          key: prefix + index,
          tone: tone,
          text: plainText(step.text || ''),
          productName: plainText(step.productName || ''),
          usageText: usage,
          usageLong: usage.length > 48,
          usageExpanded: false,
        };
      });
    };
    routine = {
      morning: mapSteps(routineRaw.morning, 'm', 'morning'),
      night: mapSteps(routineRaw.night, 'n', 'night'),
      routineNote: plainText(routineRaw.routineNote || ''),
    };
  }
  var formulaItems = [];
  if (routineRaw) {
    if (routineRaw.formulaCore) formulaItems.push({ label: '护肤公式', icon: 'flask-conical', value: plainText(routineRaw.formulaCore) });
    if (routineRaw.note) formulaItems.push({ label: '注意', icon: 'alert-triangle', value: plainText(routineRaw.note) });
    if (routineRaw.onlyOneSet) formulaItems.push({ label: '极简组合', icon: 'layers', value: plainText(routineRaw.onlyOneSet) });
  }
  var routineFallback = issues.filter(function (issue) {
    return issue.skincarePlanLines.length > 0;
  }).map(function (issue) {
    return { title: issue.title, text: issue.skincarePlanLines.join('') };
  });

  var zonesRaw = Array.isArray(view.zones) ? view.zones : [];
  var zoneByKey = {};
  zonesRaw.forEach(function (z) {
    var scoreMap = {};
    (Array.isArray(z.scores) ? z.scores : []).forEach(function (s) {
      if (s && typeof s.value === 'number') scoreMap[s.key] = s.value;
    });
    zoneByKey[z.key] = {
      key: z.key,
      condition: plainText(z.condition || ''),
      advice: plainText(z.advice || ''),
      needsAttention: !!z.needsAttention,
      scoreMap: scoreMap,
      scores: Array.isArray(z.scores) ? z.scores : [],
    };
  });
  var zoneAvg = function (scoreMap) {
    var keys = Object.keys(scoreMap);
    if (keys.length === 0) return null;
    var sum = 0;
    keys.forEach(function (key) { sum += scoreMap[key]; });
    return Math.round(sum / keys.length);
  };
  var zonesAreSimilar = function (left, right) {
    if (!left || !right) return false;
    var keys = Object.keys(left.scoreMap).filter(function (key) {
      return typeof right.scoreMap[key] === 'number';
    });
    if (keys.length < 3) return false;
    return keys.every(function (key) { return Math.abs(left.scoreMap[key] - right.scoreMap[key]) <= 5; });
  };
  var mergeZone = function (left, right) {
    var merged = {};
    Object.keys(left.scoreMap).forEach(function (key) {
      if (typeof right.scoreMap[key] === 'number') {
        merged[key] = Math.round((left.scoreMap[key] + right.scoreMap[key]) / 2);
      } else {
        merged[key] = left.scoreMap[key];
      }
    });
    return merged;
  };
  var leftCheek = zoneByKey.leftCheek || null;
  var rightCheek = zoneByKey.rightCheek || null;
  var cheeksMerged = zonesAreSimilar(leftCheek, rightCheek);
  var cheekScore = null;
  if (cheeksMerged) {
    cheekScore = zoneAvg(leftCheek ? leftCheek.scoreMap : {});
  } else {
    var vals = [zoneAvg(leftCheek ? leftCheek.scoreMap : {}), zoneAvg(rightCheek ? rightCheek.scoreMap : {})]
      .filter(function (v) { return v !== null; });
    if (vals.length) cheekScore = Math.round(vals.reduce(function (a, b) { return a + b; }, 0) / vals.length);
  }
  var regionScores = [];
  [
    { key: 'forehead', label: '额头', value: zoneAvg(zoneByKey.forehead ? zoneByKey.forehead.scoreMap : {}) },
    { key: 'cheeks', label: '两颊', value: cheekScore },
    { key: 'eyeArea', label: '眼周', value: zoneAvg(zoneByKey.eyeArea ? zoneByKey.eyeArea.scoreMap : {}) },
    { key: 'jawline', label: '下颌', value: zoneAvg(zoneByKey.jawline ? zoneByKey.jawline.scoreMap : {}) },
    { key: 'tZone', label: 'T区', value: zoneAvg(zoneByKey.tZone ? zoneByKey.tZone.scoreMap : {}) },
  ].forEach(function (item) {
    if (item.value === null) return;
    var band = scoreUtil.getScoreBand(item.value);
    regionScores.push({
      key: item.key,
      label: item.label,
      score: item.value,
      bandLabel: band ? band.label : '',
      bandStyle: scoreUtil.bandStyle(band),
    });
  });

  var conditionSeverityLabel = function (severity) {
    return scoreUtil.severityLabel(severity);
  };
  var conditions = (Array.isArray(view.conditions) ? view.conditions : []).map(function (c, index) {
    return {
      key: plainText(c.condition || '') + '|' + plainText(c.area || '') + '|' + index,
      condition: plainText(c.condition || ''),
      severityLabel: c.severityLabel || conditionSeverityLabel(c.severity),
      severityClass: scoreUtil.severityClass(c.severity),
      description: plainText(c.description || ''),
    };
  });

  var zoneEntries = [];
  zonesRaw.forEach(function (z) {
    var key = z.key;
    if (key === 'rightCheek' && cheeksMerged) return;
    var zone = zoneByKey[key];
    if (!zone) return;
    var merged = key === 'leftCheek' && cheeksMerged && rightCheek;
    var scoreMap = merged ? mergeZone(leftCheek, rightCheek) : zone.scoreMap;
    var label = merged ? '两颊' : (ZONE_NAMES[key] || z.label || key);
    var scoreKeys = Object.keys(scoreMap);
    var attentionCount = scoreKeys.filter(function (k) { return scoreMap[k] < scoreUtil.ATTENTION_SCORE_THRESHOLD; }).length;
    var needs = zone.needsAttention || !!zone.condition || attentionCount > 0;
    if (!needs) return;
    var tileLabels = {};
    zone.scores.forEach(function (s) { tileLabels[s.key] = s.label; });
    if (merged) {
      leftCheek.scores.forEach(function (s) { tileLabels[s.key] = s.label; });
    }
    var tiles = Object.keys(scoreMap).map(function (k) {
      var value = scoreMap[k];
      return {
        key: k,
        label: ZONE_TILE_LABELS[k] || tileLabels[k] || k,
        value: Math.round(value),
        attention: value < scoreUtil.ATTENTION_SCORE_THRESHOLD,
      };
    }).sort(function (a, b) {
      return (Number(b.attention) - Number(a.attention)) || (b.value - a.value);
    });
    zoneEntries.push({
      key: key,
      label: label,
      condition: zone.condition,
      advice: zone.advice,
      attentionCount: attentionCount,
      tiles: tiles,
    });
  });

  var rawSafety = view.safety || null;
  var safety = null;
  if (rawSafety) {
    var safetyList = function (value) {
      return (Array.isArray(value) ? value : []).map(plainText).filter(Boolean);
    };
    var actives = safetyList(rawSafety.actives);
    var conflicts = safetyList(rawSafety.conflicts);
    var excluded = safetyList(rawSafety.excluded);
    var doctorItems = safetyList(rawSafety.whenToSeeDoctor);
    var patchTest = plainText(rawSafety.patchTest || '');
    var sunProtection = plainText(rawSafety.sunProtection || '');
    var hasSafetyNotes = excluded.length > 0 || actives.length > 0 || conflicts.length > 0 ||
      !!patchTest || !!sunProtection || doctorItems.length > 0;
    if (hasSafetyNotes) {
      var summaryParts = [];
      if (excluded.length > 0) summaryParts.push('已避开 ' + excluded.length + ' 项风险成分');
      if (actives.length > 0) summaryParts.push(actives.length + ' 项活性成分');
      if (conflicts.length > 0) summaryParts.push(conflicts.length + ' 条叠加禁忌');
      if (summaryParts.length === 0) {
        if (patchTest) summaryParts.push('斑贴测试');
        if (sunProtection) summaryParts.push('防晒建议');
        if (doctorItems.length > 0) summaryParts.push('就医边界');
      }
      safety = {
        excluded: excluded,
        excludedText: excluded.join('、'),
        actives: actives,
        conflicts: conflicts,
        patchTest: patchTest,
        sunProtection: sunProtection,
        doctorItems: doctorItems,
        activeCount: actives.length,
        conflictCount: conflicts.length,
        excludedCount: excluded.length,
        doctorCount: doctorItems.length,
        summaryText: summaryParts.join(' · '),
      };
    }
  }

  var next = view.next && typeof view.next === 'object' ? view.next : null;
  var retestFocus = next && Array.isArray(next.retestFocus) ? next.retestFocus.filter(Boolean) : [];
  var retestFocusText = retestFocus.join('、');

  var strengthsList = Array.isArray(view.summary && view.summary.strengths)
    ? view.summary.strengths.map(plainText).filter(Boolean)
    : [];
  var strengthItems = strengthsList.map(function (strength) {
    return { key: strength, title: '', text: strength };
  });
  if (strengthItems.length === 0) {
    var fallbackStrength = personaUtil.getFallbackStrength(personaKey);
    if (fallbackStrength) {
      strengthItems = [{
        key: 'fallback',
        title: fallbackStrength.title + '。',
        text: fallbackStrength.content,
      }];
    }
  }

  var level = '';
  var user = auth.getUser() || {};
  if (user && user.membershipLevel) level = normalizeMembershipLevel(user.membershipLevel);
  var hasAdvisorAccess = !!level && !!ADVISOR_LEVELS[level];
  var service = ADVISOR_SERVICE[level] || ADVISOR_SERVICE.SILVER;
  var advisor = {
    hasAccess: hasAdvisorAccess,
    levelLabel: VIP_LABELS[level] || '普通会员',
    pillText: hasAdvisorAccess ? ((VIP_LABELS[level] || '会员') + ' · 已解锁') : ('当前等级 · ' + (VIP_LABELS[level] || '普通会员')),
    title: service.title,
    desc: service.desc,
    perks: service.perks || [],
    showUpgrade: !hasAdvisorAccess,
  };

  return {
    viewMeta: meta,
    personaKey: personaKey,
    personaName: faction.name,
    personaIntro: personaUtil.firstSentence(faction.intro),
    gender: gender,
    characterImage: personaUtil.getCharacterImage(personaKey, gender),
    accentBg: accent.bg,
    accentShadow: accent.shadow,
    analyzedAt: analyzedAt,
    dateText: dateText,
    overallScore: overallScore,
    scoreText: overallScore !== null ? String(Math.round(overallScore)) : '—',
    scoreBandLabel: scoreBand ? scoreBand.label : '',
    scoreBandStyle: scoreUtil.bandStyle(scoreBand),
    skinAge: typeof meta.skinAge === 'number' ? meta.skinAge : null,
    skinAgeText: typeof meta.skinAge === 'number' ? String(meta.skinAge) : '—',
    skinAgeRangeText: skinAgeRange,
    skinTypeLabel: plainText(meta.skinTypeLabel || ''),
    skinTypeParts: plainText(meta.skinTypeLabel || '').split(' · ').filter(Boolean),
    skinStateLabel: (function () {
      var map = {
        bare: '纯素颜',
        sunscreen: '只涂了防晒',
        washed: '刚洗完脸（未护肤）',
        light_makeup: '带淡妆',
        heavy_makeup: '带浓妆',
      };
      return map[meta.skinState] || '';
    })(),
    makeupWarning: meta.skinState === 'light_makeup' || meta.skinState === 'heavy_makeup'
      ? '本次为带妆拍摄，色斑、泛红、肤色类结论仅供参考；如需更准确的判断，建议素颜自然光下复测。'
      : '',
    dataSource: meta.dataSource || '',
    dataSourceLabel: dataSourceLabel,
    coverageText: coverageText,
    legacy: !!view.legacy,
    legacyDetails: (view.legacyDetails && Array.isArray(view.legacyDetails.details) ? view.legacyDetails.details : [])
      .map(plainText).filter(Boolean),
    legacyTips: (view.legacyDetails && Array.isArray(view.legacyDetails.lifestyleTips) ? view.legacyDetails.lifestyleTips : [])
      .map(plainText).filter(Boolean),
    expiresAt: meta.expiresAt || '',
    expired: !!(meta.expiresAt && new Date(meta.expiresAt).getTime() < Date.now()),
    validationMessage: plainText(meta.validationMessage || ''),
    overviewText: overviewText,
    topIssue: topIssue,
    nextStepText: nextStepText,
    nextStepProducts: nextStepProducts,
    totalProducts: products.length,
    hasMoreProducts: products.length > nextStepProducts.length,
    concernsLabel: topIssue ? topIssue.title : '',
    dimensionRows: dimensionRows,
    dimensionRowsAll: dimensionRowsAll,
    radarData: radarData,
    scoreDirectionHint: scoreDirectionHint,
    regionScores: regionScores,
    conditions: conditions,
    zoneEntries: zoneEntries,
    issues: issues,
    strengthsList: strengthsList,
    strengthItems: strengthItems,
    routine: routine,
    formulaItems: formulaItems,
    routineFallback: routineFallback,
    routineNote: routine && routine.routineNote ? routine.routineNote : '',
    retestFocusText: retestFocusText,
    products: products,
    safety: safety,
    advisor: advisor,
    membershipLevel: level,
  };
}

function buildComparison(prev, computed) {
  if (!prev) return null;
  var prevAt = prev.completedAt || prev.analyzedAt || prev.at || '';
  var prevDate = formatDate(prevAt);
  var gapDays = null;
  if (prevAt && computed.analyzedAt) {
    var s = new Date(prevAt).getTime();
    var e = new Date(computed.analyzedAt).getTime();
    if (isFinite(s) && isFinite(e) && e >= s) {
      var days = Math.floor((e - s) / 86400000);
      if (days > 0) gapDays = days;
    }
  }
  var subtitle = gapDays !== null && prevDate
    ? ('距上次测肤 ' + gapDays + ' 天 · ' + prevDate)
    : (prevDate ? ('上次测肤 · ' + prevDate) : '与上次测肤对比');
  var prevPersona = prev.persona
    ? (personaUtil.FACTIONS[prev.persona] ? personaUtil.getFactionName(prev.persona) : '未知肤质')
    : '—';
  var curPersona = computed.personaName || '—';

  var deltaMetric = function (label, icon, prevValue, curValue, unit, noise, goodWhenNegative) {
    var metric = {
      label: label,
      icon: icon,
      isText: false,
      deltaValue: '—',
      deltaUnit: '',
      deltaClass: 'delta-flat',
      hasDetail: false,
      prevText: '',
      curText: '',
      detailText: '',
    };
    if (typeof prevValue !== 'number' || typeof curValue !== 'number') return metric;
    var raw = Math.round(curValue - prevValue);
    if (Math.abs(raw) < noise) {
      metric.deltaValue = raw === 0 ? '持平' : '基本持平';
      metric.deltaClass = 'delta-flat';
    } else {
      var good = goodWhenNegative ? raw < 0 : raw > 0;
      metric.deltaValue = raw > 0 ? '+' + raw : String(raw);
      metric.deltaUnit = unit;
      metric.deltaClass = good ? 'delta-good' : 'delta-bad';
    }
    metric.hasDetail = true;
    metric.prevText = Math.round(prevValue) + unit;
    metric.curText = Math.round(curValue) + unit;
    return metric;
  };

  var prevDimMap = {};
  if (Array.isArray(prev.dimensions)) {
    prev.dimensions.forEach(function (d) {
      if (d && d.key) prevDimMap[d.key] = d;
    });
  } else if (prev.dimensions && typeof prev.dimensions === 'object') {
    ['waterOil', 'sensitivity', 'skinTone'].forEach(function (key) {
      if (typeof prev.dimensions[key] === 'number') {
        prevDimMap[key] = { key: key, score: prev.dimensions[key] };
      }
    });
  }
  var curDimMap = {};
  (Array.isArray(computed.dimensionRowsAll) ? computed.dimensionRowsAll : []).forEach(function (row) {
    if (row && row.key) curDimMap[row.key] = row;
  });
  var dimScore = function (map, key) {
    var item = map[key];
    return item && typeof item.score === 'number' ? item.score : null;
  };
  var hasDimHistory = ['waterOil', 'sensitivity', 'skinTone'].some(function (key) {
    return typeof dimScore(prevDimMap, key) === 'number';
  });
  /** @type {any[]} */
  var metrics;
  if (hasDimHistory) {
    metrics = [
      deltaMetric('水油状态', 'droplets-charcoal', dimScore(prevDimMap, 'waterOil'), dimScore(curDimMap, 'waterOil'), '分', scoreUtil.SCORE_NOISE_THRESHOLD, false),
      deltaMetric('肌肤屏障', 'shield', dimScore(prevDimMap, 'sensitivity'), dimScore(curDimMap, 'sensitivity'), '分', scoreUtil.SCORE_NOISE_THRESHOLD, false),
      deltaMetric('肤色表现', 'palette-charcoal', dimScore(prevDimMap, 'skinTone'), dimScore(curDimMap, 'skinTone'), '分', scoreUtil.SCORE_NOISE_THRESHOLD, false),
    ];
  } else {
    metrics = [
      deltaMetric('综合评分', 'gauge', prev.overallScore, computed.overallScore, '分', scoreUtil.SCORE_NOISE_THRESHOLD, false),
      deltaMetric('肌肤年龄', 'hourglass', prev.skinAge, computed.skinAge, '岁', scoreUtil.SKIN_AGE_NOISE_THRESHOLD, true),
      {
        label: '肤质类型',
        icon: 'layers',
        isText: true,
        deltaText: curPersona,
        deltaClass: 'delta-text',
        detailText: prevPersona,
        hasDetail: true,
      },
    ];
  }
  return { subtitle: subtitle, metrics: metrics };
}

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    contentTop: 64,
    loading: true,
    notLoggedIn: false,
    loadError: '',
    view: 'cover',
    sessionId: '',
    ticketScale: 0.626,
    ticketHeight: 546,
    ticket: null,
    characterFailed: false,
    percentile: null,
    percentileReady: false,
    percentileFailed: false,
    percentileLoading: false,
    percentileText: '—',
    percentileWidth: 2,
    posterLoading: false,
    posterError: '',
    tabs: [],
    activeTab: 'conclusion',
    panelTitle: '结论与评分',
    isStuck: false,
    backTopVisible: false,
    report: null,
    expandedDim: '',
    expandedIssue: 0,
    issueDetailTab: 'plan',
    expandedUsage: {},
    summaryExpanded: { overview: false, topIssue: false, nextStep: false },
    summaryOverflow: { overview: false, topIssue: false, nextStep: false },
    safetyOpen: false,
    validationDismissed: false,
    comparison: null,
    detailOpen: false,
    detailProduct: null,
    detailImageIndex: 0,
    feedbackOptions: FEEDBACK_OPTIONS,
    feedbackVerdict: '',
    feedbackPending: false,
    feedbackPendingVerdict: '',
    reasonOpen: false,
    reasonOptions: REASON_OPTIONS,
    reasonSelected: '',
    reasonNote: '',
    reasonSubmitting: false,
    keyboardOffset: 0,
    retestChecking: false,
    showRetestConfirm: false,
    showGenderMismatch: false,
    genderMismatchDetected: '',
    genderMismatchChosen: '',
    genderMismatchFreeRetryUsed: false,
    personaKey: 'guardian',
    showGift: false,
    giftSteps: GIFT_STEPS,
    giftSheetBodyHeight: 0,
    sheetDragY: 0,
    sheetDragging: false,
    stubOrigin: '403px 0px',
    stubRotate: 0,
    stubTx: 0,
    stubTy: 0,
    stubOpacity: 1,
    stubDragging: false,
    stubTorn: false,
  },

  onLoad: function (options) {
    this._unloaded = false;
    this._view = null;
    this._computed = null;
    this._percentileRequested = false;
    this._radarPoints = [];
    this._radarRect = null;
    this._retestChecking = false;
    this._retesting = false;
    this._pageScrollTop = 0;
    this._tabsStuckAt = null;
    this._tabScrollPositions = {};
    this._autoExpandedDim = false;
    this._stubTouch = null;
    this._ticketStage = null;
    this._lastStubMoveAt = 0;
    var info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    var width = (info && info.windowWidth) || 375;
    this._windowWidth = width;
    var metrics = navMetrics.getNavMetrics();
    var scale = Math.min((width - 112) / 420, 336 / 420);
    if (!(scale > 0)) scale = 0.626;
    scale = Math.round(clamp01(scale, 0.45, 0.8) * 1000) / 1000;
    this._gender = 'female';
    var sessionId = (options && options.sessionId) || wx.getStorageSync(KEYS.LATEST_SESSION) || '';
    var initialView = options && options.view === 'report' ? 'report' : 'cover';
    this.setData({
      sessionId: sessionId,
      contentTop: metrics.headerHeight,
      ticketScale: scale,
      ticketHeight: Math.ceil(872 * scale),
      view: initialView,
    });

    if (!auth.isLoggedIn()) {
      this.setData({ loading: false, notLoggedIn: true });
      return;
    }
    if (!sessionId) {
      this.setData({ loading: false, loadError: '缺少报告参数' });
      return;
    }
    this.loadReport(sessionId);
  },

  onReady: function () {
    if (!this.data.report) return;
    if (this.data.view === 'cover') this._measureTicketStage();
    else if (this.data.view === 'report') this._measureTabsStuckAt();
  },

  onShow: function () {
    if (this.data.notLoggedIn) {
      if (!auth.isLoggedIn()) return;
      this.setData({ notLoggedIn: false, loading: true, loadError: '' });
      var sessionId = this.data.sessionId || wx.getStorageSync(KEYS.LATEST_SESSION) || '';
      if (!sessionId) {
        this.setData({ loading: false, loadError: '缺少报告参数' });
        return;
      }
      this.setData({ sessionId: sessionId });
      this.loadReport(sessionId);
      return;
    }
    if (this.data.view === 'cover' && this.data.report) {
      var self = this;
      setTimeout(function () {
        if (!self._unloaded) self._measureTicketStage();
      }, 60);
    }
  },

  onRetryLoad: function () {
    if (!this.data.sessionId) return;
    this.setData({ loading: true, loadError: '' });
    this.loadReport(this.data.sessionId);
  },

  loadReport: function (sessionId) {
    var cachedView = reportView.getCachedView(sessionId);
    if (cachedView) {
      this.renderView(cachedView, true);
      return;
    }
    this.fetchView(sessionId);
  },

  fetchView: function (sessionId) {
    var self = this;
    reportView.fetchView(sessionId).then(function (view) {
      if (self._unloaded) return;
      self.renderView(view, false);
    }).catch(function (err) {
      if (self._unloaded) return;
      if (err && err.statusCode === 404) {
        reportView.clearCachedView(sessionId);
        self.setData({ loading: false, loadError: '报告已归档或不存在' });
        return;
      }
      self.setData({
        loading: false,
        loadError: (err && err.message) || '报告加载失败，请稍后重试',
      });
    });
  },

  renderView: function (view, fromCache) {
    var self = this;
    var genderOverride = '';
    try {
      var latestSession = wx.getStorageSync(KEYS.LATEST_SESSION) || '';
      var lastGender = wx.getStorageSync(KEYS.LAST_GENDER) || '';
      if (self.data.sessionId && self.data.sessionId === latestSession &&
          (lastGender === 'male' || lastGender === 'female')) {
        genderOverride = lastGender;
      }
    } catch (e) {}
    var win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    var winWidth = (win && win.windowWidth) || self._windowWidth || 375;
    var computed = buildComputed(view, genderOverride);
    var tabs = buildTabs(computed);
    var savedTab = rememberedTab(self.data.sessionId);
    var activeTab = savedTab && tabLabelFor(tabs, savedTab) ? savedTab : 'conclusion';
    var summaryOverflow = estimateSummaryOverflow(computed, winWidth);
    var validationDismissed = false;
    try {
      validationDismissed = wx.getStorageSync(VALIDATION_DISMISS_PREFIX + self.data.sessionId) === true;
    } catch (e) {}
    self._view = view;
    self._computed = computed;
    self._gender = computed.gender;
    self._tabScrollPositions = {};
    self._autoExpandedDim = false;
    self._tabsStuckAt = null;
    var analyzedAtText = util.formatTime(computed.analyzedAt);
    var ticket = {
      personaKey: computed.personaKey,
      personaName: computed.personaName,
      intro: computed.personaIntro,
      image: computed.characterImage,
      accentBg: computed.accentBg,
      accentShadow: computed.accentShadow,
      scoreText: computed.scoreText,
      year: new Date().getFullYear(),
      qrUrl: config.ADVISORY_BASE_URL + '/mp-assets/icons/qr-home.png',
      eyebrowUrl: config.ADVISORY_BASE_URL + '/images/jzp-eyebrow.png',
      analyzedAtText: analyzedAtText,
    };
    self.setData({
      loading: false,
      loadError: '',
      report: computed,
      personaKey: computed.personaKey,
      characterFailed: false,
      ticket: ticket,
      tabs: tabs,
      activeTab: activeTab,
      panelTitle: tabLabelFor(tabs, activeTab),
      percentile: null,
      percentileReady: false,
      percentileFailed: false,
      percentileLoading: typeof computed.overallScore === 'number',
      percentileText: '—',
      percentileWidth: 2,
      comparison: null,
      expandedDim: '',
      expandedIssue: computed.issues.length > 0 ? 0 : -1,
      issueDetailTab: 'plan',
      expandedUsage: {},
      summaryExpanded: { overview: false, topIssue: false, nextStep: false },
      summaryOverflow: summaryOverflow,
      safetyOpen: false,
      validationDismissed: validationDismissed,
      detailOpen: false,
      detailProduct: null,
      detailImageIndex: 0,
      isStuck: false,
      backTopVisible: false,
      posterError: '',
      feedbackVerdict: self.loadFeedbackVerdict(self.data.sessionId),
      feedbackPending: false,
      feedbackPendingVerdict: '',
      stubOrigin: '403px 0px',
      stubRotate: 0,
      stubTx: 0,
      stubTy: 0,
      stubOpacity: 1,
      stubDragging: false,
      stubTorn: false,
    }, function () {
      if (self.data.view === 'report') {
        self._measureTabsStuckAt();
        if (activeTab === 'evidence') self.enterEvidence();
      } else {
        self._measureTicketStage();
      }
    });
    if (!self._viewTracked) {
      self._viewTracked = true;
      analytics.track('result_view', {
        reportVersion: view.meta && view.meta.reportVersion,
        narrativeSource: view.meta && view.meta.narrativeSource,
      }, self.data.sessionId);
    }
    self.fetchPercentile(computed.overallScore);
    self.fetchPreviousSummary(computed);
    self.refreshMembership();
    self.checkGenderMismatch();
    if (!fromCache) {
      // 缓存写入由 reportView.fetchView 完成
    }
  },

  refreshMembership: function () {
    var self = this;
    account.fetchProfile().then(function (profile) {
      if (self._unloaded || !profile) return;
      var computed = self._computed;
      if (!computed) return;
      var level = normalizeMembershipLevel(profile.membershipLevel || '');
      if (!level || level === computed.membershipLevel) return;
      account.updateLocalUser({ membershipLevel: level });
      var hasAccess = !!ADVISOR_LEVELS[level];
      var service = ADVISOR_SERVICE[level] || ADVISOR_SERVICE.SILVER;
      computed.membershipLevel = level;
      computed.advisor = {
        hasAccess: hasAccess,
        levelLabel: VIP_LABELS[level] || '普通会员',
        pillText: hasAccess ? ((VIP_LABELS[level] || '会员') + ' · 已解锁') : ('当前等级 · ' + (VIP_LABELS[level] || '普通会员')),
        title: service.title,
        desc: service.desc,
        perks: service.perks || [],
        showUpgrade: !hasAccess,
      };
      self.setData({ 'report.advisor': computed.advisor });
    }).catch(function () {});
  },

  fetchPercentile: function (score) {
    var self = this;
    if (typeof score !== 'number' || !isFinite(score)) {
      self.setData({ percentileReady: true, percentileFailed: true, percentileLoading: false });
      return;
    }
    // 先用与 H5 一致的种子分布兜底，接口成功后再覆盖；失败不显示「—」也不阻塞分享
    self._applyPercentile(percentileUtil.fallbackPercentileForScore(score));
    self.setData({ percentileLoading: true });
    var seq = (self._percentileSeq || 0) + 1;
    self._percentileSeq = seq;
    request({
      base: 'advisory',
      url: '/api/advisor/score-percentile?score=' + encodeURIComponent(Math.round(score)),
      method: 'GET',
      showError: false,
      timeout: 8000,
    }).then(function (res) {
      if (self._unloaded || seq !== self._percentileSeq) return;
      var percentile = res && typeof res.percentile === 'number'
        ? percentileUtil.normalizePercentile(Math.round(res.percentile), score)
        : percentileUtil.fallbackPercentileForScore(score);
      self._applyPercentile(percentile);
      self.setData({ percentileLoading: false });
    }).catch(function () {
      if (self._unloaded || seq !== self._percentileSeq) return;
      self.setData({ percentileReady: true, percentileFailed: false, percentileLoading: false });
    });
  },

  _applyPercentile: function (percentile) {
    var self = this;
    var percentage = Math.round(clamp01(percentile, 0, 100));
    self.setData({
      percentile: percentage,
      percentileReady: true,
      percentileFailed: false,
      percentileText: percentage + '%',
      percentileWidth: Math.max(2, Math.min(100, percentage)),
      'ticket.percentileText': percentage + '%',
      'ticket.percentileWidth': Math.max(2, Math.min(100, percentage)),
    });
    var computed = self._computed || {};
    computed.percentile = percentage;
  },

  fetchPreviousSummary: function (computed) {
    var self = this;
    if (!computed || !computed.analyzedAt) return;
    var url = '/api/advisor/reports/previous-summary?before=' + encodeURIComponent(computed.analyzedAt);
    if (self.data.sessionId) url += '&exclude=' + encodeURIComponent(self.data.sessionId);
    request({
      base: 'advisory',
      url: url,
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (self._unloaded || self._computed !== computed) return;
      var summary = res && res.summary;
      if (!summary) return;
      var prev = {
        completedAt: summary.at || summary.completedAt,
        at: summary.at || summary.completedAt,
        persona: summary.persona,
        overallScore: summary.score,
        skinAge: summary.skinAge,
        dimensions: summary.dimensions || null,
        sessionId: summary.sessionId,
      };
      var comparison = buildComparison(prev, computed);
      if (comparison) self.setData({ comparison: comparison });
    }).catch(function () {
      if (self._unloaded || self._computed !== computed) return;
      self.fetchPreviousSummaryLegacy(computed);
    });
  },

  fetchPreviousSummaryLegacy: function (computed) {
    var self = this;
    if (!computed || !computed.analyzedAt) return;
    request({
      base: 'advisory',
      url: '/api/advisor/history?limit=1&lite=1&view=1&before=' + encodeURIComponent(computed.analyzedAt),
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (self._unloaded || self._computed !== computed) return;
      var history = (res && res.history) || [];
      var item = history[0];
      var prevView = item && (item.view || null);
      if (!prevView) return;
      var prevSessionId = item.sessionId || prevView.sessionId || '';
      if (!prevSessionId) {
        var fallbackComparison = buildComparison(prevView, computed);
        if (fallbackComparison) self.setData({ comparison: fallbackComparison });
        return;
      }
      // 摘要卡不含三维度分数：不写缓存地拉取上一份 ReportView，用于水油/屏障/肤色趋势对比
      reportView.fetchView(prevSessionId, { cache: false }).then(function (fullView) {
        if (self._unloaded || self._computed !== computed) return;
        var merged = Object.assign({}, prevView, {
          dimensions: fullView && Array.isArray(fullView.dimensions) ? fullView.dimensions : [],
        });
        var comparison = buildComparison(merged, computed);
        if (comparison) self.setData({ comparison: comparison });
      }).catch(function () {
        if (self._unloaded || self._computed !== computed) return;
        var comparison = buildComparison(prevView, computed);
        if (comparison) self.setData({ comparison: comparison });
      });
    }).catch(function () {});
  },

  checkGenderMismatch: function () {
    var self = this;
    var sessionId = self.data.sessionId;
    if (!sessionId || self._genderMismatchChecked === sessionId) return;
    var latestSession = '';
    var lastGender = '';
    var acked = '';
    try {
      latestSession = wx.getStorageSync(KEYS.LATEST_SESSION) || '';
      lastGender = wx.getStorageSync(KEYS.LAST_GENDER) || '';
      acked = wx.getStorageSync(KEYS.GENDER_MISMATCH_ACK) || '';
    } catch (e) {}
    if (!latestSession || sessionId !== latestSession) return;
    if (lastGender !== 'male' && lastGender !== 'female') return;
    if (acked && acked === sessionId) return;
    self._genderMismatchChecked = sessionId;
    request({
      base: 'advisory',
      url: '/api/advisor/session/status?sessionId=' + encodeURIComponent(sessionId),
      method: 'GET',
      timeout: 10000,
      showError: false,
    }).then(function (res) {
      if (self._unloaded || self.data.sessionId !== sessionId) return;
      var raw = (res && res.rawResult) || null;
      var face = raw && raw.faceAnalysis ? raw.faceAnalysis : null;
      if (!face) return;
      var genderField = face.gender;
      var detected = '';
      var confidence = 1;
      if (typeof genderField === 'string') {
        detected = genderField;
      } else if (genderField && typeof genderField === 'object') {
        if (typeof genderField.value === 'string') detected = genderField.value;
        if (typeof genderField.confidence === 'number') {
          confidence = genderField.confidence > 1 ? genderField.confidence / 100 : genderField.confidence;
        }
      }
      if ((detected !== 'male' && detected !== 'female') || detected === lastGender) return;
      if (!(confidence > 0.85)) return;
      self.setData({
        showGenderMismatch: true,
        genderMismatchDetected: detected,
        genderMismatchChosen: lastGender,
        genderMismatchFreeRetryUsed: !!raw.freeRetryUsed,
      });
    }).catch(function () {});
  },

  acknowledgeGenderMismatch: function () {
    try { wx.setStorageSync(KEYS.GENDER_MISMATCH_ACK, this.data.sessionId); } catch (e) {}
  },

  onGenderMismatchRetry: function () {
    var sessionId = this.data.sessionId;
    if (!sessionId) return;
    if (this.data.genderMismatchFreeRetryUsed) {
      this.onGenderMismatchContinue();
      return;
    }
    this.acknowledgeGenderMismatch();
    try {
      wx.setStorageSync(KEYS.FREE_RETRY_SESSION_ID, sessionId);
      wx.setStorageSync(KEYS.FREE_RETRY, 'true');
      wx.removeStorageSync(KEYS.ANSWERS);
      wx.removeStorageSync(KEYS.ANSWERS_SAVED_AT);
      wx.removeStorageSync(KEYS.ANSWERS_STEP);
      // 保留 SKIN_STATE：免费重试复用上一次素颜/妆容状态，避免 analyze 丢失皮肤状态上下文
      wx.removeStorageSync(KEYS.PENDING_ANALYSIS);
      wx.removeStorageSync(KEYS.FACE_IMAGE_PATH);
      wx.removeStorageSync(KEYS.FACE_IMAGE_SIDE_PATHS);
      wx.removeStorageSync(KEYS.FACE_ERROR);
      wx.removeStorageSync(KEYS.LAST_GENDER);
    } catch (e) {}
    this.setData({ showGenderMismatch: false });
    wx.navigateTo({
      url: '/pages/questionnaire/questionnaire',
      fail: function () {
        wx.reLaunch({ url: '/pages/questionnaire/questionnaire' });
      },
    });
  },

  onGenderMismatchPrimary: function () {
    if (this.data.genderMismatchFreeRetryUsed) {
      this.onGenderMismatchContinue();
      return;
    }
    this.onGenderMismatchRetry();
  },

  onGenderMismatchContinue: function () {
    this.acknowledgeGenderMismatch();
    try {
      wx.removeStorageSync(KEYS.FREE_RETRY);
      wx.removeStorageSync(KEYS.FREE_RETRY_SESSION_ID);
    } catch (e) {}
    this.setData({ showGenderMismatch: false });
  },

  // --------------------------------------------------------------------------
  // 封面 / 报告切换
  // --------------------------------------------------------------------------

  onOpenReport: function () {
    var self = this;
    self._tabScrollPositions = {};
    self.setData({ view: 'report', isStuck: false, backTopVisible: false, detailOpen: false }, function () {
      self._pageScrollTop = 0;
      wx.pageScrollTo({ scrollTop: 0, duration: 0 });
      self._measureTabsStuckAt();
      if (self.data.activeTab === 'evidence') self.enterEvidence();
    });
    analytics.track('result_flip', { to: 'report' }, self.data.sessionId);
  },

  onCharacterError: function () {
    var ticket = this.data.ticket;
    if (!ticket) return;
    var fallback = config.ADVISORY_BASE_URL + '/images/character/combination/combination_female.webp';
    if (ticket.image !== fallback) {
      this.setData({ 'ticket.image': fallback });
    } else {
      this.setData({ characterFailed: true });
    }
  },

  onBackToCertificate: function () {
    var self = this;
    self.setData({ view: 'cover', isStuck: false, backTopVisible: false }, function () {
      self._pageScrollTop = 0;
      wx.pageScrollTo({ scrollTop: 0, duration: 0 });
      self._resetStub();
      self._measureTicketStage();
    });
    analytics.track('result_flip', { to: 'cover' }, self.data.sessionId);
  },

  _measureTicketStage: function () {
    var self = this;
    if (self.data.view !== 'cover') return;
    var query = wx.createSelectorQuery().in(self);
    query.select('.rs-ticket').boundingClientRect();
    query.selectViewport().scrollOffset();
    query.exec(function (res) {
      var rect = res && res[0];
      var offset = res && res[1];
      if (!rect) return;
      self._ticketStage = {
        left: Number(rect.left) || 0,
        top: (Number(rect.top) || 0) + ((offset && Number(offset.scrollTop)) || 0),
        width: Number(rect.width) || 0,
      };
    });
  },

  _stubPointFromTouch: function (touch) {
    var stage = this._ticketStage;
    if (!stage || !(stage.width > 0)) return null;
    var scale = stage.width / 420;
    if (!(scale > 0)) return null;
    var pageX = typeof touch.pageX === 'number' ? touch.pageX : touch.clientX;
    var pageY = typeof touch.pageY === 'number' ? touch.pageY : touch.clientY;
    if (typeof pageX !== 'number' || typeof pageY !== 'number') return null;
    return {
      x: (pageX - stage.left) / scale,
      y: (pageY - stage.top) / scale,
    };
  },

  onStubTouchStart: function (e) {
    if (this.data.view !== 'cover' || this.data.stubTorn) return;
    var touch = e && e.touches && e.touches[0];
    if (!touch) return;
    if (!this._ticketStage || !this._ticketStage.width) this._measureTicketStage();
    var point = this._stubPointFromTouch(touch);
    if (!point || point.y < 672) return;
    var onLeftHalf = point.x < 210;
    var hingeX = onLeftHalf ? 403 : 17;
    var sign = onLeftHalf ? -1 : 1;
    this._stubTouch = {
      startX: point.x,
      startY: point.y,
      hingeX: hingeX,
      hingeY: 672,
      sign: sign,
      a0: Math.atan2(point.y - 672, point.x - hingeX),
      moved: false,
      torn: false,
    };
    this._lastStubMoveAt = 0;
    this.setData({
      stubOrigin: hingeX + 'px 0px',
      stubDragging: true,
      stubTorn: false,
      stubRotate: 0,
      stubTx: 0,
      stubTy: 0,
      stubOpacity: 1,
    });
  },

  onStubTouchMove: function (e) {
    var state = this._stubTouch;
    if (!state || this.data.view !== 'cover') return;
    var touch = e && e.touches && e.touches[0];
    if (!touch) return;
    var point = this._stubPointFromTouch(touch);
    if (!point) return;
    var now = Date.now();
    if (now - (this._lastStubMoveAt || 0) < 16) return;
    this._lastStubMoveAt = now;
    var dxFromStart = point.x - state.startX;
    var dyFromStart = point.y - state.startY;
    if (!state.moved && Math.sqrt(dxFromStart * dxFromStart + dyFromStart * dyFromStart) > 6) {
      state.moved = true;
    }
    var raw = Math.atan2(point.y - state.hingeY, point.x - state.hingeX);
    var delta = Math.atan2(Math.sin(raw - state.a0), Math.cos(raw - state.a0));
    var limit = 20 * Math.PI / 180;
    var theta = clamp01(delta * state.sign * 0.75, 0, limit);
    if (theta >= limit - 0.02) {
      state.torn = true;
    }
    this.setData({
      stubRotate: (theta * state.sign * 180) / Math.PI,
      stubTx: Math.max(-10, Math.min(10, dxFromStart * 0.06)),
    });
  },

  onStubTouchEnd: function () {
    var state = this._stubTouch;
    if (!state) return;
    this._stubTouch = null;
    if (this.data.view !== 'cover' || this.data.stubTorn) return;
    if (!state.moved) {
      this.setData({ stubDragging: false, stubRotate: 0, stubTx: 0, stubTy: 0 });
      this.onOpenReport();
      return;
    }
    if (state.torn) {
      this._tearStub();
      return;
    }
    this.setData({ stubDragging: false, stubRotate: 0, stubTx: 0, stubTy: 0 });
  },

  onStubTouchCancel: function () {
    this._stubTouch = null;
    if (this.data.view !== 'cover' || this.data.stubTorn) return;
    this.setData({ stubDragging: false, stubRotate: 0, stubTx: 0, stubTy: 0 });
  },

  _tearStub: function () {
    var self = this;
    if (self.data.stubTorn) return;
    self.setData({
      stubTorn: true,
      stubDragging: false,
      stubTy: 140,
      stubTx: 10,
      stubOpacity: 0,
    });
    setTimeout(function () {
      if (self._unloaded || self.data.view !== 'cover') return;
      self.onOpenReport();
    }, 240);
  },

  _resetStub: function () {
    this.setData({
      stubOrigin: '403px 0px',
      stubRotate: 0,
      stubTx: 0,
      stubTy: 0,
      stubOpacity: 1,
      stubDragging: false,
      stubTorn: false,
    });
  },

  _cleanupPreviewPoster: function () {
    var path = this._previewPosterPath;
    this._previewPosterPath = '';
    if (!path) return;
    try { wx.getFileSystemManager().unlink({ filePath: path, fail: function () {} }); } catch (e) {}
  },

  _showPosterPrivacyGuideModal: function () {
    var isDev = config.ENV === 'dev';
    wx.showModal({
      title: '无法保存到相册',
      content: isDev
        ? '小程序隐私保护指引尚未完成相册写入授权：请在微信公众平台「设置 → 服务内容声明 → 用户隐私保护指引」声明「相册（仅写入）权限」，同意隐私保护指引后重试。'
        : '请先同意隐私保护指引并允许「保存到相册」后重试。',
      showCancel: false,
      confirmText: '知道了',
    });
  },

  onShareCertificate: function () {
    var self = this;
    if (self._posterBusy || self.data.posterLoading || self.data.percentileLoading) return;
    self._posterBusy = true;
    self._cleanupPreviewPoster();
    function start() {
      self.setData({ posterLoading: true, posterError: '' });
      self.downloadServerPoster().then(function (tempFilePath) {
        self._posterBusy = false;
        if (self._unloaded) return;
        self.setData({ posterLoading: false });
        self.saveToAlbum(tempFilePath);
      }).catch(function (err) {
        self._posterBusy = false;
        if (self._unloaded) return;
        var message = (err && err.message) || '证书生成遇到问题，请稍后重试';
        self.setData({ posterLoading: false, posterError: message });
        var seq = (self._posterErrorSeq || 0) + 1;
        self._posterErrorSeq = seq;
        setTimeout(function () {
          if (self._unloaded || self._posterErrorSeq !== seq) return;
          self.setData({ posterError: '' });
        }, 6000);
      });
    }
    // 保存到相册属于隐私接口：__usePrivacyCheck__ 开启时先完成隐私授权，避免直接 fail
    if (wx.requirePrivacyAuthorize) {
      wx.requirePrivacyAuthorize({
        success: start,
        fail: function (err) {
          self._posterBusy = false;
          if (self._unloaded) return;
          var rawErr = /** @type {any} */ (err);
          var errMsg = (rawErr && rawErr.errMsg) || '';
          if ((rawErr && rawErr.errno === 112) || /privacy agreement|privacy permission|declared/i.test(errMsg)) {
            self._showPosterPrivacyGuideModal();
            return;
          }
          wx.showToast({ title: '需同意隐私保护指引后才能保存证书', icon: 'none' });
        },
      });
      return;
    }
    start();
  },

  onPosterErrorClose: function () {
    this._posterErrorSeq = (this._posterErrorSeq || 0) + 1;
    this.setData({ posterError: '' });
  },

  onGift: function () {
    var self = this;
    this.setData({
      showGift: true,
      giftSheetBodyHeight: 0,
    }, function () {
      self.measureGiftSheetBody();
    });
  },

  onCloseGift: function () {
    this.stopGiftMeasure();
    this.setData({
      showGift: false,
      giftSheetBodyHeight: 0,
    });
  },

  onGiftStart: function () {
    this.stopGiftMeasure();
    this.setData({
      showGift: false,
      giftSheetBodyHeight: 0,
    });
    // 与 H5 结果页 GiftModal 一致：CTA 跳转首页（不自动开始测肤）
    wx.reLaunch({
      url: '/pages/index/index',
      fail: function () {
        wx.showToast({ title: '暂时无法进入测肤，请重试', icon: 'none' });
      },
    });
  },

  stopGiftMeasure: function () {
    if (this._giftMeasureTimer) {
      clearTimeout(this._giftMeasureTimer);
      this._giftMeasureTimer = null;
    }
  },

  measureGiftSheetBody: function () {
    var self = this;
    self.stopGiftMeasure();
    self._giftMeasureTimer = setTimeout(function () {
      self._giftMeasureTimer = null;
      if (self._unloaded || !self.data.showGift) return;
      if (!wx.createSelectorQuery) return;
      var query = wx.createSelectorQuery().in(self);
      query.select('.rs-gift-head').boundingClientRect();
      query.select('.rs-gift-sheet').boundingClientRect();
      query.select('.rs-gift-body').fields({ computedStyle: ['paddingTop', 'paddingBottom'] });
      query.exec(function (rects) {
        if (self._unloaded || !self.data.showGift) return;
        var headRect = rects && rects[0];
        var contentRect = rects && rects[1];
        var bodyStyle = (rects && rects[2]) || {};
        if (!headRect || !contentRect) return;
        var info = {};
        try {
          info = wx.getWindowInfo ? wx.getWindowInfo() : (wx.getSystemInfoSync ? wx.getSystemInfoSync() : {});
        } catch (e) {}
        var winH = info.windowHeight || 0;
        if (!winH) return;
        var padTop = parseFloat(bodyStyle.paddingTop);
        var padBottom = parseFloat(bodyStyle.paddingBottom);
        if (isNaN(padTop)) padTop = 14;
        if (isNaN(padBottom)) padBottom = 24;
        var needed = Math.ceil(contentRect.height + padTop + padBottom);
        var maxBody = Math.floor(winH * 0.85 - headRect.height);
        if (maxBody <= 0) return;
        var nextHeight = Math.max(120, Math.min(needed, maxBody));
        if (nextHeight !== self.data.giftSheetBodyHeight) {
          self.setData({ giftSheetBodyHeight: nextHeight });
        }
      });
    }, 30);
  },

  downloadServerPoster: function () {
    var self = this;
    if (!self.data.sessionId) {
      return Promise.reject(new Error('报告信息缺失，无法生成证书'));
    }
    var url = config.ADVISORY_BASE_URL.replace(/\/+$/, '') + '/api/advisor/reports/' +
      encodeURIComponent(self.data.sessionId) + '/poster';
    var requestEpoch = auth.getSessionEpoch ? auth.getSessionEpoch() : null;

    function isStale() {
      return requestEpoch !== null && auth.getSessionEpoch &&
        auth.getSessionEpoch() !== requestEpoch;
    }

    function staleError() {
      var err = new Error('登录状态已更新，请重试');
      err.isSessionStale = true;
      return err;
    }

    function send() {
      if (isStale()) return Promise.reject(staleError());
      var token = '';
      try { token = wx.getStorageSync(KEYS.ACCESS_TOKEN) || ''; } catch (e) {}
      return new Promise(function (resolve, reject) {
        wx.request({
          url: url,
          method: 'POST',
          timeout: 30000,
          responseType: 'arraybuffer',
          header: Object.assign(
            { 'Content-Type': 'application/json' },
            token ? { Authorization: 'Bearer ' + token } : {}
          ),
          data: (function () {
            var user = auth.getUser ? auth.getUser() || {} : {};
            var computed = self._computed || {};
            return {
              variant: 'qr',
              gender: self._gender === 'male' ? 'male' : 'female',
              persona: computed.personaKey || self.data.personaKey || undefined,
              nickname: user.name || user.nickname || undefined,
            };
          })(),
          success: function (res) {
            if (res.statusCode === 401) {
              var authErr = new Error('登录状态已失效，请重新登录后重试');
              authErr.statusCode = 401;
              authErr.needRefresh = true;
              reject(authErr);
              return;
            }
            if (res.statusCode === 403) {
              reject(new Error('页面状态已失效，请刷新后重试'));
              return;
            }
            if (res.statusCode === 404) {
              reject(new Error('报告不存在或已失效，无法生成证书'));
              return;
            }
            if (res.statusCode === 429) {
              reject(new Error('操作过于频繁，请稍后再试'));
              return;
            }
            if (res.statusCode < 200 || res.statusCode >= 300 || !res.data) {
              reject(new Error('证书生成遇到问题，请稍后重试'));
              return;
            }
            if (!isJpegArrayBuffer(res.data)) {
              reject(new Error('证书图片异常，请稍后重试'));
              return;
            }
            var filePath = wx.env.USER_DATA_PATH + '/cert-poster-' + Date.now() + '.jpg';
            try {
              wx.getFileSystemManager().writeFile({
                filePath: filePath,
                data: /** @type {ArrayBuffer} */ (res.data),
                success: function () { resolve(filePath); },
                fail: function () { reject(new Error('海报保存失败')); },
              });
            } catch (e) {
              reject(new Error('海报保存失败'));
            }
          },
          fail: function () { reject(new Error('网络异常，证书生成失败，请稍后重试')); },
        });
      });
    }

    return send().catch(function (err) {
      if (!err || !err.needRefresh) throw err;
      return requestMod.refreshSession().then(function () {
        if (isStale()) throw staleError();
        return send();
      }).catch(function (retryErr) {
        if (retryErr && retryErr.isSessionStale) throw retryErr;
        throw retryErr || err;
      });
    });
  },

  saveToAlbum: function (tempFilePath) {
    var self = this;
    function cleanup() {
      try {
        wx.getFileSystemManager().unlink({ filePath: tempFilePath, fail: function () {} });
      } catch (e) {}
    }
    wx.saveImageToPhotosAlbum({
      filePath: tempFilePath,
      success: function () {
        cleanup();
        analytics.track('poster_save', {}, self.data.sessionId);
        analytics.track('result_share', { method: 'image' }, self.data.sessionId);
        wx.showToast({ title: '已保存到相册', icon: 'success' });
      },
      fail: function (err) {
        var rawErr = /** @type {any} */ (err);
        var errMsg = (rawErr && rawErr.errMsg) || '';
        var errno = rawErr && rawErr.errno;
        if (errMsg && errMsg.indexOf('cancel') === -1) {
          console.warn('[ResultPoster] saveImageToPhotosAlbum failed:', errMsg, errno || 0);
        }
        if (errMsg.indexOf('cancel') > -1) {
          cleanup();
          return;
        }
        // 隐私授权/隐私指引未声明相册（仅写入）权限（errno 112 或 privacy 相关报错）
        if (
          errno === 112 ||
          errMsg.indexOf('privacy agreement') > -1 ||
          errMsg.indexOf('privacy permission') > -1 ||
          errMsg.indexOf('declared in the privacy') > -1
        ) {
          cleanup();
          self._showPosterPrivacyGuideModal();
          return;
        }
        if (errMsg.indexOf('auth') > -1 || errMsg.indexOf('deny') > -1 || errMsg.indexOf('permission') > -1) {
          cleanup();
          wx.showModal({
            title: '需要相册权限',
            content: '请开启「保存到相册」权限后重试',
            confirmText: '去开启',
            success: function (res) {
              if (res.confirm) wx.openSetting();
            },
          });
          return;
        }
        // 其他失败（部分环境/机型不支持直接写入相册、文件异常等）：提供预览兜底，避免只能“保存失败”
        wx.showModal({
          title: '保存失败',
          content: /not support|not found|invalid file|file system/i.test(errMsg)
            ? '当前环境暂不支持直接保存到相册，是否预览证书图片后长按保存？'
            : '未能保存到相册，是否预览证书图片后长按保存？',
          confirmText: '预览证书',
          cancelText: '取消',
          success: function (res) {
            if (res.confirm) {
              self._previewPosterPath = tempFilePath;
              wx.previewImage({
                current: tempFilePath,
                urls: [tempFilePath],
                fail: function () {
                  self._cleanupPreviewPoster();
                  wx.showToast({ title: '证书预览失败，请稍后重试', icon: 'none' });
                },
              });
              return;
            }
            cleanup();
          },
        });
      },
    });
  },

  // --------------------------------------------------------------------------
  // 报告 Tab
  // --------------------------------------------------------------------------

  onPageScroll: function (e) {
    var scrollTop = (e && e.scrollTop) || 0;
    this._pageScrollTop = scrollTop;
    if (this.data.view !== 'report') return;
    var patch = {};
    var visible = scrollTop > 300;
    if (visible !== this.data.backTopVisible) patch.backTopVisible = visible;
    if (typeof this._tabsStuckAt === 'number') {
      var stuck = scrollTop >= this._tabsStuckAt - 0.5;
      if (stuck !== this.data.isStuck) patch.isStuck = stuck;
    }
    if (patch.backTopVisible !== undefined || patch.isStuck !== undefined) this.setData(patch);
  },

  onScrollToTop: function () {
    wx.pageScrollTo({ scrollTop: 0, duration: 300 });
  },

  _measureTabsStuckAt: function () {
    var self = this;
    if (self.data.view !== 'report') return;
    var query = wx.createSelectorQuery().in(self);
    query.select('.rs-rh').boundingClientRect();
    query.selectViewport().scrollOffset();
    query.exec(function (res) {
      var rect = res && res[0];
      var offset = res && res[1];
      if (!rect) return;
      var scrollTop = (offset && Number(offset.scrollTop)) || 0;
      self._tabsStuckAt = (Number(rect.top) || 0) + scrollTop + (Number(rect.height) || 0) + 8 - self.data.contentTop;
      var current = self._pageScrollTop || 0;
      var stuck = current >= self._tabsStuckAt - 0.5;
      var visible = current > 300;
      if (stuck !== self.data.isStuck || visible !== self.data.backTopVisible) {
        self.setData({ isStuck: stuck, backTopVisible: visible });
      }
    });
  },

  _switchTab: function (id) {
    var self = this;
    if (!id || id === self.data.activeTab) return;
    var tabs = self.data.tabs || [];
    var label = tabLabelFor(tabs, id);
    if (!label) return;
    if (!self._tabScrollPositions) self._tabScrollPositions = {};
    self._tabScrollPositions[self.data.activeTab] = self._pageScrollTop || 0;
    var targetTop = self._tabScrollPositions[id] || 0;
    rememberTab(self.data.sessionId, id);
    var patch = {
      activeTab: id,
      panelTitle: label,
      isStuck: false,
    };
    if (id !== 'conclusion') patch.safetyOpen = false;
    self.setData(patch, function () {
      self._pageScrollTop = targetTop;
      wx.pageScrollTo({ scrollTop: targetTop, duration: 0 });
      self._measureTabsStuckAt();
      if (id === 'evidence') self.enterEvidence();
    });
  },

  onTabChange: function (e) {
    var id = e.currentTarget.dataset.id;
    this._switchTab(id);
  },

  enterEvidence: function () {
    var self = this;
    var computed = self._computed;
    if (!computed) return;
    if (!self._autoExpandedDim) {
      self._autoExpandedDim = true;
      var scored = (computed.dimensionRows || []).filter(function (row) {
        return typeof row.score === 'number';
      });
      var expandKey = self.data.expandedDim;
      if (scored.length > 0) {
        var lowest = scored.slice().sort(function (a, b) { return a.score - b.score; })[0];
        if (lowest) expandKey = lowest.key;
      }
      if (expandKey !== self.data.expandedDim) {
        self.setData({ expandedDim: expandKey }, function () { self.initRadar(); });
        return;
      }
    }
    self.initRadar();
  },

  initRadar: function () {
    var self = this;
    if (!self._computed || !self._computed.radarData || self._computed.radarData.length < 3) return;
    wx.createSelectorQuery().in(self)
      .select('#radarCanvas')
      .fields({ node: true, size: true, rect: true })
      .exec(function (res) {
        var info = res && res[0] ? res[0] : null;
        var node = info && info.node;
        var width = info && info.width;
        var height = info && info.height;
        if (!node) return;
        self._radarRect = {
          left: Number(info.left) || 0,
          top: Number(info.top) || 0,
          width: Number(width) || RADAR_SIZE,
          height: Number(height) || RADAR_SIZE,
        };
        var win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
        var points = radar.drawRadar(
          node,
          width || RADAR_SIZE,
          height || RADAR_SIZE,
          win.pixelRatio || 2,
          self._computed.radarData,
          self.data.expandedDim
        );
        self._radarPoints = Array.isArray(points) ? points : [];
      });
  },

  scrollToDimRow: function (key) {
    var self = this;
    if (!key) return;
    wx.createSelectorQuery().in(self)
      .select('#dim-row-' + key)
      .boundingClientRect()
      .selectViewport()
      .scrollOffset()
      .exec(function (res) {
        var rect = res && res[0];
        var offset = res && res[1];
        if (!rect) return;
        var win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
        var winH = (win && win.windowHeight) || 667;
        var scrollTop = (offset && Number(offset.scrollTop)) || 0;
        var target = rect.top + scrollTop - winH / 2 + rect.height / 2;
        wx.pageScrollTo({ scrollTop: target < 0 ? 0 : target, duration: 200 });
      });
  },

  onRadarTap: function (e) {
    if (!this._radarPoints || !this._radarPoints.length) return;
    var self = this;
    var touch = e && e.touches && e.touches[0];
    var detail = (e && e.detail) || {};
    var candidates = [];
    // 画布触摸事件可能直接给画布局部坐标 x/y
    if (touch && typeof touch.x === 'number' && typeof touch.y === 'number') {
      candidates.push({ x: touch.x, y: touch.y });
    }
    wx.createSelectorQuery().in(self)
      .select('#radarCanvas')
      .boundingClientRect()
      .selectViewport()
      .scrollOffset()
      .exec(function (res) {
        if (self._unloaded || self.data.activeTab !== 'evidence') return;
        var rect = res && res[0];
        var offset = res && res[1];
        if (!rect) return;
        var scrollTop = (offset && Number(offset.scrollTop)) || 0;
        if (touch) {
          if (typeof touch.clientX === 'number' && typeof touch.clientY === 'number') {
            candidates.push({ x: touch.clientX - rect.left, y: touch.clientY - rect.top });
          }
          if (typeof touch.pageX === 'number' && typeof touch.pageY === 'number') {
            candidates.push({ x: touch.pageX - rect.left, y: touch.pageY - (rect.top + scrollTop) });
          }
        }
        if (typeof detail.x === 'number' && typeof detail.y === 'number') {
          // tap detail 的坐标系在不同基础库/机型上可能是画布局部、页面或视口坐标，各口径都尝试匹配
          candidates.push({ x: detail.x, y: detail.y });
          candidates.push({ x: detail.x - rect.left, y: detail.y - (rect.top + scrollTop) });
          candidates.push({ x: detail.x - rect.left, y: detail.y - rect.top });
        }
        var nearest = null;
        var bestDist = 20;
        for (var c = 0; c < candidates.length; c++) {
          var cand = candidates[c];
          for (var i = 0; i < self._radarPoints.length; i++) {
            var point = self._radarPoints[i];
            if (!point) continue;
            var dx = cand.x - point.x;
            var dy = cand.y - point.y;
            var dist = Math.sqrt(dx * dx + dy * dy);
            if (dist <= bestDist) {
              bestDist = dist;
              nearest = point;
            }
          }
        }
        if (!nearest) return;
        var radarData = (self._computed && self._computed.radarData) || [];
        var item = radarData[nearest.index];
        if (!item || !item.key) return;
        var nextKey = self.data.expandedDim === item.key ? '' : item.key;
        self.setData({ expandedDim: nextKey }, function () {
          if (self.data.activeTab === 'evidence') self.initRadar();
          if (nextKey) self.scrollToDimRow(nextKey);
        });
      });
  },

  onToggleDimension: function (e) {
    var key = e.currentTarget.dataset.key;
    var self = this;
    var nextKey = self.data.expandedDim === key ? '' : key;
    self.setData({ expandedDim: nextKey }, function () {
      if (self.data.activeTab === 'evidence') self.initRadar();
    });
  },

  onToggleIssue: function (e) {
    var index = Number(e.currentTarget.dataset.index);
    if (this.data.expandedIssue === index) {
      this.setData({ expandedIssue: -1 });
      return;
    }
    this.setData({ expandedIssue: index, issueDetailTab: 'plan' });
  },

  onIssueDetailTab: function (e) {
    var tab = e.currentTarget.dataset.tab;
    if (!tab) return;
    this.setData({ issueDetailTab: tab });
  },

  onToggleSummary: function (e) {
    var key = e.currentTarget.dataset.key;
    if (!key) return;
    var current = this.data.summaryExpanded || { overview: false, topIssue: false, nextStep: false };
    var patch = {};
    patch['summaryExpanded.' + key] = !current[key];
    this.setData(patch);
  },

  onDismissValidation: function () {
    var self = this;
    var sessionId = this.data.sessionId;
    this.setData({ validationDismissed: true }, function () {
      self._measureTabsStuckAt();
    });
    if (!sessionId) return;
    try { wx.setStorageSync(VALIDATION_DISMISS_PREFIX + sessionId, true); } catch (e) {}
  },

  onToggleSafety: function () {
    this.setData({ safetyOpen: !this.data.safetyOpen });
  },

  // 底部弹层支持沿标题栏下滑关闭（与 H5 ResponsiveDialog 手势一致）
  onSheetTouchStart: function (e) {
    var sheet = e.currentTarget.dataset.sheet;
    if (!sheet) return;
    if (sheet === 'reason' && this.data.reasonSubmitting) return;
    if (sheet === 'retest' && this._retesting) return;
    var touch = e.touches && e.touches[0];
    if (!touch) return;
    var now = Date.now();
    this._sheetDrag = {
      sheet: sheet,
      startY: touch.clientY,
      lastY: touch.clientY,
      lastT: now,
      velocity: 0,
      dy: 0,
      active: false,
    };
    this._sheetDragMoveAt = 0;
  },

  onSheetTouchMove: function (e) {
    var drag = this._sheetDrag;
    if (!drag) return;
    var touch = e.touches && e.touches[0];
    if (!touch) return;
    var now = Date.now();
    var dt = Math.max(1, now - drag.lastT);
    var instant = (touch.clientY - drag.lastY) / dt;
    drag.velocity = drag.velocity * 0.55 + instant * 0.45;
    drag.lastY = touch.clientY;
    drag.lastT = now;
    var dy = touch.clientY - drag.startY;
    if (dy < 0) dy = 0;
    if (!drag.active && dy > 4) drag.active = true;
    drag.dy = dy;
    if (!drag.active) return;
    if (now - (this._sheetDragMoveAt || 0) < 16) return;
    this._sheetDragMoveAt = now;
    this.setData({ sheetDragY: Math.round(dy), sheetDragging: true });
  },

  onSheetTouchEnd: function () {
    var drag = this._sheetDrag;
    this._sheetDrag = null;
    if (!drag) return;
    var now = Date.now();
    this.setData({ sheetDragY: 0, sheetDragging: false });
    if (!drag.active) return;
    var velocity = drag.velocity * 1000;
    var recentMove = now - drag.lastT < 120;
    var shouldClose = drag.dy >= 100 || (recentMove && velocity > 600 && drag.dy > 4);
    if (!shouldClose) return;
    if (drag.sheet === 'reason') this.onReasonCancel();
    else if (drag.sheet === 'gift') this.onCloseGift();
    else if (drag.sheet === 'gender') this.onGenderMismatchContinue();
    else if (drag.sheet === 'retest') this.onRetestCancel();
  },

  onSheetTouchCancel: function () {
    this._sheetDrag = null;
    if (!this.data.sheetDragging && !this.data.sheetDragY) return;
    this.setData({ sheetDragY: 0, sheetDragging: false });
  },

  onToggleUsage: function (e) {
    var tone = e.currentTarget.dataset.tone;
    var key = e.currentTarget.dataset.key;
    var routine = this.data.report && this.data.report.routine;
    if (!routine || !routine[tone]) return;
    var steps = routine[tone].map(function (step) {
      return step.key === key ? Object.assign({}, step, { usageExpanded: !step.usageExpanded }) : step;
    });
    var patch = {};
    patch['report.routine.' + tone] = steps;
    this.setData(patch);
  },

  onViewAllProducts: function () {
    this._switchTab('products');
  },

  onAddRetestReminder: function () {
    var report = this.data.report || {};
    var analyzedAt = report.analyzedAt || '';
    var base = analyzedAt ? new Date(analyzedAt) : new Date();
    if (isNaN(base.getTime())) base = new Date();
    var target = new Date(base.getTime() + 28 * 24 * 60 * 60 * 1000);
    var start = new Date(target.getFullYear(), target.getMonth(), target.getDate(), 10, 0, 0);
    var focus = report.retestFocusText || '';
    var descriptionLines = ['肌智派建议：同一光线、素颜拍摄，28 天后复测对比更可靠。'];
    if (focus) descriptionLines.push('复测重点：' + focus + '。');
    descriptionLines.push('本提醒由 AI 测肤报告生成，仅供日常护理参考，不构成医疗诊断。');
    var description = descriptionLines.join('\n');
    if (wx.addPhoneCalendar) {
      var startTs = Math.floor(start.getTime() / 1000);
      wx.addPhoneCalendar({
        title: '肌智派复测提醒',
        startTime: startTs,
        endTime: startTs + 1800,
        description: description,
        alarm: true,
        alarmOffset: 1800,
        success: function () {
          wx.showToast({ title: '已添加到日历', icon: 'success' });
        },
        fail: function (err) {
          var msg = (err && err.errMsg) || '';
          if (msg.indexOf('cancel') > -1 || msg.indexOf('deny') > -1) return;
          wx.showToast({ title: '添加到日历失败，请稍后重试', icon: 'none' });
        },
      });
      return;
    }
    var retestTemplate = (config.SUBSCRIBE_TEMPLATES && config.SUBSCRIBE_TEMPLATES.RETEST_REMINDER) || '';
    subscribe.requestSubscription(function (res) {
      if (!res) {
        wx.showToast({ title: '订阅请求失败，请稍后重试', icon: 'none' });
        return;
      }
      if (res.skipped) {
        wx.showToast({ title: '复测提醒暂未开放', icon: 'none' });
        return;
      }
      var status = retestTemplate ? res[retestTemplate] : '';
      if (status === 'accept') {
        wx.showToast({ title: '已开启复测提醒，到期将通过服务通知提醒您', icon: 'none', duration: 2500 });
      } else if (status === 'reject') {
        wx.showToast({ title: '未开启复测提醒，可随时再次点击开启', icon: 'none' });
      } else {
        wx.showToast({ title: '未开启复测提醒', icon: 'none' });
      }
    });
  },

  // --------------------------------------------------------------------------
  // 产品详情 / 购买
  // --------------------------------------------------------------------------

  onOpenProduct: function (e) {
    var id = e.currentTarget.dataset.id;
    var products = (this._computed && this._computed.products) || [];
    var product = null;
    for (var i = 0; i < products.length; i++) {
      if (String(products[i].id) === String(id)) { product = products[i]; break; }
    }
    if (!product) return;
    analytics.track('product_click', {
      productId: product.id,
      productName: product.name,
    }, this.data.sessionId);
    analytics.track('product_detail_open', {
      productId: product.id,
      productName: product.name,
    }, this.data.sessionId);
    this.setData({ detailOpen: true, detailProduct: product, detailImageIndex: 0 });
  },

  onCloseDetail: function () {
    this.setData({ detailOpen: false, detailProduct: null, detailImageIndex: 0 });
  },

  onDetailSwiperChange: function (e) {
    var index = e && e.detail ? Number(e.detail.current) : 0;
    if (!isNaN(index)) this.setData({ detailImageIndex: index });
  },

  onDetailPrevImage: function () {
    var product = this.data.detailProduct;
    if (!product || !product.galleryImages || product.galleryImages.length < 2) return;
    var len = product.galleryImages.length;
    var next = (this.data.detailImageIndex - 1 + len) % len;
    this.setData({ detailImageIndex: next });
  },

  onDetailNextImage: function () {
    var product = this.data.detailProduct;
    if (!product || !product.galleryImages || product.galleryImages.length < 2) return;
    var len = product.galleryImages.length;
    var next = (this.data.detailImageIndex + 1) % len;
    this.setData({ detailImageIndex: next });
  },

  onDetailSetImage: function (e) {
    var index = Number(e.currentTarget.dataset.index);
    if (isNaN(index)) return;
    this.setData({ detailImageIndex: index });
  },

  onCopySearchKeyword: function () {
    var product = this.data.detailProduct;
    var keyword = product && product.searchKeyword;
    if (!keyword) return;
    wx.setClipboardData({
      data: keyword,
      success: function () {
        wx.showToast({ title: '已复制搜索词，打开小红书搜索', icon: 'none' });
      },
    });
  },

  onBuyOption: function (e) {
    var dataset = e.currentTarget.dataset || {};
    var kind = dataset.kind;
    var detail = this.data.detailProduct || {};
    analytics.track('purchase_click', {
      kind: kind,
      platform: dataset.platform,
      platformKey: dataset.platformKey || '',
      productId: detail.id,
      productName: detail.name,
      url: dataset.url || '',
    }, this.data.sessionId);

    if (kind === 'shop-short-link' || kind === 'mini-program-short-link') {
      var shortLink = dataset.shortLink;
      if (!shortLink) return;
      wx.navigateToMiniProgram({
        shortLink: shortLink,
        fail: function () {
          wx.setClipboardData({
            data: shortLink,
            success: function () {
              var platform = dataset.platform || '小程序';
              wx.showToast({ title: '已复制' + platform + '短链，请在微信中打开', icon: 'none' });
            },
          });
        },
      });
      return;
    }

    if (kind === 'copy') {
      var url = dataset.url;
      var platformName = dataset.platform || '对应 App';
      if (!url) return;
      wx.setClipboardData({
        data: url,
        success: function () {
          wx.showToast({ title: '链接已复制，打开' + platformName + '查看', icon: 'none' });
        },
      });
    }
  },

  // --------------------------------------------------------------------------
  // 报告反馈
  // --------------------------------------------------------------------------

  feedbackStorageKey: function (sessionId) {
    return KEYS.REPORT_FEEDBACK_PREFIX + (sessionId || '');
  },

  loadFeedbackVerdict: function (sessionId) {
    if (!sessionId) return '';
    try {
      var saved = wx.getStorageSync(this.feedbackStorageKey(sessionId));
      if (!saved || typeof saved.verdict !== 'string') return '';
      var user = auth.getUser() || {};
      if (saved.owner && String(saved.owner) !== String(user.id || '')) return '';
      return saved.verdict;
    } catch (e) {
      return '';
    }
  },

  persistFeedbackVerdict: function (verdict) {
    var sessionId = this.data.sessionId;
    if (!sessionId || !verdict) return;
    try {
      var user = auth.getUser() || {};
      wx.setStorageSync(this.feedbackStorageKey(sessionId), {
        verdict: verdict,
        owner: String(user.id || ''),
      });
    } catch (e) {}
  },

  onReportFeedback: function (e) {
    var verdict = e.currentTarget.dataset.verdict;
    if (!verdict || this.data.feedbackPending) return;
    if (this.data.feedbackVerdict === verdict) {
      if (verdict === 'inaccurate') {
        this.setData({ reasonOpen: true, reasonSelected: '', reasonNote: '', keyboardOffset: 0 });
      }
      return;
    }
    if (verdict === 'inaccurate') {
      this.submitFeedback(verdict, '', { openReason: true });
      return;
    }
    this.submitFeedback(verdict, '', {});
  },

  submitFeedback: function (verdict, note, options) {
    var self = this;
    if (!self.data.sessionId || self.data.feedbackPending) return;
    var opts = options || {};
    self.setData({ feedbackPending: true, feedbackPendingVerdict: verdict });
    var data = { targetType: 'report', targetKey: 'report', verdict: verdict };
    if (note) data.note = note;
    request({
      base: 'advisory',
      url: '/api/advisor/reports/' + encodeURIComponent(self.data.sessionId) + '/feedback',
      method: 'POST',
      showError: false,
      data: data,
    }).then(function () {
      var patch = { feedbackPending: false, feedbackPendingVerdict: '', feedbackVerdict: verdict };
      if (opts.openReason) {
        patch.reasonOpen = true;
        patch.reasonSelected = '';
        patch.reasonNote = '';
        patch.keyboardOffset = 0;
      }
      self.setData(patch);
      self.persistFeedbackVerdict(verdict);
      analytics.track('feedback_submit', { targetType: 'report', verdict: verdict }, self.data.sessionId);
      wx.showToast({ title: '感谢反馈', icon: 'success' });
    }).catch(function (err) {
      self.setData({ feedbackPending: false, feedbackPendingVerdict: '' });
      wx.showToast({ title: (err && err.message) || '提交失败，请稍后重试', icon: 'none' });
    });
  },

  onReasonSelect: function (e) {
    var value = e.currentTarget.dataset.value;
    this.setData({ reasonSelected: this.data.reasonSelected === value ? '' : value });
  },

  onReasonNoteInput: function (e) {
    this.setData({ reasonNote: (e.detail.value || '').slice(0, 200) });
  },

  // 补充说明输入时手动让弹层避开键盘：页面留在键盘下方继续绘制，半透明键盘不透出黑色底层
  onReasonKeyboardHeightChange: function (event) {
    var height = event && event.detail ? Number(event.detail.height) || 0 : 0;
    var offset = keyboardUtil.getKeyboardLift(height);
    if (offset === this.data.keyboardOffset) return;
    this.setData({ keyboardOffset: offset });
  },

  onReasonNoteBlur: function () {
    if (this.data.keyboardOffset) this.setData({ keyboardOffset: 0 });
  },

  onReasonCancel: function () {
    if (this.data.reasonSubmitting) return;
    this.setData({ reasonOpen: false, reasonSelected: '', reasonNote: '', keyboardOffset: 0 });
  },

  onReasonSubmit: function () {
    var self = this;
    if (self.data.reasonSubmitting) return;
    var composed = [self.data.reasonSelected, (self.data.reasonNote || '').trim()].filter(Boolean).join('：');
    if (!composed) return;
    self.setData({ reasonSubmitting: true });
    request({
      base: 'advisory',
      url: '/api/advisor/reports/' + encodeURIComponent(self.data.sessionId) + '/feedback',
      method: 'POST',
      showError: false,
      data: { targetType: 'report', targetKey: 'report', verdict: 'inaccurate', note: composed },
    }).then(function () {
      self.setData({
        reasonSubmitting: false,
        reasonOpen: false,
        reasonSelected: '',
        reasonNote: '',
        keyboardOffset: 0,
        feedbackVerdict: 'inaccurate',
      });
      self.persistFeedbackVerdict('inaccurate');
      analytics.track('feedback_submit', { targetType: 'report', targetKey: 'report', verdict: 'inaccurate', action: 'reason' }, self.data.sessionId);
      wx.showToast({ title: '已记录原因，感谢反馈', icon: 'success' });
    }).catch(function (err) {
      self.setData({ reasonSubmitting: false });
      wx.showToast({ title: (err && err.message) || '提交失败，请稍后重试', icon: 'none' });
    });
  },

  // --------------------------------------------------------------------------
  // 导航 / 顾问 / 复测
  // --------------------------------------------------------------------------

  onGoAdvisor: function () {
    var sessionId = this.data.sessionId || '';
    if (sessionId) {
      try {
        var currentUser = auth.getUser() || {};
        if (currentUser.id) {
          wx.setStorageSync(KEYS.ADVISOR_REPORT_CONTEXT, {
            sessionId: sessionId,
            at: Date.now(),
            owner: String(currentUser.id),
          });
        }
      } catch (e) {}
    }
    wx.switchTab({
      url: '/pages/advisor/advisor',
      fail: function () {
        wx.reLaunch({ url: '/pages/advisor/advisor' });
      },
    });
  },

  onGoMembership: function () {
    wx.navigateTo({
      url: '/pages/membership/membership',
      fail: function () {
        wx.switchTab({ url: '/pages/profile/profile' });
      },
    });
  },

  onGoDiary: function () {
    wx.switchTab({ url: '/pages/archive/archive' });
  },

  onHeaderTabNav: function (e) {
    var tab = (e && e.detail && e.detail.tab) || 'profile';
    if (tab === 'diary') {
      wx.switchTab({ url: '/pages/archive/archive' });
    } else if (tab === 'home') {
      wx.reLaunch({ url: '/pages/index/index' });
    } else {
      wx.switchTab({ url: '/pages/profile/profile' });
    }
  },

  onRequestRetest: function () {
    var self = this;
    if (self._retestChecking || self._unloaded) return;
    self._retestChecking = true;
    self.setData({ retestChecking: true });
    wx.showLoading({ title: '正在检查', mask: true });
    request({
      base: 'advisory',
      url: '/api/advisor/test-limit',
      method: 'GET',
      showError: false,
      timeout: 15000,
    }).then(function (data) {
      self._retestChecking = false;
      wx.hideLoading();
      if (self._unloaded) return;
      self.setData({ retestChecking: false });
      if (!data) {
        wx.showToast({ title: '检查失败，请稍后重试', icon: 'none', duration: 2500 });
        return;
      }
      if (data.canTest) {
        self.setData({ showRetestConfirm: true });
        return;
      }
      if (data.requireLogin) {
        wx.showToast({ title: '登录后可重新测试', icon: 'none' });
        return;
      }
      if (data.accountDisabled) {
        wx.showToast({ title: data.error || data.message || '账号已被限制使用测肤功能', icon: 'none' });
        return;
      }
      var lifetime = data.quotaPeriod === 'lifetime';
      wx.showToast({
        title: lifetime ? '测肤次数已用完' : '今日测试次数已用完',
        icon: 'none',
      });
    }).catch(function () {
      self._retestChecking = false;
      wx.hideLoading();
      if (self._unloaded) return;
      self.setData({ retestChecking: false });
      wx.showToast({ title: '检查失败，请检查网络后重试', icon: 'none', duration: 2500 });
    });
  },

  onRetestCancel: function () {
    if (this._retesting) return;
    this.setData({ showRetestConfirm: false });
  },

  onRetestConfirm: function () {
    var self = this;
    if (self._retesting || self._unloaded) return;
    self._retesting = true;
    self.setData({ showRetestConfirm: false });
    try {
      wx.removeStorageSync(KEYS.ANSWERS);
      wx.removeStorageSync(KEYS.ANSWERS_SAVED_AT);
      wx.removeStorageSync(KEYS.ANSWERS_STEP);
      wx.removeStorageSync(KEYS.SKIN_STATE);
      wx.removeStorageSync(KEYS.PENDING_ANALYSIS);
      wx.removeStorageSync(KEYS.FACE_IMAGE_PATH);
      wx.removeStorageSync(KEYS.FACE_IMAGE_SIDE_PATHS);
      wx.removeStorageSync(KEYS.FACE_ERROR);
      wx.removeStorageSync(KEYS.FREE_RETRY);
      wx.removeStorageSync(KEYS.FREE_RETRY_SESSION_ID);
    } catch (e) {}
    analytics.startNewFlow();
    analytics.track('retest_click', {}, this.data.sessionId);
    wx.navigateTo({
      url: '/pages/questionnaire/questionnaire',
      success: function () {
        self._retesting = false;
      },
      fail: function () {
        wx.reLaunch({
          url: '/pages/questionnaire/questionnaire',
          fail: function () {
            self._retesting = false;
            if (self._unloaded) return;
            wx.showToast({ title: '暂时无法进入测试，请重试', icon: 'none', duration: 2500 });
          },
        });
      },
    });
  },

  onGoLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },

  onBackHome: function () {
    wx.reLaunch({ url: '/pages/index/index' });
  },

  onShowFactions: function () {
    this.setData({ showFactions: true });
  },

  onCloseFactions: function () {
    this.setData({ showFactions: false });
  },

  noop: function () {},

  onUnload: function () {
    this._unloaded = true;
    this.stopGiftMeasure();
    this._cleanupPreviewPoster();
  },

  onShareAppMessage: function () {
    var score = this.data.report && this.data.report.overallScore;
    return {
      title: '我的肌肤得了 ' + (typeof score === 'number' ? Math.round(score) : '-') + ' 分，来测测你的！',
      path: '/pages/index/index',
    };
  },
});
