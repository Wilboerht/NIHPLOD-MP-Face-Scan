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
var definePage = require('../../utils/page.js').definePage;

var KEYS = config.STORAGE_KEYS;
var RADAR_SIZE = 320;

var ZONE_NAMES = {
  forehead: '额头',
  tZone: 'T区',
  leftCheek: '左脸颊',
  rightCheek: '右脸颊',
  eyeArea: '眼周',
  jawline: '下颌',
};

var TABS = [
  { id: 'conclusion', label: '结论与评分' },
  { id: 'evidence', label: '检测数据' },
  { id: 'diagnosis', label: '问题诊断' },
  { id: 'routine', label: '每日方案' },
  { id: 'products', label: '产品推荐' },
  { id: 'advisor', label: '顾问服务' },
];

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
  SILVER: { title: '专属 AI 护肤顾问', desc: '报告深度解读 · 日常护理答疑' },
  GOLD: { title: '专属顾问 · 优先响应', desc: '报告深度解读 · 一对一护理建议' },
  DIAMOND: { title: '专属人工顾问 · 一对一深度服务', desc: '真人顾问报告解读 · 方案定制 · 长期陪伴' },
};

var REASON_OPTIONS = ['判断和实际不符', '描述看不懂', '建议不适合我', '其他'];
var FEEDBACK_OPTIONS = [
  { value: 'accurate', label: '准确' },
  { value: 'inaccurate', label: '不准确' },
  { value: 'unsure', label: '不确定' },
];

var plainText = util.plainText;

function formatPrice(value) {
  if (value === null || value === undefined || value === '') return '';
  var raw = String(value).replace(/[¥,\s]/g, '').trim();
  if (!raw) return '';
  var num = Number(raw);
  if (isNaN(num) || num < 0) return '咨询价格';
  var parts = String(num).split('.');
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
  var metaParts = [];
  if (p.category) metaParts.push(plainText(p.category));
  if (p.capacity) metaParts.push(plainText(p.capacity));
  if (p.origin) metaParts.push(plainText(p.origin));
  var detailSections = [];
  if (p.reason) detailSections.push({ title: '推荐理由', text: plainText(p.reason) });
  if (descriptionText) detailSections.push({ title: '产品简介', text: descriptionText });
  if (benefitsText) detailSections.push({ title: '主要功效', text: benefitsText });
  if (ingredientsText) detailSections.push({ title: '主要成分', text: ingredientsText });
  if (howToUse) detailSections.push({ title: '使用方法', text: howToUse });
  return Object.assign({}, p, {
    purchaseLinks: purchaseLinks,
    buyOptions: buyOptions,
    origin: plainText(p.origin),
    capacity: plainText(p.capacity),
    displayImage: image,
    galleryImages: gallery,
    reason: plainText(p.reason),
    descriptionText: descriptionText,
    howToUse: howToUse,
    benefitsText: benefitsText,
    keyIngredients: keyIngredients,
    ingredientsText: ingredientsText,
    metaText: metaParts.join(' · '),
    detailSections: detailSections,
    socialProofText: socialProofText,
    priceText: formatPrice(p.price),
    searchKeyword: p.category ? 'nihplod ' + p.category : '',
  });
}

function firstSentence(text) {
  var trimmed = String(text || '').trim();
  if (!trimmed) return '';
  var match = trimmed.match(/^[^。！？!?]{4,120}[。！？!?]?/);
  return (match ? match[0] : trimmed).slice(0, 150);
}

