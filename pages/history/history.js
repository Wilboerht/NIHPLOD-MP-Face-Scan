var config = require('../../config.js');
var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var util = require('../../utils/util.js');
var subscribe = require('../../utils/subscribe.js');
var personaUtil = require('../../utils/persona.js');
var navMetrics = require('../../utils/nav-metrics.js');
var definePage = require('../../utils/page.js').definePage;

var PAGE_SIZE = 50;
var FACTION_KEYS = ['sensitive', 'minimalist', 'luxury', 'ageless', 'desert', 'oily', 'combination', 'guardian'];

function hexToRgb(hex) {
  var value = String(hex || '').replace('#', '');
  if (value.length === 3) {
    value = value[0] + value[0] + value[1] + value[1] + value[2] + value[2];
  }
  if (value.length !== 6) return null;
  var num = parseInt(value, 16);
  if (isNaN(num)) return null;
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function mixHex(baseHex, mixHexValue, weight) {
  var a = hexToRgb(baseHex);
  var b = hexToRgb(mixHexValue);
  if (!a || !b) return '';
  var w = Math.max(0, Math.min(1, weight));
  var parts = [0, 1, 2].map(function (i) {
    return Math.round(a[i] * w + b[i] * (1 - w));
  });
  return 'rgb(' + parts[0] + ',' + parts[1] + ',' + parts[2] + ')';
}

function resolveAccent(persona, rawType) {
  if (persona && FACTION_KEYS.indexOf(persona) >= 0) {
    return personaUtil.getFaction(persona).accent;
  }
  var raw = String(rawType || '').toLowerCase();
  if (!raw) return '';
  if (/sensitive|敏感/.test(raw)) return personaUtil.getFaction('sensitive').accent;
  if (/combination|mixed|combo|混合/.test(raw)) return personaUtil.getFaction('combination').accent;
  if (/dry|干/.test(raw)) return personaUtil.getFaction('desert').accent;
  if (/oily|油/.test(raw)) return personaUtil.getFaction('oily').accent;
  if (/normal|中性|正常/.test(raw)) return personaUtil.getFaction('guardian').accent;
  return '';
}

function formatClock(iso) {
  var d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  var p = function (n) { return n < 10 ? '0' + n : '' + n; };
  return p(d.getHours()) + ':' + p(d.getMinutes());
}

function buildGroups(items) {
  var groups = [];
  var lastKey = '';
  var lastMonthKey = '';
  var now = new Date();
  var todayKey = now.getFullYear() + '-' + (now.getMonth() + 1) + '-' + now.getDate();
  (items || []).forEach(function (item) {
    var d = new Date(item.completedAt);
    var valid = !isNaN(d.getTime());
    var year = valid ? d.getFullYear() : 0;
    var month = valid ? d.getMonth() + 1 : 0;
    var day = valid ? d.getDate() : 0;
    var key = year + '-' + month + '-' + day;
    var monthKey = year + '-' + month;
    if (key !== lastKey) {
      groups.push({
        key: key,
        dayLabel: valid ? day + '日' : '—',
        isToday: key === todayKey,
        monthKey: monthKey,
        monthLabel: valid ? year + ' 年 ' + month + ' 月' : '',
        showMonth: monthKey !== lastMonthKey,
        sessions: [],
      });
      lastKey = key;
      lastMonthKey = monthKey;
    }
    groups[groups.length - 1].sessions.push(item);
  });
  return groups;
}

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    statusBarHeight: 20,
    navBarHeight: 44,
    contentTop: 64,
    loading: true,
    loadError: '',
    authExpired: false,
    notLoggedIn: false,
    list: [],
    groups: [],
    total: 0,
    page: 1,
    totalPages: 1,
    hasMore: true,
    loadingMore: false,
    loadMoreError: '',
  },

  onLoad: function () {
    this._loaded = false;
    this._unloaded = false;
    this._detailNavigating = false;
    this._askNavigating = false;
    this._fetchSeq = 0;
    this._refreshing = false;
    var metrics = navMetrics.getNavMetrics();
    this.setData({
      statusBarHeight: metrics.statusBarHeight,
      navBarHeight: metrics.navBarHeight,
      contentTop: metrics.headerHeight,
    });
  },

  onShow: function () {
    if (!auth.isLoggedIn()) {
      this._loaded = false;
      this.setData({ loading: false, notLoggedIn: true, authExpired: false, list: [], groups: [] });
      return;
    }
    this.setData({ notLoggedIn: false });
    if (this._loaded) {
      if (this._needsRefresh) {
        this._needsRefresh = false;
        this.fetchHistory(1, { silent: this.data.list.length > 0 });
      }
      return;
    }
    this._loaded = true;
    this.fetchHistory(1);
  },

  onHide: function () {
    if (this._loaded) this._needsRefresh = true;
  },

  onUnload: function () {
    this._unloaded = true;
    this._fetchSeq += 1;
  },

  fetchHistory: function (page, options) {
    var self = this;
    var isFirst = page === 1;
    var silent = !!(options && options.silent);
    var seq = ++self._fetchSeq;
    if (isFirst) self._refreshing = silent;
    if (isFirst && !silent) self.setData({ loading: true, loadError: '', loadMoreError: '', authExpired: false });
    else if (!isFirst) self.setData({ loadingMore: true, loadMoreError: '' });

    var url = '/api/advisor/history?page=' + page + '&limit=' + PAGE_SIZE + '&lite=1&view=1';
    if (!isFirst && self._lastCompletedAt) {
      url += '&before=' + encodeURIComponent(self._lastCompletedAt);
    }

    return request({
      base: 'advisory',
      url: url,
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (seq !== self._fetchSeq || self._unloaded) return;
      var items = (res.history || []).map(function (s) {
        var v = s.view || {};
        var ar = s.analysisResult || {};
        var legacyScore = ar.faceAnalysis && typeof ar.faceAnalysis.overallScore === 'number'
          ? Math.round(ar.faceAnalysis.overallScore) : null;
        var legacyType = (ar.skinProfile && ar.skinProfile.typeLabel)
          || (ar.skinAnalysis && ar.skinAnalysis.typeLabel)
          || (ar.skinType && ar.skinType.typeLabel)
          || '';
        var persona = v.persona || ar.persona || (ar.skinProfile && ar.skinProfile.persona) || '';
        var score = typeof v.overallScore === 'number' ? Math.round(v.overallScore) : legacyScore;
        var hasScore = typeof score === 'number' && score > 0;
        var typeLabel = util.plainText(v.skinTypeLabel || legacyType);
        var accent = resolveAccent(persona, typeLabel);
        var circleBg;
        var circleColor;
        if (accent) {
          circleBg = mixHex(accent, '#FBF8F1', 0.2);
          circleColor = mixHex(accent, '#173E55', 0.34);
        } else if (!hasScore) {
          circleBg = 'rgba(255,255,255,0.75)';
          circleColor = 'rgba(23,62,85,0.7)';
        } else if (score >= 80) {
          circleBg = 'rgba(61,122,77,0.15)';
          circleColor = '#3D7A4D';
        } else if (score >= 60) {
          circleBg = 'rgba(176,106,59,0.2)';
          circleColor = '#6F5A41';
        } else {
          circleBg = 'rgba(212,76,71,0.1)';
          circleColor = '#D44C47';
        }
        return {
          sessionId: s.sessionId,
          completedAt: s.completedAt,
          timeText: formatClock(s.completedAt),
          score: score,
          hasScore: hasScore,
          typeLabel: typeLabel,
          topFinding: util.plainText(v.topFinding && v.topFinding.title ? v.topFinding.title : ''),
          accentBar: accent || '#DCD8CE',
          circleBg: circleBg,
          circleColor: circleColor,
          badgeIcon: accent ? 'scan-face-charcoal' : 'scan-face-ink',
        };
      });

      var pagination = res.pagination || {};
      var total = typeof pagination.total === 'number' ? pagination.total : null;
      var merged;
      if (isFirst) {
        if (silent && !(items.length === 0 && total === 0)) {
          var freshIds = {};
          items.forEach(function (item) { freshIds[item.sessionId] = true; });
          var older = self.data.list.filter(function (item) {
            return !freshIds[item.sessionId];
          });
          merged = items.concat(older);
        } else {
          merged = items;
        }
      } else {
        merged = self.data.list.concat(items);
      }
      var seen = {};
      merged = merged.filter(function (item) {
        if (!item.sessionId || seen[item.sessionId]) return false;
        seen[item.sessionId] = true;
        return true;
      });
      if (isFirst && silent) {
        merged.sort(function (a, b) {
          return String(b.completedAt || '').localeCompare(String(a.completedAt || ''));
        });
      }
      self._lastCompletedAt = merged.length
        ? (merged[merged.length - 1].completedAt || '')
        : '';
      self._refreshing = false;
      self.setData({
        loading: false,
        loadingMore: false,
        loadMoreError: '',
        loadError: '',
        authExpired: false,
        list: merged,
        groups: buildGroups(merged),
        total: total !== null ? total : merged.length,
        page: isFirst ? (silent ? Math.max(1, self.data.page) : 1) : self.data.page + 1,
        totalPages: pagination.totalPages || self.data.totalPages,
        hasMore: total !== null ? merged.length < total : items.length >= PAGE_SIZE,
      });
    }).catch(function (err) {
      if (seq !== self._fetchSeq || self._unloaded) return;
      self._refreshing = false;
      if (err && err.statusCode === 401) {
        self.setData({ loading: false, loadingMore: false, authExpired: true });
        return;
      }
      var message = (err && err.message) || '加载失败，请重试';
      if (isFirst && !silent) {
        self.setData({ loading: false, loadingMore: false, loadError: message });
        return;
      }
      if (isFirst && silent) {
        self.setData({ loading: false, loadingMore: false });
        if (!self.data.authExpired) wx.showToast({ title: '刷新失败，请稍后重试', icon: 'none' });
        return;
      }
      self.setData({ loading: false, loadingMore: false, loadMoreError: message });
    });
  },

  onLoadMore: function () {
    if (this.data.loading || this.data.loadingMore || this._refreshing) return;
    if (!this.data.hasMore) return;
    if (!this._lastCompletedAt) {
      this.setData({ loadMoreError: '暂时无法加载更多，请稍后重试' });
      return;
    }
    this.fetchHistory(this.data.page + 1);
  },

  onReachBottom: function () {
    this.onLoadMore();
  },

  onPullDownRefresh: function () {
    if (!auth.isLoggedIn()) {
      wx.stopPullDownRefresh();
      return;
    }
    this.fetchHistory(1, { silent: this.data.list.length > 0 }).then(function () {
      wx.stopPullDownRefresh();
    }, function () {
      wx.stopPullDownRefresh();
    });
  },

  onItemTap: function (e) {
    var self = this;
    if (this._detailNavigating || !e.currentTarget.dataset.sessionId) return;
    this._detailNavigating = true;
    wx.navigateTo({
      url: '/pages/result/result?sessionId=' + e.currentTarget.dataset.sessionId + '&view=report',
      fail: function () {
        wx.showToast({ title: '打开报告失败，请重试', icon: 'none' });
      },
      complete: function () {
        setTimeout(function () { self._detailNavigating = false; }, 300);
      },
    });
  },

  onBack: function () {
    wx.navigateBack({
      fail: function () {
        wx.switchTab({ url: '/pages/archive/archive' });
      },
    });
  },

  onGoLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },

  onGoQuestionnaire: function () {
    var self = this;
    if (this._askNavigating) return;
    if (!getApp().hasPrivacyConsentForCurrentUser || !getApp().hasPrivacyConsentForCurrentUser()) {
      wx.reLaunch({ url: '/pages/index/index' });
      return;
    }
    this._askNavigating = true;
    subscribe.requestSubscription(function () {
      if (self._unloaded) return;
      wx.navigateTo({
        url: '/pages/questionnaire/questionnaire',
        fail: function () {
          wx.showToast({ title: '暂时无法进入测试，请重试', icon: 'none' });
        },
        complete: function () {
          setTimeout(function () { self._askNavigating = false; }, 300);
        },
      });
    });
  },

  onRetry: function () {
    this.fetchHistory(1);
  },
});
