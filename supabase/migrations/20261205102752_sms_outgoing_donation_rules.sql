-- Teach an optional, account-specific donation rule from a confirmed ICBC debit.
-- A learned outgoing transfer still requires confirmation, including at intake.
begin;

alter table moneytrail_private.sms_category_rules
  add column outgoing_donation boolean not null default false,
  add constraint sms_category_rules_outgoing_donation_check
    check (not outgoing_donation or (category='其他' and subcategory is not distinct from '公益捐款'));

create function moneytrail_private.sms_outgoing_payee(p_merchant text)
returns text language plpgsql immutable set search_path='' as $$
declare
  parts text[];
  payee text;
begin
  if p_merchant is null or pg_catalog.char_length(p_merchant)>200 or p_merchant ~ '[[:cntrl:]]' then return null; end if;
  parts:=pg_catalog.regexp_match(pg_catalog.btrim(pg_catalog.normalize(p_merchant,'NFKC')),
    '^(?:转账|转出)(?:财付通|微信支付|微信|支付宝|银联)[-—:]+[[:space:]]*(.+)$');
  if parts is null then return null; end if;
  payee:=parts[1];
  if not moneytrail_private.sms_can_remember_merchant(payee)
    or payee ~* '(群收款|群付款|同名|本人账户|自有账户|转存|归集|投资|储蓄|代收|代付|待到账|预计|申请|受理|未完成|未到账|银行|AA收款)'
  then return null; end if;
  return moneytrail_private.sms_merchant_key(payee);
end; $$;

