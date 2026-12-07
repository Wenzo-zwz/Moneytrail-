"""Check the unsigned SMS category beta's native actions and write boundaries."""

from pathlib import Path
import plistlib
import re
import unittest


ROOT = Path(__file__).resolve().parent.parent
SHORTCUTS = ROOT / "public/shortcuts"
PREFIX = "is.workflow.actions."
RPC = "https://ojcgabicpjipwpvwolzn.supabase.co/rest/v1/rpc/"
PREPARE = "moneytrail_sms_beta_prepare_v3"
CONFIRM_EXPENSE = "moneytrail_sms_beta_confirm_v2"
CONFIRM_TRANSFER = "moneytrail_sms_beta_confirm_transfer"
EXPENSE_OPTIONS = [
    "食品酒水", "居住与家用", "交通出行", "衣着与美妆", "休闲娱乐", "医疗保健",
    "学习培训", "人情往来", "通讯", "其他", "稍后处理",
]
KIND_OPTIONS = ["消费支出", "转账", "稍后处理"]
TRANSFER_OPTIONS = ["本人账户划转", "储蓄与投资", "代收代付", "只记转账", "稍后处理"]


def rpc_body(parameters):
    return {
        field["WFKey"]["Value"]["string"]: field["WFValue"]["Value"]["attachmentsByRange"]["{0, 1}"]
        for field in parameters["WFJSONValues"]["Value"]["WFDictionaryFieldValueItems"]
    }


def references(token):
    return list(token["Value"].get("attachmentsByRange", {}).values())


def input_reference(parameters):
    value = parameters["WFInput"]
    if value.get("Type") == "Variable":
        value = value["Variable"]
    return value["Value"]


