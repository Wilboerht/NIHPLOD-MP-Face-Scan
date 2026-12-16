var config = require('../../config.js');
var auth = require('../../utils/auth.js');
var requestMod = require('../../utils/request.js');
var request = requestMod.request;
var util = require('../../utils/util.js');
var poster = require('../../utils/poster.js');
var radar = require('../../utils/radar.js');
var ingredients = require('../../utils/ingredients.js');
var reportView = require('../../utils/report-view.js');
var analytics = require('../../utils/analytics.js');
var definePage = require('../../utils/page.js').definePage;

var KEYS = config.STORAGE_KEYS;

// 雷达图固定维度顺序（与 utils/util.js DIMENSION_LABELS 对应）
var RADAR_DIM_ORDER = [
  'radiance', 'acne', 'firmness', 'darkCircles', 'sensitivity',
  'uvDamage', 'wrinkles', 'spots', 'skinTone', 'waterOil',
];
var RADAR_SIZE = 320; // 逻辑 px

// 展示用纯文本兜底（剥离标签 + 解码服务端 DOMPurify 留下的常见实体）
var plainText = util.plainText;

// 价格展示：主站同步后统一为纯数字（如 "2800"），同时兼容历史缓存 "2,800" / "¥1,350"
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

// 四渠道统一结构；旧缓存只有 affiliateLinks 时在 normalizePurchaseLinks 中兜底。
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
  // 小程序环境不一定有 WHATWG URL，用正则做协议白名单即可。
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

  // 新结构优先，旧 affiliateLinks 仅补齐缺失渠道/URL，避免迁移期丢渠道。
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
      // 当前优先使用商品级短链；拿到小店 appid + 商品 id 后可升级为
      // <store-product appid="..." product-id="..."/> 组件或对应跳转。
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

    // 天猫国际/小红书/抖音：有 shortLink 时优先跳转，否则复制网页链接；
    // miniProgramPath/storeProductId 当前后台不写入，待后续能力接入。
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

