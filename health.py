# -*- coding: utf-8 -*-
"""健康口径（一处定义，启动器与 MCP 共用）。

降级 = 浏览器起得来、但「外网可能走不通」：PAC 服务不可用，或者代理端口没监听。
两边的 doctor 必须用同一套判断，否则会出现「启动器说 degraded、MCP 说正常」。
"""


def degraded(pac, proxy_listening) -> bool:
    """pac: 'up' / 其他；proxy_listening: 'listening' / 其他。"""
    pac_ok = str(pac).lower() in ("up", "200", "ok")
    proxy_ok = str(proxy_listening).lower() in ("listening", "open", "up")
    return (not pac_ok) or (not proxy_ok)