create function moneytrail_private.sms_donation_receipt_payee(p_text text,p_parsed jsonb)
returns text language sql immutable set search_path='' as $$
  select case when moneytrail_private.sms_bank_code(p_text)='icbc'
    and pg_catalog.btrim(pg_catalog.normalize(p_text,'NFKC'), ' '||pg_catalog.chr(9)||pg_catalog.chr(10)||pg_catalog.chr(13))
      ~ '^尾号[0-9xX*]{4}卡(?:[0-9]{4}年)?[0-9]{1,2}月[0-9]{1,2}日[0-9]{1,2}:[0-9]{2}支出\('
    and p_parsed#>>'{draft,kind}' in ('expense','transfer')
    and p_parsed->'error'='null'::jsonb
    and p_parsed->'warnings' <@ '["支付渠道或转账用途不明确"]'::jsonb
    then moneytrail_private.sms_outgoing_payee(p_parsed#>>'{draft,merchant}') end;
$$;

create function moneytrail_private.sms_batch_recordable(p_parsed jsonb)
returns boolean language sql immutable set search_path='' as $$
  select coalesce(p_parsed->'error'='null'::jsonb and p_parsed->'draft'<>'null'::jsonb
    and (p_parsed->'requires_review'='false'::jsonb or p_parsed->'outgoing_donation'='true'::jsonb),false);
$$;

create or replace function moneytrail_private.sms_upsert_merchant_rule(
  p_user uuid, p_merchant text, p_category text, p_subcategory text, p_preserve_detail boolean default false
)
returns void language plpgsql set search_path = '' as $$
declare
  key text := moneytrail_private.sms_merchant_key(p_merchant);
  normalized jsonb;
  prior jsonb;
  prior_auto_record boolean;
  prior_outgoing_donation boolean;
begin
  if p_merchant is null or pg_catalog.char_length(p_merchant) > 200 or p_merchant ~ '[[:cntrl:]]'
    or (p_category is not null and (not moneytrail_private.sms_can_remember_merchant(p_merchant)
      or not moneytrail_private.sms_is_merchant_category(p_category)))
    or (p_subcategory is not null and (pg_catalog.char_length(p_subcategory) > 40 or p_subcategory !~ '[^[:space:]]')) then
    raise exception using errcode = '22023', message = 'Invalid merchant category rule.';
  end if;
  if key = '' then key := pg_catalog.lower(pg_catalog.btrim(pg_catalog.normalize(p_merchant, 'NFKC'))); end if;
  if key = '' then raise exception using errcode = '22023', message = 'Invalid merchant category rule.'; end if;

  if p_category is not null then
    normalized := moneytrail_private.sms_normalize_merchant_rule(pg_catalog.jsonb_strip_nulls(
      pg_catalog.jsonb_build_object('category', p_category, 'subcategory', p_subcategory)
    ));
    select moneytrail_private.sms_normalize_merchant_rule(pg_catalog.jsonb_strip_nulls(
      pg_catalog.jsonb_build_object('category', rule.category, 'subcategory', rule.subcategory)
    )), rule.auto_record and rule.merchant = key, rule.outgoing_donation and rule.merchant = key
      into prior, prior_auto_record, prior_outgoing_donation
    from moneytrail_private.sms_category_rules as rule
    where rule.user_id = p_user and moneytrail_private.sms_merchant_key(rule.merchant) = key
    order by (rule.merchant = key) desc, rule.merchant limit 1;

    if p_preserve_detail and prior->>'category' = normalized->>'category' and prior ? 'subcategory' then
      normalized := normalized || pg_catalog.jsonb_build_object('subcategory', prior->'subcategory');
    end if;
  end if;

  delete from moneytrail_private.sms_category_rules as rule where rule.user_id = p_user
    and (rule.merchant = key or moneytrail_private.sms_merchant_key(rule.merchant) = key);
  if p_category is null then return; end if;
  if (select pg_catalog.count(*) from moneytrail_private.sms_category_rules where user_id = p_user) >= 200 then
    raise exception using errcode = '54000', message = 'Merchant rule limit reached.';
  end if;
  insert into moneytrail_private.sms_category_rules (user_id, merchant, category, subcategory, auto_record, outgoing_donation)
  values (p_user, key, normalized->>'category', normalized->>'subcategory',
    coalesce(prior_auto_record and prior = normalized, false),
    coalesce(prior_outgoing_donation and prior = normalized, false));
end;
$$;

create or replace function moneytrail_private.sms_parse_for_account(p_user uuid,p_text text,p_received timestamptz)
returns jsonb language plpgsql stable set search_path='' as $$
declare p jsonb; rule jsonb; draft jsonb; k text; payee text;
begin
 p:=moneytrail_private.sms_parse_bank(p_text,p_received);
 payee:=moneytrail_private.sms_donation_receipt_payee(p_text,p);
 if payee is not null and exists (
   select 1 from moneytrail_private.sms_category_rules as r
   where r.user_id=p_user and r.merchant=payee and r.outgoing_donation
 ) then
   draft:=(p->'draft') || pg_catalog.jsonb_build_object('kind','expense','category','其他','subcategory','公益捐款');
   draft:=pg_catalog.jsonb_set(draft,'{smsEvidence,classificationReason}',pg_catalog.to_jsonb('个人捐款规则：公益捐款'::text));
   -- These receipts stay pending at intake. Only the explicit batch flow uses the marker.
   return p || pg_catalog.jsonb_build_object('draft',draft,'requires_review',true,'outgoing_donation',true,
     'warnings','[]'::jsonb);
 end if;
 if p->'requires_review'='false'::jsonb and p#>>'{draft,kind}'='expense'
  and moneytrail_private.sms_can_remember_merchant(p#>>'{draft,merchant}') then
  k:=moneytrail_private.sms_merchant_key(p#>>'{draft,merchant}');
  select moneytrail_private.sms_normalize_transaction(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('category',r.category,'subcategory',r.subcategory))) into rule
  from moneytrail_private.sms_category_rules r
  where r.user_id=p_user and moneytrail_private.sms_merchant_key(r.merchant)=k
  order by (r.merchant=k) desc,r.merchant limit 1;
  if moneytrail_private.sms_is_expense_category(rule->>'category') then
   draft:=p->'draft';
   if rule->>'category'<>draft->>'category' or rule ? 'subcategory' then draft:=draft-'subcategory'; end if;
   draft:=draft||rule;
   draft:=pg_catalog.jsonb_set(draft,'{smsEvidence,classificationReason}',pg_catalog.to_jsonb('个人商户规则：'||(rule->>'category')));
   p:=pg_catalog.jsonb_set(p,'{draft}',draft);
  end if;
 end if;
 -- A soundly parsed expense with an unknown purpose may establish a rule
 -- after confirmation. True parsing/safety warnings are kept separate.
 if p->'requires_review'='false'::jsonb and p#>>'{draft,kind}'='expense'
   and p#>>'{draft,category}'='待分类' then
  p:=p||pg_catalog.jsonb_build_object('requires_review',true,'error','请核对商户用途与分类。');
 end if;
 return p;
end; $$;

create or replace function public.moneytrail_sms_confirm_with_rule(p_id uuid,p_draft jsonb,p_remember boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare caller uuid:=moneytrail_private.sms_require_account(); entry moneytrail_private.sms_inbox%rowtype; original jsonb; result jsonb; payee text; donation_rule boolean := false;
begin
 if p_remember is null then raise exception using errcode='22023',message='Invalid remember choice.'; end if;
 insert into moneytrail_private.sms_settings(user_id) values(caller) on conflict do nothing;
 perform 1 from moneytrail_private.sms_settings where user_id=caller for update;
 select inbox.* into entry from moneytrail_private.sms_inbox inbox where inbox.user_id=caller and inbox.id=p_id for update;
 if entry.id is null then raise exception using errcode='42501',message='SMS entry is unavailable.'; end if;
 -- A recorded retry must neither replace its rule nor validate the stale draft.
 if entry.status='recorded' then return public.moneytrail_sms_confirm(p_id,p_draft); end if;
 if p_remember then
  original:=moneytrail_private.sms_parse_bank(entry.raw_text,entry.received_at);
  payee:=moneytrail_private.sms_donation_receipt_payee(entry.raw_text,original);
  donation_rule:=payee is not null
   and p_draft->>'kind' is not distinct from 'expense'
   and p_draft->>'category' is not distinct from '其他'
   and p_draft->>'subcategory' is not distinct from '公益捐款'
   and original#>'{draft,amountCents}' is not distinct from p_draft->'amountCents'
   and original#>>'{draft,date}' is not distinct from p_draft->>'date'
   and payee = coalesce(moneytrail_private.sms_outgoing_payee(p_draft->>'merchant'),
     moneytrail_private.sms_merchant_key(p_draft->>'merchant'))
   and (entry.warnings <@ '["支付渠道或转账用途不明确"]'::jsonb);
  if entry.status<>'pending' or (not donation_rule and (original->'requires_review' is distinct from 'false'::jsonb
   or original#>>'{draft,kind}' is distinct from 'expense'
   or not moneytrail_private.sms_can_remember_merchant(original#>>'{draft,merchant}')
   or p_draft->>'kind' is distinct from 'expense'
   or not moneytrail_private.sms_can_remember_merchant(p_draft->>'merchant')
   or moneytrail_private.sms_merchant_key(original#>>'{draft,merchant}')<>moneytrail_private.sms_merchant_key(p_draft->>'merchant')
   or p_draft->>'category' is null or not moneytrail_private.sms_is_merchant_category(p_draft->>'category')))
  then raise exception using errcode='22023',message='Original SMS cannot establish this merchant rule.'; end if;
 end if;
 -- Reuse the existing owner/metadata validation and receipt evidence rebuild.
 result:=public.moneytrail_sms_confirm(p_id,p_draft);
 if donation_rule then
   perform moneytrail_private.sms_upsert_merchant_rule(caller,payee,'其他','公益捐款');
   update moneytrail_private.sms_category_rules set outgoing_donation=true
     where user_id=caller and merchant=payee;
 elsif p_remember then
   perform moneytrail_private.sms_upsert_merchant_rule(caller,p_draft->>'merchant',p_draft->>'category',p_draft->>'subcategory');
 end if;
 return result;
end; $$;

create or replace function public.moneytrail_sms_preview_pending()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare caller uuid:=moneytrail_private.sms_require_account(); entry moneytrail_private.sms_inbox%rowtype; p jsonb; eligible boolean; items jsonb:='[]'; n integer:=0; total integer;
begin
 select count(*)::integer into total from moneytrail_private.sms_inbox where user_id=caller and status='pending';
 for entry in select * from moneytrail_private.sms_inbox where user_id=caller and status='pending' order by received_at,id limit 200 loop
 p:=moneytrail_private.sms_parse_for_account(caller,entry.raw_text,entry.received_at);
 eligible:=moneytrail_private.sms_batch_recordable(p);
 if eligible and exists (
 select 1 from public.moneytrail_ledgers ledger,
 lateral pg_catalog.jsonb_array_elements(ledger.data->'transactions') candidate
 where ledger.user_id=caller and candidate->>'kind'=p#>>'{draft,kind}'
 and candidate->'amountCents'=p#>'{draft,amountCents}'
 and pg_catalog.abs(pg_catalog.date_part('epoch',(candidate->>'date')::timestamp-(p#>>'{draft,date}')::timestamp))<=600
 ) then
 eligible:=false;
 p:=pg_catalog.jsonb_set(p,'{warnings}','["账本可能已有相同扣款，请人工核对。"]'::jsonb);
 end if;
 if eligible then n:=n+1; end if;
 items:=items||pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('id',entry.id,'draft',p->'draft','eligible',coalesce(eligible,false),'reason',case when eligible then '格式及用途核对通过' else coalesce(p->>'error',p#>>'{warnings,0}','需要人工确认') end));
 end loop;
 return pg_catalog.jsonb_build_object('items',items,'recordable_count',n,'pending_count',total);
end; $$;

create or replace function public.moneytrail_sms_apply_pending(p_items jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare caller uuid:=moneytrail_private.sms_require_account(); item jsonb; entry moneytrail_private.sms_inbox%rowtype; p jsonb; txid text; n integer:=0; total integer;
begin
 if p_items is null or pg_catalog.jsonb_typeof(p_items)<>'array' then raise exception using errcode='22023',message='Invalid SMS selection.'; end if;
 if pg_catalog.jsonb_array_length(p_items)>200 then raise exception using errcode='22023',message='At most 200 SMS entries may be selected.'; end if;
 if exists(select 1 from pg_catalog.jsonb_array_elements(p_items) i where pg_catalog.jsonb_typeof(i)<>'object' or not(i ? 'id' and i ? 'draft') or i-array['id','draft']<>'{}'::jsonb or pg_catalog.jsonb_typeof(i->'id')<>'string' or (i->>'id')!~'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') then raise exception using errcode='22023',message='Invalid SMS selection.'; end if;
 if (select count(distinct (i->>'id')::uuid) from pg_catalog.jsonb_array_elements(p_items) i)<>pg_catalog.jsonb_array_length(p_items) then raise exception using errcode='22023',message='Duplicate SMS selection.'; end if;
 insert into moneytrail_private.sms_settings(user_id) values(caller) on conflict do nothing;
 perform 1 from moneytrail_private.sms_settings where user_id=caller for update;
 -- Lock every selected inbox before touching the ledger, in a consistent order.
 perform 1 from moneytrail_private.sms_inbox where user_id=caller and id in(select (i->>'id')::uuid from pg_catalog.jsonb_array_elements(p_items)i) order by received_at,id for update;
 for item in select i from pg_catalog.jsonb_array_elements(p_items)i loop
 select * into entry from moneytrail_private.sms_inbox where user_id=caller and id=(item->>'id')::uuid;
 if entry.id is null then raise exception using errcode='42501',message='SMS entry is unavailable.'; end if;
 if entry.status='recorded' then
 if entry.draft is distinct from item->'draft' then raise exception using errcode='PT409',message='SMS preview has changed.'; end if;
 continue;
 end if;
 if entry.status<>'pending' then raise exception using errcode='PT409',message='SMS entry is no longer pending.'; end if;
 p:=moneytrail_private.sms_parse_for_account(caller,entry.raw_text,entry.received_at);
 if p->'draft' is distinct from item->'draft' or not moneytrail_private.sms_batch_recordable(p) then raise exception using errcode='PT409',message='SMS preview has changed; preview again.'; end if;
 txid:='sms-'||entry.id::text;
 if moneytrail_private.sms_append(caller,(p->'draft')||pg_catalog.jsonb_build_object('id',txid,'source','sms','sourceRef',txid),true) then
 update moneytrail_private.sms_inbox set status='recorded',raw_text=null,draft=p->'draft',warnings='[]',reason=null,transaction_id=txid where id=entry.id and user_id=caller;
 n:=n+1;
 end if;
 end loop;
 select count(*)::integer into total from moneytrail_private.sms_inbox where user_id=caller and status='pending';
 return pg_catalog.jsonb_build_object('recorded_count',n,'pending_count',total);
end; $$;

revoke all on function moneytrail_private.sms_outgoing_payee(text) from public,anon,authenticated;
revoke all on function moneytrail_private.sms_donation_receipt_payee(text,jsonb) from public,anon,authenticated;
revoke all on function moneytrail_private.sms_batch_recordable(jsonb) from public,anon,authenticated;

notify pgrst,'reload schema';
commit;
