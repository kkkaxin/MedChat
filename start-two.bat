@echo off
chcp 65001 >nul
rem 同时启动 2 个桌面端实例，用于一台电脑测试双端聊天 / 文件 / 撤回
rem 想清空旧数据时加参数：start-two.bat --fresh
call "%~dp0start.bat" --two %*