definePage({
  data: {
    loading: true,
    notLoggedIn: false,
    loadError: '',
    sessionId: '',
    nickname: '',
    analyzedAt: '',
    skinTypeLabel: '',
    skinAge: null,
    overallScore: null,
    summary: '',
    topFinding: null,
    nextStep: '',
    coverageText: '',
    narrativeSource: '',
    legacy: false,
    hasRadar: false,
    dimensionList: [],   // [{label, score, gradeLabel, details}] 数据明细（雷达图下方保留）
    issues: [],          // consultantReport.issues
    strengths: [],
    zoneList: [],        // [{label, condition, advice}]
    conditions: [],      // faceAnalysis.skinConditions
    routine: null,       // ReportView 每日方案
    safety: null,        // ReportView 安全与成分
    products: [],
    // 产品详情弹层（对齐 H5 ProductDetailModal）
    detailOpen: false,
    detailProduct: null,
    carePlans: [],
    nextFocusText: '',
    skinAgeRange: '',
    dataSourceLabel: '',
    skinStateLabel: '',
    activeSection: 'sec-overview',
  },

  onLoad: function (options) {
    this._rawResult = null;     // 原始结果（旧接口回退）
    this._view = null;          // ReportView（优先）
    this._posterCanvas = null;  // 海报离屏 canvas 节点（懒初始化）
    this._posterBusy = false;

    var sessionId = (options && options.sessionId) || wx.getStorageSync(KEYS.LATEST_SESSION) || '';
    this.setData({ sessionId: sessionId });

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

  loadReport: function (sessionId) {
    var cachedView = reportView.getCachedView(sessionId);
    if (cachedView) {
      this.renderView(cachedView);
      return;
    }
    this.fetchView(sessionId);
  },

  // 优先从 ReportView 接口加载（跨端统一结构）；失败回退旧 session/status
  fetchView: function (sessionId) {
    var self = this;
    reportView.fetchView(sessionId).then(function (view) {
      self.renderView(view);
    }).catch(function (err) {
      if (err && err.statusCode === 404) {
        reportView.clearCachedView(sessionId);
        self.setData({ loading: false, loadError: '报告已归档或不存在' });
        return;
      }
      // 401/403/429 等明确业务错误不回落旧接口，避免二次请求与误导性提示
      if (err && (err.statusCode === 401 || err.statusCode === 403 || err.statusCode === 429)) {
        self.setData({ loading: false, loadError: (err && err.message) || '报告加载失败，请稍后重试' });
        return;
      }
      self.fetchResult(sessionId);
    });
  },

  renderView: function (view) {
    var self = this;
    var data = reportView.toPageData(view);
    if (!data.nickname || data.nickname === '护肤达人' || data.nickname === '您') {
      var currentUser = auth.getUser() || {};
      data.nickname = currentUser.name || data.nickname || '护肤达人';
    }
    self._view = view;
    if (!self._viewTracked) {
      self._viewTracked = true;
      analytics.track('result_view', {
        reportVersion: view.meta && view.meta.reportVersion,
        narrativeSource: view.meta && view.meta.narrativeSource,
      }, self.data.sessionId);
    }
    var products = (data.products || []).map(self.decorateProduct);
    var radarData = RADAR_DIM_ORDER.map(function (key) {
      var dim = null;
      for (var i = 0; i < data.dimensionList.length; i++) {
        if (data.dimensionList[i].key === key) { dim = data.dimensionList[i]; break; }
      }
      return {
        label: util.DIMENSION_LABELS[key] || key,
        score: dim && !dim.notVisible && typeof dim.score === 'number' ? dim.score : null,
      };
    }).filter(function (item) { return typeof item.score === 'number'; });

    self.setData(Object.assign({}, data, {
      loading: false,
      loadError: '',
      products: products,
      hasRadar: radarData.length >= 3,
    }), function () {
      self._radarData = radarData;
      self.initRadar();
    });
  },

  // 本地无缓存时从服务端拉取（历史报告回看场景）
  fetchResult: function (sessionId) {
    var self = this;
    request({
      base: 'advisory',
      url: '/api/advisor/session/status?sessionId=' + encodeURIComponent(sessionId),
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (res.status === 'completed' && res.rawResult) {
        // 不再把完整 rawResult 写入本地：ReportView 缓存已足够加速回看，
        // 完整报告含更多敏感字段，减少本地留存面。
        self.renderResult(res.rawResult);
      } else if (res.status === 'completed' && res.result) {
        self.renderResult(res.result);
      } else {
        self.setData({ loading: false, loadError: '报告不存在或尚未生成' });
      }
    }).catch(function (err) {
      self.setData({ loading: false, loadError: err.message || '报告加载失败' });
    });
  },

  // 把服务端结果（standardizedResult）转成视图数据
  renderResult: function (result) {
    var self = this;
    var r = result || {};
    self._rawResult = r;
    if (!self._viewTracked) {
      self._viewTracked = true;
      analytics.track('result_view', {
        reportVersion: r.reportVersion,
      }, self.data.sessionId);
    }

    var face = r.faceAnalysis && typeof r.faceAnalysis === 'object' ? r.faceAnalysis : {};
    var profile = (r.skinProfile && typeof r.skinProfile === 'object')
      ? r.skinProfile
      : ((r.skinAnalysis && typeof r.skinAnalysis === 'object') ? r.skinAnalysis : {});
    var analysis = (r.analysis && typeof r.analysis === 'object')
      ? r.analysis
      : ((r.skinAnalysis && typeof r.skinAnalysis === 'object') ? r.skinAnalysis : {});
    var consultant = (r.consultantReport && typeof r.consultantReport === 'object')
      ? r.consultantReport
      : {};

    var dims = face.dimensions && typeof face.dimensions === 'object' ? face.dimensions : {};
    var dimKeys = RADAR_DIM_ORDER.filter(function (key) { return dims[key]; }).concat(
      Object.keys(dims).filter(function (key) { return RADAR_DIM_ORDER.indexOf(key) === -1; })
    );
    var dimensionList = [];
    dimKeys.forEach(function (key) {
      var d = dims[key] || {};
      dimensionList.push({
        key: key,
        label: util.DIMENSION_LABELS[key] || key,
        score: typeof d.score === 'number' ? Math.round(d.score) : null,
        gradeLabel: util.GRADE_LABELS[d.grade] || '',
        details: plainText(d.details || ''),
        notVisible: d.notVisible === true,
        attention: d.notVisible !== true && typeof d.score === 'number' && d.score < 70,
        lowConfidence: typeof d.confidence === 'number' && d.confidence < 0.5,
        blackheads: typeof d.blackheads === 'number' ? Math.round(d.blackheads) : null,
        pimples: typeof d.pimples === 'number' ? Math.round(d.pimples) : null,
      });
    });

    // 雷达图数据：固定十维顺序，只画有分数且可见的维度；
    // 不可见维度补 0 会误导用户以为该项得分为 0。
    var radarData = RADAR_DIM_ORDER.map(function (key) {
      var d = dims[key] || {};
      return {
        label: util.DIMENSION_LABELS[key] || key,
        score: d.notVisible === true || typeof d.score !== 'number' ? null : d.score,
      };
    }).filter(function (item) { return typeof item.score === 'number'; });
    var hasRadar = radarData.length >= 3;

    var zoneList = [];
    var zones = face.zoneAnalysis && typeof face.zoneAnalysis === 'object' ? face.zoneAnalysis : {};
    Object.keys(zones).forEach(function (key) {
      var z = zones[key] || {};
      var condition = plainText(z.condition || '');
      var advice = plainText(z.advice || '');
      var zoneScoreKeys = ['oil', 'texture', 'wrinkles', 'spots', 'redness', 'darkCircles', 'firmness', 'contour'];
      var zoneScoreLabels = {
        oil: '水油', texture: '细腻度', wrinkles: '无纹度', spots: '无斑度',
        redness: '无泛红', darkCircles: '眼周', firmness: '紧致度', contour: '轮廓',
      };
      var scores = zoneScoreKeys
        .filter(function (scoreKey) { return typeof z[scoreKey] === 'number'; })
        .map(function (scoreKey) {
          return { key: scoreKey, label: zoneScoreLabels[scoreKey], value: Math.round(z[scoreKey]) };
        });
      if (!condition && !advice && scores.length === 0) return;
      zoneList.push({
        key: key,
        label: util.ZONE_LABELS[key] || key,
        condition: condition,
        advice: advice,
        needsAttention: scores.some(function (item) { return item.value < 70; }) || !!condition,
        scores: scores,
      });
    });

    var issues = (Array.isArray(consultant.issues) ? consultant.issues : []).map(function (i, issueIndex) {
      var item = i && typeof i === 'object' ? i : {};
      var evidenceText = (Array.isArray(item.relatedDimensions) ? item.relatedDimensions : [])
        .map(function (key) {
          var dim = dims[key];
          if (!dim || dim.notVisible === true) return '';
          var label = util.DIMENSION_LABELS[key] || key;
          return typeof dim.score === 'number' ? label + ' ' + Math.round(dim.score) + ' 分' : label;
        })
        .filter(Boolean)
        .join(' · ');
      return {
        id: 'legacy-issue-' + issueIndex,
        title: plainText(item.title || ''),
        severityLabel: util.SEVERITY_LABELS[item.severity] || item.severity || '',
        observation: plainText(item.observation || ''),
        directCauses: plainText(item.directCauses || ''),
        skincarePlan: plainText(item.skincarePlan || ''),
        lifestylePlan: plainText(item.lifestylePlan || ''),
        medicalBoundary: plainText(item.medicalBoundary || ''),
        evidenceText: evidenceText,
      };
    });

    var conditions = (Array.isArray(face.skinConditions) ? face.skinConditions : []).map(function (c, index) {
      var item = c && typeof c === 'object' ? c : {};
      var condition = plainText(item.condition || '');
      var area = plainText(item.area || '');
      return {
        key: condition + '|' + area + '|' + index,
        condition: condition,
        severityLabel: util.SEVERITY_LABELS[item.severity] || item.severity || '',
        area: area,
        description: plainText(item.description || ''),
      };
    });

    var products = (Array.isArray(r.products) ? r.products : []).map(self.decorateProduct);
    var strengths = (Array.isArray(consultant.strengths) ? consultant.strengths : [])
      .map(plainText)
      .filter(Boolean);
    var skinTypeLabel = profile.typeLabel || profile.skinTypeLabel
      || (r.skinType && r.skinType.typeLabel)
      || (face.skinType && (face.skinType.typeLabel || face.skinType.type))
      || (typeof face.skinType === 'string' ? face.skinType : '')
      || '';
    var skinAge = typeof profile.skinAge === 'number' ? profile.skinAge
      : (face.skinAge && face.skinAge.estimated) || null;
    var summary = plainText(consultant.overview || analysis.summary || face.summary || '');
    var reportV3 = r.reportV3 && typeof r.reportV3 === 'object' ? r.reportV3 : null;
    var isLegacy = !(reportV3 || (typeof r.reportVersion === 'number' && r.reportVersion >= 3));
    var mapRoutineSteps = function (steps, prefix) {
      return (Array.isArray(steps) ? steps : []).map(function (step, index) {
        return {
          key: prefix + index,
          text: plainText(step.text || ''),
          productName: plainText(step.productName || ''),
          category: plainText(step.category || ''),
          howToUse: plainText(step.howToUse || ''),
        };
      });
    };
    var routine = reportV3 && reportV3.routine ? {
      morning: mapRoutineSteps(reportV3.routine.morning, 'm'),
      night: mapRoutineSteps(reportV3.routine.night, 'n'),
      note: plainText(reportV3.routine.note || ''),
      formulaCore: plainText(reportV3.routine.formulaCore || ''),
      onlyOneSet: plainText(reportV3.routine.onlyOneSet || ''),
      routineNote: plainText(reportV3.routine.routineNote || ''),
    } : null;
    var rawSafety = reportV3 && reportV3.safety ? reportV3.safety : (r.safetyNotes || null);
    var safetyList = function (value) {
      return (Array.isArray(value) ? value : []).map(plainText).filter(Boolean);
    };
    var safety = rawSafety ? {
      excluded: safetyList(rawSafety.excluded),
      actives: safetyList(rawSafety.actives),
      conflicts: safetyList(rawSafety.conflicts),
      patchTest: plainText(rawSafety.patchTest || ''),
      sunProtection: plainText(rawSafety.sunProtection || ''),
      whenToSeeDoctor: safetyList(rawSafety.whenToSeeDoctor),
      excludedText: safetyList(rawSafety.excluded).join('、'),
      activesText: safetyList(rawSafety.actives).join('、'),
      conflictsText: safetyList(rawSafety.conflicts).join('；'),
      doctorText: safetyList(rawSafety.whenToSeeDoctor).join('；'),
    } : null;
    var next = reportV3 && reportV3.next ? reportV3.next : null;
    var nextFocusText = next && Array.isArray(next.retestFocus)
      ? next.retestFocus.map(plainText).filter(Boolean).join('、')
      : '';
    if (!nextFocusText) {
      nextFocusText = dimensionList
        .filter(function (item) { return !item.notVisible && typeof item.score === 'number'; })
        .sort(function (a, b) { return a.score - b.score; })
        .slice(0, 2)
        .map(function (item) { return item.label; })
        .join('、');
    }
    var carePlans = issues
      .filter(function (item) { return !!item.skincarePlan; })
      .slice(0, 3)
      .map(function (item, index) {
        return { id: 'legacy-plan-' + index, title: item.title, text: item.skincarePlan };
      });
    var dataSourceLabel = r.dataSource === 'questionnaire'
      ? '仅问卷'
      : (r.dataSource ? '面部影像 + 问卷' : '');
    var skinStateLabelMap = {
      bare: '纯素颜', sunscreen: '只涂了防晒', washed: '刚洗完脸',
      light_makeup: '淡妆', heavy_makeup: '浓妆',
    };
    var skinStateLabel = skinStateLabelMap[r.skinState] || '';
    var ageRangeRaw = face.skinAge && face.skinAge.range;
    var skinAgeRange = Array.isArray(ageRangeRaw) && ageRangeRaw.length === 2
      ? ageRangeRaw[0] + '–' + ageRangeRaw[1] + ' 岁'
      : '';
    var scoring = face.scoring || null;
    var coverageText = scoring && typeof scoring.scoredDimensions === 'number'
      ? '基于 ' + scoring.scoredDimensions + '/' + (scoring.totalDimensions || 10) + ' 个有效维度'
      : '';

    self.setData({
      loading: false,
      nickname: plainText(r.nickname || ''),
      analyzedAt: util.formatTime(r.analyzedAt),
      skinTypeLabel: plainText(skinTypeLabel),
      skinAge: skinAge,
      overallScore: typeof face.overallScore === 'number' ? Math.round(face.overallScore) : null,
      summary: summary,
      topFinding: issues.length > 0 ? {
        title: issues[0].title,
        severityLabel: issues[0].severityLabel,
        observation: issues[0].observation,
      } : null,
      nextStep: plainText(consultant.routineNote || (issues[0] && issues[0].skincarePlan) || ''),
      validationMessage: face.validation && face.validation.isValid === false
        ? plainText(face.validation.message || '')
        : '',
      makeupWarning: r.skinState === 'light_makeup' || r.skinState === 'heavy_makeup'
        ? '本次为带妆拍摄，彩妆可能影响肤色、毛孔与瑕疵判断，建议下次素颜复测。'
        : '',
      hasRadar: hasRadar,
      dimensionList: dimensionList,
      issues: issues,
      strengths: strengths,
      zoneList: zoneList,
      conditions: conditions,
      products: products,
      routine: routine,
      safety: safety,
      next: next,
      nextFocusText: nextFocusText,
      carePlans: carePlans,
      coverageText: coverageText,
      dataSourceLabel: dataSourceLabel,
      skinStateLabel: skinStateLabel,
      skinAgeRange: skinAgeRange,
      legacy: isLegacy,
    }, function () {
      self._radarData = radarData;
      self.initRadar();
    });
  },

  // --------------------------------------------------------------------------
  // 任务 3：十维雷达图
  // --------------------------------------------------------------------------

  initRadar: function () {
    var self = this;
    if (!self.data.hasRadar || !self._radarData) return;
    wx.createSelectorQuery().in(self)
      .select('#radarCanvas')
      .fields({ node: true, size: true })
      .exec(function (res) {
        var node = res && res[0] && res[0].node;
        var width = res && res[0] && res[0].width;
        var height = res && res[0] && res[0].height;
        if (!node) return;
        var size = Math.min(width || RADAR_SIZE, height || RADAR_SIZE) || RADAR_SIZE;
        var info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
        radar.drawRadar(node, size, info.pixelRatio || 2, self._radarData, self.data.overallScore);
      });
  },

  // --------------------------------------------------------------------------
  // 任务 1：海报生成
  // --------------------------------------------------------------------------

  // 懒初始化离屏海报 canvas（1440×1920 缓冲，导出即输出尺寸，无需 dpr 缩放）
  initPosterCanvas: function () {
    var self = this;
    if (self._posterCanvas) return Promise.resolve(self._posterCanvas);
    return new Promise(function (resolve, reject) {
      wx.createSelectorQuery().in(self)
        .select('#posterCanvas')
        .fields({ node: true, size: true })
        .exec(function (res) {
          var canvas = res && res[0] && res[0].node;
          if (!canvas) {
            reject(new Error('画布初始化失败'));
            return;
          }
          canvas.width = poster.CERT_WIDTH;
          canvas.height = poster.CERT_HEIGHT;
          self._posterCanvas = canvas;
          resolve(canvas);
        });
    });
  },

  // 组装海报数据：persona 与 gender 均取自当前报告，避免历史报告受最新问卷影响
  buildPosterInput: function () {
    var self = this;
    var r = self._rawResult || {};
    var viewMeta = (self._view && self._view.meta) || {};
    var face = r.faceAnalysis || {};
    var gender = (r.answers && r.answers.gender) || r.gender || viewMeta.gender
      || (face.gender && face.gender.value) || 'female';
    var persona = viewMeta.persona || r.persona || 'guardian';
    var score = typeof viewMeta.overallScore === 'number' ? viewMeta.overallScore : self.data.overallScore;

    // 建议：与 H5 证书完全一致——取该派系 m7 建议前 2 条标题（内嵌于 utils/poster.js，
    // 不再用顾问报告长句：长句会被 fitText 截断，与 H5 观感不一致）
    var advice = poster.getPersonaAdvice(persona);

    // 百分位：公共服务，失败/无数据则不叠加
    var percentilePromise = typeof score === 'number'
      ? request({
          base: 'advisory',
          url: '/api/advisor/score-percentile?score=' + score,
          method: 'GET',
          showError: false,
        }).then(function (res) {
          return {
            percentile: typeof res.percentile === 'number' ? res.percentile : null,
            sampleSize: typeof res.sampleSize === 'number' ? res.sampleSize : 0,
          };
        }).catch(function () { return { percentile: null, sampleSize: 0 }; })
      : Promise.resolve({ percentile: null, sampleSize: 0 });

    return percentilePromise.then(function (stats) {
      var testDate = '';
      var analyzedAt = viewMeta.analyzedAt
        ? util.formatTime(viewMeta.analyzedAt)
        : (self.data.analyzedAt || '');
      if (typeof analyzedAt === 'string' && analyzedAt.length >= 10) testDate = analyzedAt.slice(0, 10);
      var nickname = self.data.nickname;
      if (!nickname || nickname === '护肤达人' || nickname === '您') {
        var currentUser = auth.getUser() || {};
        nickname = currentUser.name || '护肤达人';
      }
      return {
        persona: persona,
        gender: gender,
        nickname: nickname,
        score: score,
        percentile: stats.percentile,
        percentileSampleSize: stats.sampleSize,
        advice: advice,
        testDate: testDate,
        reportId: self.data.sessionId || '',
      };
    });
  },

  // 保存证书入口：先选版式（标准版含二维码 / 分享版无二维码），与 H5 CertVariantPicker 交互一致
  onSavePoster: function () {
    var self = this;
    if (self._posterBusy) return;
    wx.showActionSheet({
      itemList: ['标准版（含评分与二维码）', '分享版（无二维码，适合小红书）'],
      success: function (res) {
        var variant = res.tapIndex === 1 ? 'noqr' : 'qr';
        self.generateAndSavePoster(variant);
      },
      fail: function () {}, // 用户取消：不生成
    });
  },

  generateAndSavePoster: function (variant) {
    var self = this;
    if (self._posterBusy) return;
    self._posterBusy = true;
    wx.showLoading({ title: '生成海报…', mask: true });

    self.initPosterCanvas()
      .then(function (canvas) {
        return self.buildPosterInput().then(function (input) {
          return poster.generatePoster(canvas, input, variant);
        });
      })
      .catch(function (err) {
        // 端侧 canvas 失败时回退服务端 sharp 海报（需登录态与 sessionId）
        if (!self.data.sessionId) throw err;
        return self.downloadServerPoster(variant);
      })
      .then(function (tempFilePath) {
        wx.hideLoading();
        self._posterBusy = false;
        self.saveToAlbum(tempFilePath);
      })
      .catch(function (err) {
        wx.hideLoading();
        self._posterBusy = false;
        wx.showToast({ title: ((err && err.message) || '海报生成失败').slice(0, 28), icon: 'none' });
      });
  },

  // 服务端海报兜底：POST 二进制写临时文件，供 wx.saveImageToPhotosAlbum 使用
  downloadServerPoster: function (variant) {
    var self = this;
    var viewMeta = (self._view && self._view.meta) || {};
    var raw = self._rawResult || {};
    var gender = viewMeta.gender || (raw.faceAnalysis && raw.faceAnalysis.gender && raw.faceAnalysis.gender.value) || 'female';
    var url = config.ADVISORY_BASE_URL.replace(/\/+$/, '') + '/api/advisor/reports/' + encodeURIComponent(self.data.sessionId) + '/poster';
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
          data: { variant: variant, gender: gender === 'male' ? 'male' : 'female' },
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
            var filePath = wx.env.USER_DATA_PATH + '/cert-poster-' + Date.now() + '.png';
            try {
              wx.getFileSystemManager().writeFile({
                filePath: filePath,
                // responseType=arraybuffer 时 res.data 为 ArrayBuffer，wx 类型未细分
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
        // 相册授权被拒 → 保留临时文件以便用户授权后重试，并引导去设置页开启；其它失败清理并提示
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
  // 任务 2：购买渠道
  // --------------------------------------------------------------------------

  // 产品卡片附加字段：
  // - 购买渠道：微信小店有 shortLink 才显示；天猫国际/小红书/抖音复制网页链接
  // - 详情弹层数据：主图+图库（相对路径补子站域名）、功效/成分/用法、产地/规格
  // 注意：旧缓存只有 affiliateLinks（taobao/douyin/xiaohongshu），由 normalizePurchaseLinks 兜底；
  // 本期天猫/小红书/抖音复制的是 http(s) 链接，后续可平滑加小程序 shortLink。
  decorateProduct: function (p) {
    var purchaseLinks = normalizePurchaseLinks(p);
    var buyOptions = buildBuyOptions(purchaseLinks);
    // 主图 + 图库合并去重（相对路径按子站资产补 https://smart.nihplod.cn）
    var image = util.absUrl(p.image || '');
    var images = Array.isArray(p.images) ? p.images : [];
    var gallery = [];
    if (image) gallery.push(image);
    images.forEach(function (u) {
      var abs = util.absUrl(u || '');
      if (abs && gallery.indexOf(abs) === -1) gallery.push(abs);
    });
    // 成分名称规范化（与 H5 ingredient-glossary 同源映射，如「玻尿酸」→「玻尿酸（透明质酸钠）」）
    var keyIngredients = (Array.isArray(p.keyIngredients) ? p.keyIngredients : []).map(function (name) {
      return plainText(ingredients.getIngredientTitle(name));
    });
    // 社交证明（仅算法补足商品携带；门槛与 H5 卡片一致 ≥10%）
    var socialProofText = '';
    if (p.socialProof && p.socialProof.label &&
        typeof p.socialProof.affinity === 'number' && p.socialProof.affinity >= 10) {
      socialProofText = p.socialProof.label + ' · ' + p.socialProof.affinity + '%';
    }
    var benefits = Array.isArray(p.benefits) ? p.benefits : [];
    return Object.assign({}, p, {
      purchaseLinks: purchaseLinks,
      buyOptions: buyOptions,
      origin: plainText(p.origin),
      capacity: plainText(p.capacity),
      displayImage: image,
      galleryImages: gallery,
      reason: plainText(p.reason),
      descriptionText: plainText(p.description),
      howToUse: plainText(p.howToUse),
      benefitsText: benefits.map(plainText).filter(Boolean).join('、'),
      keyIngredients: keyIngredients,
      socialProofText: socialProofText,
      priceText: formatPrice(p.price),
      searchKeyword: p.category ? 'nihplod ' + p.category : '',
    });
  },

  // --------------------------------------------------------------------------
  // 产品详情弹层
  // --------------------------------------------------------------------------

  onOpenProduct: function (e) {
    var index = Number(e.currentTarget.dataset.index);
    var product = this.data.products[index];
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

  noop: function () {},

  // 详情弹层「去小红书了解更多」：小程序无法直接唤起小红书，复刻 H5 搜索词并引导手动搜索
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

  // 四渠道统一购买入口：
  // - 微信小店：优先用商品级 shortLink 跳转（需真机验证 #微信小店:// 链接）
  // - 天猫国际/小红书/抖音：有 shortLink 时跳转，否则复制网页链接
  // TODO(store-product)：拿到小店 appid + 商品 id 后，可改为 <store-product> 组件
  // （基础库 3.5.5+，Windows/Mac 不支持），或继续保留短链跳转。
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
          // 短链不被当前微信版本识别时，至少让用户能复制后到微信内打开。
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
      var platform = dataset.platform || '对应 App';
      if (!url) return;
      wx.setClipboardData({
        data: url,
        success: function () {
          wx.showToast({ title: '链接已复制，打开' + platform + '查看', icon: 'none' });
        },
      });
    }
  },

  onReportFeedback: function (e) {
    var self = this;
    var verdict = e.currentTarget.dataset.verdict;
    if (!verdict || !self.data.sessionId || self._feedbackPending) return;
    self._feedbackPending = true;
    request({
      base: 'advisory',
      url: '/api/advisor/reports/' + encodeURIComponent(self.data.sessionId) + '/feedback',
      method: 'POST',
      showError: false,
      data: {
        targetType: 'report',
        targetKey: 'report',
        verdict: verdict,
      },
    }).then(function () {
      analytics.track('feedback_submit', { targetType: 'report', verdict: verdict }, self.data.sessionId);
      wx.showToast({ title: '感谢反馈', icon: 'success' });
    }).catch(function (err) {
      wx.showToast({ title: (err && err.message) || '反馈失败，请重试', icon: 'none' });
    }).then(function () {
      self._feedbackPending = false;
    });
  },

  onTargetFeedback: function (e) {
    var self = this;
    var targetType = e.currentTarget.dataset.targetType;
    var targetKey = e.currentTarget.dataset.targetKey;
    if (!targetType || !targetKey || !self.data.sessionId || self._feedbackPending) return;
    self._feedbackPending = true;
    request({
      base: 'advisory',
      url: '/api/advisor/reports/' + encodeURIComponent(self.data.sessionId) + '/feedback',
      method: 'POST',
      showError: false,
      data: { targetType: targetType, targetKey: targetKey, verdict: 'inaccurate' },
    }).then(function () {
      analytics.track('feedback_submit', {
        targetType: targetType,
        targetKey: targetKey,
        verdict: 'inaccurate',
      }, self.data.sessionId);
      wx.showToast({ title: '感谢反馈', icon: 'success' });
    }).catch(function (err) {
      wx.showToast({ title: (err && err.message) || '反馈失败，请重试', icon: 'none' });
    }).then(function () {
      self._feedbackPending = false;
    });
  },

  onGoAdvisor: function () {
    var sessionId = this.data.sessionId || '';
    if (sessionId) {
      try {
        var currentUser = auth.getUser() || {};
        if (currentUser.id) {
          wx.setStorageSync(config.STORAGE_KEYS.ADVISOR_REPORT_CONTEXT, {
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

  onGoLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },

  onBackHome: function () {
    wx.switchTab({
      url: '/pages/index/index',
      fail: function () {
        wx.reLaunch({ url: '/pages/index/index' });
      },
    });
  },

  onJumpSection: function (e) {
    var target = e && e.currentTarget && e.currentTarget.dataset
      ? e.currentTarget.dataset.target
      : '';
    if (!target) return;
    this.setData({ activeSection: target });
    wx.createSelectorQuery()
      .select('#' + target)
      .boundingClientRect()
      .selectViewport()
      .scrollOffset()
      .exec(function (res) {
        var rect = res && res[0];
        var viewport = res && res[1];
        if (!rect || !viewport) return;
        var navOffset = 56;
        wx.pageScrollTo({
          scrollTop: Math.max(0, rect.top + (viewport.scrollTop || 0) - navOffset),
          duration: 280,
        });
      });
  },

  onShareAppMessage: function () {
    return {
      title: '我的肌肤得了 ' + (this.data.overallScore || '-') + ' 分，来测测你的！',
      path: '/pages/index/index',
    };
  },
});
