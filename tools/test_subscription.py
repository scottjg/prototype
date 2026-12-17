"""Check local login routing without contacting Claude or reading credentials."""

import io
import json
import subprocess
import unittest
from unittest.mock import Mock, patch

import copilot


class SubscriptionTests(unittest.TestCase):
    login = dict(
        loggedIn=True,
        authMethod="claude.ai",
        apiProvider="firstParty",
        subscriptionType="max",
        email="private@example.com",
    )

    def setUp(self):
        self.enterContext(patch.object(copilot, "executable", return_value="/test/claude"))
        self.auth = self.enterContext(patch("copilot.subprocess.run"))
        self.launch = self.enterContext(patch("copilot.subprocess.Popen"))
        self.auth.return_value.stdout = json.dumps(self.login)
        self.handler = Mock(wfile=io.BytesIO())
        self.handler.server.server_port = 6092

    def test_only_plan_is_exposed_and_same_login_is_rechecked(self):
        with patch.dict(
            "os.environ", {"ANTHROPIC_API_KEY": "unused", "CLAUDE_CODE_USE_BEDROCK": "1"}
        ):
            self.assertEqual(
                copilot.status(True),
                dict(available=True, defaultModel=copilot.DEFAULT_MODEL, subscription="Max"),
            )
            self.launch.return_value.stdout = ['{"type":"result","result":"OK"}\n']
            copilot.chat(self.handler, {"prompt": "Test"}, subscription=True)
        self.assertEqual(self.auth.call_count, 2)
        args = self.launch.call_args.args[0]
        self.assertEqual(args[: args.index("-p")], self.auth.call_args.args[0][:-3])
        self.assertIn('{"forceLoginMethod":"claudeai"}', args)
        env = self.launch.call_args.kwargs["env"]
        self.assertEqual(env, self.auth.call_args.kwargs["env"])
        self.assertNotIn("ANTHROPIC_API_KEY", env)
        self.assertNotIn("CLAUDE_CODE_USE_BEDROCK", env)
        self.assertEqual(json.loads(self.handler.wfile.getvalue().splitlines()[-1])["type"], "done")

    def test_no_fallback_if_auth_changes_or_fails(self):
        self.assertTrue(copilot.status(True)["available"])
        for override in [
            dict(authMethod="api_key"),
            dict(apiKeySource="apiKeyHelper"),
            dict(apiProvider="bedrock"),
            dict(loggedIn=False),
            dict(subscriptionType=None),
        ]:
            self.auth.return_value.stdout = json.dumps({**self.login, **override})
            copilot.chat(self.handler, {"prompt": "Test", "subscription": False}, subscription=True)
            self.assertEqual(self.handler.error_json.call_args.args[0], 503)
        self.auth.side_effect = subprocess.TimeoutExpired("claude", 10)
        copilot.chat(self.handler, {"prompt": "Test"}, subscription=True)
        self.assertEqual(self.handler.error_json.call_args.args[0], 503)
        self.launch.assert_not_called()
