// 证书海报端侧合成（服务端海报不可用时的兜底，模板与服务端新版一致）
// 底图：8 派 × 男女成品证书 1440×1920（静态元素已烘焙），叠加昵称/建议/总分/百分位
var config = require('../config.js');

var CERT_WIDTH = 1440;
var CERT_HEIGHT = 1920;
var TEXT_COLOR = '#173E55';
var FONT_STACK = '"NIHPLOD Han Sans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';

var VALID_PERSONAS = {
  sensitive: true, minimalist: true, luxury: true, ageless: true,
  desert: true, oily: true, combination: true, guardian: true,
};

// 派系建议（与 H5 result-content.json 的 m7.suggestions 前 2 条标题保持一致）
var PERSONA_ADVICE = {
  sensitive: ['优先修复屏障再叠加功效', '舒缓成分建议日常维持使用，不局限急救场景'],
  minimalist: ['优先选对产品，而非堆砌产品', '选定方案后减少频繁更换'],
  luxury: ['优先关注配方技术，不只看营销宣传', '综合考量产品全维度体验'],
  ageless: ['兼顾成分与渗透技术', '重视成分协同，规避冲突叠加'],
  desert: ['不能只注重补水，补油锁水优先级很高', '严格控制清洁强度'],
  oily: ['拒绝过度清洁', '控油同时不能省略保湿'],
  combination: ['分区处理诉求', '同一瓶面霜通过涂抹厚薄实现分区'],
  guardian: ['防晒是对抗光老化最重要防线', '抗氧化建议提前布局'],
};

function certImageUrl(persona, gender) {
  var p = VALID_PERSONAS[persona] ? persona : 'guardian';
  var g = gender === 'male' ? 'male' : 'female';
  return config.ADVISORY_BASE_URL + '/images/cert/' + p + '_' + g + '.webp';
}

function getPersonaAdvice(persona) {
  var p = VALID_PERSONAS[persona] ? persona : 'guardian';
  return (PERSONA_ADVICE[p] || PERSONA_ADVICE.guardian).slice(0, 2);
}

function fitByChars(value, maxChars) {
  var trimmed = String(value || '').trim();
  var chars = Array.from ? Array.from(trimmed) : trimmed.split('');
  return chars.length > maxChars ? chars.slice(0, maxChars - 1).join('') + '…' : chars.join('');
}

function fitText(value, maxChars) {
  var trimmed = String(value || '').trim();
  return trimmed.length > maxChars ? trimmed.slice(0, maxChars - 1) + '…' : trimmed;
}

function cleanAdvice(advice) {
  if (!Array.isArray(advice)) return [];
  return advice
    .filter(function (s) { return typeof s === 'string' && !!s.trim(); })
    .slice(0, 2);
}

function loadCanvasImage(canvas, url) {
  return new Promise(function (resolve, reject) {
    wx.getImageInfo({
      src: url,
      success: function (info) {
        var img = canvas.createImage();
        img.onload = function () { resolve(img); };
        img.onerror = function () { reject(new Error('证书底图解析失败')); };
        img.src = info.path;
      },
      fail: function () { reject(new Error('证书底图下载失败')); },
    });
  });
}

function loadCertImage(canvas, persona, gender) {
  var url = certImageUrl(persona, gender);
  return loadCanvasImage(canvas, url).catch(function () {
    if ((VALID_PERSONAS[persona] ? persona : 'guardian') === 'guardian') {
      throw new Error('证书底图下载失败');
    }
    return loadCanvasImage(canvas, certImageUrl('guardian', gender));
  });
}

// 坐标/字号/颜色与 H5 服务端海报 src/lib/report/poster.ts 的 SVG 叠层保持一致
function drawOverlays(ctx, input) {
  ctx.fillStyle = TEXT_COLOR;

  var rawNickname = input.nickname ? String(input.nickname).trim() : '';
  var nickname = rawNickname
    ? '用户' + fitByChars(rawNickname, 7) + '的肌智派系是'
    : '用户的肌智派系是';
  ctx.font = '36px ' + FONT_STACK;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(nickname, 88, 322);

  var advice = cleanAdvice(input.advice);
  var lines = advice.length > 0 ? advice : ['请结合完整报告查看护肤建议'];
  ctx.font = '24px ' + FONT_STACK;
  ctx.globalAlpha = 0.82;
  for (var i = 0; i < lines.length && i < 2; i++) {
    ctx.fillText(fitText(lines[i], 20), 90, 668 + i * 40);
  }
  ctx.globalAlpha = 1;

  var scoreText = typeof input.score === 'number' && isFinite(input.score)
    ? String(Math.round(input.score))
    : '—';
  ctx.font = '600 154px ' + FONT_STACK;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(scoreText, 282, 1305);

  var hasPercentile = typeof input.percentile === 'number' && isFinite(input.percentile);
  var percentile = hasPercentile ? Math.round(input.percentile) : null;
  var percentileSize = hasPercentile && percentile >= 100 ? 66 : 78;
  ctx.font = '600 ' + percentileSize + 'px ' + FONT_STACK;
  ctx.fillText(hasPercentile ? percentile + '%' : '—', 557, 1170);
}

function generatePoster(canvas, input) {
  return loadCertImage(canvas, input.persona, input.gender).then(function (img) {
    var ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, CERT_WIDTH, CERT_HEIGHT);
    ctx.drawImage(img, 0, 0, CERT_WIDTH, CERT_HEIGHT);
    drawOverlays(ctx, input);
    return new Promise(function (resolve, reject) {
      wx.canvasToTempFilePath({
        canvas: canvas,
        x: 0,
        y: 0,
        width: CERT_WIDTH,
        height: CERT_HEIGHT,
        destWidth: CERT_WIDTH,
        destHeight: CERT_HEIGHT,
        success: function (res) { resolve(res.tempFilePath); },
        fail: function () { reject(new Error('海报导出失败')); },
      });
    });
  });
}

module.exports = {
  CERT_WIDTH: CERT_WIDTH,
  CERT_HEIGHT: CERT_HEIGHT,
  certImageUrl: certImageUrl,
  getPersonaAdvice: getPersonaAdvice,
  generatePoster: generatePoster,
};
