// 品牌字体按 CDN 加载（与测肤 H5 同源：Futura LT + 思源黑体 CN）
var FONT_BASE = 'https://smart.nihplod.cn/fonts/';

var FONTS = [
  { family: 'NIHPLOD Futura', file: 'futura-lt-medium.woff2' },
  { family: 'NIHPLOD Futura Light', file: 'futura-lt-light.woff2' },
  { family: 'NIHPLOD Futura Heavy', file: 'futura-lt-heavy.woff2' },
  { family: 'NIHPLOD Han Sans', file: 'source-han-sans-cn-regular.woff2' },
  { family: 'NIHPLOD Han Sans Light', file: 'source-han-sans-cn-light.woff2' },
  { family: 'NIHPLOD Han Sans Medium', file: 'source-han-sans-cn-medium.woff2' },
  { family: 'NIHPLOD Han Sans Bold', file: 'source-han-sans-cn-bold.woff2' },
];

var started = false;

function loadBrandFonts() {
  if (started || typeof wx === 'undefined' || !wx.loadFontFace) return;
  started = true;
  FONTS.forEach(function (item) {
    try {
      wx.loadFontFace({
        family: item.family,
        source: 'url("' + FONT_BASE + item.file + '")',
        desc: { style: 'normal', weight: 'normal' },
        global: true,
        fail: function () {},
      });
    } catch (e) {}
  });
}

module.exports = {
  loadBrandFonts: loadBrandFonts,
};
