#!/bin/bash
cd "$(dirname "$0")" || exit 1
tool() { /usr/bin/python3 -B miao.py "$@"; }
while true; do
  printf '\n《喵的旅行日记》广州测试服  43.139.80.86\n'
  printf '1  查看状态和版本\n2  只在 Mac 上检查后端代码\n3  检查、构建候选版本和演练回退（不切换）\n4  发布已验证的候选版本\n5  退回上一个运行版本\n6  立即执行一次服务器数据库备份\n7  查看发布记录\n0  退出\n'
  read -r -p '请选择操作编号：' choice || break
  case "$choice" in
    1) tool status ;;
    2) tool check ;;
    3) tool prepare ;;
    4|5)
        tool status || printf '状态检查异常，请先核对具体错误。\n'
        if [ "$choice" = 4 ]; then
            read -r -p '请输入 candidate 后的版本号，直接回车取消：' id || break
            [ -z "$id" ] || tool deploy "$id"
        else
            read -r -p '请输入 previous 后的版本号，直接回车取消：' id || break
            [ -z "$id" ] || tool rollback "$id"
        fi ;;
    6) tool backup ;;
    7) tool history ;;
    0) break ;;
    *) printf '请输入 0 到 7。\n' ;;
  esac
done