function splitSentences(text) {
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
  var dimensionRows = dimensionRowsAll.filter(function (row) { return !row.notVisible; });
  var radarData = dimensionRows.filter(function (row) { return typeof row.score === 'number'; })
    .map(function (row) { return { key: row.key, label: row.label, score: row.score }; });

  var detailMap = {};
  dimensions.forEach(function (d) {
    detailMap[d.key] = d;
  });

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
  var overviewText = (view.summary && view.summary.overview) || '本次报告已生成，请查看下方详细分析。';
  var topIssue = topFinding ? {
    title: plainText(topFinding.title || ''),
    severityLabel: scoreUtil.severityLabelSummary(topFinding.severity),
    severityClass: scoreUtil.severityClass(topFinding.severity),
    observation: firstSentence(plainText(topFinding.observation || '')),
  } : null;
  var nextStepRaw = (topFinding && topFinding.skincarePlan)
    ? firstSentence(topFinding.skincarePlan)
    : '';
  if (!nextStepRaw) nextStepRaw = (view.summary && view.summary.nextStep) || '先按下方每日方案完成基础清洁、保湿与防晒，4 周后复测对比。';
  var nextStepText = nextStepRaw;

  var planText = nextStepText + ' ' + ((topFinding && topFinding.skincarePlan) || '');
  var compactText = planText.replace(/\s+/g, '');
  var scoredProducts = products.filter(function (product) { return !!product.displayImage; }).map(function (product, index) {
    var score = 0;
    (Array.isArray(product.keyIngredients) ? product.keyIngredients : []).forEach(function (raw) {
      var compact = String(raw).replace(/\s+/g, '');
      if (compact.length >= 2 && compactText.indexOf(compact) !== -1) {
        score += 3;
        return;
      }
      var tokens = String(raw).split(/[\s/·・、，（）]+/).map(function (token) {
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
      var dim = detailMap[e.key];
      if (!dim || dim.notVisible || typeof dim.score !== 'number') return null;
      var label = util.DIMENSION_LABELS[e.key];
      if (!label) return null;
      var score = Math.round(dim.score);
      var band = scoreUtil.getScoreBand(score);
      return {
        key: e.key,
        label: label,
        scoreText: score + ' 分',
        bandLabel: band ? band.label : '',
        bandStyle: scoreUtil.bandStyle(band),
      };
    }).filter(Boolean);
    return {
      indexText: (index + 1) < 10 ? '0' + (index + 1) : String(index + 1),
      title: plainText(f.title || ''),
      severityLabel: scoreUtil.severityLabel(f.severity),
      severityClass: scoreUtil.severityClass(f.severity),
      observation: plainText(f.observation || ''),
      evidence: evidence,
      directCauses: plainText(f.directCauses || ''),
      indirectCauses: plainText(f.indirectCauses || ''),
      skincarePlanLines: splitSentences(f.skincarePlan),
      lifestylePlanLines: splitSentences(f.lifestylePlan),
      medicalBoundary: plainText(f.medicalBoundary || ''),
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
    if (routineRaw.formulaCore) formulaItems.push({ label: '护肤公式', value: plainText(routineRaw.formulaCore) });
    if (routineRaw.note) formulaItems.push({ label: '注意', value: plainText(routineRaw.note) });
    if (routineRaw.onlyOneSet) formulaItems.push({ label: '极简组合', value: plainText(routineRaw.onlyOneSet) });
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
    cheekScore = zoneAvg(mergeZone(leftCheek, rightCheek));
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
        label: tileLabels[k] || k,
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
    var actives = Array.isArray(rawSafety.actives) ? rawSafety.actives.filter(Boolean) : [];
    var conflicts = Array.isArray(rawSafety.conflicts) ? rawSafety.conflicts.filter(Boolean) : [];
    var excluded = Array.isArray(rawSafety.excluded) ? rawSafety.excluded.filter(Boolean) : [];
    var doctorItems = Array.isArray(rawSafety.whenToSeeDoctor) ? rawSafety.whenToSeeDoctor.filter(Boolean) : [];
    if (actives.length > 0 || conflicts.length > 0) {
      safety = {
        excluded: excluded,
        excludedText: excluded.join('、'),
        actives: actives,
        conflicts: conflicts,
        patchTest: plainText(rawSafety.patchTest || ''),
        sunProtection: plainText(rawSafety.sunProtection || ''),
        doctorItems: doctorItems,
        activeCount: actives.length,
        conflictCount: conflicts.length,
        summaryText: (actives.length > 0 ? actives.length + ' 项活性成分' : '') +
          (actives.length > 0 && conflicts.length > 0 ? ' · ' : '') +
          (conflicts.length > 0 ? conflicts.length + ' 条叠加禁忌' : ''),
      };
    }
  }

  var next = view.next && typeof view.next === 'object' ? view.next : null;
  var retestFocus = next && Array.isArray(next.retestFocus) ? next.retestFocus.filter(Boolean) : [];
  var retestFocusText = retestFocus.join('、');

  var strengthsList = Array.isArray(view.summary && view.summary.strengths)
    ? view.summary.strengths.map(plainText).filter(Boolean)
    : [];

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
      var map = { bare: '纯素颜', sunscreen: '只涂了防晒', washed: '刚洗完脸', light_makeup: '淡妆', heavy_makeup: '浓妆' };
      return map[meta.skinState] || '';
    })(),
    makeupWarning: meta.skinState === 'light_makeup' || meta.skinState === 'heavy_makeup'
      ? '本次为带妆拍摄，彩妆可能影响肤色、毛孔与瑕疵判断，建议下次素颜复测。'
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
    regionScores: regionScores,
    conditions: conditions,
    zoneEntries: zoneEntries,
    issues: issues,
    strengthsList: strengthsList,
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
  var prevPersona = prev.persona ? personaUtil.getFactionName(prev.persona) : '—';
  var curPersona = computed.personaName || '—';

  var deltaMetric = function (label, icon, prevValue, curValue, unit, noise, goodWhenNegative) {
    var metric = {
      label: label,
      icon: icon,
      isText: false,
      deltaText: '—',
      deltaClass: 'delta-flat',
      detailText: '',
    };
    if (typeof prevValue !== 'number' || typeof curValue !== 'number') return metric;
    var raw = Math.round(curValue - prevValue);
    if (Math.abs(raw) < noise) {
      metric.deltaText = raw === 0 ? '持平' : '基本持平';
      metric.deltaClass = 'delta-flat';
    } else {
      var good = goodWhenNegative ? raw < 0 : raw > 0;
      metric.deltaText = (raw > 0 ? '+' + raw : String(raw)) + ' ' + unit;
      metric.deltaClass = good ? 'delta-good' : 'delta-bad';
    }
    metric.detailText = '上次 ' + Math.round(prevValue) + ' ' + unit + ' → 本次 ' + Math.round(curValue) + ' ' + unit;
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
        detailText: '上次 ' + prevPersona,
      },
    ];
  }
  var toneClasses = ['rs-cmp-card-0', 'rs-cmp-card-1', 'rs-cmp-card-2'];
  metrics.forEach(function (metric, index) {
    metric.toneClass = toneClasses[index % toneClasses.length];
  });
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
    percentile: null,
    percentileReady: false,
    percentileFailed: false,
    percentileText: '—',
    percentileWidth: 2,
    posterLoading: false,
    animatedScore: 0,
    tabs: TABS,
    activeTab: 'conclusion',
    report: null,
    expandedDim: '',
    expandedIssue: 0,
    expandedUsage: {},
    safetyOpen: false,
    comparison: null,
    detailOpen: false,
    detailProduct: null,
    feedbackOptions: FEEDBACK_OPTIONS,
    feedbackVerdict: '',
    feedbackPending: false,
    reasonOpen: false,
    reasonOptions: REASON_OPTIONS,
    reasonSelected: '',
    reasonNote: '',
    reasonSubmitting: false,
    retestChecking: false,
    showRetestConfirm: false,
    showFactions: false,
    showGenderMismatch: false,
    genderMismatchDetected: '',
    genderMismatchChosen: '',
    genderMismatchFreeRetryUsed: false,
    personaKey: 'guardian',
    showGift: false,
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
    var info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    var width = (info && info.windowWidth) || 375;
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

  onShow: function () {
    if (!this.data.notLoggedIn) return;
    if (!auth.isLoggedIn()) return;
    this.setData({ notLoggedIn: false, loading: true, loadError: '' });
    var sessionId = this.data.sessionId || wx.getStorageSync(KEYS.LATEST_SESSION) || '';
    if (!sessionId) {
      this.setData({ loading: false, loadError: '缺少报告参数' });
      return;
    }
    this.setData({ sessionId: sessionId });
    this.loadReport(sessionId);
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
    var computed = buildComputed(view, genderOverride);
    self._view = view;
    self._computed = computed;
    self._gender = computed.gender;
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
      ticket: ticket,
      percentile: null,
      percentileReady: false,
      percentileFailed: false,
      percentileText: '—',
      percentileWidth: 2,
      comparison: null,
      expandedDim: '',
      expandedIssue: computed.issues.length > 0 ? 0 : -1,
      expandedUsage: {},
      safetyOpen: false,
      feedbackVerdict: self.loadFeedbackVerdict(self.data.sessionId),
    }, function () {
      if (self.data.view === 'report' && self.data.activeTab === 'evidence') {
        self.initRadar();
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
        showUpgrade: !hasAccess,
      };
      self.setData({ report: computed });
    }).catch(function () {});
  },

  fetchPercentile: function (score) {
    var self = this;
    if (typeof score !== 'number' || !isFinite(score)) {
      self.setData({ percentileReady: true, percentileFailed: true });
      return;
    }
    // 先用与 H5 一致的种子分布兜底，接口成功后再覆盖；失败不显示「—」也不阻塞分享
    self._applyPercentile(percentileUtil.fallbackPercentileForScore(score));
    var seq = (self._percentileSeq || 0) + 1;
    self._percentileSeq = seq;
    request({
      base: 'advisory',
      url: '/api/advisor/score-percentile?score=' + encodeURIComponent(Math.round(score)),
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (self._unloaded || seq !== self._percentileSeq) return;
      var percentile = res && typeof res.percentile === 'number'
        ? percentileUtil.normalizePercentile(Math.round(res.percentile), score)
        : percentileUtil.fallbackPercentileForScore(score);
      self._applyPercentile(percentile);
    }).catch(function () {
      if (self._unloaded || seq !== self._percentileSeq) return;
      self.setData({ percentileReady: true, percentileFailed: false });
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
      if (self._unloaded) return;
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
      if (self._unloaded) return;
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
      if (self._unloaded) return;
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
        if (self._unloaded) return;
        var merged = Object.assign({}, prevView, {
          dimensions: fullView && Array.isArray(fullView.dimensions) ? fullView.dimensions : [],
        });
        var comparison = buildComparison(merged, computed);
        if (comparison) self.setData({ comparison: comparison });
      }).catch(function () {
        if (self._unloaded) return;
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
      if (self._unloaded) return;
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
    self.setData({ view: 'report' }, function () {
      wx.pageScrollTo({ scrollTop: 0, duration: 0 });
      if (self.data.activeTab === 'evidence') self.initRadar();
    });
    analytics.track('result_flip', { to: 'report' }, self.data.sessionId);
  },

  onBackToCertificate: function () {
    this.setData({ view: 'cover' }, function () {
      wx.pageScrollTo({ scrollTop: 0, duration: 0 });
    });
  },

  onShareCertificate: function () {
    var self = this;
    if (self.data.posterLoading) return;
    self.setData({ posterLoading: true });
    self.downloadServerPoster().then(function (tempFilePath) {
      if (self._unloaded) return;
      self.setData({ posterLoading: false });
      self.saveToAlbum(tempFilePath);
    }).catch(function (err) {
      if (self._unloaded) return;
      self.setData({ posterLoading: false });
      wx.showToast({ title: (err && err.message) || '证书生成失败', icon: 'none' });
    });
  },

  onGift: function () {
    this.setData({ showGift: true });
  },

  onCloseGift: function () {
    this.setData({ showGift: false });
  },

  onGiftStart: function () {
    this.setData({ showGift: false });
    this.onRequestRetest();
  },

  downloadServerPoster: function () {
    var self = this;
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
            return {
              variant: 'qr',
              gender: self._gender === 'male' ? 'male' : 'female',
              persona: self.data.personaKey || undefined,
              nickname: user.nickname || undefined,
            };
          })(),
          success: function (res) {
            if (res.statusCode === 401) {
              var authErr = new Error('登录已过期');
              authErr.statusCode = 401;
              authErr.needRefresh = true;
              reject(authErr);
              return;
            }
            if (res.statusCode < 200 || res.statusCode >= 300 || !res.data) {
              reject(new Error('服务端海报生成失败'));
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
          fail: function () { reject(new Error('海报生成失败，请检查网络')); },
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
        wx.showToast({ title: '已保存到相册', icon: 'success' });
      },
      fail: function (err) {
        var errMsg = (err && err.errMsg) || '';
        if (errMsg.indexOf('cancel') > -1) {
          cleanup();
          return;
        }
        if (errMsg.indexOf('auth') > -1 || errMsg.indexOf('deny') > -1 || errMsg.indexOf('permission') > -1) {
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
        cleanup();
        wx.showToast({ title: '保存失败，请重试', icon: 'none' });
      },
    });
  },

  // --------------------------------------------------------------------------
  // 报告 Tab
  // --------------------------------------------------------------------------

  onTabChange: function (e) {
    var id = e.currentTarget.dataset.id;
    if (!id || id === this.data.activeTab) return;
    var self = this;
    self.setData({ activeTab: id }, function () {
      if (id === 'evidence') self.initRadar();
    });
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
        var size = Math.min(width || RADAR_SIZE, height || RADAR_SIZE) || RADAR_SIZE;
        var win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
        var points = radar.drawRadar(
          node,
          size,
          win.pixelRatio || 2,
          self._computed.radarData,
          self._computed.overallScore
        );
        self._radarPoints = Array.isArray(points) ? points : [];
      });
  },

  onRadarTap: function (e) {
    if (!this._radarPoints || !this._radarPoints.length) return;
    var touch = e && e.touches && e.touches[0];
    var detail = (e && e.detail) || {};
    var x = 0;
    var y = 0;
    if (touch && typeof touch.x === 'number') {
      x = touch.x;
      y = touch.y;
    } else if (touch && typeof touch.pageX === 'number') {
      x = touch.pageX - ((this._radarRect && this._radarRect.left) || 0);
      y = touch.pageY - ((this._radarRect && this._radarRect.top) || 0);
    } else if (typeof detail.x === 'number') {
      x = detail.x - ((this._radarRect && this._radarRect.left) || 0);
      y = detail.y - ((this._radarRect && this._radarRect.top) || 0);
    } else {
      return;
    }
    var nearest = null;
    var bestDist = 28;
    for (var i = 0; i < this._radarPoints.length; i++) {
      var point = this._radarPoints[i];
      if (!point) continue;
      var dx = x - point.x;
      var dy = y - point.y;
      var dist = Math.sqrt(dx * dx + dy * dy);
      if (dist <= bestDist) {
        bestDist = dist;
        nearest = point;
      }
    }
    if (!nearest) return;
    var radarData = (this._computed && this._computed.radarData) || [];
    var item = radarData[nearest.index];
    if (!item || !item.key) return;
    this.setData({ expandedDim: this.data.expandedDim === item.key ? '' : item.key });
  },

  onToggleDimension: function (e) {
    var key = e.currentTarget.dataset.key;
    this.setData({ expandedDim: this.data.expandedDim === key ? '' : key });
  },

  onToggleIssue: function (e) {
    var index = Number(e.currentTarget.dataset.index);
    this.setData({ expandedIssue: this.data.expandedIssue === index ? -1 : index });
  },

  onToggleSafety: function () {
    this.setData({ safetyOpen: !this.data.safetyOpen });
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
    var self = this;
    self.setData({ activeTab: 'products' }, function () {
      wx.pageScrollTo({ scrollTop: 0, duration: 0 });
    });
  },

  onAddRetestReminder: function () {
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
    analytics.track('product_detail_open', {
      productId: product.id,
      productName: product.name,
    }, this.data.sessionId);
    this.setData({ detailOpen: true, detailProduct: product });
  },

  onCloseDetail: function () {
    this.setData({ detailOpen: false, detailProduct: null });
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
    analytics.track('purchase_click', {
      kind: kind,
      platform: dataset.platform,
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
        this.setData({ reasonOpen: true, reasonSelected: '', reasonNote: '' });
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
    self.setData({ feedbackPending: true });
    var data = { targetType: 'report', targetKey: 'report', verdict: verdict };
    if (note) data.note = note;
    request({
      base: 'advisory',
      url: '/api/advisor/reports/' + encodeURIComponent(self.data.sessionId) + '/feedback',
      method: 'POST',
      showError: false,
      data: data,
    }).then(function () {
      var patch = { feedbackPending: false, feedbackVerdict: verdict };
      if (opts.openReason) {
        patch.reasonOpen = true;
        patch.reasonSelected = '';
        patch.reasonNote = '';
      }
      self.setData(patch);
      self.persistFeedbackVerdict(verdict);
      analytics.track('feedback_submit', { targetType: 'report', verdict: verdict }, self.data.sessionId);
      if (verdict === 'inaccurate' && !opts.openReason && !note) {
        wx.showToast({ title: '感谢反馈', icon: 'success' });
      } else if (verdict !== 'inaccurate') {
        wx.showToast({ title: '感谢反馈', icon: 'success' });
      }
    }).catch(function (err) {
      self.setData({ feedbackPending: false });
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

  onReasonCancel: function () {
    if (this.data.reasonSubmitting) return;
    this.setData({ reasonOpen: false, reasonSelected: '', reasonNote: '' });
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
    wx.switchTab({ url: '/pages/profile/profile' });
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
  },

  onShareAppMessage: function () {
    var score = this.data.report && this.data.report.overallScore;
    return {
      title: '我的肌肤得了 ' + (typeof score === 'number' ? Math.round(score) : '-') + ' 分，来测测你的！',
      path: '/pages/index/index',
    };
  },
});
