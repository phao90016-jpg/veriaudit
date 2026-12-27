"""仅在专用本地节点上运行，会创建请求并操作质押。"""
import os
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from streamlit.testing.v1 import AppTest
from web3 import Web3

from audit import identifier, record
from experiments import common

APP = str(Path(__file__).resolve().parents[1] / "app.py")


class Identifiers(unittest.TestCase):
    def test_round_trip(self):
        rid = identifier("request-001")
        self.assertEqual(identifier(Web3.to_hex(rid)), rid)
        for invalid in [" ", "0x123", "0x" + "z" * 64]:
            with self.assertRaises(ValueError):
                identifier(invalid)

    def test_offline(self):
        with patch.object(common, "RPC_URL", "http://127.0.0.1:1"):
            page = AppTest.from_file(APP, default_timeout=20).run()
            self.assertFalse(page.exception)
            self.assertTrue(page.error)
            self.assertIn("重新连接", [b.label for b in page.button])


@unittest.skipUnless(os.getenv("AUDIT_LOCAL_TEST") == "1", "需要专用 Hardhat 节点")
class Workflow(unittest.TestCase):
    def setUp(self):
        self.w3 = common.connect()
        self.c = common.load_contract(self.w3)
        self.page = AppTest.from_file(APP, default_timeout=30)
        self.refresh()

    def refresh(self):
        self.page.run()
        self.assertFalse(self.page.exception)
        self.assertFalse(self.page.error)

    def click(self, label):
        button = next(x for x in self.page.button if x.label == label)
        self.assertFalse(button.disabled)
        button.click()
        self.refresh()

    def test_history_and_settlement(self):
        self.click("创建匹配样例")
        first = self.page.selectbox[0].value
        self.click("创建匹配样例")
        second = self.page.selectbox[0].value
        self.assertNotEqual(first, second)
        self.assertEqual(self.page.metric[0].value, "声明匹配")
        # v2：判服务商有责必须先锚定 shiftDetected=true 的行为审计报告
        shift = next(x for x in self.page.checkbox if x.key == "audit-shift-" + second)
        shift.set_value(True)
        self.refresh()
        self.click("提交审计报告")
        self.click("发起挑战")
        self.page.radio[1].set_value("服务商有责")
        self.refresh()
        self.click("确认裁决")
        self.assertEqual(self.page.metric[0].value, "已裁决")
        self.page = AppTest.from_file(APP, default_timeout=30)
        self.refresh()
        self.page.selectbox[0].set_value(first)
        self.refresh()
        self.assertEqual(self.page.metric[0].value, "声明匹配")
        data = record(self.w3, self.c, identifier(second), 0, self.w3.eth.get_block("latest"))
        self.assertEqual(data["snapshot"]["request"]["status"], 4)
        self.assertEqual(len(data["events"]), 6)
        self.assertTrue(data["snapshot"]["audit_report"]["shiftDetected"])
        for event in data["events"]:
            self.assertEqual(self.w3.eth.get_transaction_receipt(event["transaction"]).status, 1)

    def test_manual_mismatch(self):
        self.page.radio[0].set_value("模型与新请求")
        self.refresh()
        self.page.text_input[0].set_value("model-" + uuid4().hex)
        self.refresh()
        self.click("登记模型")
        self.click("提交请求")
        self.page.text_input(key="digest-" + self.page.selectbox[0].value).set_value("report")
        self.page.text_input(key="root-" + self.page.selectbox[0].value).set_value("different")
        self.refresh()
        next(x for x in self.page.button if x.label == "提交证据").click()
        self.page.run()
        self.assertFalse(self.page.exception)
        # v2 在提交证据时就拒绝错误声明域，不再把垃圾证据锁进链上
        self.assertIn("模型根", self.page.error[0].value)
        self.assertTrue(all(b.label != "执行核验" for b in self.page.button))
        self.assertEqual(self.page.metric[0].value, "待交证")

    def test_manual_match(self):
        self.page.radio[0].set_value("模型与新请求")
        self.refresh()
        self.page.text_input[0].set_value("model-" + uuid4().hex)
        self.refresh()
        self.click("登记模型")
        self.click("提交请求")
        rid = self.page.selectbox[0].value
        self.page.text_input(key="digest-" + rid).set_value("valid")
        self.refresh()
        self.click("提交证据")
        self.click("执行核验")
        self.assertEqual(self.page.metric[0].value, "声明匹配")
        self.assertTrue(self.page.get("download_button"))

    def test_authorization(self):
        self.click("撤销验证权限")
        try:
            self.assertTrue(next(x for x in self.page.button if x.label == "创建匹配样例").disabled)
        finally:
            self.click("授权验证者")
        self.assertFalse(next(x for x in self.page.button if x.label == "创建匹配样例").disabled)

    def test_duplicate_submission(self):
        self.page.radio[0].set_value("模型与新请求")
        self.refresh()
        model_id = "version-" + uuid4().hex
        self.page.text_input[0].set_value(model_id)
        self.refresh()
        self.click("登记模型")
        self.click("提交请求")
        rid = self.page.selectbox[0].value
        self.page.radio[0].set_value("模型与新请求")
        self.refresh()
        self.page.text_input[0].set_value(model_id)
        self.refresh()
        self.page.text_input(key="new_name").set_value(rid)
        next(x for x in self.page.button if x.label == "提交请求").click()
        self.page.run()
        self.assertFalse(self.page.exception)
        self.assertTrue(self.page.error)
        self.assertEqual(self.c.functions.getRequest(identifier(rid)).call()[6], 1)

    def test_stale_contract(self):
        with patch.object(common, "CONTRACT_ADDRESS", self.w3.eth.accounts[0]):
            self.page.run()
            self.assertFalse(self.page.exception)
            self.assertIn("npm run deploy", self.page.error[0].value)
        self.refresh()


if __name__ == "__main__":
    unittest.main()
