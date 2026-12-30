// 肌肤变化趋势图（canvas 2d）
// 对齐 H5 TrendChart：640×230 逻辑坐标、Catmull-Rom 平滑曲线、渐变面积、自适应 Y 轴、选中点高亮。

var W = 640;
var H = 230;
var PAD_L = 36;
var PAD_R = 16;
var PAD_TOP = 18;
var PAD_BOTTOM = 34;

var LINE_COLOR = '#5B7CAE';
var LABEL_COLOR = '#173E55';
var INK_SOFT = '#4F6B7A';
var DOT_STROKE = '#FFFFFF';
var DOT_IDLE_FILL = '#FBF8F1';

// ISO 时间 → "M/D"（与 H5 趋势图 x 轴口径一致）
function fmtMonthDay(iso) {
  var d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return (d.getMonth() + 1) + '/' + d.getDate();
}

function buildDomain(scores) {
  var min = scores[0];
  var max = scores[0];
  for (var i = 1; i < scores.length; i++) {
    if (scores[i] < min) min = scores[i];
    if (scores[i] > max) max = scores[i];
  }
  var dataSpan = max - min;
  var domainPadding = Math.max(4, Math.round(dataSpan * 0.35));
  var lo = Math.max(0, Math.floor((min - domainPadding) / 5) * 5);
  var hi = Math.min(100, Math.ceil((max + domainPadding) / 5) * 5);
  if (hi - lo < 10) hi = Math.min(100, lo + 10);
  if (hi - lo < 10) lo = Math.max(0, hi - 10);
  return { lo: lo, hi: hi };
}

function buildXPositions(dates) {
  var times = dates.map(function (iso) { return new Date(iso).getTime(); });
  var valid = times.every(function (value) { return isFinite(value); });
  var tMin = valid ? Math.min.apply(null, times) : 0;
  var tMax = valid ? Math.max.apply(null, times) : 0;
  var tSpan = tMax - tMin;
  var xs = [];
  for (var i = 0; i < dates.length; i++) {
    xs.push(valid && tSpan > 0 ? PAD_L + ((times[i] - tMin) / tSpan) * (W - PAD_L - PAD_R) : W / 2);
  }
  return xs;
}

function endpointSlope(h0, h1, d0, d1) {
  var m = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
  if (m * d0 <= 0) return 0;
  if (d0 * d1 <= 0 && Math.abs(m) > 3 * Math.abs(d0)) return 3 * d0;
  return m;
}

// 单调三次 Hermite（PCHIP）：x 轴严格单调、段内不过冲，避免 Catmull-Rom 在稀疏/陡变点生成回折环
function monotoneSlopes(points) {
  var n = points.length;
  var h = [];
  var delta = [];
  var m = [];
  var i;
  for (i = 0; i < n - 1; i++) {
    h[i] = Math.max(points[i + 1].x - points[i].x, 1e-6);
    delta[i] = (points[i + 1].y - points[i].y) / h[i];
  }
  m[0] = delta[0];
  m[n - 1] = delta[n - 2];
  if (n === 2) return m;
  m[0] = endpointSlope(h[0], h[1], delta[0], delta[1]);
  m[n - 1] = endpointSlope(h[n - 2], h[n - 3], delta[n - 2], delta[n - 3]);
  for (i = 1; i < n - 1; i++) {
    if (delta[i - 1] * delta[i] <= 0) {
      m[i] = 0;
    } else {
      var w1 = 2 * h[i] + h[i - 1];
      var w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i]);
    }
  }
  return m;
}

function smoothPath(points) {
  if (points.length < 2) return null;
  var segments = [];
  var start = { x: points[0].x, y: points[0].y };
  if (points.length === 2) {
    segments.push({ type: 'L', x: points[1].x, y: points[1].y });
    return { start: start, segments: segments };
  }
  var slopes = monotoneSlopes(points);
  for (var i = 0; i < points.length - 1; i++) {
    var p1 = points[i];
    var p2 = points[i + 1];
    var dx = (p2.x - p1.x) / 3;
    segments.push({
      type: 'C',
      c1x: p1.x + dx,
      c1y: p1.y + slopes[i] * dx,
      c2x: p2.x - dx,
      c2y: p2.y - slopes[i + 1] * dx,
      x: p2.x,
      y: p2.y,
    });
  }
  return { start: start, segments: segments };
}

function tracePath(ctx, path) {
  ctx.beginPath();
  ctx.moveTo(path.start.x, path.start.y);
  for (var i = 0; i < path.segments.length; i++) {
    var seg = path.segments[i];
    if (seg.type === 'L') ctx.lineTo(seg.x, seg.y);
    else ctx.bezierCurveTo(seg.c1x, seg.c1y, seg.c2x, seg.c2y, seg.x, seg.y);
  }
}