class SmsCategoryBetaTest(unittest.TestCase):
    def setUp(self):
        path = SHORTCUTS / "moneytrail-bank-sms-category-beta.unsigned.plist"
        self.assertTrue(path.is_file(), "The unsigned SMS category beta has not been built")
        self.workflow = plistlib.loads(path.read_bytes())
        self.actions = self.workflow["WFWorkflowActions"]
        self.params = [action["WFWorkflowActionParameters"] for action in self.actions]
        self.kinds = [action["WFWorkflowActionIdentifier"].removeprefix(PREFIX) for action in self.actions]

        self.contexts = []
        branches = []
        for p in self.params:
            self.contexts.append(tuple(branches))
            mode = p.get("WFControlFlowMode")
            if mode == 0:
                branches.append((p, True))
            elif mode in (1, 2):
                start, prior_branch = branches.pop()
                self.assertEqual(start["GroupingIdentifier"], p["GroupingIdentifier"])
                if mode == 1:
                    self.assertTrue(prior_branch)
                    branches.append((start, False))
        self.assertFalse(branches)

    def actions_of(self, kind):
        return [p for k, p in zip(self.kinds, self.params, strict=True) if k == kind]

    def context(self, parameters):
        return self.contexts[self.params.index(parameters)]

    def conditions(self, source):
        return [p for p in self.actions_of("conditional") if p.get("WFControlFlowMode") == 0
                and input_reference(p).get("OutputUUID") == source["UUID"]]

    def fields(self, post):
        return [p for p in self.actions_of("getvalueforkey") if input_reference(p)["OutputUUID"] == post["UUID"]]

    def post(self, name):
        [request] = [p for p in self.actions_of("downloadurl") if p["WFURL"] == RPC + name]
        return request

    def picker_for(self, source):
        [picker] = [p for p in self.actions_of("choosefromlist") if input_reference(p)["OutputUUID"] == source["UUID"]]
        return picker

    def picker_with_choices(self, items):
        [choices] = [p for p in self.actions_of("list") if p["WFItems"] == items]
        picker = self.picker_for(choices)
        self.assertFalse(picker["WFChooseFromListActionSelectMultiple"])
        return picker

    def expense_pickers(self):
        primary = self.picker_with_choices(EXPENSE_OPTIONS)
        [choices] = self.actions_of("dictionary")
        [selection] = self.fields(choices)
        return primary, self.picker_for(selection)

    def text_using(self, source):
        [text] = [p for p in self.actions_of("gettext") if isinstance(p["WFTextActionText"], dict)
                  and [r.get("OutputUUID") for r in references(p["WFTextActionText"])] == [source["UUID"]]]
        return text

    def kind_flag(self):
        [field] = [p for p in self.fields(self.post(PREPARE)) if p["WFDictionaryKey"] == "choose_kind"]
        flag = self.text_using(field)
        self.assertEqual(flag["WFTextActionText"]["Value"]["string"], "flag:\ufffc")
        return flag

    def assert_choices(self, match, allowed, rejected):
        pattern = match["WFMatchTextPattern"]
        for value in allowed:
            self.assertIsNotNone(re.fullmatch(pattern, value), value)
        for value in rejected:
            self.assertIsNone(re.fullmatch(pattern, value), value)

    def matches_using(self, *sources):
        return [p for p in self.actions_of("text.match")
                if [ref.get("OutputUUID") for ref in references(p["text"])] == [p["UUID"] for p in sources]]

    def test_preserves_v4_local_filters_and_blank_personal_import_question(self):
        v4 = plistlib.loads((SHORTCUTS / "moneytrail-bank-sms-v4.unsigned.plist").read_bytes())
        self.assertEqual(self.actions[:8], v4["WFWorkflowActions"][:8])
        self.assertEqual(self.workflow["WFWorkflowImportQuestions"], v4["WFWorkflowImportQuestions"])
        self.assertEqual(self.params[0]["WFTextActionText"], "")
        self.assertTrue(self.workflow["WFWorkflowHasShortcutInputVariables"])
        self.assertFalse(any("documentpicker" in action or "openurl" in action for action in self.kinds))
        binary = plistlib.dumps(self.workflow, fmt=plistlib.FMT_BINARY, sort_keys=False)
        self.assertTrue(binary.startswith(b"bplist00"))
        self.assertEqual(plistlib.loads(binary), self.workflow)
        self.assertNotRegex(binary, rb"mt_sms_(?:review_)?[a-f0-9]{64}")
        self.assertNotIn(b"@example.test", binary)

    def test_posts_sms_before_all_pickers_and_auto_recorded_only_notifies(self):
        prepare = self.post(PREPARE)
        confirm = self.post(CONFIRM_EXPENSE)
        transfer = self.post(CONFIRM_TRANSFER)
        pickers = self.actions_of("choosefromlist")
        self.assertEqual(self.params.index(prepare), 8)
        self.assertCountEqual(self.actions_of("downloadurl"), [prepare, confirm, transfer])
        v4 = plistlib.loads((SHORTCUTS / "moneytrail-bank-sms-v4.unsigned.plist").read_bytes())
        baseline_headers = v4["WFWorkflowActions"][8]["WFWorkflowActionParameters"]["WFHTTPHeaders"]
        for picker in pickers:
            self.assertLess(self.params.index(prepare), self.params.index(picker))
        for post in (prepare, confirm, transfer):
            self.assertEqual(post["WFHTTPMethod"], "POST")
            self.assertEqual(post["WFHTTPHeaders"], baseline_headers)
        self.assertEqual(rpc_body(prepare), {
            "p_token": {"Type": "Variable", "VariableName": "接入令牌"},
            "p_message": {"Type": "Variable", "VariableName": "短信正文"},
        })

        [recorded] = [p for p in self.actions_of("conditional") if p.get("WFConditionalActionString") == "recorded"
                      and input_reference(p).get("VariableName") == "提交状态"]
        [notification] = [p for p in self.actions_of("notification")
                          if (recorded, True) in self.context(p)]
        body = notification["WFNotificationActionBody"]
        self.assertEqual(body["Value"]["string"], "✅ 已自动记账 ¥\ufffc · \ufffc · \ufffc")
        keys = {p["UUID"]: p["WFDictionaryKey"] for p in self.fields(prepare)}
        self.assertEqual([keys[ref["OutputUUID"]] for ref in references(body)], ["amount", "category", "subcategory"])
        for interactive in (*pickers, confirm, transfer):
            self.assertIn((recorded, False), self.context(interactive))

    def test_only_pending_review_with_a_valid_token_and_depth_prompts(self):
        prepare, confirm = self.post(PREPARE), self.post(CONFIRM_EXPENSE)
        primary, secondary = self.expense_pickers()
        fields = {p["WFDictionaryKey"]: p for p in self.fields(prepare)}
        [review_match] = self.matches_using(fields["review_token"])
        valid_review = "mt_sms_review_" + "af09" * 16
        self.assertIsNotNone(re.fullmatch(review_match["WFMatchTextPattern"], valid_review))
        for invalid_review in ("", " ", "mt_sms_" + "a" * 64, valid_review[:-1], valid_review + "\n", valid_review.upper()):
            self.assertIsNone(re.fullmatch(review_match["WFMatchTextPattern"], invalid_review))
        depth_text = self.text_using(fields["category_depth"])
        [depth_match] = self.matches_using(depth_text)
        for valid in ("primary", "secondary"):
            self.assertIsNotNone(re.fullmatch(depth_match["WFMatchTextPattern"], valid))
        for invalid in ("", "other", "Secondary", "secondary\n"):
            self.assertIsNone(re.fullmatch(depth_match["WFMatchTextPattern"], invalid))

        [pending] = [p for p in self.actions_of("conditional") if p.get("WFConditionalActionString") == "pending"
                     and input_reference(p).get("VariableName") == "提交状态"]
        [has_review] = self.conditions(review_match)
        [has_depth] = self.conditions(depth_match)
        self.assertEqual(pending["WFCondition"], 4)
        self.assertEqual(has_review["WFCondition"], 100)
        self.assertEqual(has_depth["WFCondition"], 100)
        for interactive in (primary, secondary, confirm):
            self.assertTrue(all((guard, True) in self.context(interactive) for guard in (pending, has_review, has_depth)))
        self.assertEqual(rpc_body(confirm)["p_review_token"]["OutputUUID"], review_match["UUID"])

        [secondary_depth] = self.conditions(depth_text)
        self.assertEqual(secondary_depth["WFConditionalActionString"], "secondary")
        self.assertIn((secondary_depth, True), self.context(secondary))
        self.assertNotIn((secondary_depth, True), self.context(primary))
        self.assertNotIn((secondary_depth, True), self.context(confirm))

    def test_kind_menu_selects_expense_explicitly_or_uses_the_normal_server_flag(self):
        prepare = self.post(PREPARE)
        expense = self.post(CONFIRM_EXPENSE)
        transfer = self.post(CONFIRM_TRANSFER)
        kind = self.picker_with_choices(KIND_OPTIONS)
        purpose = self.picker_with_choices(TRANSFER_OPTIONS)
        primary, secondary = self.expense_pickers()
        self.assertCountEqual(self.actions_of("choosefromlist"), [kind, purpose, primary, secondary])
        for stages in ((kind, primary, secondary, expense), (kind, purpose, transfer)):
            positions = [self.params.index(action) for action in stages]
            self.assertEqual(positions, sorted(positions))
        flag = self.kind_flag()
        flag_validations = self.matches_using(flag)
        self.assertEqual(len(flag_validations), 2)
        [valid_flag] = [p for p in flag_validations if re.fullmatch(p["WFMatchTextPattern"], "flag:")]
        [ask_flag] = [p for p in flag_validations if p is not valid_flag]
        self.assert_choices(valid_flag, ("flag:yes", "flag:"), ("", "flag:no", "flag:yes\n", "flag: "))
        self.assert_choices(ask_flag, ("flag:yes",), ("", "flag:", "flag:yes\n", "flag:YES"))
        [has_valid_flag] = self.conditions(valid_flag)
        [should_ask] = self.conditions(ask_flag)
        self.assertEqual(has_valid_flag["WFCondition"], 100)
        self.assertEqual(should_ask["WFCondition"], 100)

        [chosen_kind] = [p for p in self.actions_of("setvariable") if input_reference(p).get("OutputUUID") == kind["UUID"]]
        kind_variable = {"Type": "Variable", "VariableName": chosen_kind["WFVariableName"]}
        [normal_kind] = [p for p in self.actions_of("setvariable") if p is not chosen_kind
                         and p["WFVariableName"] == chosen_kind["WFVariableName"]]
        [normal_text] = [p for p in self.actions_of("gettext") if p["UUID"] == input_reference(normal_kind)["OutputUUID"]]
        self.assertEqual(normal_text["WFTextActionText"]["Value"]["string"], "消费支出")
        for action in (kind, chosen_kind):
            self.assertIn((should_ask, True), self.context(action))
        self.assertIn((should_ask, False), self.context(normal_kind))
        self.assertIn((has_valid_flag, True), self.context(normal_kind))

        [expense_match] = [p for p in self.actions_of("text.match") if references(p["text"]) == [kind_variable]]
        self.assert_choices(expense_match, ("消费支出",), ("", "稍后处理", "转账", "消费支出\n转账"))
        [is_expense] = self.conditions(expense_match)
        self.assertEqual(is_expense["WFCondition"], 100)
        for action in (primary, secondary, expense):
            self.assertIn((is_expense, True), self.context(action))
        for action in (purpose, transfer):
            self.assertIn((is_expense, False), self.context(action))

        review_token = next(p for p in self.fields(prepare) if p["WFDictionaryKey"] == "review_token")
        [review_match] = self.matches_using(review_token)
        [valid_review] = self.conditions(review_match)
        [pending] = [p for p in self.actions_of("conditional") if p.get("WFConditionalActionString") == "pending"
                     and input_reference(p).get("VariableName") == "提交状态"]
        for action in (kind, purpose, primary, secondary, expense, transfer):
            for guard in (has_valid_flag, pending, valid_review):
                self.assertIn((guard, True), self.context(action))

    def test_transfer_requires_an_explicit_kind_and_a_valid_purpose(self):
        purpose = self.picker_with_choices(TRANSFER_OPTIONS)
        transfer = self.post(CONFIRM_TRANSFER)
        expense = self.post(CONFIRM_EXPENSE)
        kind = self.picker_with_choices(KIND_OPTIONS)
        [chosen_kind] = [p for p in self.actions_of("setvariable") if input_reference(p).get("OutputUUID") == kind["UUID"]]
        kind_variable = {"Type": "Variable", "VariableName": chosen_kind["WFVariableName"]}
        flag = self.kind_flag()
        [transfer_match] = [p for p in self.actions_of("text.match")
                            if len(references(p["text"])) == 2
                            and references(p["text"])[0].get("OutputUUID") == flag["UUID"]
                            and references(p["text"])[1] == kind_variable]
        self.assertEqual(transfer_match["text"]["Value"]["string"], "\ufffc/\ufffc")
        self.assert_choices(transfer_match, ("flag:yes/转账",), (
            "", "flag:/转账", "flag:yes/", "flag:yes/稍后处理", "flag:yes/消费支出", "flag:yes/转账\n",
        ))
        [is_transfer] = self.conditions(transfer_match)
        self.assertEqual(is_transfer["WFCondition"], 100)
        for action in (purpose, transfer):
            self.assertIn((is_transfer, True), self.context(action))
        self.assertNotIn((is_transfer, True), self.context(expense))

        [purpose_match] = self.matches_using(purpose)
        self.assert_choices(purpose_match, TRANSFER_OPTIONS[:-1], (
            "", "稍后处理", "转账", "公益捐款", "只记转账\n", "代收代付/本人账户划转",
        ))
        [has_purpose] = self.conditions(purpose_match)
        self.assertEqual(has_purpose["WFCondition"], 100)
        self.assertIn((has_purpose, True), self.context(transfer))
        self.assertNotIn((has_purpose, True), self.context(expense))
        body = rpc_body(transfer)
        self.assertEqual(set(body), {"p_review_token", "p_purpose"})
        self.assertEqual(body["p_review_token"], rpc_body(expense)["p_review_token"])
        self.assertEqual(body["p_purpose"]["OutputUUID"], purpose_match["UUID"])

    def test_pickers_offer_only_valid_categories_and_no_deferral_can_confirm(self):
        confirm = self.post(CONFIRM_EXPENSE)
        primary, secondary = self.expense_pickers()
        [primary_match] = self.matches_using(primary)
        [has_primary] = self.conditions(primary_match)
        self.assertEqual(has_primary["WFCondition"], 100)
        for category in EXPENSE_OPTIONS[:-1]:
            self.assertIsNotNone(re.fullmatch(primary_match["WFMatchTextPattern"], category))
        for deferred in ("", "稍后处理", "待分类", "食品酒水\n其他"):
            self.assertIsNone(re.fullmatch(primary_match["WFMatchTextPattern"], deferred))

        [secondary_choices] = self.actions_of("dictionary")
        choices_by_category = {}
        for field in secondary_choices["WFItems"]["Value"]["WFDictionaryFieldValueItems"]:
            self.assertEqual(field["WFItemType"], 2)
            self.assertEqual(field["WFValue"]["WFSerializationType"], "WFArrayParameterState")
            choices_by_category[field["WFKey"]["Value"]["string"]] = field["WFValue"]["Value"]
        self.assertEqual(list(choices_by_category), EXPENSE_OPTIONS[:-1])
        self.assertIn("咖啡奶茶", choices_by_category["食品酒水"])
        self.assertIn("公共交通", choices_by_category["交通出行"])
        self.assertIn("家庭宽带", choices_by_category["通讯"])
        [secondary_options] = self.fields(secondary_choices)
        self.assertEqual(references(secondary_options["WFDictionaryKey"])[0]["OutputUUID"], primary_match["UUID"])
        self.assertEqual(input_reference(secondary)["OutputUUID"], secondary_options["UUID"])
        self.assertFalse(primary["WFChooseFromListActionSelectMultiple"])
        self.assertFalse(secondary["WFChooseFromListActionSelectMultiple"])

        [map_primary_only] = [p for p in self.actions_of("text.replace")
                              if references(p["WFInput"])[0]["OutputUUID"] == secondary["UUID"]]
        self.assertEqual(references(map_primary_only["WFInput"])[0]["OutputUUID"], secondary["UUID"])
        self.assertTrue(map_primary_only["WFReplaceTextRegularExpression"])
        self.assertEqual(map_primary_only["WFReplaceTextReplace"], "未细分")
        pattern = map_primary_only["WFReplaceTextFind"]
        self.assertIsNotNone(re.fullmatch(pattern, "只记一级"))
        for invalid in ("", "未细分", "稍后处理", "只记一级\n"):
            self.assertIsNone(re.fullmatch(pattern, invalid))

        body = rpc_body(confirm)
        self.assertEqual(set(body), {"p_review_token", "p_category", "p_subcategory"})
        self.assertEqual(body["p_category"]["OutputUUID"], primary_match["UUID"])
        from_secondary, from_primary = [p for p in self.actions_of("setvariable")
                                        if p["WFVariableName"] == body["p_subcategory"]["VariableName"]]
        [secondary_branch] = [p for p in self.actions_of("conditional") if p.get("WFConditionalActionString") == "secondary"]
        self.assertIn((secondary_branch, True), self.context(from_secondary))
        self.assertIn((secondary_branch, False), self.context(from_primary))
        self.assertEqual(input_reference(from_secondary)["OutputUUID"], map_primary_only["UUID"])
        [unspecified] = [p for p in self.actions_of("gettext") if p.get("UUID") == input_reference(from_primary)["OutputUUID"]]
        self.assertEqual(unspecified["WFTextActionText"]["Value"]["string"], "未细分")
        [valid_pair] = [p for p in self.actions_of("text.match") if references(p["text"]) == [body["p_category"], body["p_subcategory"]]]
        for category, options in choices_by_category.items():
            self.assertEqual(options[-2:], ["只记一级", "稍后处理"])
            for detail in (*options[:-2], "未细分"):
                self.assertIsNotNone(re.fullmatch(valid_pair["WFMatchTextPattern"], f"{category}/{detail}"))
            for deferred in ("", "稍后处理", "只记一级", "未细分\n"):
                self.assertIsNone(re.fullmatch(valid_pair["WFMatchTextPattern"], f"{category}/{deferred}"))
        self.assertIsNone(re.fullmatch(valid_pair["WFMatchTextPattern"], "交通出行/咖啡奶茶"))
        self.assertIsNone(re.fullmatch(valid_pair["WFMatchTextPattern"], "待分类/未细分"))
        [has_pair] = self.conditions(valid_pair)
        self.assertEqual(has_pair["WFCondition"], 100)
        for guard in (has_primary, has_pair):
            self.assertIn((guard, True), self.context(confirm))
            deferred = [p for p in self.actions_of("notification") if (guard, False) in self.context(p)]
            self.assertTrue(any("待确认" in p["WFNotificationActionBody"] for p in deferred))

    def test_saved_merchant_recommendation_only_decorates_the_prompt(self):
        prepare, confirm = self.post(PREPARE), self.post(CONFIRM_EXPENSE)
        primary, _ = self.expense_pickers()
        fields = {p["WFDictionaryKey"]: p for p in self.fields(prepare)}
        [suggested_primary] = self.matches_using(fields["suggested_category"])
        [primary_guard] = self.conditions(suggested_primary)
        [suggested_pair] = [p for p in self.actions_of("text.match")
                            if [r.get("OutputUUID") for r in references(p["text"])][:2] ==
                            [fields["suggested_category"]["UUID"], fields["suggested_subcategory"]["UUID"]]]
        [secondary_guard] = self.conditions(suggested_pair)
        self.assertIsNotNone(re.fullmatch(suggested_pair["WFMatchTextPattern"], "食品酒水/咖啡奶茶/secondary"))
        for invalid in ("食品酒水/咖啡奶茶/primary", "交通出行/咖啡奶茶/secondary", "食品酒水/稍后处理/secondary"):
            self.assertIsNone(re.fullmatch(suggested_pair["WFMatchTextPattern"], invalid))
        prompt = primary["WFChooseFromListActionPrompt"]
        suggestion = references(prompt)[-1]
        self.assertEqual(suggestion["Type"], "Variable")
        blank, primary_suggestion, secondary_suggestion = [
            p for p in self.actions_of("setvariable") if p["WFVariableName"] == suggestion["VariableName"]
        ]
        self.assertNotIn((primary_guard, True), self.context(blank))
        self.assertIn((primary_guard, True), self.context(primary_suggestion))
        self.assertIn((secondary_guard, True), self.context(secondary_suggestion))
        self.assertNotIn(suggestion, rpc_body(confirm).values())


if __name__ == "__main__":
    unittest.main()
