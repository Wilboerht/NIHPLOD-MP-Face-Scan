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

function decodeHtmlEntities(value) {
  return String(value || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#x2F;/gi, '/')
    .replace(/&amp;/gi, '&');
}

function htmlToText(value) {
  if (typeof value !== 'string') return '';
  var text = value
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\s*\/\s*(p|div|li|h[1-6]|tr|blockquote)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '');
  return decodeHtmlEntities(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function giftMainImage(gift) {
  var candidates = [gift.image, gift.imageUrl, gift.coverImage, gift.cover];
  if (Array.isArray(gift.images)) {
    gift.images.forEach(function (img) {
      candidates.push(typeof img === 'string' ? img : (img && img.url));
    });
  }
  for (var i = 0; i < candidates.length; i++) {
    var resolved = resolveImageUrl(candidates[i] || '');
    if (resolved) return resolved;
  }
  return '';
}

function resolveGiftDetail(gift, imageUrl) {
  var raw = gift && gift.detail && typeof gift.detail === 'object' ? gift.detail : {};
  var images = [];
  var rawImages = Array.isArray(raw.images) ? raw.images : [];
  rawImages.forEach(function (img) {
    var resolved = resolveImageUrl(typeof img === 'string' ? img : (img && img.url) || '');
    if (resolved && images.indexOf(resolved) === -1) images.push(resolved);
  });
  if (images.length === 0 && imageUrl) images.push(imageUrl);

  var categoryName = '';
  if (raw.category && typeof raw.category === 'object') {
    categoryName = String(raw.category.name || '').trim();
  } else if (typeof raw.category === 'string') {
    categoryName = raw.category.trim();
  }

  var originText = '';
  if (raw.origin === undefined) originText = '产地 法国';
  else if (String(raw.origin).trim()) originText = '产地 ' + String(raw.origin).trim();

  var metaParts = [];
  if (categoryName) metaParts.push(categoryName);
  if (originText) metaParts.push(originText);

  var benefits = [];
  if (Array.isArray(raw.benefits)) {
    raw.benefits.forEach(function (item) {
      var text = htmlToText(item);
      if (text) benefits.push(text);
    });
  }

  var dimensionLink = raw.dimensionLink && typeof raw.dimensionLink === 'object' ? raw.dimensionLink : null;
  return {
    detailName: htmlToText(raw.name) || gift.name || '',
    capacity: htmlToText(raw.capacity),
    metaText: metaParts.join(' · '),
    dimensionName: dimensionLink && dimensionLink.dimension ? String(dimensionLink.dimension) : '',
    dimensionScore: dimensionLink && typeof dimensionLink.score === 'number' ? dimensionLink.score : '',
    galleryImages: images,
    reason: htmlToText(raw.reason),
    description: htmlToText(raw.description),
    benefitsText: benefits.join('、'),
    ingredients: htmlToText(raw.ingredients),
    usage: htmlToText(raw.usage),
    searchKeyword: categoryName ? 'NIHPLOD ' + categoryName : 'NIHPLOD',
  };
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
  var imageUrl = giftMainImage(gift);
  var detail = resolveGiftDetail(gift, imageUrl);
  if (!imageUrl && detail.galleryImages.length > 0) imageUrl = detail.galleryImages[0];
  return {
    id: gift.id,
    name: gift.name || '',
    description: gift.description || '',
    descriptionText: stripHtml(gift.description || ''),
    imageUrl: imageUrl,
    priceYuan: typeof gift.priceYuan === 'number' ? gift.priceYuan : 0,
    priceNumber: formatPoints(gift.priceYuan || 0),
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
    galleryImages: detail.galleryImages,
    detailName: detail.detailName,
    detailCapacity: detail.capacity,
    detailMetaText: detail.metaText,
    detailDimensionName: detail.dimensionName,
    detailDimensionScore: detail.dimensionScore,
    detailReason: detail.reason,
    detailDescription: detail.description,
    detailBenefitsText: detail.benefitsText,
    detailIngredients: detail.ingredients,
    detailUsage: detail.usage,
    detailSearchKeyword: detail.searchKeyword,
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
  var priceYuan = typeof item.priceYuan === 'number' ? item.priceYuan : 0;
  var status = item.status || '';
  var createdAt = item.createdAt || '';
  var fulfilledAt = item.fulfilledAt || '';
  var statusText = REDEMPTION_STATUS_LABELS[status] || status || '';
  var detailStatusText = status === 'PENDING'
    ? '待履约'
    : status === 'FULFILLED'
      ? '已履约'
      : status === 'CANCELLED'
        ? '已取消'
        : statusText;
  var shipStatusText = statusText;
  if (status === 'FULFILLED') {
    shipStatusText = '已发货' + (fulfilledAt ? ' · ' + formatDateTime(fulfilledAt) : '');
  } else if (status === 'PENDING') {
    shipStatusText = '待发货';
  } else if (status === 'CANCELLED') {
    shipStatusText = '已取消';
  }
  return {
    id: item.id,
    productName: item.productName || '礼品',
    imageUrl: resolveImageUrl(item.image || ''),
    status: status,
    statusText: statusText,
    statusTone: redemptionStatusTone(status),
    detailStatusText: detailStatusText,
    detailStatusTone: status === 'PENDING'
      ? 'pending'
      : status === 'FULFILLED'
        ? 'fulfilled'
        : status === 'CANCELLED'
          ? 'cancelled'
          : 'other',
    shipStatusText: shipStatusText,
    points: points,
    pointsText: '-' + formatPoints(points) + ' 积分',
    pointsValueText: formatPoints(points) + ' 积分',
    pointsNumber: formatPoints(points),
    priceYuan: priceYuan,
    priceNumber: formatPoints(priceYuan),
    priceText: '参考价 ¥' + formatPoints(priceYuan),
    dateText: formatDateOnly(createdAt),
    createdAt: createdAt,
    createdText: formatDateTime(createdAt),
    recipient: item.recipient || '',
    phoneMasked: maskPhone(item.phone || ''),
    address: item.address || '',
    carrier: item.carrier || '',
    carrierLabel: item.carrier === 'SF' ? '顺丰速运' : '快递',
    waybillNo: item.waybillNo || '',
    fulfilledAt: fulfilledAt,
    fulfilledText: fulfilledAt ? formatDateTime(fulfilledAt) : '',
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
