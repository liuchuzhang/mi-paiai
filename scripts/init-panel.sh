#!/bin/sh
# Run from the repository root. Never overwrite an existing installation.
set -eu
umask 077
command -v openssl >/dev/null || { echo '需要 openssl' >&2; exit 1; }
[ -f docker-compose.yml ] || { echo '请在项目根目录执行' >&2; exit 1; }
mkdir panel-data || { echo '未创建 panel-data，请确认是首次部署并检查目录权限' >&2; exit 1; }
mkdir panel-data/config panel-data/secrets
printf '%s\n' admin > panel-data/secrets/auth_username
openssl rand -base64 24 > panel-data/secrets/auth_password
openssl rand -base64 48 > panel-data/secrets/auth_secret
if [ "$(id -u)" = 0 ]; then
  chown -R 1000:1000 panel-data
elif [ "$(id -u)" != 1000 ]; then
  echo '请在启动前将 panel-data 的所有者设为容器用户 1000:1000'
fi
echo '首次初始化已完成。登录名 admin，密码保存在 panel-data/secrets/auth_password。'
