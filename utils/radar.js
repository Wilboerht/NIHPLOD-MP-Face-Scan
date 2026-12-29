// 十维雷达图绘制（canvas 2d）
// data: [{ label, score(0-100) }] 固定十维顺序；centerScore: 中心总分（可空）

var GRID_COLOR = 'rgba(51, 85, 105, 0.12)';
var AXIS_COLOR = 'rgba(51, 85, 105, 0.12)';
var LABEL_COLOR = '#335569';
var DATA_STROKE = '#8B7355';
var DATA_FILL = 'rgba(217, 203, 185, 0.42)';
var CENTER_COLOR = '#173E55';

function pointAt(cx, cy, r, angleRad) {
  return { x: cx + r * Math.cos(angleRad), y: cy + r * Math.sin(angleRad) };
}

function drawRadar(canvas, size, dpr, data, centerScore) {
  var ctx = canvas.getContext('2d');
  var n = data.length;
  if (n < 3) return [];

  // dpr 缩放：缓冲放大 dpr 倍，逻辑坐标不变，保证高分屏不模糊
  canvas.width = size * dpr;
  canvas.height = size * dpr;
  ctx.scale(dpr, dpr);

  var cx = size / 2;
  var cy = size / 2;
  var R = size / 2 - 64; // 留出维度标签空间；左右长标签按两行绘制避免裁切
  var startAngle = -Math.PI / 2; // 第一维在正上方
  var step = (Math.PI * 2) / n;

  ctx.clearRect(0, 0, size, size);

  // 底网格：3 圈（33% / 66% / 100%）
  ctx.strokeStyle = GRID_COLOR;
  ctx.lineWidth = 1;
  for (var ring = 1; ring <= 3; ring++) {
    var r = (R * ring) / 3;
    ctx.beginPath();
    for (var i = 0; i <= n; i++) {
      var p = pointAt(cx, cy, r, startAngle + step * i);
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
  }

  // 轴线 + 维度标签
  ctx.strokeStyle = AXIS_COLOR;
  ctx.font = '11px sans-serif';
  ctx.fillStyle = LABEL_COLOR;
  for (var j = 0; j < n; j++) {
    var a = startAngle + step * j;
    var edge = pointAt(cx, cy, R, a);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(edge.x, edge.y);
    ctx.stroke();

    var lp = pointAt(cx, cy, R + 8, a);
    var align = Math.abs(Math.cos(a)) < 0.3 ? 'center' : (Math.cos(a) > 0 ? 'left' : 'right');
    var baseline = Math.abs(Math.sin(a)) < 0.3 ? 'middle' : (Math.sin(a) > 0 ? 'top' : 'bottom');
    ctx.textAlign = align;
    ctx.textBaseline = baseline;
    var label = data[j].label || '';
    var maxWidth = align === 'center' ? size - 24 : Math.max(44, size / 2 - (R + 8) - 6);
    var lines = [label];
    if (align !== 'center' && label.length > 5) {
      var parts = label.split('/');
      if (parts.length === 2 && parts[0] && parts[1]) {
        lines = [parts[0], parts[1]];
      } else {
        var mid = Math.ceil(label.length / 2);
        lines = [label.slice(0, mid), label.slice(mid)];
      }
    }
    var lineH = 12;
    if (lines.length === 1) {
      ctx.fillText(lines[0], lp.x, lp.y, maxWidth);
    } else {
      var firstY = baseline === 'bottom' ? lp.y - lineH
        : baseline === 'top' ? lp.y
          : lp.y - lineH / 2;
      ctx.fillText(lines[0], lp.x, firstY, maxWidth);
      ctx.fillText(lines[1], lp.x, firstY + lineH, maxWidth);
    }
  }

  // 数据多边形（半透明填充 + 描边）
  var points = [];
  ctx.beginPath();
  for (var k = 0; k <= n; k++) {
    var idx = k % n;
    var score = typeof data[idx].score === 'number' ? data[idx].score : 0;
    var dr = (R * Math.max(0, Math.min(100, score))) / 100;
    var dp = pointAt(cx, cy, dr, startAngle + step * idx);
    if (k === 0) ctx.moveTo(dp.x, dp.y);
    else ctx.lineTo(dp.x, dp.y);
    if (k < n) points.push({ x: dp.x, y: dp.y, index: idx });
  }
  ctx.closePath();
  ctx.fillStyle = DATA_FILL;
  ctx.fill();
  ctx.strokeStyle = DATA_STROKE;
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // 中心总分
  if (typeof centerScore === 'number') {
    ctx.font = '600 30px sans-serif';
    ctx.fillStyle = CENTER_COLOR;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(Math.round(centerScore)), cx, cy - 8);
    ctx.font = '11px sans-serif';
    ctx.fillStyle = LABEL_COLOR;
    ctx.fillText('综合评分', cx, cy + 18);
  }
  return points;
}

module.exports = { drawRadar: drawRadar };
