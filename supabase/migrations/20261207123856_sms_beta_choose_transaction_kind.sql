-- Let the iPhone shortcut explicitly confirm the type of an ambiguous ICBC debit.
begin;

alter table moneytrail_private.sms_beta_reviews
  add column allows_transfer boolean not null default false;

create function moneytrail_private.sms_beta_can_choose_kind(p_text text, p_parsed jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(
    moneytrail_private.sms_bank_code(p_text) = 'icbc'
    and p_parsed->'requires_review' = 'true'::jsonb
    and p_parsed->'error' = 'null'::jsonb
    and p_parsed->'warnings' = '["支付渠道或转账用途不明确"]'::jsonb
    and p_parsed#>>'{draft,kind}' = 'expense'
    and p_parsed#>>'{draft,category}' = '待分类'
    and p_parsed#>>'{draft,merchant}' ~
      '^(?:(?:转账|转出)[-—:[:blank:]]*(?:财付通|微信支付|微信)|(?:财付通|微信支付|微信)[-—:[:blank:]]*(?:转账|转出))(?:$|[-—:[:blank:]])'
    and p_parsed#>>'{draft,merchant}' !~
      '(群收款|群付款|收款|转入|退款|退回|冲正|撤销|失败|未成功|取消|申请|已受理|尚未|未到账|未收到|未完成|待到账|预计|待支付|待付款|处理中|充值|还款|提现)',
    false
  );
$$;

create function public.moneytrail_sms_beta_prepare_v3(p_token text, p_message text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  receipt jsonb := public.moneytrail_sms_beta_prepare_v2(p_token, p_message)
    || pg_catalog.jsonb_build_object('choose_kind', '');
  entry moneytrail_private.sms_inbox%rowtype;
  current_intake_hash text;
  parsed jsonb;
  review_token text;
begin
  if receipt->>'status' is distinct from 'pending' or receipt->>'review_token' is distinct from '' then
    return receipt;
  end if;

  -- V2 already holds the verified account's SMS settings lock through staging.
  current_intake_hash := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8')), 'hex');
  select inbox.* into entry
  from moneytrail_private.sms_inbox as inbox
  join moneytrail_private.sms_settings as config on config.user_id = inbox.user_id
  where inbox.id = (receipt->>'id')::uuid and inbox.status = 'pending'
    and config.token_hash = current_intake_hash and config.beta_iphone_categories
    and inbox.warnings = '["支付渠道或转账用途不明确"]'::jsonb;
  if entry.id is null then return receipt; end if;

  parsed := moneytrail_private.sms_parse_for_account(entry.user_id, entry.raw_text, entry.received_at);
  if parsed->'draft' is distinct from entry.draft or not moneytrail_private.sms_beta_can_choose_kind(entry.raw_text, parsed) then
    return receipt;
  end if;

  review_token := 'mt_sms_review_' || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '')
    || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '');
  insert into moneytrail_private.sms_beta_reviews(
    inbox_id, token_hash, intake_token_hash, expires_at, allows_subcategory, allows_transfer
  ) values (
    entry.id, pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(review_token, 'UTF8')), 'hex'),
    current_intake_hash, pg_catalog.clock_timestamp() + interval '10 minutes', true, true
  );
  return receipt || pg_catalog.jsonb_build_object(
    'choose_kind', 'yes', 'review_token', review_token,
    'amount', ((entry.draft->>'amountCents')::numeric / 100)::numeric(13, 2)::text,
    'merchant', entry.draft->>'merchant'
  );
end;
$$;

