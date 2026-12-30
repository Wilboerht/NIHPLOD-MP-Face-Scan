// 评分为档位与关注阈值（与 H5 src/lib/score-bands.ts 一致）
var SCORE_BANDS = [
  { key: 'excellent', label: '优秀', min: 85, color: '#2F6B40', background: 'rgba(47,107,64,0.16)', border: 'rgba(47,107,64,0.36)' },
  { key: 'good', label: '良好', min: 70, color: '#3D7A4D', background: 'rgba(61,122,77,0.14)', border: 'rgba(61,122,77,0.34)' },
  { key: 'average', label: '一般', min: 55, color: '#6F5A41', background: 'rgba(201,168,108,0.28)', border: 'rgba(166,128,40,0.42)' },
  { key: 'fair', label: '需关注', min: 40, color: '#8A532F', background: 'rgba(176,106,59,0.18)', border: 'rgba(176,106,59,0.44)' },
  { key: 'poor', label: '较差', min: 0, color: '#A33A36', background: 'rgba(212,76,71,0.16)', border: 'rgba(212,76,71,0.42)' },
];

var ATTENTION_SCORE_THRESHOLD = 70;
var SCORE_NOISE_THRESHOLD = 3;
var SKIN_AGE_NOISE_THRESHOLD = 2;
var SCORE_DIRECTION_HINT = '0–100 分，分数越高代表该维度状态越好';

function getScoreBand(score) {
  if (typeof score !== 'number' || !isFinite(score)) return null;
  var bounded = Math.min(100, Math.max(0, score));
  for (var i = 0; i < SCORE_BANDS.length; i++) {
    if (bounded >= SCORE_BANDS[i].min) return SCORE_BANDS[i];
  }
  return SCORE_BANDS[SCORE_BANDS.length - 1];
}

function bandStyle(band) {
  if (!band) return '';
  return 'color:' + band.color + ';background:' + band.background + ';border-color:' + band.border + ';';
}

function isAttentionScore(score) {
  return typeof score === 'number' && isFinite(score) && score < ATTENTION_SCORE_THRESHOLD;
}

function severityClass(severity) {
  if (severity === 'severe') return 'sev-severe';
  if (severity === 'moderate') return 'sev-moderate';
  return 'sev-mild';
}

function severityLabel(severity) {
  if (severity === 'severe') return '重度';
  if (severity === 'moderate') return '中度';
  return '轻度';
}

function severityLabelSummary(severity) {
  if (severity === 'severe') return '重点';
  if (severity === 'moderate') return '中度';
  return '轻微';
}

module.exports = {
  SCORE_BANDS: SCORE_BANDS,
  ATTENTION_SCORE_THRESHOLD: ATTENTION_SCORE_THRESHOLD,
  SCORE_NOISE_THRESHOLD: SCORE_NOISE_THRESHOLD,
  SKIN_AGE_NOISE_THRESHOLD: SKIN_AGE_NOISE_THRESHOLD,
  SCORE_DIRECTION_HINT: SCORE_DIRECTION_HINT,
  getScoreBand: getScoreBand,
  bandStyle: bandStyle,
  isAttentionScore: isAttentionScore,
  severityClass: severityClass,
  severityLabel: severityLabel,
  severityLabelSummary: severityLabelSummary,
};
