/**
 * 转人工意图识别。
 *
 * 只把“明确的转人工命令”识别为转人工，避免以下误判：
 * - 人工客服几点上班？
 * - 人工客服怎么联系？
 * - 我不想转人工
 * - 不用转人工
 * - 人工客服说……
 */
function normalize(text) {
  return String(text || '')
    .replace(/\s+/g, '')
    .replace(/[，,。.!！?？~～、；;：:]/g, '');
}

function isAdvisorHandoffRequest(text) {
  var compact = normalize(text);
  if (!compact || compact.length > 60) return false;

  // 否定/拒绝：明确表示不转人工。
  if (/(不用|不要|不想|不需要|先不|别|无需|没必要|暂时不|不转)/.test(compact)) {
    return false;
  }
  // 咨询/历史/转述语境：问时间、问渠道、问是否存在、转述人工说过的话。
  if (/(几点|上班|工作时间|营业|怎么联系|如何联系|在哪|有没有|有吗|是不是|说什么|说|告诉|让我|刚才|之前|上次|曾经|之后|以后|转人工后)/.test(compact)) {
    return false;
  }

  var core = compact
    .replace(/^(?:(?:麻烦帮我|请帮我|能帮我|可以帮我|可以麻烦你|麻烦你|麻烦|帮我|我要找|我要|我想|给我|能不能|能|可以|请))+/, '')
    .replace(/(?:在吗|在不在|可以吗|好吗|行吗|拜托|谢谢|一下|吗|呢|吧)+$/, '');

  return /^(?:转|转接|找|叫)?(?:人工|真人)(?:客服|顾问|服务)?$/.test(core);
}

module.exports = {
  isAdvisorHandoffRequest: isAdvisorHandoffRequest,
};
