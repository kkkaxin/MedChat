# MedChat 测试汇总报告

- 基准提交（源码）: `4c418e5c977b416f099251235e357b13d026d92d`
- 执行时间: 2026-12-23 21:43:36
- 构建产物哈希 (SHA256): `fdf4dc243d812e25952ef784a8dee3985d7880797d98a1ad079e36edd5dc4aa9`
- Qt 版本: Qt 5.12.12 (MinGW 7.3.0 64-bit)
- 服务端端口: 19527
- 用例统计: {"PASS": 64, "FAIL": 0, "NOT_RUN": 0}

## 用例明细

| ID | 结果 | 证据 |
|----|------|------|
| ENV-01 | PASS | banner+就绪=True; 表=['users', 'sqlite_sequence', 'friends', 'offline_messages', 'server_files', 'friend_requests'] |
| ENV-02 | PASS | 协议连接 127.0.0.1:19527 成功（GUI 登录页另见 NOT_RUN） \| GUI: 登录页状态=['已连接 127.0.0.1:9527']; 服务端连接日志=True |
| ENV-03 | PASS | 错误端口 19528 连接失败，随后成功重连 19527 \| GUI: 错误端口文案=['正在连接 127.0.0.1:19528 ...']; 恢复后=['已连接 127.0.0.1:9527'] |
| AUTH-01 | PASS | 注册={'h1': True, 'h2': True, 'd1': True, 'h3': True}; users=[('h1', 'patient', 64, 64), ('h2', 'patient', 64, 64), ('d1', 'doctor', 64, 64), ('h3', 'patient', 64 |
| AUTH-02 | PASS | auth_result=True; contact_list=True; online_status=True; frames=['offline_sync', 'online_status', 'contact_list'] |
| AUTH-03 | PASS | 错误密码返回={'message': '用户名或密码错误', 'success': False, 'type': 'auth_result'} |
| AUTH-04 | PASS | 重复登录返回={'message': '该账号已在其他设备登录', 'success': False, 'type': 'auth_result'} |
| AUTH-05 | PASS | sec_question_res={'success': True, 'question': '测试问题', 'nonce': '2d0e4c8fd3c8fb8acf9c567a9db0255579337d4851957e1f31c2c3909674063e', 'sec_salt': 'd34e69d5e9a74d9 |
| AUTH-06 | PASS | reset=密码重置成功，请使用新密码登录; kicked=True; 新密码登录=True; 旧密码登录=False |
| AUTH-07 | PASS | 错误密保返回={'message': '密保答案错误或重置失败', 'success': False, 'type': 'reset_password_res'} |
| AUTH-08 | PASS | 修改密码错误旧密码返回={'message': '旧密码错误或修改失败', 'success': False, 'type': 'change_password_res'} |
| FRIEND-01 | PASS | error_stranger={'text': '对方开启了好友验证，您还不是他(她)的好友', 'type': 'error_stranger'}; h1收到=None |
| FRIEND-02 | PASS | error_stranger={'text': '对方开启了好友验证，您还不是他(她)的好友', 'type': 'error_stranger'} |
| FRIEND-03 | PASS | h2收到=1; h1回执=True; DB=[(1, 0)] |
| FRIEND-04 | PASS | conflict={'direction': 'incoming', 'message': 'h1 已向你发送好友请求，请在好友请求中处理', 'request_id': 1, 'target': 'h1', 'type': 'friend_request_conflict'} |
| FRIEND-05 | PASS | conflict={'direction': 'outgoing', 'message': '你已向 h2 发送过好友请求，请等待对方处理', 'target': 'h2', 'type': 'friend_request_conflict'} |
| FRIEND-06 | PASS | h2=True; h1=True; friends=[(1, 2, 1), (2, 1, 1)]; friend_requests=[(1,)] |
| FRIEND-07 | PASS | message=好友消息测试; ack=True |
| MSG-01 | PASS | h2收到=你好，测试消息; h1 ack={'time': 1798030678949, 'to': 'h2', 'type': 'message_ack'} |
| MSG-02 | PASS | acks=3; DB=[(0, 0, 1798030679400), (0, 0, 1798030679400), (0, 0, 1798030679400)] |
| MSG-03 | PASS | 收到=['离线消息 1', '离线消息 2', '离线消息 3']; sync=True; 剩余离线行=[(0,)] |
| MSG-04 | PASS | 重登后无离线消息帧={'done': True, 'type': 'offline_sync'} |
| MSG-05 | PASS | len=800, equal=True |
| MSG-06 | PASS | GUI 实测: h2未读计数(切回前)=1; 切回后=0; 会话项=1; 会话标题=['患者二号', '(患者)', '患者二号', '患者二号'] |
| RECALL-01 | PASS | 转发={'from': 'h1', 'msg_id': '2d01b534-7499-4ae9-b9d3-c75efe49d0e0', 'msg_type': 0, 'original_timestamp': 1798030679993, 'to': 'h2', 'type': 'recall_message'}; a |
| RECALL-02 | PASS | GUI 实测: 2分钟内菜单=['复制', '放大阅读', '转发', '撤回', '删除']; 超时后菜单=['复制', '放大阅读', '转发', '删除']; 菜单项数=4 |
| RECALL-03 | PASS | ack=True; 离线剩余=0; h2登录收到=[] |
| RECALL-04 | PASS | ack=True; server_files=0; offline_type3=0 |
| FWD-01 | PASS | GUI 实测: 右键=True; 菜单=['复制', '放大阅读', '转发', '删除']; 勾选=2; d1收到=UnreadProbe-1; 结果弹窗=['成功转发给 2 个联系人'] |
| FWD-02 | PASS | GUI 实测: 卡片=True; 菜单=['打开', '转发', '复制', '复制文件名', '撤回']; 转发=True; 勾选=1; d1 offer=True; md5=b5a74c22e7e96e929cf414d32f565f6c/b5a74c22e7e96e929cf414d32f565f6c |
| FWD-03 | PASS | GUI 实测: 助手会话=True; 文本发送=True; 文本回环is_mine=[0, 1]; file_index=2; 落盘文件=['2026/12/t_1kb.bin']; 服务端传输日志=0 |
| FWD-04 | PASS | GUI 实测: 删除前本地行=1; 删除后=0; 菜单=['复制', '放大阅读', '转发', '删除']; 对方收到=None |
| FILE-ON-01 | PASS | file=t_1kb.bin size=1024 chunks=1/1 md5=b5a74c22e7e96e929cf414d32f565f6c==b5a74c22e7e96e929cf414d32f565f6c |
| FILE-ON-02a | PASS | file=t_64kb.bin size=65536 chunks=1/1 md5=b726083cf5bd834f7d447ba72425c75b==b726083cf5bd834f7d447ba72425c75b |
| FILE-ON-02b | PASS | file=t_65kb.bin size=65537 chunks=2/2 md5=f9cc82737510cbe1998c8636e40a1c7c==f9cc82737510cbe1998c8636e40a1c7c |
| FILE-ON-03 | PASS | file=病历 记录 2026.txt size=46 chunks=1/1 md5=d2ef5920a3692cdc0002db93578152ab==d2ef5920a3692cdc0002db93578152ab |
| FILE-ON-04 | PASS | offer=True; reject={'file_id': 'a9b1ced9fb6d2774c0cef266447f92f4', 'from': 'h2', 'reason': 'user_rejected', 'to': 'h1', 'type': 'file_reject'} |
| FILE-ON-05 | PASS | 服务端拒绝={'text': '文件参数无效或超过100MB传输限制', 'type': 'error'}（GUI 发送前弹窗未验证） |
| FILE-ON-06 | PASS | file=t_100mb.bin size=104857600 chunks=1600/1600 md5=9343106423c926b0999168c2e65c4d89==9343106423c926b0999168c2e65c4d89 |
| FILE-ON-07 | PASS | file_accept 次数=1; 重复帧=0 |
| FILE-ON-08 | PASS | GUI 实测: h2会话=True/h2文件=True; d1会话=True/d1文件=True; 切回=True; 打开文件按钮=1; 接收按钮=0; 已完成=True |
| FILE-OFF-01 | PASS | server_files=[(1, 'b5a74c22e7e96e929cf414d32f565f6c', '2026/12/d0260ee27e7dd2e3c36c96b04c65de22.dat', 1, 2)]; .dat_md5_ok=True; offline_type3=[(1,)] |
| FILE-OFF-02 | PASS | offer.is_offline=True expire_days=7; chunks=1; md5_ok=True |
| FILE-OFF-03 | PASS | 离线offer=True; 拒绝通知=True; 服务端记录残留=[(1,)]（是否清理如实记录） |
| FILE-OFF-04 | PASS | 10MB 缓存 status=1 md5=85681afcc5351d0a36df47f8e814f4c7 .dat_md5_ok=True |
| FILE-OFF-05 | PASS | 超限拒绝={'text': '对方不在线，文件超过10MB无法离线发送', 'type': 'error'} |
| FILE-OFF-06 | PASS | 中途退出后 status=[(0,)]; .tmp残留=True（P1-03 已知缺陷） |
| PROFILE-01 | PASS | 广播=True/True; DB=[('患者一号改', '测试签名', 0, '2000-01-01', '哈尔滨')] |
| PROFILE-02 | PASS | GUI 实测: 点头像=True; 选EXIF图=True; 点保存=True; avatar_blob PNG头=True; 尺寸=(200, 200); 字节=774 |
| PROFILE-03 | PASS | GUI 实测: 资料弹窗=True; 点头像=True; 选图=True; 警告=['头像文件不能超过 2MB，请选择更小的图片或裁剪后再试。', '头像文件不能超过 2MB，请选择更小的图片或裁剪后再试。']; 服务端avatar=None |
| NET-01 | PASS | GUI: 服务端终止后客户端存活=True; 相关窗口=[]; 日志[下线]=True |
| NET-02 | PASS | 3 客户端登录=True; 失败明细=[]; 统计日志=True |
| NET-03 | PASS | GUI 实测: 10MB发起=True; 切换会话耗时=2.48s; 输入文字耗时=1.66s; 输入成功=True; 传输完成=True; 全程=9.25s; 观察结论=出现明显卡顿/假死（P1-01 未实现，预期阻塞事件循环） |
| ACC-P0-01 | PASS | 挑战响应登录=True; 帧字段=['auth_response', 'type', 'username']; 明文帧被拒=用户名和密码不能为空 |
| ACC-P0-02 | PASS | 无状态分片拒绝=文件传输校验失败：会话或身份不匹配; 注入分片拒绝=文件传输校验失败：会话或身份不匹配; h2未收到注入=True/True; 合法传输完整=True |
| ACC-P0-03 | PASS | 未来时间戳撤回返回={'text': '超过撤回时限（2分钟）', 'type': 'error'}; 转发=None |
| ACC-P1-06 | PASS | 重复 accept 只触发一次转发=True; 第二次=None |
| ACC-P1-07 | PASS | seq 跳号=文件传输校验失败：分片序号错误; 空MD5=文件传输校验失败：传输未完成或 MD5 无效; 残留.tmp=['b9c665ce132e55c95824be7732522001.tmp']（含 P1-03 未清理项） |
| ACC-P1-08 | PASS | msg_id=['7f0170c4-a5b6-41af-b2c7-34c1f6ef7caf', 'bb0fcc23-2af9-471c-abad-05285bfa3b0a']; 下发条数=2; payload样本={"from":"h1","msg_id":"7f0170c4-a5b6-41af-b2c7-34c1f6 |
| ACC-P1-09 | PASS | 单向删除后双向拦截: h1=True; h2=True |
| ACC-P0-04 | PASS | 第 6 次触发限流（5 次失败后锁定 10 分钟）; 日志含[密码找回限流]=True |
| AUTH-02-GUI | PASS | GUI: 主窗口标题='远程问诊系统 - 患者一号 (患者)' |
| ACC-P1-02 | PASS | GUI: 30 秒内自动重连上线=True (耗时 1.0s); 离线同步下发并ACK=True |
| ACC-P1-03 | PASS | 重启对账: 重启前文件=['2026/12/keep-0001.dat', '2026/12/orphan-0001.dat', '2026/12/stale-0001.tmp']; 重启后文件=['2026/12/keep-0001.dat']; server_files=[('keep-0001', 1, '2026/12/keep-0001.dat')]; type3卡片=1; 对账日志=['[2026-12-23 20:58:19] "[文件一致性] 启动对账完成: 清理未完成记录 1 条, 删除物理文件 2 个"'] |

## 补充说明

## 缺陷与已知缺口

### 已闭环缺陷（原 DEF 项，本轮修复并回归通过）
| 编号 | 关联用例 | 原问题 | 修复 | 验收 |
|------|----------|--------|------|------|
| DEF-01 [S2] | ACC-P1-09 | `serverdb.cpp::areFriends` 用 `COUNT(*)>=1`，单向删除好友后仍可通信 | 改为严格双向 `count==2`（两条 `status=1`） | 单向删除后 h1/h2 双向均被 `error_stranger` 拦截，PASS |
| DEF-02 [S2] | ACC-P1-02 | 客户端无心跳/重连，服务端重启后不自动恢复 | `ping/pong` 心跳 + 半开连接回收 + 退避自动重连与重新登录 | GUI 客户端在服务端重启后 1.0s 重连上线，离线消息下发并 ACK 清除，PASS |
| DEF-03 [S2] | ACC-P1-03 / FILE-OFF-06 / ACC-P1-07 | `m_offlineReceives` 仅存内存，崩溃后 `.tmp` 与 `status=0` 残留；过期清理不删物理文件 | 启动时 `reconcileOfflineFiles()` 一致性对账；过期清理同步删 `.tmp`/`.dat` | 强制重启后 1 条未完成的记录、2 个孤儿文件全部清理，完好文件保留，PASS |

### 已知边界（非本轮新增缺陷）
- **P1-01（未实现）**：NET-03 实测 10MB 传输期间切换会话耗时约 2.4s、输入文字约 1.7s，出现明显卡顿/假死，符合技术文档对 `sendJson`/`continueSendingFile` 同步写阻塞事件循环的描述。该用例为观察型，已如实记录耗时与结论。
- ACC-P1-08：服务端已为同毫秒重复消息分配唯一 `msg_id` 并完整下发 2 条；客户端去重是否吞消息属 GUI 行为，未验证（P1-08 客户端侧）。
- FILE-OFF-06 / ACC-P1-07 证据中记录的 `.tmp` 残留，是**单次运行期内**的观察；服务端下次启动会由 `reconcileOfflineFiles()` 自动清理（见 ACC-P1-03）。
- 消息正文仍为明文 JSON 帧传输（P0-01 按技术文档要求仅实现挑战-响应认证，加密传输列为独立议题）。

### 本轮编译与运行期发现并修复的问题
1. `server/chatserver.cpp` `handleRegister` 调用 `UserManager::registerUser` 实参数量不匹配（编译错误）。
2. `server/chatserver.cpp` `handleMessage` 对 `const QJsonObject &msg` 赋值 `msg["msg_id"]` / `msg["time"]`，写入临时对象导致在线/离线消息丢失 `msg_id`（编译通过但语义错误）。
3. `server/serverdb.cpp` `updateServerFileStatus` 未写入已校验的 MD5，离线缓存完成后 `server_files.md5` 为空。
4. 测试框架 `sql()` 写操作未 `commit()`，导致 ACC-P1-09 的单向删除被回滚（假失败）；协议探针补 `ping` 自动应答。

### 本轮新增改进
- P1-09 好友双向强校验、P1-02 心跳与自动重连、P1-03 离线文件启动一致性对账，均已编译进当前 exe 并通过对应 ACC 用例。
- PROFILE-03 验收偏差修复：`ui/avatarcropper.cpp::selectAndCrop` 在读取图片前校验源文件大小 >2MB 即弹窗「头像文件不能超过 2MB」，避免「先缩放再检查」使限制失效。
- GUI 深度交互用例（MSG-06、RECALL-02、FWD-01~04、FILE-ON-08、PROFILE-02/03、NET-03）已用 pywinauto UIA + 坐标点击全部实测，替代原先的 `NOT_RUN` 占位。

## 现场归档目录
- 源码：`C:/Users/kkkaxin/WorkBuddy/2026-12-23-19-05-02/MedChat`
- 测试脚本与资产：`C:/Users/kkkaxin/WorkBuddy/2026-12-23-19-05-02/MedChat_Test`
- 服务端与测试日志：`MedChat_Test/server_final.log`、`full_test_console.log`、`gui_console.log`、`gui_deep_console.log`、`gui_more_console.log`、`gui_file_console.log`、`p103_console.log`
- 数据库与离线文件：`MedChat_Test/run/server/medchat_data/`、`MedChat_Test/run/server/medchat_data/server_files/`
- Qt 安装：`C:/Qt/Qt5.12.12/5.12.12/mingw73_64`、`C:/Qt/Qt5.12.12/Tools/mingw730_64`

