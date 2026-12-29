// 业务日（Asia/Shanghai）：与服务端配额/打卡积分/复测窗口口径一致
// 注意：展示与趋势按本地日聚合的地方仍可用 util.clientDateStr；涉及“今天打卡/补卡”的业务日必须用本工具。
var SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

function pad2(n) {
  return n < 10 ? '0' + n : '' + n;
}

function todayStr(now) {
  var shifted = new Date((now instanceof Date ? now.getTime() : Date.now()) + SHANGHAI_OFFSET_MS);
  return shifted.getUTCFullYear() + '-' + pad2(shifted.getUTCMonth() + 1) + '-' + pad2(shifted.getUTCDate());
}

function addDays(dateStr, delta) {
  var d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + delta);
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
}

module.exports = {
  todayStr: todayStr,
  addDays: addDays,
};
