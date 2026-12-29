var config = require('../config.js');

function unwrap(res) {
  if (res && typeof res === 'object' && res.data !== undefined) return res.data;
  return res || {};
}

function pad2(n) {
  return n < 10 ? '0' + n : '' + n;
}

function toDate(value) {
  var d = value instanceof Date ? value : new Date(value);
  return isNaN(d.getTime()) ? null : d;
}

function formatDateOnly(value) {
  var d = toDate(value);
  if (!d) return '';
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function formatDateTime(value) {
  var d = toDate(value);
  if (!d) return '';
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
    ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function formatPoints(value) {
  var num = Number(value);
  if (!isFinite(num)) return '0';
  var sign = num < 0 ? '-' : '';
  var abs = Math.round(Math.abs(num) * 100) / 100;
  var parts = String(abs).split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return sign + parts.join('.');
}

function resolveImageUrl(url) {
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  if (url.charAt(0) === '/') return config.OFFICIAL_BASE_URL.replace(/\/+$/, '') + url;
  return url;
}

function maskPhone(phone) {
  var value = String(phone || '');
  if (value.length >= 7) return value.slice(0, 3) + '****' + value.slice(-4);
  return value;
}

var LEDGER_TYPE_LABELS = {
  CONSUME: '消费获得',
  REFUND: '退款回赠',
  BIRTHDAY: '生日赠送',
  CHECKIN: '打卡奖励',
  REDEEM: '兑换扣减',
  REDEEM_REFUND: '兑换退回',
  EXPIRE: '积分过期',
  ADJUST: '平台调整',
};

var REDEMPTION_STATUS_LABELS = {
  PENDING: '待履约',
  FULFILLED: '已发货',
  COMPLETED: '已完成',
  AFTER_SALES_REQUESTED: '售后申请中',
  AFTER_SALES_APPROVED: '售后已通过',
  AFTER_SALES_REJECTED: '售后未通过',
  RETURNING: '退货寄回中',
  RETURNED: '已退货',
  REFUNDED: '已退款',
  AFTER_SALES_CLOSED: '售后已关闭',
  CANCELLED: '已取消',
};

function stripHtml(value) {
  return String(value || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

function mapGift(gift, options) {
  var opts = options || {};
  var cost = typeof gift.cost === 'number' && isFinite(gift.cost) ? gift.cost : null;
  var stock = typeof gift.stock === 'number' ? gift.stock : null;
  var soldOut = stock === 0;
  var affordable = !!gift.affordable;
  var statusText = '可兑换';
  var statusClass = 'ok';
  if (soldOut) {
    statusText = '已兑完';
    statusClass = 'soldout';
  } else if (cost === null) {
    statusText = opts.unlockLevelName ? opts.unlockLevelName + '解锁' : '升级解锁';
    statusClass = 'locked';
  } else if (!affordable) {
    statusText = '积分不足';
    statusClass = 'insufficient';
  }
  var action = 'redeem';
  var buttonText = '立即兑换';
  if (soldOut) { action = 'disabled'; buttonText = '已兑完'; }
  else if (cost === null) { action = 'vip'; buttonText = '查看会员权益'; }
  else if (!affordable) { action = 'earn'; buttonText = '去赚积分'; }
  return {
    id: gift.id,
    name: gift.name || '',
    description: gift.description || '',
    descriptionText: stripHtml(gift.description || ''),
    imageUrl: resolveImageUrl(gift.image || ''),
    priceYuan: typeof gift.priceYuan === 'number' ? gift.priceYuan : 0,
    priceText: '参考价 ¥' + formatPoints(gift.priceYuan || 0),
    cost: cost,
    costNumber: cost === null ? '—' : formatPoints(cost),
    costText: cost === null ? (opts.unlockLevelName ? opts.unlockLevelName + '解锁' : '升级解锁') : formatPoints(cost) + ' 积分',
    stock: stock,
    stockText: stock === 0 ? '已兑完' : (stock === null ? '' : '剩余 ' + stock + ' 件'),
    affordable: affordable,
    soldOut: soldOut,
    statusText: statusText,
    statusClass: statusClass,
    action: action,
    buttonText: buttonText,
  };
}

function mapLedgerRow(item) {
  var amount = typeof item.amount === 'number' ? item.amount : 0;
  var expiryText = '';
  if (item.expiresAt && typeof item.remaining === 'number' && item.remaining > 0) {
    expiryText = '剩余 ' + formatPoints(item.remaining) + ' · ' + formatDateOnly(item.expiresAt) + ' 过期';
  }
  var typeLabel = LEDGER_TYPE_LABELS[item.type] || item.type;
  var note = item.note || '';
  var showNote = note && (item.type === 'CONSUME' || item.type === 'CHECKIN' || item.type === 'ADJUST');
  var noteSuffix = showNote ? '（' + note.slice(0, 20) + '）' : '';
  return {
    id: item.id,
    type: item.type,
    typeLabel: typeLabel,
    displayLabel: typeLabel + noteSuffix,
    amount: amount,
    amountText: (amount > 0 ? '+' : '') + formatPoints(amount),
    amountPositive: amount > 0,
    note: note,
    reference: item.reference || '',
    dateText: formatDateTime(item.createdAt),
    dateOnly: formatDateOnly(item.createdAt),
    expiryText: expiryText,
  };
}

function redemptionStatusTone(status) {
  if (status === 'PENDING') return 'pending';
  if (status === 'FULFILLED') return 'fulfilled';
  if (status === 'CANCELLED') return 'cancelled';
  return 'other';
}

function mapRedemptionRow(item) {
  var points = typeof item.points === 'number' ? item.points : 0;
  return {
    id: item.id,
    productName: item.productName || '礼品',
    imageUrl: resolveImageUrl(item.image || ''),
    status: item.status,
    statusText: REDEMPTION_STATUS_LABELS[item.status] || item.status || '',
    statusTone: redemptionStatusTone(item.status),
    points: points,
    pointsText: '-' + formatPoints(points) + ' 积分',
    pointsValueText: formatPoints(points) + ' 积分',
    dateText: formatDateOnly(item.createdAt),
  };
}

module.exports = {
  unwrap: unwrap,
  formatDateOnly: formatDateOnly,
  formatDateTime: formatDateTime,
  formatPoints: formatPoints,
  resolveImageUrl: resolveImageUrl,
  maskPhone: maskPhone,
  LEDGER_TYPE_LABELS: LEDGER_TYPE_LABELS,
  REDEMPTION_STATUS_LABELS: REDEMPTION_STATUS_LABELS,
  stripHtml: stripHtml,
  mapGift: mapGift,
  mapLedgerRow: mapLedgerRow,
  mapRedemptionRow: mapRedemptionRow,
};
