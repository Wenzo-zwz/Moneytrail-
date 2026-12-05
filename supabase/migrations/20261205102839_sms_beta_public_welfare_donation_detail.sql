-- Keep the SMS confirmation taxonomy aligned with EXPENSE_DETAILS.
begin;

create or replace function moneytrail_private.sms_beta_builtin_detail(p_category text, p_detail text)
returns boolean language sql immutable set search_path = '' as $$
  select exists (
    select 1 from (values
      ('食品酒水', array['买菜食材', '食品采购', '堂食聚餐', '外卖', '咖啡奶茶', '零食饮料', '酒水', '烟酒副食']),
      ('居住与家用', array['房租', '水电燃气', '物业', '日用品', '家居维修', '住宿']),
      ('交通出行', array['公共交通', '打车', '机票火车', '加油充电', '停车通行', '车辆保养维修']),
      ('衣着与美妆', array['衣物', '鞋包', '配饰', '护肤美妆']),
      ('休闲娱乐', array['电影演出', '游戏', '健身', '影音会员', '景区游玩', '旅行团', '休闲娱乐', '按摩足疗', '剧本杀密室', '电影影音', '桌游台球']),
      ('医疗保健', array['医疗服务', '药品', '体检', '保健品']),
      ('学习培训', array['教材', '课程培训', '考试报名']),
      ('人情往来', array['礼金红包', '送礼', '家庭支持']),
      ('通讯', array['手机话费与流量', '家庭宽带']),
      ('其他', array['宠物', '快递费', '保险保费', '数码', '公益捐款'])
    ) as taxonomy(category, details)
    where (p_category is null or taxonomy.category = p_category) and p_detail = any(taxonomy.details)
  );
$$;

revoke all on function moneytrail_private.sms_beta_builtin_detail(text, text) from public, anon, authenticated;

commit;