// canvas: canvas 2d 节点；width/height: 逻辑 px；dpr: 设备像素比；options.activeIndex: 选中点索引
function drawTrend(canvas, width, height, dpr, dates, scores, options) {
  if (!canvas || !dates || !scores) return;
  var n = Math.min(dates.length, scores.length);
  if (n < 2 || width <= 0 || height <= 0) return;

  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  var ctx = canvas.getContext('2d');
  if (!ctx) return;
  var scale = width / W;
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0);
  ctx.clearRect(0, 0, W, H);

  var domain = buildDomain(scores);
  var lo = domain.lo;
  var hi = domain.hi;
  var xs = buildXPositions(dates);
  var plotBottom = H - PAD_BOTTOM;
  var plotHeight = plotBottom - PAD_TOP;
  function py(score) {
    return PAD_TOP + ((hi - score) / (hi - lo)) * plotHeight;
  }

  var points = [];
  for (var i = 0; i < n; i++) {
    points.push({ x: xs[i], y: py(scores[i]), score: scores[i], date: dates[i] });
  }

  // 刻度参考线：上/中虚线、底部实线
  var midValue = Math.round((hi + lo) / 2);
  var ticks = [hi, midValue, lo];
  ctx.lineWidth = 1;
  ctx.font = '400 20px sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (var t = 0; t < ticks.length; t++) {
    var tickValue = ticks[t];
    var gy = py(tickValue);
    ctx.save();
    ctx.strokeStyle = t === 2 ? 'rgba(91, 124, 174, 0.18)' : 'rgba(91, 124, 174, 0.10)';
    ctx.setLineDash(t === 2 ? [] : [2, 6]);
    ctx.beginPath();
    ctx.moveTo(PAD_L, gy);
    ctx.lineTo(W - PAD_R, gy);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = 'rgba(79, 107, 122, 0.72)';
    ctx.fillText(String(tickValue), PAD_L - 8, gy + 1);
  }

  var path = smoothPath(points);

  // 渐变面积
  if (path && path.segments && path.start) {
    tracePath(ctx, path);
    ctx.lineTo(points[n - 1].x, plotBottom);
    ctx.lineTo(points[0].x, plotBottom);
    ctx.closePath();
    var grad = ctx.createLinearGradient(0, PAD_TOP, 0, plotBottom);
    grad.addColorStop(0, 'rgba(91, 124, 174, 0.18)');
    grad.addColorStop(0.55, 'rgba(91, 124, 174, 0.05)');
    grad.addColorStop(1, 'rgba(91, 124, 174, 0)');
    ctx.fillStyle = grad;
    ctx.fill();

    // 曲线
    tracePath(ctx, path);
    ctx.strokeStyle = LINE_COLOR;
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  var activeIndex = options && typeof options.activeIndex === 'number' ? options.activeIndex : null;
  if (activeIndex !== null && (activeIndex < 0 || activeIndex >= n)) activeIndex = null;
  var latestIndex = n - 1;

  // 选中参考线
  if (activeIndex !== null) {
    var activePoint = points[activeIndex];
    ctx.save();
    ctx.strokeStyle = 'rgba(91, 124, 174, 0.25)';
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(activePoint.x, PAD_TOP);
    ctx.lineTo(activePoint.x, plotBottom);
    ctx.stroke();
    ctx.restore();
  }

  function drawCircle(x, y, radius, fill, stroke, strokeWidth) {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = strokeWidth;
      ctx.stroke();
    }
  }

  // 光环
  if (activeIndex === null) {
    drawCircle(points[latestIndex].x, points[latestIndex].y, 9.5, 'rgba(91, 124, 174, 0.12)', null, 0);
  } else {
    drawCircle(points[activeIndex].x, points[activeIndex].y, 11, 'rgba(91, 124, 174, 0.16)', null, 0);
  }

  // 数据点：最新 / 选中点始终显示；点数 <= 4 时全部显示
  for (var d = 0; d < n; d++) {
    var isLatest = d === latestIndex;
    var isActive = activeIndex === d;
    if (isLatest || isActive) {
      drawCircle(points[d].x, points[d].y, 5.5, LINE_COLOR, DOT_STROKE, 2.2);
    } else if (n <= 4) {
      drawCircle(points[d].x, points[d].y, 3.4, DOT_IDLE_FILL, LINE_COLOR, 2.2);
    }
  }

  // x 轴首末日期（跨年补年份）
  var firstYear = new Date(dates[0]).getFullYear();
  var lastYear = new Date(dates[n - 1]).getFullYear();
  var crossYear = isFinite(firstYear) && isFinite(lastYear) && firstYear !== lastYear;
  var labelY = H - 8;
  ctx.textBaseline = 'alphabetic';
  ctx.font = '400 24px sans-serif';
  ctx.fillStyle = INK_SOFT;
  ctx.textAlign = 'left';
  var firstLabel = fmtMonthDay(dates[0]);
  if (crossYear) firstLabel = firstYear + '.' + firstLabel;
  ctx.fillText(firstLabel, points[0].x, labelY);
  ctx.font = '600 24px sans-serif';
  ctx.fillStyle = LABEL_COLOR;
  ctx.textAlign = 'right';
  ctx.fillText(fmtMonthDay(dates[n - 1]), points[n - 1].x, labelY);
}

// 根据点击的横向像素（相对画布）选出最近的数据点；超出阈值返回 -1
function pickNearestIndex(touchX, viewWidth, dates) {
  if (!(viewWidth > 0) || !dates || !dates.length) return -1;
  var xs = buildXPositions(dates);
  var best = -1;
  var bestDist = Infinity;
  for (var i = 0; i < xs.length; i++) {
    var actualX = (xs[i] / W) * viewWidth;
    var dist = Math.abs(actualX - touchX);
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  // 命中热区：与 H5 透明圆 r=40 逻辑像素（按 310px 宽约 19px）保持同量级
  return bestDist <= Math.max(24, (viewWidth / W) * 40) ? best : -1;
}

module.exports = {
  W: W,
  H: H,
  drawTrend: drawTrend,
  pickNearestIndex: pickNearestIndex,
  fmtMonthDay: fmtMonthDay,
};
