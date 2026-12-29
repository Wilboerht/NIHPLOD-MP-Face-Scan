var factionContent = require('../../utils/faction-content.js');
var config = require('../../config.js');
var definePage = require('../../utils/page.js').definePage;

var FACTION_META = {
  sensitive: { icon: 'feather', accent: '#E4A6B5' },
  minimalist: { icon: 'circle', accent: '#A9A29A' },
  luxury: { icon: 'gem', accent: '#C9A86C' },
  ageless: { icon: 'snowflake', accent: '#A8C6DF' },
  desert: { icon: 'sun', accent: '#D9B98C' },
  oily: { icon: 'flame', accent: '#E0A75E' },
  combination: { icon: 'blend', accent: '#C98B98' },
  guardian: { icon: 'shield', accent: '#A8C4A1' },
};

function hexToRgb(hex) {
  var value = String(hex || '').replace('#', '');
  if (value.length === 3) {
    value = value.charAt(0) + value.charAt(0) + value.charAt(1) + value.charAt(1) + value.charAt(2) + value.charAt(2);
  }
  var num = parseInt(value, 16);
  if (isNaN(num)) return { r: 201, g: 168, b: 108 };
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

function toHex(rgb) {
  function part(n) {
    var s = Math.max(0, Math.min(255, Math.round(n))).toString(16);
    return s.length < 2 ? '0' + s : s;
  }
  return '#' + part(rgb.r) + part(rgb.g) + part(rgb.b);
}

function mixHex(colorA, colorB, weightA) {
  var a = hexToRgb(colorA);
  var b = hexToRgb(colorB);
  return toHex({
    r: a.r * weightA + b.r * (1 - weightA),
    g: a.g * weightA + b.g * (1 - weightA),
    b: a.b * weightA + b.b * (1 - weightA),
  });
}

function rgba(hex, alpha) {
  var c = hexToRgb(hex);
  return 'rgba(' + c.r + ',' + c.g + ',' + c.b + ',' + alpha + ')';
}

function stepNum(index) {
  var n = index + 1;
  return n < 10 ? '0' + n : String(n);
}

function decorateType(item) {
  var meta = FACTION_META[item.ipKey] || FACTION_META.luxury;
  var accent = meta.accent;
  var suggestions = (item.suggestions || []).map(function (sg, index) {
    return {
      title: sg.title,
      content: sg.content,
      num: stepNum(index),
    };
  });
  var advantages = (item.advantages || []).map(function (adv, index) {
    return {
      title: adv.title,
      content: adv.content,
      num: stepNum(index),
    };
  });
  var formulaChips = String(item.formulaCore || '')
    .split(/\s*[·・]\s*/)
    .filter(function (part) { return !!part; });
  return {
    ipKey: item.ipKey,
    typeName: item.typeName,
    route: item.route,
    persona: item.persona,
    intro: item.intro || item.persona,
    dailyTitle: item.dailyTitle || '我们建议的护肤日常',
    morning: item.morning,
    night: item.night,
    dailyNote: item.dailyNote || '',
    advantagesTitle: item.advantagesTitle || '优势高光',
    advantages: advantages,
    formulaTitle: item.formulaTitle || (item.typeName + '的精准护肤公式'),
    formulaCore: item.formulaCore || '',
    formulaChips: formulaChips,
    suggestions: suggestions,
    onlyOneSet: item.onlyOneSet || '',
    icon: meta.icon,
    accent: accent,
    accentSoft: rgba(accent, 0.2),
    stepBorder: rgba(accent, 0.42),
    stepBg: mixHex(accent, '#FBF8F1', 0.14),
    stepColor: mixHex(accent, '#173E55', 0.26),
    ctaBackground: 'linear-gradient(135deg, ' + mixHex(accent, '#FFFDF8', 0.16) + ' 0%, ' + mixHex(accent, '#F8F1E7', 0.34) + ' 100%)',
    ctaBorder: rgba(accent, 0.4),
    ctaColor: mixHex(accent, '#173E55', 0.24),
  };
}

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    types: [],
    detail: null,
    detailOpen: false,
  },

  onLoad: function () {
    var assetBase = config.ADVISORY_BASE_URL;
    var types = (factionContent.list || []).map(function (item) {
      var decorated = decorateType(item);
      decorated.portrait = assetBase + '/images/character/' + item.ipKey + '/' + item.ipKey + '_female.webp';
      decorated.iconUrl = assetBase + '/mp-assets/icons/' + decorated.icon + '.png';
      return decorated;
    });
    this.setData({ types: types });
  },

  onOpenDetail: function (e) {
    var index = Number(e.currentTarget.dataset.index);
    var detail = this.data.types[index];
    if (!detail) return;
    this.setData({ detail: detail, detailOpen: true });
  },

  onCloseDetail: function () {
    this.setData({ detailOpen: false });
  },

  noop: function () {},

  onStartTest: function () {
    this.setData({ detailOpen: false });
    try {
      wx.setStorageSync('mp_home_autostart', '1');
    } catch (e) {}
    wx.reLaunch({ url: '/pages/index/index' });
  },
});