create function public.moneytrail_sms_beta_confirm_transfer(p_review_token text, p_purpose text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  invalid constant jsonb := pg_catalog.jsonb_build_object('accepted', false, 'status', 'invalid');
  duplicate_warning constant text := '账本中已有10分钟内同类型、同金额的记录，可能重复，请核对后确认。';
  review moneytrail_private.sms_beta_reviews%rowtype;
  entry moneytrail_private.sms_inbox%rowtype;
  review_user uuid;
  detail text := case p_purpose
    when '本人账户划转' then '本人账户划转 · 转出'
    when '储蓄与投资' then '储蓄与投资 · 存入'
    when '代收代付' then '代收代付 · 代付'
    when '只记转账' then '转出'
  end;
  parsed jsonb;
  confirmed_draft jsonb;
  v_transaction_id text;
begin
  if detail is null or p_review_token is null or pg_catalog.char_length(p_review_token) <> 78
    or p_review_token !~ '^mt_sms_review_[a-f0-9]{64}$' then
    return invalid;
  end if;

  select * into review from moneytrail_private.sms_beta_reviews
    where token_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_review_token, 'UTF8')), 'hex');
  if review.inbox_id is null or not review.allows_transfer or review.expires_at <= pg_catalog.clock_timestamp() then
    return invalid;
  end if;

  -- Keep settings, inbox and ledger in the same lock order as expense confirmation.
  select config.user_id into review_user
    from moneytrail_private.sms_inbox as inbox
    join moneytrail_private.sms_settings as config on config.user_id = inbox.user_id
    join auth.users as account on account.id = config.user_id
    where inbox.id = review.inbox_id and config.token_hash = review.intake_token_hash
      and account.email is not null and pg_catalog.btrim(account.email) <> ''
      and account.email_confirmed_at is not null and account.deleted_at is null
      and (account.banned_until is null or account.banned_until <= pg_catalog.clock_timestamp())
    for update of config;
  if review_user is null then return invalid; end if;

  select * into entry from moneytrail_private.sms_inbox
    where id = review.inbox_id and user_id = review_user for update;
  if entry.id is null or review.expires_at <= pg_catalog.clock_timestamp() then return invalid; end if;
  if entry.status = 'recorded' then
    if entry.draft->>'kind' is distinct from 'transfer' or entry.draft->>'subcategory' is distinct from detail then
      return invalid;
    end if;
    return pg_catalog.jsonb_build_object('accepted', true, 'status', 'recorded', 'id', entry.id);
  end if;
  if entry.status <> 'pending' then return invalid; end if;

  parsed := moneytrail_private.sms_parse_for_account(review_user, entry.raw_text, entry.received_at);
  if parsed->'draft' is distinct from entry.draft or not moneytrail_private.sms_beta_can_choose_kind(entry.raw_text, parsed) then
    return invalid;
  end if;

  v_transaction_id := 'sms-' || entry.id::text;
  confirmed_draft := entry.draft || pg_catalog.jsonb_build_object(
    'kind', 'transfer', 'category', '待分类', 'subcategory', detail
  );
  confirmed_draft := pg_catalog.jsonb_set(confirmed_draft, '{smsEvidence,classificationReason}',
    pg_catalog.to_jsonb('快捷指令确认：转账'::text));

  if not moneytrail_private.sms_append(review_user,
    confirmed_draft || pg_catalog.jsonb_build_object('id', v_transaction_id, 'source', 'sms', 'sourceRef', v_transaction_id), true) then
    update moneytrail_private.sms_inbox set warnings = warnings || pg_catalog.jsonb_build_array(duplicate_warning)
      where id = entry.id and not (warnings ? duplicate_warning);
    return pg_catalog.jsonb_build_object('accepted', true, 'status', 'pending', 'id', entry.id);
  end if;

  update moneytrail_private.sms_inbox as inbox set status = 'recorded', raw_text = null,
    draft = confirmed_draft, warnings = '[]'::jsonb, reason = null, transaction_id = v_transaction_id
    where inbox.id = entry.id and inbox.user_id = review_user;
  return pg_catalog.jsonb_build_object('accepted', true, 'status', 'recorded', 'id', entry.id);
end;
$$;

revoke all on function moneytrail_private.sms_beta_can_choose_kind(text, jsonb) from public, anon, authenticated;
revoke all on function public.moneytrail_sms_beta_prepare_v3(text, text) from public, anon, authenticated;
revoke all on function public.moneytrail_sms_beta_confirm_transfer(text, text) from public, anon, authenticated;
grant execute on function public.moneytrail_sms_beta_prepare_v3(text, text) to anon, authenticated;
grant execute on function public.moneytrail_sms_beta_confirm_transfer(text, text) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
