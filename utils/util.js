// 通用工具：日期格式化与展示用标签映射（标签口径与 H5 src/lib/advisor-labels.ts 一致）
var config = require('../config.js');

// 客户端本地日历日 YYYY-MM-DD（analyze 请求 clientDate 字段要求该格式）
function clientDateStr(d) {
  var date = d || new Date();
  var m = date.getMonth() + 1;
  var day = date.getDate();
  return date.getFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (day < 10 ? '0' + day : day);
}

// 媒体 URL 归一化：服务端可能返回相对路径（/uploads/...），补全为绝对地址。
// base 默认子站（图片上传/报告资产）；官网头像等资料类资产传 official
function absUrl(url, base) {
  if (!url) return '';
  var value = String(url);
  // 兼容缺少前导斜杠的相对路径（如 uploads/...），补全为绝对地址
  if (value.indexOf('uploads/') === 0) value = '/' + value;
  if (value.charAt(0) === '/') {
    var origin = base === 'official' ? config.OFFICIAL_BASE_URL : config.ADVISORY_BASE_URL;
    return origin + value;
  }
  // 非本地域名统一 https（小程序/主站生产均启用 HTTPS）
  if (/^http:\/\//i.test(value) && !/^http:\/\/(localhost|127\.0\.0\.1)(?::\d+)?(?=\/|$)/i.test(value)) {
    return value.replace(/^http:/i, 'https:');
  }
  return value;
}

// 展示用纯文本：剥离 HTML 标签并解码常见实体，避免服务端 DOMPurify 清理后
// 遗留的 &lt; / &amp; 在 WXML 中按字面量显示（与 H5 报告文案口径一致）
function plainText(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, '/')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .trim();
}

// ISO 时间 → 本地可读字符串
function formatTime(iso) {
  if (!iso) return '';
  var d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  var p = function (n) { return n < 10 ? '0' + n : '' + n; };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

// 十维标签（同 H5 DIMENSION_LABELS）
var DIMENSION_LABELS = {
  waterOil: '水油平衡',
  skinTone: '肤色均衡度',
  spots: '色斑控制度',
  wrinkles: '细纹改善度',
  uvDamage: '光老化防护度',
  sensitivity: '屏障耐受度',
  darkCircles: '眼周状态',
  firmness: '皮肤弹性',
  acne: '粉刺/痤疮控制度',
  radiance: '光泽度',
};

var DIMENSION_DESCRIPTIONS = {
  waterOil: '皮肤水分与油脂分泌的平衡状态，分数越高越平衡',
  skinTone: '肤色整体均匀度，分数越高越均匀',
  spots: '表面可见色斑、晒斑及色素沉着的控制程度，分数越高越少',
  wrinkles: '干纹、细纹及深层皱纹的改善程度，分数越高越平滑',
  uvDamage: '紫外线造成的光老化防护程度，分数越高防护越好',
  sensitivity: '皮肤屏障功能及耐受度，分数越高越稳定',
  darkCircles: '眼周色素沉着及循环状态，分数越高状态越好',
  firmness: '胶原蛋白支撑力及皮肤紧致度，分数越高越紧致',
  acne: '粉刺、闭口及痤疮的控制程度，分数越高问题越少',
  radiance: '皮肤表面光泽感与通透度，分数越高越透亮',
};

var GRADE_LABELS = {
  excellent: '优秀',
  good: '良好',
  average: '一般',
  fair: '需关注',
  poor: '较差',
};

var SEVERITY_LABELS = {
  mild: '轻度',
  moderate: '中度',
  severe: '重度',
};

// 区域分析标签（zoneAnalysis 的 6 个区域，同 H5 ZoneAnalysis）
var ZONE_LABELS = {
  forehead: '额头',
  tZone: 'T区',
  leftCheek: '左脸颊',
  rightCheek: '右脸颊',
  eyeArea: '眼周',
  jawline: '下颌线',
};

// 拍摄时肌肤状态（face-analyze / analyze 的 skinState 字段，值同 H5 约定）
var SKIN_STATE_OPTIONS = [
  { value: 'bare', label: '素颜' },
  { value: 'sunscreen', label: '涂了防晒' },
  { value: 'washed', label: '刚洗完脸' },
  { value: 'light_makeup', label: '淡妆' },
  { value: 'heavy_makeup', label: '浓妆' },
];

module.exports = {
  clientDateStr: clientDateStr,
  formatTime: formatTime,
  plainText: plainText,
  absUrl: absUrl,
  DIMENSION_LABELS: DIMENSION_LABELS,
  DIMENSION_DESCRIPTIONS: DIMENSION_DESCRIPTIONS,
  GRADE_LABELS: GRADE_LABELS,
  SEVERITY_LABELS: SEVERITY_LABELS,
  ZONE_LABELS: ZONE_LABELS,
  SKIN_STATE_OPTIONS: SKIN_STATE_OPTIONS,
};
