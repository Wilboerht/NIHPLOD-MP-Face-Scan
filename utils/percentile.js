// 综合评分百分位兜底（与 H5 src/lib/score-percentile.ts 的种子分布算法一致）
// 接口不可用时仍能展示「击败了全国 X% 的用户」，避免封面出现「—」或阻塞分享。
var MIN_PERCENTILE_SAMPLE_SIZE = 50;
var REAL_PERCENTILE_MAX = 97;

function buildDistribution(buckets) {
  var clean = (buckets || []).filter(function (bucket) {
    return bucket && isFinite(bucket.score) && isFinite(bucket.count) && bucket.count > 0;
  });
  var total = 0;
  for (var i = 0; i < clean.length; i++) total += clean[i].count;
  return { buckets: clean, total: total };
}

function percentileFromDistribution(dist, score) {
  if (!dist || dist.total < MIN_PERCENTILE_SAMPLE_SIZE) return null;
  var boundedScore = Math.min(100, Math.max(0, Number(score) || 0));
  var below = 0;
  for (var i = 0; i < dist.buckets.length; i++) {
    if (dist.buckets[i].score < boundedScore) below += dist.buckets[i].count;
  }
  return Math.min(REAL_PERCENTILE_MAX, Math.max(1, Math.round((below / dist.total) * 100)));
}

var INITIAL_BUCKETS = [];
for (var index = 0; index < 30; index++) {
  var score = 40 + index * 2;
  var z = (score - 61) / 12.5;
  var weight = Math.exp(-0.5 * z * z);
  INITIAL_BUCKETS.push({ score: score, count: Math.max(1, Math.round(weight * 30)) });
}
var SEED_DISTRIBUTION = buildDistribution(INITIAL_BUCKETS);

function fallbackPercentileForScore(score) {
  var boundedScore = isFinite(score) ? Number(score) : 80;
  var value = percentileFromDistribution(SEED_DISTRIBUTION, boundedScore);
  return value === null ? 1 : value;
}

function normalizePercentile(value, score) {
  if (typeof value === 'number' && isFinite(value)) {
    return Math.round(Math.min(100, Math.max(1, value)));
  }
  return fallbackPercentileForScore(score);
}

module.exports = {
  fallbackPercentileForScore: fallbackPercentileForScore,
  normalizePercentile: normalizePercentile,
  SEED_DISTRIBUTION: SEED_DISTRIBUTION,
};
