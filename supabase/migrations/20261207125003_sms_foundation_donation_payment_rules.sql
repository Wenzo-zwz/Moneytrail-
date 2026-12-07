-- Recognize an explicit personal donation to a named foundation on an ICBC debit.
begin;

create or replace function moneytrail_private.sms_merchant_key(p_merchant text)
returns text language plpgsql immutable set search_path = '' as $$
declare
  k text := pg_catalog.lower(pg_catalog.btrim(pg_catalog.normalize(p_merchant, 'NFKC')));
  previous text;
  financial_terms text;
begin
  if k is null or pg_catalog.char_length(k) > 200 then return ''; end if;
  loop
    previous := k;
    k := pg_catalog.regexp_replace(k, '^(消费|支付(?!宝)|付款)[-—:[:space:]]*', '');
    k := pg_catalog.regexp_replace(k, '^((快捷支付[-[:space:]]*)?(财付通|微信支付|微信|支付宝|美团支付|滴滴支付|抖音支付|银联商务|银联)|快捷支付)[-—:[:space:]]*', '');
    k := pg_catalog.btrim(k);
    exit when previous = k;
  end loop;

  financial_terms := pg_catalog.regexp_replace(k, '(手机|话费|流量)充值', '', 'g');
  if k ~ '^[[:alnum:]·]{2,}基金会$' and k !~ '^(?:(?:公益|慈善)+基金会$|缴费(?:财付通|微信支付))' then
    -- Ignore the name's final 基金会 only while checking the financial terms.
    financial_terms := pg_catalog.regexp_replace(financial_terms, '基金会$', '');
  end if;
  if k ~ '[[:cntrl:]]' or k ~ '(群收款|退款|退回|冲正|撤销|失败|未成功|取消)'
    or financial_terms ~ '(转账|转出|转入|充值|提现|取现|取款|支取|还款|偿还|缴款|还贷|贷款|余额宝|零钱通|花呗|借呗|白条|网商贷|理财|基金|证券|买入|申购|赎回)' then return ''; end if;
  return k;
end;
$$;

create or replace function moneytrail_private.sms_outgoing_payee(p_merchant text)
returns text language plpgsql immutable set search_path = '' as $$
declare
  normalized text;
  parts text[];
  payee text;
begin
  if p_merchant is null or pg_catalog.char_length(p_merchant) > 200 or p_merchant ~ '[[:cntrl:]]' then return null; end if;
  normalized := pg_catalog.btrim(pg_catalog.normalize(p_merchant, 'NFKC'));
  parts := pg_catalog.regexp_match(normalized,
    '^(?:转账|转出)(?:财付通|微信支付|微信|支付宝|银联)[-—:]+[[:space:]]*(.+)$');
  if parts is null then
    parts := pg_catalog.regexp_match(normalized,
      '^缴费(?:财付通|微信支付)[-—:]+[[:space:]]*([[:alnum:]·]{2,}基金会)$');
  end if;
  if parts is null then return null; end if;
  payee := parts[1];
  if not moneytrail_private.sms_can_remember_merchant(payee)
    or payee ~* '(群收款|群付款|同名|本人账户|自有账户|转存|归集|投资|储蓄|代收|代付|待到账|预计|申请|受理|未完成|未到账|银行|AA收款)'
  then return null; end if;
  return moneytrail_private.sms_merchant_key(payee);
end;
$$;

revoke all on function moneytrail_private.sms_merchant_key(text) from public, anon, authenticated;
revoke all on function moneytrail_private.sms_outgoing_payee(text) from public, anon, authenticated;

notify pgrst, 'reload schema';
commit;
