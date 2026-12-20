"""协作审查只使用模拟响应，运行项目测试不会消耗 API 额度。"""
from io import StringIO
import sys
from unittest.mock import Mock

import httpx
import pytest

from scripts.cli import deepseek


@pytest.fixture
def post(monkeypatch):
    monkeypatch.setenv("CHARGELINK_DEEPSEEK_API_KEY", "fake-project-key")
    request = Mock()
    monkeypatch.setattr(httpx, "post", request)
    return request


@pytest.mark.parametrize("mode", ["review", "discuss", "debug"])
def test_consult_only_sends_selected_text(post, mode):
    post.return_value = httpx.Response(200, json={"choices": [{
        "finish_reason": "stop", "message": {"content": "\x1b独立意见", "reasoning_content": "内部内容"},
    }]})
    assert deepseek.consult(mode, " 测试片段 ") == "独立意见"
    post.assert_called_once()
    assert post.call_args.args == ("https://api.deepseek.com/chat/completions",)
    options = post.call_args.kwargs
    assert options["headers"]["Authorization"] == "Bearer fake-project-key"
    assert options["follow_redirects"] is False
    payload = options["json"]
    assert payload["model"] == "deepseek-flash"
    assert "fake-project-key" not in str(payload)
    system, user = payload["messages"]
    assert deepseek.TASKS[mode] in system["content"]
    assert user == {"role": "user", "content": "测试片段"}


@pytest.mark.parametrize("text", [
    "  ", "a" * (deepseek.MAX_CHARS + 1), "fake-project-key", "AI_API_KEY=abcd",
    "Authorization: Bearer aaa.bbb.ccc", "postgres://user:pass@localhost/db",
    "-----BEGIN PRIVATE KEY-----", '{"password": "example"}',
])
def test_unsafe_input_stays_local(post, text):
    with pytest.raises(ValueError):
        deepseek.consult("review", text)
    post.assert_not_called()


def test_missing_key_never_uses_app_key(post, monkeypatch):
    monkeypatch.delenv("CHARGELINK_DEEPSEEK_API_KEY")
    monkeypatch.setenv("AI_API_KEY", "unrelated")
    with pytest.raises(ValueError, match="CHARGELINK_DEEPSEEK_API_KEY"):
        deepseek.consult("debug", "异常")
    post.assert_not_called()


@pytest.mark.parametrize("response", [
    httpx.Response(401, text="fake-project-key"),
    httpx.Response(200, text="not json"),
    httpx.Response(200, json={"choices": []}),
    httpx.Response(200, json={"choices": [{"finish_reason": "length", "message": {"content": "片段"}}]}),
    httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": "\x00"}}]}),
    httpx.ReadTimeout("fake-project-key"),
    httpx.ConnectError("fake-project-key"),
])
def test_cli_failure_is_explicit_and_safe(post, monkeypatch, capsys, response):
    if isinstance(response, Exception):
        post.side_effect = response
    else:
        post.return_value = response
    monkeypatch.setattr(sys, "argv", ["deepseek.py", "debug"])
    monkeypatch.setattr(sys, "stdin", StringIO("故障材料"))
    assert deepseek.main() == 1
    post.assert_called_once()
    output = capsys.readouterr()
    assert not output.out
    assert "未完成复核" in output.err
    assert "fake-project-key" not in output.err
    assert "故障材料" not in output.err
